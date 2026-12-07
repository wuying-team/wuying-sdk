import type { ConversationRef, Snapshot } from '@aliyun/wuying-sdk';
import { getSDKNativeAccess, UNHANDLED } from './sdk-bridge';
import { adapterRuntimeError } from '../platform/runtime-error';
type Lease = ReturnType<typeof getSDKNativeAccess>;
type ObjectValue = Record<string, unknown>;
export interface NativeConversationActionDependencies {
  lease(): Lease;
  checked<T>(lease: Lease, task: Promise<T>): Promise<T>;
  reference(lease: Lease, conversationId: string): Promise<ConversationRef>;
  envelope(lease: Lease): { runtimeId: string; runtimeGeneration: number };
  indexChanged(lease: Lease, conversationId: string, change: 'updated'): void;
}
const fail = (code: string, message: string, outcome: 'not_started' | 'unknown' = 'not_started'): never => { throw adapterRuntimeError(code, message, outcome); };
const object = (value: unknown): ObjectValue => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : fail('INVALID_ARGUMENT', 'An action object is required');
const text = (value: unknown, label: string) => typeof value === 'string' && value.trim() && new TextEncoder().encode(value).length <= 4096 ? value : fail('INVALID_ARGUMENT', `${label} is required`);
const fresh = (snapshot: Snapshot<unknown>) => snapshot.projection.phase === 'ready' && snapshot.projection.coverage === 'complete';
const keys = (value: ObjectValue, allowed: string[]) => { if (Object.keys(value).some(key => value[key] !== undefined && !allowed.includes(key))) fail('UNSUPPORTED', 'This conversation action field has no public SDK owner API'); };
const commands = new Set(['agent_runtime_update_conversation', 'agent_runtime_archive_conversation', 'agent_runtime_delete_conversation',
  'agent_runtime_promote_conversation_to_group', 'agent_runtime_fork_conversation', 'agent_runtime_build_conversation_context']);

/** Original command names over public SDK mutations. No metadata mirror,
 * optimistic durable state, execution identity inference or automatic retry. */
export class NativeConversationActions {
  constructor(private readonly deps: NativeConversationActionDependencies) {}
  private async ref(lease: Lease, conversationId: string) {
    const ref = await this.deps.reference(lease, conversationId);
    const sync = await this.deps.checked(lease, lease.conversations.syncConversation(lease.context, ref));
    if (sync.state !== 'ready') fail('SYNC_NOT_READY', 'Conversation action owner is not synchronized');
    return ref;
  }
  private async member(lease: Lease, ref: ConversationRef, value: ObjectValue) {
    keys(value, ['action', 'memberId', 'agentId', 'identityName', 'model', 'agentCard']);
    const memberId = text(value.memberId, 'memberId');
    const action = value.action ?? 'update';
    if (!['add', 'update', 'remove'].includes(String(action))) fail('INVALID_ARGUMENT', 'Invalid member action');
    if (value.identityName !== undefined && typeof value.identityName !== 'string' || value.model !== undefined && typeof value.model !== 'string') fail('INVALID_ARGUMENT', 'Invalid member configuration');
    const card = value.agentCard === undefined ? undefined : object(value.agentCard);
    if (card) keys(card, ['description']);
    if (card?.description !== undefined && typeof card.description !== 'string') fail('INVALID_ARGUMENT', 'Invalid member responsibility');
    const fields = { ...(value.identityName === undefined ? {} : { displayName: value.identityName as string }),
      ...(value.model === undefined ? {} : { modelId: value.model as string }),
      ...(card?.description === undefined ? {} : { responsibility: card.description ? { mode: 'override' as const, text: card.description as string } : { mode: 'inherit' as const } }) };
    if (action === 'remove' && (value.agentId !== undefined || Object.keys(fields).length)) fail('INVALID_ARGUMENT', 'A removal cannot also configure a member');
    if (action !== 'add' && value.agentId !== undefined) fail('UNSUPPORTED', 'Replacing a member Agent has no public SDK owner API');
    if (action === 'add') {
      const agentId = text(value.agentId, 'agentId');
      // The renderer's new member ID is a draft/mutation identity. The SDK
      // allocates the persisted ID; original UI reads that roster after save.
      return this.deps.checked(lease, lease.conversations.addMember(lease.context, { ...ref, agentId, ...fields }, { mutationId: `shell-member-add:${memberId}` }));
    }
    const snapshot = await this.deps.checked(lease, lease.conversations.getMemberSnapshot(lease.context, { ...ref, consistency: 'refresh' }));
    if (!fresh(snapshot) || !snapshot.data.complete) fail('SYNC_NOT_READY', 'Exact member roster is unavailable');
    const matches = snapshot.data.members.filter(member => member.memberId === memberId && member.status !== 'removed');
    if (matches.length !== 1) fail(matches.length ? 'CONFLICT' : 'NOT_FOUND', 'Exact member identity is unavailable');
    const member = matches[0], expectedVersion = member.writeVersion;
    if (!expectedVersion) return fail('SYNC_NOT_READY', 'Member write version is unavailable');
    const capability = member.capabilities;
    if (action === 'remove') {
      if (capability?.remove?.supported === false) fail('FORBIDDEN', 'This member cannot be removed');
      return this.deps.checked(lease, lease.conversations.removeMember(lease.context, { ...ref, memberId, expectedVersion }));
    }
    if (!Object.keys(fields).length) fail('INVALID_ARGUMENT', 'A member update is empty');
    if (fields.displayName !== undefined && capability?.editName?.supported === false || fields.modelId !== undefined && capability?.editModel?.supported === false || fields.responsibility !== undefined && capability?.editResponsibility?.supported === false) fail('FORBIDDEN', 'This member field cannot be configured');
    return this.deps.checked(lease, lease.conversations.updateMember(lease.context, { ...ref, memberId, expectedVersion, ...fields }));
  }
  private async archive(lease: Lease, ref: ConversationRef) {
    // Native archive stops execution first. Use only exact owner-reported IDs,
    // never a guessed/latest Turn or message-derived cancellation target.
    const active = await this.deps.checked(lease, lease.conversations.listActiveExecutions(lease.context, ref));
    if (!fresh(active) || !active.data.complete) fail('SYNC_NOT_READY', 'Active execution ownership is unavailable');
    if (active.data.executions.length > 64) fail('UNSUPPORTED', 'Archive execution budget exceeded');
    for (const execution of active.data.executions) {
      if (execution.runtimeId !== ref.runtimeId || execution.conversationId !== ref.conversationId || !execution.executionId || !execution.revision) fail('PROTOCOL_ERROR', 'Archive execution identity mismatch');
      if (!execution.cancel.supported) fail('UNSUPPORTED', 'An active execution cannot be cancelled');
    }
    let dispatched = false;
    try {
      for (const execution of active.data.executions) {
        dispatched = true;
        await this.deps.checked(lease, lease.conversations.cancelExecution(lease.context, { ...ref, executionId: execution.executionId, expectedVersion: execution.revision }));
      }
      return await this.deps.checked(lease, lease.conversations.archiveConversation(lease.context, ref));
    } catch (error) {
      // An earlier child may already have accepted cancellation. A later local
      // rejection cannot certify that the entire archive attempt never began.
      if (dispatched) return fail('OUTCOME_UNKNOWN', 'Archive includes an unconfirmed execution cancellation', 'unknown');
      throw error;
    }
  }
  async invoke(command: string, args: ObjectValue = {}): Promise<unknown> {
    if (!commands.has(command)) return UNHANDLED;
    if (['agent_runtime_delete_conversation', 'agent_runtime_promote_conversation_to_group', 'agent_runtime_fork_conversation', 'agent_runtime_build_conversation_context'].includes(command)) {
      const p=object(args.params), id=text(p.conversationId,'conversationId'), lease=this.deps.lease();
      keys(p,command==='agent_runtime_fork_conversation'?['conversationId','turnId','targetConversationId']:command==='agent_runtime_build_conversation_context'?['conversationId','sourceMode','targetMode','trigger']:['conversationId']);
      const ref=await this.ref(lease,id);
      if(command==='agent_runtime_build_conversation_context') {
        if(!['text','voice'].includes(String(p.sourceMode))||!['text','voice'].includes(String(p.targetMode))||p.trigger!==undefined&&p.trigger!=='session_switch')fail('INVALID_ARGUMENT','Invalid context modes');
        const result=await this.deps.checked(lease,lease.conversations.buildConversationContext(lease.context,{...ref,sourceMode:p.sourceMode as 'text',targetMode:p.targetMode as 'voice',...(p.trigger===undefined?{}:{trigger:'session_switch' as const})}));
        if(result.runtimeId!==ref.runtimeId||result.conversationId!==id)fail('PROTOCOL_ERROR','Context receipt owner mismatch','unknown');
        return {...this.deps.envelope(lease),conversationId:id,data:result.data};
      }
      if(command==='agent_runtime_delete_conversation') {
        const result=await this.deps.checked(lease,lease.conversations.deleteConversation(lease.context,ref,{mutationId:`shell-delete:${id}`}));
        if(result.runtimeId!==ref.runtimeId||result.conversationId!==id||result.deleted!==true)fail('PROTOCOL_ERROR','Deletion is not confirmed','unknown');
        this.deps.indexChanged(lease,id,'updated');return {...this.deps.envelope(lease),conversationId:id};
      }
      const result=command==='agent_runtime_fork_conversation'
        ? await this.deps.checked(lease,lease.conversations.forkConversation(lease.context,{...ref,turnId:text(p.turnId,'turnId'),targetConversationId:text(p.targetConversationId,'targetConversationId')},{mutationId:`shell-fork:${text(p.targetConversationId,'targetConversationId')}`}))
        : await this.deps.checked(lease,lease.conversations.promoteConversationToGroup(lease.context,ref,{mutationId:`shell-promote:${id}`}));
      if(result.runtimeId!==ref.runtimeId||result.conversationId!==id||!result.targetConversationId||result.targetConversationId===id
        ||command==='agent_runtime_fork_conversation'&&result.targetConversationId!==p.targetConversationId)fail('PROTOCOL_ERROR','Derived Conversation receipt owner mismatch','unknown');
      this.deps.indexChanged(lease,id,'updated');this.deps.indexChanged(lease,result.targetConversationId,'updated');
      return {...this.deps.envelope(lease),conversationId:result.targetConversationId,...(result.created===undefined?{}:{created:result.created}),...(result.idempotent===undefined?{}:{idempotent:result.idempotent})};
    }
    const params = object(args.params), conversationId = text(params.conversationId, 'conversationId');
    let operation: 'title'|'pin'|'archive'|'member'; let patch: ObjectValue = {};
    if (command === 'agent_runtime_archive_conversation') { keys(params, ['conversationId']); operation = 'archive'; }
    else {
      keys(params, ['conversationId', 'title', 'titleSource', 'extraPatch', 'groupMember', 'updatedAt', 'lastActivityAt']);
      if (params.titleSource !== undefined && params.titleSource !== 'manual') fail('UNSUPPORTED', 'The public SDK does not preserve automatic title-source writes');
      patch = params.extraPatch === undefined ? {} : object(params.extraPatch);
      keys(patch, ['pinned', 'pinned_at', 'sort_order', 'archived']);
      if (patch.pinned !== undefined && typeof patch.pinned !== 'boolean') fail('INVALID_ARGUMENT', 'pinned must be boolean');
      if (patch.archived !== undefined && patch.archived !== null && typeof patch.archived !== 'boolean') fail('INVALID_ARGUMENT', 'archived must be boolean or null');
      if (patch.sort_order !== undefined && patch.sort_order !== null) fail('UNSUPPORTED', 'Custom pin ordering has no public SDK owner API');
      const selected = [params.title !== undefined && 'title', patch.pinned !== undefined && 'pin', patch.archived !== undefined && 'archive', params.groupMember !== undefined && 'member'].filter(Boolean);
      if (selected.length !== 1) fail('UNSUPPORTED', 'The public SDK requires one explicit conversation mutation');
      operation = selected[0] as typeof operation;
      // Client timestamps are accompanying display hints. SDK/Gateway own the
      // persisted clock, pin ordering and execution activity timestamps.
    }
    const lease = this.deps.lease(), ref = await this.ref(lease, conversationId);
    const result = operation === 'member' ? await this.member(lease, ref, object(params.groupMember))
      : operation === 'title' ? await this.deps.checked(lease, lease.conversations.renameConversation(lease.context, { ...ref, name: text(params.title, 'title') }))
      : operation === 'pin' ? await this.deps.checked(lease, lease.conversations.setConversationPinned(lease.context, { ...ref, pinned: patch.pinned as boolean }))
      : command === 'agent_runtime_update_conversation' && patch.archived !== true ? await this.deps.checked(lease, lease.conversations.unarchiveConversation(lease.context, ref))
      : await this.archive(lease, ref);
    if (result.runtimeId !== ref.runtimeId || result.conversationId !== ref.conversationId) fail('PROTOCOL_ERROR', 'Conversation mutation receipt identity mismatch', 'unknown');
    this.deps.indexChanged(lease, ref.conversationId, 'updated');
    return { ...this.deps.envelope(lease), conversationId: ref.conversationId, ...('memberId' in result ? { memberId: result.memberId } : {}) };
  }
}

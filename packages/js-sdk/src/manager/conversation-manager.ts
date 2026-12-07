import { ListPagination, splitListOptions, flattenPage } from '../internal/service/business/list-pagination';
import { messageFiles } from '../internal/service/business/message-files';
import { attachmentTarget } from '../internal/service/business/im-group-attachments';
import type * as M from '../model/business';
import { BusinessError, canonical, fields, int64, record, text } from '../internal/service/business/common';
import { Service, accepted, config, conversationKey, limit, memberResult, messageKey, page, ref, reference, runtime, stateResult } from '../internal/service/business/service';
import { Stream } from '../internal/service/business/stream';
import { selectGroups, selectSidebarRows } from '../internal/service/business/sidebar';
import { messagePresentation, presentationPage } from '../internal/service/business/message-presentation';
import { required, strings } from '../internal/service/business/manager-validation';

export class ConversationManager implements M.ConversationManager {
  private readonly listPagination = new ListPagination(() => this.service.paginationOwner?.());
  async listActiveExecutions(ctx: M.Context, request: (M.ConversationRef) & M.ListOptions) { const [req, options] = splitListOptions(request); const value = await this.readListActiveExecutions(ctx, req);  const {executions: values, ...metadata} = value.data; return {...metadata, ...this.listPagination.page(values, options, {method: 'listActiveExecutions', ...req}), projection: value.projection}; }
  async listMemberCandidates(ctx: M.Context, request: (M.ConversationRef) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.snapshot(await this.readListMemberCandidates(ctx, req), options, {method: 'listMemberCandidates', ...req}); }
  async listMembers(ctx: M.Context, request: (M.ConversationRef & {includeRemoved?:boolean}) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.snapshot(await this.readListMembers(ctx, req), options, {method: 'listMembers', ...req}); }
  async listExecutionActivity(ctx: M.Context, request: (M.ConversationRef) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.snapshot(await this.readListExecutionActivity(ctx, req), options, {method: 'listExecutionActivity', ...req}); }
  async listInteractions(ctx: M.Context, request: (M.ConversationRef & {state?:'pending'|'all'}) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.snapshot(await this.readListInteractions(ctx, req), options, {method: 'listInteractions', ...req}); }
  async listConversations(ctx: M.Context, request: (M.ConversationQuery) & M.ListOptions) { const req = {...request, limit:limit(request)}; return flattenPage(await this.readListConversations(ctx, req)); }
  async listMessages(ctx: M.Context, request: (M.MessageQuery) & M.ListOptions) { const req = {...request, limit:limit(request)}; return flattenPage(await this.readListMessages(ctx, req)); }
  async listSidebarConversations(ctx: M.Context, request: (M.SidebarRowsQuery) & M.ListOptions) { const req = {...request, limit:limit(request)}; return flattenPage(await this.readListSidebarConversations(ctx, req)); }
  async listConversationGroups(ctx: M.Context, request: (M.ConversationGroupQuery) & M.ListOptions) { const req = {...request, limit:limit(request)}; return flattenPage(await this.readListConversationGroups(ctx, req)); }
  async listConversationHistory(ctx: M.Context, request: (M.ConversationHistoryQuery) & M.ListOptions) { const req = {...request, limit:limit(request)}; const value = await this.readListConversationHistory(ctx, req); return {...value.data, projection: value.projection}; }
  constructor(private service: Service) {}
  subscribeLiveProcess(ctx:M.Context,req:M.ConversationRef,observer:M.SubscriptionListener<M.LiveProcessSnapshot>) {
    ref(req);return this.service.subscribeLiveProcess(ctx,{...req},observer);
  }
  prepareConversationAttachmentTarget(ctx:M.Context,req:M.ConversationRef) {
    ref(req);const frozen={...req};return this.service.imGroupAttachment(ctx,frozen,'prepare',{schemaVersion:1,conversationId:frozen.conversationId},v=>attachmentTarget(v,frozen));
  }

  createConversation(ctx: M.Context, req: M.CreateRequest, options?: M.MutationOptions) {
    runtime(req, ['mode', 'name', 'config', 'agentId', 'subAgentId', 'coordinatorAgentId', 'members', 'workspaceId'], ['name', 'mode']);
    if (req.config) config(req.config);
    if (req.mode === 'single') { text(req.agentId, 'agentId'); if(req.subAgentId !== undefined)text(req.subAgentId,'subAgentId'); }
    else if (req.mode === 'group') {
      if (!Array.isArray(req.members) || req.members.length > 128) throw new BusinessError('INVALID_ARGUMENT', 'Group members are required');
      const keys = new Set<string>(); for (const m of req.members) { fields(m, ['agentId', 'displayName', 'modelId', 'responsibility', 'clientMemberKey'], ['agentId']); text(m.agentId,'agentId'); if(m.clientMemberKey !== undefined){text(m.clientMemberKey,'clientMemberKey');if(keys.has(m.clientMemberKey))throw new BusinessError('INVALID_ARGUMENT','Duplicate clientMemberKey');keys.add(m.clientMemberKey);} }
      if (req.coordinatorAgentId !== undefined) text(req.coordinatorAgentId, 'coordinatorAgentId');
    } else throw new BusinessError('INVALID_ARGUMENT', 'Unknown conversation mode');
    return this.service.command(ctx, req, 'conversation.create', ['mode', 'name', 'config', 'agentId', 'subAgentId', 'coordinatorAgentId', 'members', 'workspaceId'], ['name'], d => { const r=record(d); return { ...reference(r), ...(Array.isArray(r.memberMappings)?{memberMappings:r.memberMappings as {clientMemberKey:string;memberId:string}[],mappingState:r.mappingState as 'complete'|'unknown'}:{}), ...(typeof r.coordinatorMemberId==='string'?{coordinatorMemberId:r.coordinatorMemberId}:{}) }; }, options);
  }
  private readListConversationGroups(ctx: M.Context, req: M.ConversationGroupQuery) { const select=selectGroups(req);if(this.service.scopedReadiness)return this.service.summaryPage<M.SidebarGroup>(ctx,req,'sidebarGroups');return req.runtimeId?this.service.summaryQuery(ctx,{runtimeId:req.runtimeId},select):this.service.accountQuery(ctx,req,select); }
  subscribeConversationGroups(ctx: M.Context, req: M.ConversationGroupQuery, observer: M.SubscriptionListener<M.Page<M.SidebarGroup>>) { observer=distinct(observer);const select=selectGroups(req);if(this.service.scopedReadiness)return this.service.subscribeSummaryPage(ctx,req,'sidebarGroups',observer);return req.runtimeId?this.service.summaryObserve(ctx,{runtimeId:req.runtimeId},select,observer):this.service.subscribeAccount(ctx,req,select,observer); }
  private readListSidebarConversations(ctx: M.Context, req: M.SidebarRowsQuery) { const select=selectSidebarRows(req);if(this.service.scopedReadiness)return this.service.summaryPage<M.Conversation>(ctx,req,'sidebarRows');return req.runtimeId?this.service.summaryQuery(ctx,{runtimeId:req.runtimeId},select):this.service.accountQuery(ctx,req,select); }
  subscribeSidebarConversations(ctx: M.Context, req: M.SidebarRowsQuery, observer: M.SubscriptionListener<M.Page<M.Conversation>>) { observer=distinct(observer);const select=selectSidebarRows(req);if(this.service.scopedReadiness)return this.service.subscribeSummaryPage(ctx,req,'sidebarRows',observer);return req.runtimeId?this.service.summaryObserve(ctx,{runtimeId:req.runtimeId},select,observer):this.service.subscribeAccount(ctx,req,select,observer); }
  subscribeConversation(ctx:M.Context,req:M.ConversationRef,observer:M.SubscriptionListener<M.Conversation>){ref(req);return this.service.subscribeConversationSummary(ctx,req,observer);}
  getMessageFiles(ctx: M.Context, req: M.MessageFilesQuery) {
    ref(req,['messages']);
    if(!Array.isArray(req.messages)||!req.messages.length||req.messages.length>20)throw new BusinessError('INVALID_ARGUMENT','Invalid message file selection');
    const seen=new Set<string>();for(const m of req.messages){fields(m,['messageId','cursor'],['messageId']);text(m.messageId,'messageId');if(seen.has(m.messageId)||m.messageId.length>256)throw new BusinessError('INVALID_ARGUMENT','Duplicate message selection');seen.add(m.messageId);if(m.cursor!==undefined){text(m.cursor,'cursor');if(m.cursor.length>128)throw new BusinessError('INVALID_ARGUMENT','Invalid message file cursor');}}
    const frozen={runtimeId:req.runtimeId,conversationId:req.conversationId,messages:req.messages.map(m=>({...m}))};
    return this.service.remoteRead(ctx,frozen,'messageFiles',{schemaVersion:1,conversationId:frozen.conversationId,messages:frozen.messages},v=>messageFiles(v,frozen));
  }
  getMessagePresentation(ctx: M.Context, req: M.PresentationQuery) {
    ref(req,['messageId','cursor','limit','consistency'],['messageId']); limit(req);
    if(req.consistency && !['cache','refresh'].includes(req.consistency))throw new BusinessError('INVALID_ARGUMENT','Invalid consistency');
    if(req.consistency==='refresh')return this.service.remoteRead(ctx,req,'presentation',{conversationId:req.conversationId,messageId:req.messageId},d=>presentationPage(messagePresentation(record(d)),req));
    return this.service.query(ctx,req,v=>{const value=v.presentations.find(m=>m.message.messageId===req.messageId&&m.message.conversationId===req.conversationId);return value?presentationPage(value,req):undefined;});
  }
  private readListActiveExecutions(ctx: M.Context, req: M.ConversationRef) { ref(req);if(this.service.supportsRemoteRead)return this.service.remoteRead(ctx,req,'executions',{conversationId:req.conversationId},d=>record(d) as unknown as M.ActiveExecutionSnapshot);return this.service.query(ctx,req,(v,p)=>({executions:v.executions.filter(e=>e.conversationId===req.conversationId),complete:!this.service.scopedReadiness&&p.coverage==='complete'})); }
  subscribeActiveExecutions(ctx: M.Context, req: M.ConversationRef, observer: M.SubscriptionListener<M.ActiveExecutionSnapshot>) { ref(req);return this.service.observe(ctx,req,(v,p)=>({executions:v.executions.filter(e=>e.conversationId===req.conversationId),complete:!this.service.scopedReadiness&&p.coverage==='complete'}),observer); }
  cancelExecution(ctx: M.Context, req: M.ConversationRef & {executionId:string;expectedVersion:string}) { return this.service.command(ctx,req,'execution.cancel',['conversationId','executionId','expectedVersion'],['conversationId','executionId','expectedVersion'],d=>stateResult(d,['requested','cancelled','already_finished'] as const)); }
  getComposerCapabilities(ctx: M.Context, req: M.ConversationRef & {memberId?:string}) { ref(req,['memberId']);return this.service.remoteRead(ctx,req,'composer',{conversationId:req.conversationId,memberId:req.memberId},d=>record(d) as unknown as M.ComposerCapabilities); }
  getCommandReceipt(ctx: M.Context, req: M.CommandReceiptRef) { return this.service.getCommandReceipt(ctx,req); }
  subscribeCommandReceipt(ctx: M.Context, req: M.CommandReceiptRef, observer:M.SubscriptionListener<M.CommandReceipt>) { return this.service.subscribeCommandReceipt(ctx,req,observer); }
  steerTurn(ctx:M.Context, req:M.ConversationRef & {turnId:string;text:string;clientCommandId:string}) { text(req.text,'text');return this.service.command(ctx,req,'turn.steer',['conversationId','turnId','text','clientCommandId'],['conversationId','turnId','text','clientCommandId'],d=>{const r=record(d);return {state:'accepted' as const,turnId:text(r.turnId,'turnId'),messageId:text(r.messageId,'messageId')};},{mutationId:req.clientCommandId}); }
  setConversationPinned(ctx: M.Context, req: M.ConversationRef & { pinned: boolean }, options?: M.MutationOptions) {
    if (typeof req.pinned !== 'boolean') throw new BusinessError('INVALID_ARGUMENT', 'pinned must be boolean');
    return this.service.command(ctx, req, 'conversation.pin', ['conversationId', 'pinned'], ['conversationId'], reference, options);
  }
  getConversationHeaderMetadata(ctx: M.Context, req: M.ConversationRef) { ref(req); return this.service.query(ctx, req, v => required(v.conversations.find(c => c.conversationId === req.conversationId)?.header)); }
  private readListMemberCandidates(ctx: M.Context, req: M.ConversationRef) {
    ref(req); return this.service.query(ctx, req, v => {
      const conv = required(v.conversations.find(c => c.conversationId === req.conversationId));
      if (conv.mode !== 'group') throw new BusinessError('UNSUPPORTED', 'Member candidates require a group');
      return v.memberCandidates.map(c => {
        const members = v.members.filter(m => m.conversationId === req.conversationId && m.status !== 'removed' && m.actor.kind === 'agent' && m.actor.agentId === c.agentId);
        return { ...c, add: members.some(m => m.role === 'coordinator') ? { supported: false, reasonCode: 'COORDINATOR_ALREADY_PRESENT' } : members.length && !c.multipleIdentities.supported ? { supported: false, reasonCode: 'IDENTITY_ALREADY_PRESENT' } : c.add };
      });
    });
  }
  getMemberSnapshot(ctx: M.Context, req: M.ConversationRef & {consistency?:'cache'|'refresh'}) {
    ref(req,['consistency']);if(req.consistency&& !['cache','refresh'].includes(req.consistency))throw new BusinessError('INVALID_ARGUMENT','Invalid consistency');if(req.consistency==='refresh')return this.service.remoteRead(ctx,req,'members',{conversationId:req.conversationId},d=>record(d) as unknown as M.MemberSnapshot); return this.service.query(ctx, req, (v, projection): M.MemberSnapshot => {
      required(v.conversations.find(c => c.conversationId === req.conversationId));
      const members = v.members.filter(m => m.conversationId === req.conversationId && m.status !== 'removed');
      // Global partial cannot establish an exact roster. No invented zero count.
      const complete = !this.service.scopedReadiness && projection.phase === 'ready' && projection.coverage === 'complete';
      return { members, complete, ...(complete ? { knownTotal: members.length } : {}) };
    });
  }
  private conversations(req: M.ConversationQuery) {
    fields(req, ['runtimeId','archive','pin','order','agentId','limit','cursor','search']); if(req.runtimeId!==undefined)text(req.runtimeId,'runtimeId'); if(req.search!==undefined && typeof req.search!=='string')throw new BusinessError('INVALID_ARGUMENT','Invalid search'); limit(req);
    if(req.pin&&!['all','pinned','unpinned'].includes(req.pin)||req.order&&!['activity','pinned'].includes(req.order))throw new BusinessError('INVALID_ARGUMENT','Invalid pin query');
    if (req.archive && !['active', 'archived', 'all'].includes(req.archive)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid archive filter');
    return (v: import('../internal/service/business/view').View, p: M.Projection) => page(v.conversations.filter(c => (!req.pin || req.pin==='all' || c.pinned===(req.pin==='pinned')) && (!req.search || c.name.toLocaleLowerCase().includes(req.search.toLocaleLowerCase())) && (req.archive === 'all' || c.archived === (req.archive === 'archived')) && (!req.agentId || c.agentId === req.agentId || v.members.some(m => m.runtimeId === c.runtimeId && m.conversationId === c.conversationId && m.actor.kind === 'agent' && m.actor.agentId === req.agentId))), req, { runtimeId: req.runtimeId, archive: req.archive ?? 'active', agentId: req.agentId, search: req.search, pin:req.pin,order:req.order }, p.generation, req.order==='pinned' ? pinnedKey : conversationKey);
  }
  private readListConversations(ctx: M.Context, req: M.ConversationQuery) { const select=this.conversations(req);return req.runtimeId ? this.service.summaryQuery(ctx,{runtimeId:req.runtimeId},select) : this.service.accountQuery(ctx,req,select); }
  subscribeConversations(ctx: M.Context, req: M.ConversationQuery, observer: M.SubscriptionListener<M.Page<M.Conversation>>) { const select=this.conversations(req);return req.runtimeId ? this.service.summaryObserve(ctx,{runtimeId:req.runtimeId},select,observer) : this.service.subscribeAccount(ctx,req,select,observer); }
  getConversation(ctx: M.Context, request: M.ConversationRef & M.ReadOptions) {
    ref(request, ['consistency']);
    const {consistency = 'cache', ...req} = structuredClone(request);
    ref(req);
    if (!['cache','refresh'].includes(consistency)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid consistency');
    return consistency === 'refresh' ? this.service.conversationSummary(ctx, req)
      : this.service.query(ctx, req, v => v.conversations.find(c => c.conversationId === req.conversationId));
  }
  renameConversation(ctx: M.Context, req: M.ConversationRef & { name: string }, options?: M.MutationOptions) { return this.service.command(ctx, req, 'conversation.rename', ['conversationId', 'name'], ['conversationId', 'name'], reference, options); }
  updateConversationConfig(ctx: M.Context, req: M.ConversationRef & { config: M.Config; expectedVersion: string }) { config(req.config); if(req.config.thinkingLevel!==undefined)throw new BusinessError('UNSUPPORTED','Thinking uses setConversationConfigOption; no atomic multi-option contract'); return this.service.command(ctx, req, 'conversation.configure', ['conversationId', 'config', 'expectedVersion'], ['conversationId', 'expectedVersion'], reference); }
  setConversationConfigOption(ctx: M.Context, req: M.ConversationRef & { optionId: 'model' | 'runtime.permissionPreset' | 'runtime.thinkingLevel'; value: string }) {
    if (req.optionId === 'model') config({ modelId: req.value });
    else if (req.optionId === 'runtime.permissionPreset') config({ permissionPreset: req.value as M.Config['permissionPreset'] });
    else if(req.optionId==='runtime.thinkingLevel')text(req.value,'value');
    else throw new BusinessError('INVALID_ARGUMENT', 'Unsupported conversation config option');
    return this.service.command(ctx, req, 'conversation.setOption', ['conversationId', 'optionId', 'value'], ['conversationId', 'optionId', 'value'], reference);
  }
  getConversationConfig(ctx: M.Context, req: M.ConversationRef) { ref(req); return this.service.query(ctx, req, v => required(v.configs.find(c => c.conversationId === req.conversationId))); }
  subscribeConversationConfig(ctx: M.Context, req: M.ConversationRef, observer: M.SubscriptionListener<M.EffectiveConfig>) { ref(req); return this.service.observe(ctx, req, v => required(v.configs.find(c => c.conversationId === req.conversationId)), observer); }
  archiveConversation(ctx: M.Context, req: M.ConversationRef) { return this.service.command(ctx, req, 'conversation.archive', ['conversationId'], ['conversationId'], reference); }
  unarchiveConversation(ctx: M.Context, req: M.ConversationRef) { return this.service.command(ctx, req, 'conversation.unarchive', ['conversationId'], ['conversationId'], reference); }
  private readListMembers(ctx: M.Context, req: M.ConversationRef & { includeRemoved?: boolean }) { ref(req, ['includeRemoved']); return this.service.query(ctx, req, v => v.members.filter(m => m.conversationId === req.conversationId && (req.includeRemoved || m.status !== 'removed'))); }
  subscribeMembers(ctx: M.Context, req: M.ConversationRef & { includeRemoved?: boolean }, observer: M.SubscriptionListener<M.Member[]>) { ref(req, ['includeRemoved']); return this.service.observe(ctx, req, v => v.members.filter(m => m.conversationId === req.conversationId && (req.includeRemoved || m.status !== 'removed')), observer); }
  addMember(ctx: M.Context, req: M.ConversationRef & { agentId: string; displayName?: string; modelId?: string; responsibility?:M.ResponsibilityPatch }, options?: M.MutationOptions) { return this.service.command(ctx, req, 'member.add', ['conversationId', 'agentId', 'displayName', 'modelId', 'responsibility'], ['conversationId', 'agentId'], memberResult, options); }
  updateMember(ctx: M.Context, req: M.ConversationRef & { memberId: string; expectedVersion: string; displayName?: string; modelId?: string; responsibility?: M.ResponsibilityPatch }, options?: M.MutationOptions) {
    if (req.responsibility !== undefined) {
      const patch = fields(req.responsibility, ['mode', 'text'], ['mode']);
      if (patch.mode === 'override') text(patch.text, 'responsibility.text');
      else if (patch.mode !== 'inherit' || patch.text !== undefined) throw new BusinessError('INVALID_ARGUMENT', 'Invalid responsibility patch');
    }
    if (req.displayName === undefined && req.modelId === undefined && req.responsibility === undefined) throw new BusinessError('INVALID_ARGUMENT', 'Member patch is empty');
    return this.service.command(ctx, req, 'member.update', ['conversationId', 'memberId', 'expectedVersion', 'displayName', 'modelId', 'responsibility'], ['conversationId', 'memberId', 'expectedVersion'], memberResult, options);
  }
  removeMember(ctx: M.Context, req: M.ConversationRef & { memberId: string; expectedVersion: string }, options?: M.MutationOptions) { return this.service.command(ctx, req, 'member.remove', ['conversationId', 'memberId', 'expectedVersion'], ['conversationId', 'memberId', 'expectedVersion'], memberResult, options); }
  private validateSendRequest(req: M.SendRequest) {
    ref(req, ['text', 'targetMemberId', 'attachmentIds', 'mentions', 'clientCommandId', 'inputParts']);
    if (typeof req.text !== 'string' || (!req.text.trim() && !req.attachmentIds?.length && !(Array.isArray(req.inputParts)&&req.inputParts.some(p=>p?.kind==='attachment')))) throw new BusinessError('INVALID_ARGUMENT', 'Message content is empty');
    if (req.mentions !== undefined) {
      if (!Array.isArray(req.mentions) || req.mentions.length > 64 || req.targetMemberId !== undefined) throw new BusinessError('INVALID_ARGUMENT', 'Structured mentions and a single target are exclusive');
      for (const mention of req.mentions) { fields(mention, ['memberId'], ['memberId']); if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(mention.memberId)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid mention memberId'); }
    }
    if(req.inputParts!==undefined){if(!Array.isArray(req.inputParts)||!req.inputParts.length||req.inputParts.length>256||req.mentions!==undefined||req.targetMemberId!==undefined)throw new BusinessError('INVALID_ARGUMENT','Invalid structured input');for(const p of req.inputParts){if(!p||typeof p!=='object')throw new BusinessError('INVALID_ARGUMENT','Invalid input part');if(p.kind==='text')fields(p,['kind','text'],['kind','text']);else if(p.kind==='memberMention')fields(p,['kind','memberId'],['kind','memberId']);else if(p.kind==='attachment')fields(p,['kind','attachmentId'],['kind','attachmentId']);else throw new BusinessError('UNSUPPORTED','Input kind unavailable');}if(req.inputParts.filter(p=>p.kind==='text').map(p=>p.text).join('')!==req.text)throw new BusinessError('INVALID_ARGUMENT','Structured text and text disagree');}
    if (req.attachmentIds) strings(req.attachmentIds); if (req.targetMemberId !== undefined) text(req.targetMemberId, 'targetMemberId');
  }
  sendMessage(ctx: M.Context, req: M.SendRequest) {
    this.validateSendRequest(req);
    return this.service.command(ctx, req, 'message.send', ['conversationId', 'text', 'targetMemberId', 'attachmentIds', 'mentions', 'clientCommandId', 'inputParts'], ['conversationId'], accepted, req.clientCommandId ? {mutationId:req.clientCommandId}:undefined);
  }
  sendMessageStream(ctx: M.Context, req: M.SendRequest): M.MessageStream { this.validateSendRequest(req); return new Stream(this.service, req, c => this.sendMessage(c, req), (c, turnId) => this.cancelTurn(c, { runtimeId: req.runtimeId, conversationId: req.conversationId, turnId }), ctx); }
  /** Wait for the Turn, not an IM receipt. Reuses the same subscription, send and recovery owner. */
  async sendMessageAndWait(ctx: M.Context, req: M.SendRequest): Promise<M.MessageCompletion> {
    const stream = this.sendMessageStream(ctx, req);
    const drain = (async () => { for await (const _chunk of stream) { /* Bound memory without retaining a second history. */ } })();
    const [accepted, turn] = await Promise.all([stream.accepted, stream.result, drain]);
    return { accepted, turn };
  }
  private messages(req: M.MessageQuery) { ref(req, ['limit', 'cursor']); limit(req); return (v: import('../internal/service/business/view').View, p: M.Projection) => page(v.messages.filter(m => m.conversationId === req.conversationId), req, { runtimeId: req.runtimeId, conversationId: req.conversationId, kind: 'messages' }, p.generation, messageKey, true); }
  resolveConversationRead(ctx:M.Context,req:M.ConversationReadQuery){fields(req,['conversationId','runtimeId'],['conversationId']);if(req.runtimeId!==undefined)text(req.runtimeId,'runtimeId');return this.service.resolveConversationRead(ctx,req);}
  private readListConversationHistory(ctx:M.Context,req:M.ConversationHistoryQuery){fields(req,['conversationId','runtimeId','groupId','cursor','limit'],['conversationId']);if(req.runtimeId!==undefined)text(req.runtimeId,'runtimeId');if(req.groupId!==undefined)text(req.groupId,'groupId');limit(req);return this.service.listConversationHistory(ctx,req);}
  subscribeConversationHistory(ctx:M.Context,req:M.ConversationHistoryQuery,observer:M.SubscriptionListener<M.ConversationHistory>){fields(req,['conversationId','runtimeId','groupId','cursor','limit'],['conversationId']);if(req.runtimeId!==undefined)text(req.runtimeId,'runtimeId');if(req.groupId!==undefined)text(req.groupId,'groupId');limit(req);return this.service.subscribeConversationHistory(ctx,req,observer);}
  private readListMessages(ctx: M.Context, req: M.MessageQuery) { return this.service.query(ctx, req, this.messages(req)); }
  subscribeMessages(ctx: M.Context, req: M.MessageQuery, observer: M.SubscriptionListener<M.Page<M.Message>>) { return this.service.observe(ctx, req, this.messages(req), observer); }
  private readListExecutionActivity(ctx: M.Context, req: M.ConversationRef) { ref(req); return this.service.query(ctx, req, v => v.activities.filter(a => a.conversationId === req.conversationId)); }
  subscribeExecutionActivity(ctx: M.Context, req: M.ConversationRef, observer: M.SubscriptionListener<M.ExecutionActivity[]>) { ref(req); return this.service.observe(ctx, req, v => v.activities.filter(a => a.conversationId === req.conversationId), observer); }
  getMessageDetail(ctx: M.Context, req: M.ConversationRef & { messageId: string; itemCursor?: string; limit?: number }) {
    ref(req, ['messageId', 'itemCursor', 'limit'], ['messageId']); limit(req);
    return this.service.query(ctx, req, (v, p): M.MessageDetail | undefined => {
      const message = v.messages.find(m => m.messageId === req.messageId && m.conversationId === req.conversationId); if (!message) return undefined;
      const items = page(v.items.filter(i => i.conversationId === req.conversationId && i.messageId === req.messageId), { cursor: req.itemCursor, limit: req.limit }, { ...reference(req), messageId: req.messageId }, p.generation, i => [i.position.padStart(20, '0'), i.itemId]);
      return { message, items: items.items, complete: !this.service.scopedReadiness && p.coverage === 'complete', nextItemCursor: items.nextCursor };
    });
  }
  getTurn(ctx: M.Context, req: M.ConversationRef & { turnId: string }) { ref(req, ['turnId'], ['turnId']); return this.service.query(ctx, req, v => v.turns.find(t => t.turnId === req.turnId && t.conversationId === req.conversationId)); }
  subscribeTurn(ctx: M.Context, req: M.ConversationRef & { turnId: string }, observer: M.SubscriptionListener<M.Turn | undefined>) { ref(req, ['turnId'], ['turnId']); return this.service.observe(ctx, req, v => v.turns.find(t => t.turnId === req.turnId && t.conversationId === req.conversationId), observer); }
  cancelTurn(ctx: M.Context, req: M.ConversationRef & { turnId: string }) { return this.service.command(ctx, req, 'turn.cancel', ['conversationId', 'turnId'], ['conversationId', 'turnId'], d => stateResult(d, ['requested', 'cancelled', 'already_finished'] as const)); }
  private interactions(req: M.ConversationRef & { state?: 'pending' | 'all' }) { ref(req, ['state']); if (req.state && req.state !== 'all' && req.state !== 'pending') throw new BusinessError('INVALID_ARGUMENT', 'Invalid interaction filter'); return (v: import('../internal/service/business/view').View) => { if (!v.interactionProjectionReady) throw new BusinessError('UNSUPPORTED', 'AG has no authorized interaction options projection'); return v.interactions.filter(i => i.conversationId === req.conversationId && (req.state === 'all' || i.state === 'pending')); }; }
  refreshPendingInteractions(ctx: M.Context, req: M.ConversationRef) { return this.service.command(ctx, req, 'interaction.refresh', ['conversationId'], ['conversationId'], data => { const r = record(data); if (!Number.isInteger(r.recovered) || Number(r.recovered) < 0) throw new BusinessError('PROTOCOL_ERROR', 'Invalid interaction recovery result'); return { ...reference(r), recovered: Number(r.recovered) }; }); }
  private readListInteractions(ctx: M.Context, req: M.ConversationRef & { state?: 'pending' | 'all' }) { return this.service.query(ctx, req, this.interactions(req)); }
  subscribeInteractions(ctx: M.Context, req: M.ConversationRef & { state?: 'pending' | 'all' }, observer: M.SubscriptionListener<M.Interaction[]>) { return this.service.observe(ctx, req, this.interactions(req), observer); }
  respondPermission(ctx: M.Context, req: M.ConversationRef & { interactionId: string; optionId: string; expectedVersion: string }) { return this.service.command(ctx, req, 'interaction.permission', ['conversationId', 'interactionId', 'optionId', 'expectedVersion'], ['conversationId', 'interactionId', 'optionId', 'expectedVersion'], interactionResult); }
  getQuestionResponseReceipt(ctx: M.Context, req: M.QuestionResponseRef) { return this.service.getQuestionResponseReceipt(ctx, req); }
  respondQuestion(ctx: M.Context, req: M.ConversationRef & { interactionId: string; expectedVersion: string; answer: { answers: { questionId: string; optionIds: string[]; text?: string }[] } | { skip: true } }, options?: M.MutationOptions) {
    const answer = fields(req.answer, ['skip', 'answers']);
    if (answer.skip === true) { if (answer.answers !== undefined) throw new BusinessError('INVALID_ARGUMENT', 'skip and answers are exclusive'); }
    else {
      if (!Array.isArray(answer.answers) || !answer.answers.length) throw new BusinessError('INVALID_ARGUMENT', 'Question answers are required');
      const ids = new Set<string>(); for (const a of answer.answers) { const r = fields(a, ['questionId', 'optionIds', 'text'], ['questionId']); if (ids.has(r.questionId as string)) throw new BusinessError('INVALID_ARGUMENT', 'Duplicate question'); ids.add(r.questionId as string); strings(r.optionIds); if (r.text !== undefined && typeof r.text !== 'string') throw new BusinessError('INVALID_ARGUMENT', 'Invalid answer text'); }
    }
    return this.service.command(ctx, req, 'interaction.question', ['conversationId', 'interactionId', 'expectedVersion', 'answer'], ['conversationId', 'interactionId', 'expectedVersion'], interactionResult, options);
  }
}

function interactionResult(d: unknown): M.InteractionResponse {
  const r = record(d);
  return { interactionId: text(r.interactionId, 'interactionId'), ...stateResult(d, ['applied', 'pending'] as const),
    ...(typeof r.status === 'string' ? { status: r.status } : {}),
    ...(typeof r.outcome === 'string' ? { outcome: r.outcome as M.InteractionOutcome } : {}),
    ...(typeof r.selectedOptionId === 'string' ? { selectedOptionId: r.selectedOptionId } : {}),
    ...(r.resolvedAt !== undefined ? { resolvedAt: int64(r.resolvedAt) } : {}),
    ...(typeof r.isAuto === 'boolean' ? { isAuto: r.isAuto } : {}),
  };
}

// Avoid directory refreshes on unrelated Hub/token commits; scope generation remains observable.
function distinct<T>(observer:M.SubscriptionListener<T>):M.SubscriptionListener<T> {let previous:string|undefined;return {onError:e=>observer.onError(e),onSnapshot:value=>{const key=canonical([value.data,value.projection.phase,value.projection.coverage,value.projection.generation]);if(key!==previous){previous=key;observer.onSnapshot(value);}}};}
function pinnedKey(c:M.Conversation):string[] {return [c.pinned?'0':'1',c.presentation?.pinOrder?.padStart(20,'0')??'18446744073709551615',...conversationKey(c)];}

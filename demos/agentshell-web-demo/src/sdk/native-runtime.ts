import type { AgentSummary, AgentModelCatalog, Conversation, ConversationRef, ConversationGroupQuery, SidebarFilter, SidebarRowsQuery, CreateRequest, Message, MessageStream, Page, RuntimeSummary, Snapshot, Subscription, Turn, Workspace, ConversationSettings as Config } from '@aliyun/wuying-sdk';
import type { AgentChatEvent, ChatItem, ContentPart, InteractionOption, InteractionQuestion, JsonValue, InputPart as NativeInputPart } from '../../.cache/shell/src/types/chat-protocol';
import { getSDKNativeAccess, assertSDKAuthEpoch, UNHANDLED } from './sdk-bridge';
import { emit, subscribe } from '../platform/events';
import { getBrowserAuthSession } from '../platform/auth';
import { adapterRuntimeError, messageAdmissionAttempted, messageAdmissionNotStarted } from '../platform/runtime-error';
import { NativeAttachments, toSDKMessageInput } from './native-attachments';
import { NativeInteractions, nativeInteractionRequest } from './native-interactions';
import { NativeWorkspace } from './native-workspace';
import { NativeConversationObserver } from './native-conversation-observer';
import { NativeProcessProjection } from './native-process-projection';
import { NativeCloudPages } from './native-cloud-pages';
import { NativeConversationActions } from './native-conversation-actions';
import { originalMessageDetailId, readNativeMessageDetail } from './native-message-detail';
import { projectTurnIdentities } from './native-turn-identity';
import { NativeRecoverySignals } from './native-recovery-signals';
import { nativeMessageSummary } from './native-message-summary';
import { permissionPresentation } from './permission-presentation';
import { clearRedactedMessageDetail } from './native-message-detail-cache';
import { requestConversationReadback } from '../../.cache/shell/src/lib/conversation-readback';

type Lease = ReturnType<typeof getSDKNativeAccess>;
interface Dependencies {
  lease(): Lease;
  assertEpoch(epoch: number): void;
  principal(): { accountId?: string; authEpoch: number };
  emit(name: string, payload: unknown): void;
  readback(conversationId: string): void;
}
type RecordValue = Record<string, unknown>;
type MessageProgress = Map<string, { revision: bigint; signature: string; terminal: boolean }>;
type Desktop = { runtimeId: string; desktopId: string; desktopName: string; regionId: string; resourceStatus?: string };
type Directory = { epoch: number; runtimes: RuntimeSummary[]; desktops: Desktop[] };
type AgentRoutingMetadata = { catalogId?: string; slug?: string; routing?: { role?: 'primary' | 'delegate'; mode?: 'direct' | 'orchestrated'; primaryAgentId?: string } };
type RoutingConfig = { primaryAgent: { instanceId: string; catalogId: string; slug: string } };
type OperationCommand = 'agentcore_send_conversation_message' | 'agentcore_set_conversation_config_option';
type OperationStage = 'begin' | 'reference' | 'sync' | 'interactions' | 'process' | 'mutation' | 'confirm' | 'done' | 'setconfig' | 'summary' | 'stream.accepted' | 'streaming' | 'terminal' | 'error';
type OperationNote = { epoch: number; command: OperationCommand; conversationId: string; turnId?: string; stage: OperationStage; failedStage?: OperationStage; observedAt: number; optionId?: string; errorCode?: string };
const diagnosticCodes = new Set(['INVALID_ARGUMENT', 'UNAUTHENTICATED', 'FORBIDDEN', 'UNSUPPORTED', 'SYNC_NOT_READY', 'STORAGE_UNAVAILABLE', 'CURSOR_EXPIRED', 'CONFLICT', 'NOT_FOUND', 'RUNTIME_OFFLINE', 'BUSINESS_REJECTED', 'OUTCOME_UNKNOWN', 'CANCELLED', 'TIMEOUT', 'PROTOCOL_ERROR', 'CLIENT_CLOSED']);
const no = (code: string, message: string, outcome: 'not_started' | 'confirmed' | 'unknown' = 'not_started'): never => { throw adapterRuntimeError(code, message, outcome); };
const record = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const string = (value: unknown, label: string): string => typeof value === 'string' && value.trim() ? value : no('INVALID_ARGUMENT', `${label} is required`);
const milliseconds = (value: unknown): number => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value)
  : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const blocks = (message: Message): ContentPart[] => message.blocks.flatMap(block => block.kind === 'text'
  ? [{ type: 'text' as const, text: block.text }]
  : block.kind === 'attachment' ? [{ type: 'text' as const, text: `[${block.name}]` }] : []);
const terminal = (turn: Turn): 'completed' | 'error' | 'cancelled' | 'interrupted' | undefined => turn.state === 'failed' ? 'error'
  : ['completed', 'cancelled', 'interrupted'].includes(turn.state) ? turn.state as 'completed' | 'cancelled' | 'interrupted' : undefined;
const environmentId = (desktop: Desktop) => `desktop:${desktop.regionId}:${desktop.desktopId}`;

/** Native command compatibility over a single SDK owner. All IDs used for execution remain
 * Gateway/SDK IDs; this class has no durable database, provider-session or ID-alias map. */
export class NativeRuntime {
  private readonly hostId = `browser-sdk-host:${crypto.randomUUID()}`;
  private selectedRuntime?: string;
  private directoryTask?: { epoch: number; at: number; task: Promise<Directory> };
  private streams = new Map<string, { epoch: number; ref: ConversationRef; stream: MessageStream }>();
  private submissions = new Map<string, symbol>();
  private catalogSubscriptions = new Map<string, { epoch: number; subscription?: Subscription; stopped: boolean }>();
  private catalogRevision = 0;
  private operationNotes = new Map<symbol, OperationNote>();
  private selectionQueue: Promise<unknown> = Promise.resolve();
  private readonly attachments: NativeAttachments;
  private readonly interactions: NativeInteractions;
  private readonly workspaceFiles: NativeWorkspace;
  private readonly recovery: NativeConversationObserver;
  private readonly process: NativeProcessProjection;
  private readonly cloudPages: NativeCloudPages;
  private readonly actions: NativeConversationActions;
  private readonly recoverySignals: NativeRecoverySignals;
  constructor(private readonly deps: Dependencies) {
    this.recoverySignals = new NativeRecoverySignals(deps);
    const shared = { lease: deps.lease, checked: <T>(lease: Lease, value: Promise<T>) => this.checked(lease, value),
      reference: (lease: Lease, id: string) => this.reference(lease, id) };
    this.attachments = new NativeAttachments({ ...shared, runtimeForEnvironment: async (lease, id) => {
      const target = id == null ? await this.selected(lease) : await this.workspaceTarget(lease, id);
      return { runtimeId: target.runtime.runtimeId };
    } });
    this.interactions = new NativeInteractions({ ...shared, emit: deps.emit });
    this.recovery = new NativeConversationObserver(shared);
    this.process = new NativeProcessProjection({ ...shared, emit: deps.emit });
    this.cloudPages = new NativeCloudPages({ ...shared, desktopId: async lease => {
      // The fixed native detector permits a Gateway-directory fallback; it is
      // not a claim that this browser physically runs on the selected desktop.
      const directory = await this.directory(lease);
      const desktop = directory.desktops.find(row => row.runtimeId === this.selectedRuntime)
        ?? directory.desktops.find(row => row.resourceStatus?.toLowerCase() === 'running') ?? directory.desktops[0];
      return desktop?.desktopId ?? null;
    } });
    this.actions = new NativeConversationActions({ ...shared, envelope: lease => this.envelope(lease),
      indexChanged: (lease, id, change) => this.indexChanged(lease, id, change) });
    this.workspaceFiles = new NativeWorkspace({ ...shared, selected: lease => this.selected(lease),
      envelope: lease => this.envelope(lease), indexChanged: (lease, id, change) => this.indexChanged(lease, id, change) });
  }
  previewResource(handleId: string, path = '', range?: { begin: number; end: number }) {
    return this.workspaceFiles.previewResource(handleId, path, range);
  }

  reset() {
    this.selectedRuntime = undefined; this.directoryTask = undefined; this.selectionQueue = Promise.resolve();
    // SDK owns cancellation and subscriptions through its lease signal. Retire local consumers.
    this.streams.clear(); this.submissions.clear(); this.operationNotes.clear();
    for (const entry of this.catalogSubscriptions.values()) { entry.stopped = true; entry.subscription?.unsubscribe(); }
    this.catalogSubscriptions.clear();
    this.attachments.reset(); this.interactions.reset(); this.workspaceFiles.reset();
    this.recovery.reset();
    this.recoverySignals.reset();
    this.process.reset();
  }
  private envelope(lease: Lease) { return { runtimeId: this.hostId, runtimeGeneration: lease.authEpoch }; }
  inspectOperations() {
    const lease = this.deps.lease(), now = Date.now();
    for (const [key, note] of this.operationNotes) if (now - note.observedAt > 300000 || note.epoch !== lease.authEpoch) this.operationNotes.delete(key);
    return [...this.operationNotes.values()].map(({ epoch: _epoch, observedAt, ...note }) => ({ ...note, ageMs: Math.max(0, now - observedAt) }));
  }
  inspectRecovery() { return this.recoverySignals.inspect(this.deps.lease().authEpoch); }
  private beginOperation(lease: Lease, command: OperationCommand, conversationId: string, turnId?: string) {
    this.inspectOperations();
    while (this.operationNotes.size >= 32) this.operationNotes.delete(this.operationNotes.keys().next().value!);
    const key = Symbol('adapter operation');
    this.operationNotes.set(key, { epoch: lease.authEpoch, command, conversationId: conversationId.slice(0, 256), ...(turnId ? { turnId: turnId.slice(0, 256) } : {}), stage: 'begin', observedAt: Date.now() });
    return key;
  }
  private operationStage(key: symbol, stage: OperationStage, details: { optionId?: string; errorCode?: string } = {}) {
    const note = this.operationNotes.get(key); if (!note) return;
    this.deps.assertEpoch(note.epoch);
    this.operationNotes.set(key, { epoch: note.epoch, command: note.command, conversationId: note.conversationId, ...(note.turnId ? { turnId: note.turnId } : {}), stage, observedAt: Date.now(),
      ...(stage === 'error' ? { failedStage: note.stage === 'error' ? note.failedStage : note.stage } : {}),
      ...((details.optionId ?? note.optionId) && ['model', 'runtime.permissionPreset', 'runtime.thinkingLevel'].includes((details.optionId ?? note.optionId)!) ? { optionId: details.optionId ?? note.optionId } : {}),
      ...(details.errorCode ? { errorCode: diagnosticCodes.has(details.errorCode) ? details.errorCode : 'UNKNOWN' } : {}) });
  }
  private async checked<T>(lease: Lease, value: Promise<T>): Promise<T> {
    let result: T;
    try { result = await value; }
    catch (error) {
      const code = String(record(error).code ?? '');
      if (['UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED'].includes(code)) no(code, 'SDK authorization changed while an operation was in flight', 'unknown');
      throw error;
    }
    try { this.deps.assertEpoch(lease.authEpoch); }
    catch (error) {
      const code = String(record(error).code ?? '');
      no(['UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED'].includes(code) ? code : 'UNAUTHENTICATED', 'SDK authorization changed after an operation completed', 'unknown');
    }
    return result;
  }
  private indexChanged(lease: Lease, conversationId: string, change: 'created' | 'updated') {
    this.deps.assertEpoch(lease.authEpoch);
    this.deps.emit('shell:conversation-index-changed', { conversationId, runtimeGeneration: lease.authEpoch, change });
  }
  private retireCatalog(runtimeId: string) {
    const entry = this.catalogSubscriptions.get(runtimeId); if (!entry) return;
    entry.stopped = true; entry.subscription?.unsubscribe(); this.catalogSubscriptions.delete(runtimeId);
  }
  private selectEnvironment(lease: Lease, environment: RecordValue) {
    // Match the original transport controller's serialized selection contract.
    // A selection retires directory observers, never an already running Turn.
    const task = this.selectionQueue.catch(() => {}).then(async () => {
      this.deps.assertEpoch(lease.authEpoch);
      const directory = await this.directory(lease, true);
      const matches = directory.desktops.filter(row => environment.kind === 'desktop' && row.desktopId === environment.desktop_id && row.regionId === environment.region_id);
      if (matches.length !== 1) no('FORBIDDEN', 'Environment is outside the SDK authorized directory');
      if (this.selectedRuntime && this.selectedRuntime !== matches[0].runtimeId) this.retireCatalog(this.selectedRuntime);
      this.selectedRuntime = matches[0].runtimeId;
      const state = this.transport(matches[0]); this.deps.emit('agent-gateway-transport-changed', state);
      const { rows, desktop } = await this.agents(lease);
      this.deps.emit('shell:agent-catalog-changed', { revision: ++this.catalogRevision, runtimeGeneration: lease.authEpoch,
        scopeGeneration: this.catalogRevision, authEpoch: lease.authEpoch, agents: rows.map(row => this.descriptor(row, desktop)) });
      return state;
    });
    this.selectionQueue = task;
    return task;
  }
  private async directory(lease: Lease, refresh = false): Promise<Directory> {
    const current = this.directoryTask;
    if (!refresh && current?.epoch === lease.authEpoch && Date.now() - current.at < 5000) return this.checked(lease, current.task);
    const task = (async () => {
      const result = await this.checked(lease, lease.agents.listRuntimes(lease.context));
      if (result.projection.coverage !== 'complete') no('SYNC_NOT_READY', 'Runtime authorization directory is incomplete');
      const runtimes = result.data;
      if (runtimes.length > 32) no('UNSUPPORTED', 'Browser Runtime directory budget exceeded');
      const desktops: Desktop[] = [];
      if (runtimes.length && lease.cloudAgents) {
        const cloud = await this.checked(lease, lease.cloudAgents.listAgentInstances(lease.context, { agentPlatform: 'ENTERPRISE_AGENTIC_COMPUTER', queryFotaUpdate: false }));
        for (const runtime of runtimes) {
          const candidates = (cloud?.agents ?? []).filter(agent => agent.runtimeId === runtime.runtimeId && agent.regionId && agent.runtimeResourceInfo?.resourceId);
          const identities = new Set(candidates.map(agent => `${agent.regionId}\0${agent.runtimeResourceInfo!.resourceId}`));
          if (identities.size !== 1) continue;
          const agent = candidates[0], resource = agent.runtimeResourceInfo!;
          desktops.push({ runtimeId: runtime.runtimeId, desktopId: resource.resourceId, regionId: agent.regionId,
            desktopName: resource.resourceName || runtime.name,
            ...(resource.resourceStatus ? { resourceStatus: resource.resourceStatus } : {}) });
        }
      }
      this.deps.assertEpoch(lease.authEpoch);
      if (this.selectedRuntime && !runtimes.some(runtime => runtime.runtimeId === this.selectedRuntime)) this.selectedRuntime = undefined;
      // A single authorized desktop needs no additional choice. Never select another type as Local.
      if (!this.selectedRuntime && desktops.length === 1) this.selectedRuntime = desktops[0].runtimeId;
      return { epoch: lease.authEpoch, runtimes, desktops };
    })();
    this.directoryTask = { epoch: lease.authEpoch, at: Date.now(), task };
    try { return await task; } catch (error) { if (this.directoryTask?.task === task) this.directoryTask = undefined; throw error; }
  }
  private async selected(lease: Lease): Promise<{ runtime: RuntimeSummary; desktop: Desktop }> {
    const directory = await this.directory(lease);
    const runtime = directory.runtimes.find(row => row.runtimeId === this.selectedRuntime);
    const desktop = directory.desktops.find(row => row.runtimeId === this.selectedRuntime);
    if (!runtime || !desktop) return no(directory.runtimes.length ? 'UNSUPPORTED' : 'NOT_FOUND', 'Select an authorized desktop with real resource and region metadata');
    return { runtime, desktop };
  }
  private async agents(lease: Lease): Promise<{ rows: AgentSummary[]; desktop?: Desktop }> {
    const directory = await this.directory(lease);
    if (!directory.runtimes.length) return { rows: [] };
    const { runtime, desktop } = await this.selected(lease);
    this.watchCatalog(lease, runtime.runtimeId, desktop);
    const result = await this.checked(lease, lease.agents.listAgents(lease.context, { runtimeId: runtime.runtimeId }));
    if (result.projection.phase !== 'ready') no('SYNC_NOT_READY', 'Agent catalog is not ready');
    return { rows: result.data, desktop };
  }
  private descriptor(agent: AgentSummary, desktop?: Desktop) {
    const route = (agent as AgentSummary & AgentRoutingMetadata).routing;
    const productId = agent.presentation?.productId ?? agent.agentId;
    return { id: agent.agentId, productId, displayName: agent.name, catalogOrigin: 'custom',
      ...(agent.adapterType ? { agentType: agent.adapterType } : {}),
      ...(agent.presentation?.description ? { description: agent.presentation.description } : {}),
      ...(agent.presentation?.iconUrl ? { icon: agent.presentation.iconUrl } : {}),
      ...(agent.probeStatus ? { probeStatus: agent.probeStatus } : agent.availability === 'unknown' ? { probeStatus: 'unknown' } : {}),
      ...(agent.availability === 'unknown' ? { availabilityReason: 'SDK_AVAILABILITY_UNKNOWN' } : {}),
      availability: !agent.enabled ? 'disabled' : agent.availability === 'available' ? 'available' : 'unavailable',
      capabilities: { promptCapabilitiesKnown: false, promptImage: false, promptAudio: false, promptEmbeddedContext: false,
        // Real fork receipts commit, but the current owner export can block
        // the SDK's history apply on an invalid intermediate sequence value.
        // Keep the original fork action closed until that path is verified.
        sessionResume: true, sessionFork: false, sessionList: true, sessionClose: false,
        team: agent.capabilities.group.supported, thinking: agent.features?.thinking === true,
        approval: agent.features?.approval === true,
        // The pinned renderer restores unknown steer outcomes to its ordinary
        // auto-send queue. Keep admission disabled until that queue contract
        // is corrected with the user's explicit frontend-scope approval.
        steer: false },
      ...(route ? { routing: { ...route } } : {}),
      ...(desktop ? { envType: 'cloud_desktop', envId: desktop.desktopId } : {}) };
  }
  private async routing(lease: Lease): Promise<RoutingConfig> {
    const { runtime } = await this.selected(lease);
    const agents = lease.agents as Lease['agents'] & { getAgentRoutingConfig?: (context: Lease['context'], request: { runtimeId: string }) => Promise<Snapshot<RoutingConfig>> };
    if (typeof agents.getAgentRoutingConfig !== 'function') return no('UNSUPPORTED', 'SDK does not expose authoritative Agent routing configuration');
    const value = await this.checked(lease, agents.getAgentRoutingConfig(lease.context, { runtimeId: runtime.runtimeId }));
    const primary = value.data.primaryAgent;
    if (!primary || !primary.instanceId || !primary.catalogId || !primary.slug) return no('PROTOCOL_ERROR', 'Gateway primary Agent configuration is incomplete');
    return value.data;
  }
  private watchCatalog(lease: Lease, runtimeId: string, desktop: Desktop) {
    if (this.catalogSubscriptions.has(runtimeId) || typeof lease.agents.observeAgents !== 'function') return;
    const entry: { epoch: number; subscription?: Subscription; stopped: boolean } = { epoch: lease.authEpoch, stopped: false };
    this.catalogSubscriptions.set(runtimeId, entry);
    let signature = '';
    void lease.agents.observeAgents(lease.context, { runtimeId }, {
      onSnapshot: value => {
        try {
          this.deps.assertEpoch(lease.authEpoch);
          if (entry.stopped || this.selectedRuntime !== runtimeId || value.projection.phase !== 'ready') return;
          const next = JSON.stringify(value.data);
          if (signature === next) return; signature = next;
          const agents = value.data.map(row => this.descriptor(row, desktop));
          this.deps.emit('shell:agent-catalog-changed', { revision: ++this.catalogRevision, runtimeGeneration: lease.authEpoch,
            scopeGeneration: this.catalogRevision, authEpoch: lease.authEpoch, agents });
          if (typeof window !== 'undefined') void this.routing(lease).then(config => {
            this.deps.assertEpoch(lease.authEpoch);
            if (!entry.stopped && this.selectedRuntime === runtimeId) window.dispatchEvent(new CustomEvent('agent-shell:runtime-primary-agent-changed', { detail: config.primaryAgent }));
          }).catch(() => {});
        } catch { /* An old account or incomplete primary metadata cannot publish authority. */ }
      },
      onError: () => { /* Explicit reads retain the public SDK error contract. */ },
    }).then(subscription => {
      if (entry.stopped) subscription.unsubscribe(); else entry.subscription = subscription;
    }).catch(() => { if (this.catalogSubscriptions.get(runtimeId) === entry) this.catalogSubscriptions.delete(runtimeId); });
  }
  private async agent(lease: Lease, requested?: unknown) {
    const { rows, desktop } = await this.agents(lease);
    const targetId = requested === 'auto' || !requested ? (await this.routing(lease)).primaryAgent.instanceId : requested;
    const matches = rows.filter(agent => agent.agentId === targetId);
    if (matches.length !== 1) no('NOT_FOUND', 'Agent is missing or ambiguous in the selected Runtime');
    return { value: matches[0], desktop };
  }
  private async profile(lease: Lease, agentId: unknown) {
    const { value: agent, desktop } = await this.agent(lease, agentId);
    const result = await this.checked(lease, lease.agents.getAgentModelCatalog(lease.context, { runtimeId: agent.runtimeId, agentId: agent.agentId, consistency: 'refresh' }));
    return { ...this.envelope(lease), agent: this.descriptor(agent, desktop), profile: this.modelProfile(result.data) };
  }
  private modelProfile(catalog: AgentModelCatalog, selectedModelId?: string) {
    const models = catalog.models.filter(model => model.available), currentModelId = selectedModelId ?? catalog.defaultModelId;
    const options = models.map(model => ({ value: model.modelId, label: model.name }));
    const nativeModels = models.map(model => ({ id: model.modelId, label: model.name,
      ...(model.description ? { description: model.description } : {}), ...(model.providerName ? { provider: model.providerName } : {}),
      ...(model.groupName ? { groupName: model.groupName } : {}), ...(model.sortOrder !== undefined ? { sortOrder: model.sortOrder } : {}),
      ...(model.inputModalities ? { config: { input: [...model.inputModalities] } } : {}),
      ...(model.features ? { features: model.features } : {}), ...(model.thinking ? { thinkingConfig: { schemaVersion: 1, ...model.thinking } } : {}) }));
    return {
      configOptions: [{ id: 'model', label: 'Model', type: 'select', category: 'model',
        ...(currentModelId ? { currentValue: currentModelId } : {}), options }],
      models: { ...(currentModelId ? { currentModelId } : {}), availableModels: nativeModels },
    };
  }
  private transport(desktop: Desktop) {
    // v1's legacy tag represents remote-selection support. The original native
    // GatewayCascade branch also uses it without a Shell-owned WSS connection
    // (agent_gateway_transport.rs:100,129-140,364-386). Physical transport stays SDK-owned.
    return { mode: 'stdio_wss', environment: { kind: 'desktop', desktop_id: desktop.desktopId, desktop_name: desktop.desktopName, region_id: desktop.regionId },
      wssSupported: true, cloudOnly: true };
  }
  private async workspaceTarget(lease: Lease, id: unknown) {
    const selected = await this.selected(lease);
    if (id !== environmentId(selected.desktop)) no('FORBIDDEN', 'Workspace environment is not the selected authorized desktop');
    return selected;
  }
  private workspace(value: Workspace) { return { workspaceRef: value.workspaceId, name: value.name, displayPath: value.displayPath }; }
  private group(params: RecordValue, coordinatorAgentId: string): Extract<CreateRequest, { mode: 'group' }>['members'] {
    const group = record(params.group);
    if (group.coordinatorAgentId !== undefined && group.coordinatorAgentId !== coordinatorAgentId) no('INVALID_ARGUMENT', 'Coordinator does not match the selected Agent');
    if (Object.keys(group).some(key => !['coordinatorAgentId', 'members', 'title'].includes(key))) no('UNSUPPORTED', 'Group field has no SDK contract');
    if (group.title !== undefined && typeof group.title !== 'string') no('INVALID_ARGUMENT', 'Invalid group title');
    if (!Array.isArray(group.members) || group.members.length > 128) no('INVALID_ARGUMENT', 'Invalid group members');
    let primary = 0, coordinators = 0;
    const members = (group.members as unknown[]).map(raw => {
      const member = record(raw), agentId = string(member.agentId, 'member.agentId'), card = record(member.agentCard);
      if (Object.keys(member).some(key => !['agentId', 'identityName', 'memberRole', 'model', 'agentCard'].includes(key))
        || Object.keys(card).some(key => key !== 'description')) no('UNSUPPORTED', 'Group member field has no SDK contract');
      if (agentId === coordinatorAgentId) coordinators++;
      if (member.memberRole === 'primary_receiver') {
        if (agentId !== coordinatorAgentId || ++primary > 1) no('INVALID_ARGUMENT', 'Group must have one matching coordinator');
      } else if (member.memberRole !== undefined && member.memberRole !== 'participant') no('INVALID_ARGUMENT', 'Invalid group member role');
      if (member.identityName !== undefined && typeof member.identityName !== 'string' || member.model !== undefined && typeof member.model !== 'string'
        || card.description !== undefined && typeof card.description !== 'string') no('INVALID_ARGUMENT', 'Invalid group member configuration');
      return { agentId, ...(typeof member.identityName === 'string' ? { displayName: member.identityName } : {}),
        ...(typeof member.model === 'string' && member.model ? { modelId: member.model } : {}),
        ...(typeof card.description === 'string' ? { responsibility: card.description ? { mode: 'override' as const, text: card.description } : { mode: 'inherit' as const } } : {}) };
    });
    // SDK's public coordinator identity preserves the default role assignment.
    // Repeated coordinator instances require a public per-member role contract.
    if (coordinators > 1) no('UNSUPPORTED', 'Repeated coordinator Agent identities need an explicit SDK member-role contract');
    return members;
  }
  private assertIdentity(lease: Lease, args: RecordValue) {
    if (args.expectedAuthEpoch !== undefined && args.expectedAuthEpoch !== lease.authEpoch) no('UNAUTHENTICATED', 'Authentication epoch changed');
    if (args.expectedPrincipalKey !== undefined) {
      const principal = this.deps.principal();
      if (principal.authEpoch !== lease.authEpoch || !principal.accountId || args.expectedPrincipalKey !== principal.accountId) no('UNAUTHENTICATED', 'Authentication principal changed');
    }
  }
  private config(value: unknown): Config | undefined {
    if (value == null) return undefined;
    if (!Array.isArray(value)) return no('INVALID_ARGUMENT', 'Configuration must be an option list');
    const config: Config = {};
    for (const raw of value) {
      const option = record(raw), selected = option.currentValue;
      if (selected === undefined) continue;
      if (option.id === 'model' && typeof selected === 'string') config.modelId = selected;
      else if (option.id === 'runtime.permissionPreset' && ['ask', 'approve-for-me', 'full-access'].includes(String(selected))) config.permissionPreset = selected as Config['permissionPreset'];
      else if (option.id === 'runtime.thinkingLevel' && typeof selected === 'string') config.thinkingLevel = selected;
      else return no('UNSUPPORTED', 'Configuration option has no SDK contract');
    }
    return Object.keys(config).length ? config : undefined;
  }
  private async reference(lease: Lease, conversationId: string): Promise<ConversationRef> {
    // SDK is the binding owner. Do not maintain a second conversation/runtime map.
    try {
      const binding = await this.checked(lease, lease.conversations.resolveConversationRead(lease.context, { conversationId }));
      if (binding.runtimeId) return { runtimeId: binding.runtimeId, conversationId };
    } catch (error) {
      if (!['NOT_FOUND', 'SYNC_NOT_READY', 'UNSUPPORTED'].includes(String((error as { code?: string })?.code))) throw error;
    }
    const { runtime } = await this.selected(lease);
    // The selected environment is only a lookup hint. Gateway must verify the
    // existing conversation there before it can become an execution reference.
    const value = await this.checked(lease, lease.conversations.getConversationSummary(lease.context, { runtimeId: runtime.runtimeId, conversationId }));
    if (value.data.conversationId !== conversationId || value.data.runtimeId !== runtime.runtimeId) no('PROTOCOL_ERROR', 'Conversation reference does not match Gateway receipt');
    return { runtimeId: value.data.runtimeId, conversationId };
  }
  private async activate(lease: Lease, ref: ConversationRef) {
    const state = await this.checked(lease, lease.conversations.syncConversation(lease.context, ref));
    if (state.state !== 'ready') no('SYNC_NOT_READY', 'Conversation synchronization is incomplete');
  }
  private summary(conversation: Conversation, directory: Directory) {
    const declaredEnvironment = conversation.presentation?.environmentId;
    // A cold index can be served by a different Runtime from the conversation's
    // persisted computer. The index owner is not evidence of that computer.
    const matches = declaredEnvironment ? directory.desktops.filter(row =>
      declaredEnvironment === environmentId(row) || declaredEnvironment === row.desktopId || declaredEnvironment === row.runtimeId) : [];
    const desktop = matches.length === 1 ? matches[0] : undefined;
    // Match convert_gateway_session: a group root has no execution Agent and
    // uses the original generic `auto` sentinel solely in Shell's projection.
    return { id: conversation.conversationId, ...(conversation.agentId ? { agentId: conversation.agentId } : conversation.mode === 'group' ? { agentId: 'auto' } : {}),
      ...(conversation.agentName ? { agentName: conversation.agentName } : {}),
      ...(conversation.runtimeAgentId ? { runtimeAgentId: conversation.runtimeAgentId } : {}), title: conversation.name,
      ...(conversation.presentation?.productId ? { agentProductId: conversation.presentation.productId } : {}),
      ...(declaredEnvironment ? { environmentId: declaredEnvironment,
        ...(conversation.presentation?.environmentName ? { environmentName: conversation.presentation.environmentName } : {}) } : {}),
      ...(desktop ? { environmentType: 'cloud_desktop', environmentId: declaredEnvironment ?? environmentId(desktop), environmentName: conversation.presentation?.environmentName ?? desktop.desktopName } : {}),
      ...(conversation.conversationRole ? { conversationRole: conversation.conversationRole } : conversation.mode === 'group' ? { conversationRole: 'group' } : {}),
      ...(conversation.parentConversationId !== undefined ? { parentConversationId: conversation.parentConversationId } : {}),
      ...(conversation.presentation?.kind !== 'unknown' && conversation.presentation?.kind ? { conversationKind: conversation.presentation.kind } : {}),
      status: conversation.executionState === 'running' ? 'running' : conversation.executionState === 'unknown' ? 'pending' : 'finished',
      dataScope: 'remote_account', pinned: conversation.pinned, archived: conversation.archived,
      ...(conversation.presentation?.pinnedAt ? { pinnedAt: milliseconds(conversation.presentation.pinnedAt) } : {}),
      ...(conversation.presentation?.pinOrder ? { sortOrder: milliseconds(conversation.presentation.pinOrder) } : {}),
      ...(conversation.createdAt !== undefined ? { createdAt: milliseconds(conversation.createdAt) } : {}),
      ...(conversation.updatedAt !== undefined ? { updatedAt: milliseconds(conversation.updatedAt) } : {}),
      lastActivityAt: milliseconds(conversation.lastActivityAt) };
  }
  private async page(lease: Lease, args: RecordValue) {
    const startedAt = Date.now();
    const params = record(args.params), directory = await this.directory(lease);
    const requestId = string(params.requestId, 'requestId');
    if (params.origin || params.environmentType || params.environmentId || params.parentConversationId || params.dataScope) no('UNSUPPORTED', 'Conversation filter has no SDK query contract');
    const requestedKind = params.conversationKind;
    const cursor = record(params.cursor), at = milliseconds(cursor.lastActivityAt), id = typeof cursor.conversationId === 'string' ? cursor.conversationId : '';
    if (params.cursor != null && (!id || typeof cursor.lastActivityAt !== 'number' || !Number.isSafeInteger(cursor.lastActivityAt) || cursor.lastActivityAt < 0)) no('CURSOR_EXPIRED', 'Native list cursor is malformed');
    const limit = typeof params.limit === 'number' && Number.isSafeInteger(params.limit) && params.limit > 0 ? Math.min(params.limit, 100) : 50;
    const rows: Conversation[] = []; let next: string | undefined, projection: Snapshot<unknown>['projection'] | undefined;
    if ((params.pinned === true || params.archived === true) && directory.runtimes.length && typeof params.agentId !== 'string'
      && (requestedKind === undefined || requestedKind === 'standard')) {
      // Pinned/archived roots are outside the recent/unpinned sidebar query.
      // Read every authorized owner index, including cold conversations, without
      // activating a group or downloading its transcript. Keep activity order:
      // a pinned owner record need not have a persisted pinOrder value. All
      // bounded source pages are merged before applying the native keyset.
      const unique = new Map<string, { row: Conversation; signature: string }>();
      const sources: { runtimeId: string; projection: Snapshot<unknown>['projection'] }[] = [];
      const authorizedOwners = new Set(directory.runtimes.map(runtime => runtime.runtimeId));
      const deadline = startedAt + Math.min(lease.context.timeout ?? 60000, 60000);
      const remaining = () => {
        this.deps.assertEpoch(lease.authEpoch);
        if (lease.context.signal?.aborted) no('CANCELLED', 'Cold owner query was cancelled');
        const timeout = deadline - Date.now();
        if (timeout <= 0) no('TIMEOUT', 'Cold owner query exceeded its shared read deadline');
        return timeout;
      };
      let pages = 0, count = 0;
      for (const runtime of directory.runtimes) {
        const cursors = new Set<string>(); let sourceCursor: string | undefined, generation: string | undefined;
        for (let page = 0; page < 20; page++) {
          if (++pages > 128) no('SYNC_NOT_READY', 'Cold owner queries exceed the total page budget');
          const context = { ...lease.context, timeout: remaining() };
          const result: Snapshot<Page<Conversation>> = await this.checked(lease, lease.conversations.listSidebarConversations(context, {
            runtimeId: runtime.runtimeId, archive: params.archived === true ? 'archived' : 'active',
            pin: params.pinned === true ? 'pinned' : params.pinned === false ? 'unpinned' : 'all', order: 'activity', limit: 100,
            ...(requestedKind === 'standard' ? { category: 'standard' as const } : {}), ...(sourceCursor ? { cursor: sourceCursor } : {}) }));
          remaining();
          if (result.projection.phase !== 'ready' || result.projection.coverage !== 'complete') no('SYNC_NOT_READY', 'Cold owner index is not synchronized');
          if (generation !== undefined && generation !== result.projection.generation) no('CURSOR_EXPIRED', 'Cold owner index generation changed');
          generation = result.projection.generation; projection = result.projection;
          count += result.data.items.length;
          if (result.data.items.length > 100 || count > 10000) no('SYNC_NOT_READY', 'Cold owner index exceeds its row budget');
          for (const row of result.data.items) {
            if (!authorizedOwners.has(row.runtimeId) || !row.conversationId || row.archived !== (params.archived === true) ||
              typeof params.pinned === 'boolean' && row.pinned !== params.pinned) no('PROTOCOL_ERROR', 'Cold owner index returned a mismatched row');
            if (!/^\d{1,20}$/.test(row.lastActivityAt) || !Number.isSafeInteger(Number(row.lastActivityAt))) no('PROTOCOL_ERROR', 'Cold activity time cannot be represented by the native cursor');
            if (row.presentation?.visibleInSidebar === false || requestedKind && row.presentation?.kind !== requestedKind) continue;
            if (params.conversationRole === 'primary' && row.mode !== 'single' || params.conversationRole === 'group' && row.mode !== 'group') continue;
            // The SDK row owner may differ from the index-serving source. Even
            // visually identical native DTOs cannot merge two different owners.
            const signature = JSON.stringify([row.runtimeId, this.summary(row, directory)]), existing = unique.get(row.conversationId);
            if (existing && existing.signature !== signature) no('CONFLICT', 'Cold owner indexes disagree on a conversation');
            if (!existing) unique.set(row.conversationId, { row, signature });
          }
          sourceCursor = result.data.nextCursor ?? undefined;
          if (!sourceCursor) break;
          if (cursors.has(sourceCursor)) no('CURSOR_EXPIRED', 'Cold owner continuation repeated');
          cursors.add(sourceCursor);
          if (page === 19) no('SYNC_NOT_READY', 'Cold owner query exceeds its page budget');
        }
        if (projection) sources.push({ runtimeId: runtime.runtimeId, projection });
      }
      rows.push(...[...unique.values()].map(value => value.row).filter(row => !id || milliseconds(row.lastActivityAt) < at || milliseconds(row.lastActivityAt) === at && row.conversationId > id));
      rows.sort((a, b) => milliseconds(b.lastActivityAt) - milliseconds(a.lastActivityAt) || (a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0));
      const selected = rows.slice(0, limit), last = selected.at(-1);
      const data = selected.map(row => this.summary(row, directory)); remaining();
      return { ...this.envelope(lease), requestId, data,
        ...(last && rows.length > limit ? { nextCursor: { lastActivityAt: milliseconds(last.lastActivityAt), conversationId: last.conversationId } } : {}),
        projection, sdkSourceProjections: sources };
    }
    for (let page = 0; page < 20; page++) {
      const result = await this.checked(lease, lease.conversations.listConversations(lease.context, {
        archive: params.archived === true ? 'archived' : 'active', pin: params.pinned === true ? 'pinned' : params.pinned === false ? 'unpinned' : 'all', order: 'activity', limit: 100,
        ...(typeof params.agentId === 'string' ? { agentId: params.agentId } : {}), ...(next ? { cursor: next } : {}) }));
      projection = result.projection;
      for (const row of result.data.items) {
        if (row.presentation?.visibleInSidebar === false || requestedKind && row.presentation?.kind !== requestedKind) continue;
        if (params.conversationRole === 'primary' && row.mode !== 'single' || params.conversationRole === 'group' && row.mode !== 'group') continue;
        if (id && !(milliseconds(row.lastActivityAt) < at || milliseconds(row.lastActivityAt) === at && row.conversationId > id)) continue;
        rows.push(row);
      }
      next = result.data.nextCursor ?? undefined;
      if (rows.length > limit || !next) break;
      if (page === 19) no('SYNC_NOT_READY', 'Conversation query exceeds the bounded page budget');
    }
    rows.sort((a, b) => milliseconds(b.lastActivityAt) - milliseconds(a.lastActivityAt) || (a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0));
    const selected = rows.slice(0, limit), last = selected.at(-1);
    return { ...this.envelope(lease), requestId, data: selected.map(row => this.summary(row, directory)),
      ...(last && (rows.length > limit || next) ? { nextCursor: { lastActivityAt: milliseconds(last.lastActivityAt), conversationId: last.conversationId } } : {}),
      projection };
  }
  private sidebarFilter(params: RecordValue, directory: Directory): SidebarFilter & { appConversationOnlyAgentIds?: string[] } {
    if (params.environmentType || params.environmentId || params.dataScope) no('UNSUPPORTED', 'This sidebar display filter has no SDK contract');
    if (params.titleQuery !== undefined && typeof params.titleQuery !== 'string') no('INVALID_ARGUMENT', 'titleQuery must be a string');
    const appIds = params.appConversationOnlyAgentIds;
    if (appIds !== undefined && (!Array.isArray(appIds) || appIds.length > 64 || appIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 256))) no('INVALID_ARGUMENT', 'Invalid sidebar Agent visibility filter');
    // This chooses an index source, not an execution target. A single authorized
    // source may serve cold history even when desktop execution metadata is absent.
    const source = this.selectedRuntime ?? (directory.runtimes.length === 1 ? directory.runtimes[0].runtimeId : undefined);
    return { ...(source ? { runtimeId: source } : {}), archive: 'active', pin: 'unpinned', category: 'standard',
      ...(typeof params.titleQuery === 'string' ? { titleQuery: params.titleQuery } : {}),
      ...(appIds !== undefined ? { appConversationOnlyAgentIds: appIds as string[] } : {}) };
  }
  private sidebarPageArgs(params: RecordValue, max: number) {
    if (params.cursor !== undefined && (typeof params.cursor !== 'string' || !params.cursor || params.cursor.length > 150000)) no('CURSOR_EXPIRED', 'Invalid SDK sidebar continuation');
    if (params.limit !== undefined && (typeof params.limit !== 'number' || !Number.isSafeInteger(params.limit) || params.limit < 1 || params.limit > max)) no('INVALID_ARGUMENT', 'Invalid sidebar page size');
    return { ...(typeof params.cursor === 'string' ? { cursor: params.cursor } : {}), ...(typeof params.limit === 'number' ? { limit: params.limit } : {}) };
  }
  private async sidebarGroups(lease: Lease, args: RecordValue) {
    const params = record(args.params), directory = await this.directory(lease);
    if (params.dimension !== 'computer' && params.dimension !== 'agent') no('UNSUPPORTED', 'This sidebar grouping dimension has no SDK contract');
    if (params.search !== undefined && typeof params.search !== 'string') no('INVALID_ARGUMENT', 'Invalid sidebar group search');
    if (params.labelMatches !== undefined && (!Array.isArray(params.labelMatches) || params.labelMatches.some(label => label !== 'group' && label !== 'unknown'))) no('UNSUPPORTED', 'This sidebar label search has no SDK contract');
    const request: ConversationGroupQuery = { ...this.sidebarFilter(params, directory), dimension: params.dimension as 'computer' | 'agent',
      ...this.sidebarPageArgs(params, 50), ...(typeof params.search === 'string' ? { groupSearch: params.search } : {}),
      ...(Array.isArray(params.labelMatches) ? { specialLabelMatches: params.labelMatches as ('group' | 'unknown')[] } : {}) };
    const result = await this.checked(lease, lease.conversations.listConversationGroups(lease.context, request));
    // Native v1 has no partial-count marker. Do not show cache counts as complete
    // aggregation or turn an empty partial cache into "no history".
    if (result.projection.phase !== 'ready' || result.projection.coverage !== 'complete'
      || result.data.items.some(group => group.countAccuracy !== 'exact' || group.count === null)) no('SYNC_NOT_READY', 'The authoritative sidebar index is not synchronized');
    const groups = result.data.items.map(group => {
      // The Gateway deliberately collapses its *own* local computer category
      // to ['computer','local','local'] before COUNT/LIMIT (sidebar_groups.go).
      // This label is relative to that authenticated remote Gateway, rather
      // than to the browser. Keep its opaque key/cursor/count untouched; only
      // project this explicit category through the unique authorized resource.
      // Foreign/unknown computers never inherit the directory-serving machine.
      const matches = request.runtimeId && group.runtimeId === request.runtimeId && group.kind === 'computer'
        && group.environmentType === 'local' && group.environmentId === 'local'
        ? directory.desktops.filter(desktop => desktop.runtimeId === request.runtimeId) : [];
      const ownerDesktop = matches.length === 1 ? matches[0] : undefined;
      return { key: group.groupKey, kind: group.kind, name: ownerDesktop?.desktopName ?? group.displayName ?? '', count: group.count,
      lastActivityAt: milliseconds(group.lastActivityAt), ...(group.productId ? { agentProductId: group.productId } : {}),
      ...(ownerDesktop ? { environmentId: ownerDesktop.desktopId, environmentType: 'cloud_desktop', environmentName: ownerDesktop.desktopName }
        : { ...(group.environmentId ? { environmentId: group.environmentId } : {}), ...(group.environmentType ? { environmentType: group.environmentType } : {}),
          ...(group.kind === 'computer' && group.displayName ? { environmentName: group.displayName } : {}) }) };
    });
    return { ...this.envelope(lease), groups, ...(result.data.nextCursor ? { nextCursor: result.data.nextCursor } : {}),
      sdkProjection: result.projection, ...(request.runtimeId ? { sourceRuntimeId: request.runtimeId } : {}) };
  }
  private async sidebarRows(lease: Lease, args: RecordValue) {
    const params = record(args.params), directory = await this.directory(lease);
    if (params.conversationKind && params.conversationKind !== 'standard') no('UNSUPPORTED', 'This sidebar conversation category has no SDK contract');
    if (params.dimension !== undefined && params.dimension !== 'computer' && params.dimension !== 'agent') no('UNSUPPORTED', 'This sidebar grouping dimension has no SDK contract');
    if ((params.dimension === undefined) !== (params.groupKey === undefined)) no('INVALID_ARGUMENT', 'Sidebar dimension and group key must be supplied together');
    const request: SidebarRowsQuery = { ...this.sidebarFilter(params, directory), ...this.sidebarPageArgs(params, 100),
      ...(params.dimension ? { group: { dimension: params.dimension as 'computer' | 'agent', groupKey: string(params.groupKey, 'groupKey') } } : {}) };
    const result = await this.checked(lease, lease.conversations.listSidebarConversations(lease.context, request));
    if (result.projection.phase !== 'ready' || result.projection.coverage !== 'complete') no('SYNC_NOT_READY', 'The authoritative sidebar index is not synchronized');
    return { ...this.envelope(lease), conversationKind: 'standard', data: result.data.items.map(row => this.summary(row, directory)),
      ...(result.data.nextCursor ? { nextCursor: result.data.nextCursor } : {}), sdkProjection: result.projection,
      ...(request.runtimeId ? { sourceRuntimeId: request.runtimeId } : {}) };
  }
  private item(message: Message) {
    if (!message.turnId) return undefined;
    if (message.committedSummary?.contentRedacted) clearRedactedMessageDetail(message.conversationId, message.messageId);
    const human = message.sender.actor.kind === 'user' || message.sender.actor.kind === 'unresolved' && message.sender.memberId === '__user__';
    const memberId = message.sender.memberId;
    const committedSummary = nativeMessageSummary(message);
    const metadata = { ...(memberId ? { group_member_id: memberId } : {}), group_message_sequence: milliseconds(message.position),
      _conversation_message_id: message.messageId, ...(committedSummary ? { group_message: committedSummary } : {}) };
    if (message.sender.actor.kind === 'system' || memberId === '__system__') return { kind: 'system_event', id: message.messageId,
      turn_id: message.turnId, event_kind: 'sdk.system_message', message: blocks(message).map(block => block.type === 'text' ? block.text : '').join(''),
      timestamp: milliseconds(message.createdAt), ...metadata };
    if (!human && message.sender.actor.kind === 'unresolved' && !memberId) return { kind: 'unknown', id: message.messageId,
      turn_id: message.turnId, raw: { sender: 'unresolved', content: blocks(message) }, ...metadata };
    const input = message.inputBlocks ?? message.blocks;
    return { kind: human ? 'user_message' : 'assistant_message', id: human ? message.controlInputMessageId ?? message.messageId : message.messageId, turn_id: message.turnId,
      content: blocks(message), timestamp: milliseconds(message.createdAt), ...metadata,
      ...(human ? { _inputText: input.filter(block => block.kind === 'text').map(block => block.text).join(''),
        _inputParts: input.flatMap<NativeInputPart>(block => block.kind === 'text' ? [{ type: 'text', text: block.text }] : block.kind === 'attachment'
          ? [{ type: 'attachment', attachmentId: block.attachmentId, name: block.name, kind: block.attachmentKind ?? 'file', mime: block.mime ?? null,
            size: block.size == null ? null : milliseconds(block.size) }] : []) }
        : { _messageId: message.messageId, status: ['completed', 'folded', 'interrupted'].includes(message.state) ? 'complete' : message.state === 'failed' ? 'error' : message.state === 'cancelled' ? 'cancelled' : 'streaming' }) };
  }
  private async conversationConfiguration(lease: Lease, ref: ConversationRef) {
    const [persisted, composer] = await Promise.allSettled([
      this.checked(lease, lease.conversations.getConversationConfig(lease.context, ref)),
      this.checked(lease, lease.conversations.getComposerCapabilities(lease.context, ref)),
    ]);
    this.deps.assertEpoch(lease.authEpoch);
    const ready = (value: Snapshot<unknown>) => value.projection.phase === 'ready' && value.projection.coverage === 'complete';
    let fresh = persisted.status === 'fulfilled' && composer.status === 'fulfilled'
      && ready(persisted.value) && ready(composer.value);
    const options = new Map<string, RecordValue>();
    if (composer.status === 'fulfilled') for (const option of composer.value.data.configOptions) options.set(option.optionId, {
      id: option.optionId, name: option.name, label: option.name, type: option.type,
      ...(option.value !== undefined ? { currentValue: option.value } : {}), ...(option.options ? { options: option.options } : {}) });
    if (persisted.status === 'fulfilled') for (const [field, id] of [['modelId', 'model'], ['permissionPreset', 'runtime.permissionPreset'], ['thinkingLevel', 'runtime.thinkingLevel']] as const) {
      const value = persisted.value.data.desired[field]; if (value === undefined) continue;
      const option = options.get(id);
      if (option?.currentValue !== undefined && option.currentValue !== value) fresh = false;
      else options.set(id, { id, label: id, type: 'string', ...option, currentValue: value });
    }
    const selectedModel = options.get('model')?.currentValue;
    let modelProfile: ReturnType<NativeRuntime['modelProfile']> | undefined;
    if (composer.status === 'fulfilled' && composer.value.data.agentId) {
      try {
        const models = await this.checked(lease, lease.agents.getAgentModelCatalog(lease.context, {
          runtimeId: ref.runtimeId, agentId: composer.value.data.agentId, consistency: 'refresh' }));
        fresh = fresh && ready(models); modelProfile = this.modelProfile(models.data, typeof selectedModel === 'string' ? selectedModel : undefined);
        const existing = options.get('model');
        options.set('model', { ...modelProfile.configOptions[0], ...existing, options: modelProfile.configOptions[0].options });
      } catch { this.deps.assertEpoch(lease.authEpoch); fresh = false; }
    } else if (selectedModel !== undefined) fresh = false;
    return { fresh, sessionConfig: { configOptions: [...options.values()], ...(modelProfile ? { models: modelProfile.models } : {}),
      sdkConfigurationState: fresh ? 'ready' : 'unavailable_or_stale' },
      metadata: { ...(persisted.status === 'fulfilled' ? { persisted: persisted.value } : { persistedUnavailable: true }),
        ...(composer.status === 'fulfilled' ? { composerProjection: composer.value.projection } : { composerUnavailable: true }) } };
  }
  private question(value: unknown, index: number): InteractionQuestion {
    // Same provider-neutral display normalization as the original Runtime's
    // question_normalization.rs; these positional IDs never establish routing.
    const q = record(value), text = (...keys: string[]) => (keys.map(key => q[key]).find(v => typeof v === 'string' && v.trim()) as string | undefined)?.trim();
    const options: InteractionOption[] = [], seenAnswers = new Set<string>(), ids = new Set<string>();
    for (const raw of Array.isArray(q.options) ? q.options : []) {
      const option = record(raw), field = (...keys: string[]) => (keys.map(key => option[key]).find(v => typeof v === 'string' && v.trim()) as string | undefined)?.trim();
      const answer = typeof raw === 'string' ? raw : field('value', 'label', 'text', 'title', 'name', 'id', 'optionId');
      if (!answer || seenAnswers.has(answer)) continue; seenAnswers.add(answer);
      const base = typeof raw === 'string' ? raw : field('id', 'optionId', 'value') ?? answer;
      let id = base, suffix = 2; while (ids.has(id)) id = `${base}-${suffix++}`; ids.add(id);
      options.push({ id, label: typeof raw === 'string' ? raw : field('label', 'text', 'title', 'name', 'value', 'id', 'optionId') ?? answer,
        value: answer, kind: 'choice', description: field('description', 'detail') ?? null, isDestructive: false });
    }
    const multiple = typeof q.multiple === 'boolean' ? q.multiple : false;
    const custom = ([q.allowCustom, q.allow_custom, q.custom].find(v => typeof v === 'boolean') as boolean | undefined) ?? true;
    const isSecret = ([q.isSecret, q.secret].find(v => typeof v === 'boolean') as boolean | undefined) ?? false;
    return { id: text('id', 'questionId', 'questionID') ?? `question-${index + 1}`, text: typeof value === 'string' ? value.trim() : text('question', 'text', 'title', 'label') ?? '',
      options: options.length ? options : null, isSecret, placeholder: text('placeholder') ?? null,
      multiple, custom, allowCustom: custom, style: text('style') ?? (options.length ? multiple ? 'multiple_choice' : 'single_choice' : 'text'),
      control: text('control') ?? (options.length ? multiple ? 'checkbox' : 'radio' : 'text') };
  }
  private async pendingInteractions(lease: Lease, ref: ConversationRef, ownerTurns: readonly {id:string;status:string}[] = []) {
    let snapshot;
    try { snapshot = await this.checked(lease, lease.conversations.getPendingInteractionSnapshot(lease.context, ref)); }
    catch (error) {
      // A failed optional owner query cannot erase complete SDK-owned public
      // interaction details. Never turn an empty/partial replica into evidence
      // that all pending requests have been read, or bypass an auth failure.
      if (!['UNSUPPORTED', 'TIMEOUT', 'SYNC_NOT_READY'].includes(String(record(error).code))) throw error;
      const local = await this.checked(lease, lease.conversations.listInteractions(lease.context, { ...ref, state: 'pending' }));
      if (local.projection.phase !== 'ready' || local.projection.coverage !== 'complete' || local.projection.controlReady !== true || !local.data.length) throw error;
      if (local.data.some(item => item.runtimeId !== ref.runtimeId || item.conversationId !== ref.conversationId || item.ownerConversationId !== ref.conversationId ||
        item.state !== 'pending' || !item.agentId || !item.writeVersion || item.unavailableReason || item.validity === 'unknown' ||
        !ownerTurns.some(turn => turn.id === item.turnId && ['active','interrupted'].includes(turn.status)) ||
        (item.kind === 'permission' ? !item.displayDetails || !item.options.length : !item.questions.length))) throw error;
      return { items: local.data.map(item => ({ kind: 'interaction' as const, id: item.interactionId, turn_id: item.turnId, resolution: null,
        request: nativeInteractionRequest(item) })), projection: local.projection, scope: { ownerConversationId: ref.conversationId, scope: 'conversation' as const } };
    }
    if (snapshot.data.ownerConversationId !== ref.conversationId || snapshot.data.scope !== 'conversation') no('PROTOCOL_ERROR', 'Pending interaction scope does not match its owner');
    const items: ChatItem[] = snapshot.data.items.map(item => {
      if (item.conversationId !== ref.conversationId || !item.turnId) return no('PROTOCOL_ERROR', 'Pending interaction identity does not match its owner');
      const context = record(item.context), metadata = record(item.metadata);
      const questions = item.questions ?? (Array.isArray(metadata.questions) ? metadata.questions : undefined);
      const normalizedQuestions = item.interactionType === 'question' && questions ? questions.map((question, index) => this.question(question, index)) : null;
      const options: InteractionOption[] = item.interactionType === 'question' ? [
        { id: 'submit', label: 'Submit', value: null, kind: 'submit', description: null, isDestructive: false },
        { id: 'skip', label: 'Skip', value: null, kind: 'skip', description: null, isDestructive: false },
      ] : (item.options ?? item.allowedDecisions ?? []).flatMap(raw => {
        const option = record(raw), id = typeof raw === 'string' ? raw : typeof option.id === 'string' ? option.id : typeof option.value === 'string' ? option.value : undefined;
        if (!id) return [];
        return [{ id, label: typeof option.label === 'string' ? option.label : id, value: typeof option.value === 'string' ? option.value : null,
          kind: typeof option.kind === 'string' ? option.kind : null, description: typeof option.description === 'string' ? option.description : null, isDestructive: option.isDestructive === true }];
      });
      const stringOrNull = (value: unknown) => typeof value === 'string' ? value : null;
      const approval = item.interactionType === 'approval' ? permissionPresentation({ title: item.title || item.permission || 'Permission requested',
        options: options.map(option => ({ optionId: option.id, label: option.label, ...(option.kind ? { kind: option.kind } : {}) })) }, item) : undefined;
      return { kind: 'interaction', id: item.id, turn_id: item.turnId, resolution: null, request: {
        id: item.id, turnId: item.turnId, kind: item.interactionType === 'question' ? 'user_question' : 'permission_approval',
        title: approval?.title ?? (item.title || normalizedQuestions?.[0]?.text || item.permission || (item.interactionType === 'question' ? 'Agent question' : 'Permission requested')),
        description: approval?.description ?? item.description ?? stringOrNull(item.pushContent), options: approval?.options ?? options,
        expiresAt: item.interactionType === 'question' ? null : item.expiresAtMs ?? null,
        context: { command: approval?.command ?? stringOrNull(context.command) ?? stringOrNull(item.patterns?.find(value => typeof value === 'string')), cwd: approval?.cwd ?? item.cwd ?? stringOrNull(context.cwd),
          filePath: approval?.filePath ?? item.filePath ?? stringOrNull(context.filePath), permission: approval?.permission ?? item.permission ?? stringOrNull(context.permission), questions: normalizedQuestions,
          extra: { ...(approval?.extra ?? record(context.extra)), rpcRequestId: item.id, runtimeConversationId: item.conversationId,
            ...((approval?.toolCallId ?? item.toolCallId) ? { toolCallId: approval?.toolCallId ?? item.toolCallId } : {}) } as unknown as JsonValue } },
      };
    });
    return { items, projection: snapshot.projection, scope: { ownerConversationId: snapshot.data.ownerConversationId, scope: snapshot.data.scope } };
  }
  private async conversation(lease: Lease, args: RecordValue) {
    const params = record(args.params), conversationId = string(params.conversationId, 'conversationId');
    if (params.itemLimit !== undefined && (typeof params.itemLimit !== 'number' || !Number.isSafeInteger(params.itemLimit) || params.itemLimit < 0)) no('INVALID_ARGUMENT', 'Invalid transcript item limit');
    for (const key of ['includeTurnResults', 'includeArtifacts', 'includeFileSnapshots'] as const) if (params[key] !== undefined && typeof params[key] !== 'boolean') no('INVALID_ARGUMENT', 'Invalid history inclusion flag');
    const itemCursor = record(params.itemCursor);
    const messageDetailId = originalMessageDetailId(params);
    if (messageDetailId !== undefined) {
      const ref = await this.reference(lease, conversationId), directory = await this.directory(lease);
      await this.activate(lease, ref);
      const summary = await this.checked(lease, lease.conversations.getConversationSummary(lease.context, ref));
      const detail = await readNativeMessageDetail({checked: (lease, value) => this.checked(lease, value)}, lease, ref, messageDetailId, params.skipDetailBound === true);
      return {...this.envelope(lease), data: {summary: this.summary(summary.data, directory), sessionConfig: {}, chatItems: detail.chatItems,
        extra: {readProjection: null, groupTurnDetail: {messageId: messageDetailId, itemsTruncated: detail.partial}, sdkMessageDetailProjection: detail.projection,
          sdkMessageDetailCoverage: detail.coverage, sdkMessageDetailRevision: detail.snapshotRevision,
          sdkRequested: {messageDetail: true, transcriptItems: false, configuration: false, turnResults: false, artifacts: false, fileSnapshots: false}},
        hasMoreItems: detail.partial, turns: [], artifacts: [], fileSnapshots: []}};
    }
    if (params.itemCursor && typeof itemCursor.opaqueCursor !== 'string') no('CURSOR_EXPIRED', 'A native transcript cursor must retain its SDK owner continuation');
    const ref = await this.reference(lease, conversationId), directory = await this.directory(lease);
    const summary = await this.checked(lease, lease.conversations.getConversationSummary(lease.context, ref));
    const history = await this.checked(lease, lease.conversations.getConversationHistorySnapshot(lease.context, { ...ref,
      ...(typeof params.includeTurnResults === 'boolean' ? { includeTurnResults: params.includeTurnResults } : {}),
      ...(typeof params.includeArtifacts === 'boolean' ? { includeArtifacts: params.includeArtifacts } : {}),
      ...(typeof params.includeFileSnapshots === 'boolean' ? { includeFileSnapshots: params.includeFileSnapshots } : {}) }));
    const pending = await this.pendingInteractions(lease, ref, history.projection.phase === 'ready' && history.projection.coverage === 'complete' ? history.data.turns : []);
    if (history.data.requested.turnResults !== (params.includeTurnResults !== false)
      || history.data.requested.artifacts !== (params.includeArtifacts !== false) || history.data.requested.fileSnapshots !== (params.includeFileSnapshots !== false)
      || !Array.isArray(history.data.turns) || history.data.requested.artifacts && !Array.isArray(history.data.artifacts)
      || history.data.requested.fileSnapshots && !Array.isArray(history.data.fileSnapshots)) no('PROTOCOL_ERROR', 'Owner history snapshot does not match the requested domains');
    const ownerDesktops = directory.desktops.filter(row => row.runtimeId === ref.runtimeId);
    let identityProjection = { turns: history.data.turns, sources: [] as ReturnType<typeof projectTurnIdentities>['sources'] };
    if (ownerDesktops.length === 1 && history.projection.phase === 'ready' && history.projection.coverage === 'complete'
      && history.data.turns.some(turn => turn.environmentType === 'local' && turn.environmentId && turn.agentId)) {
      try {
        const catalog = await this.checked(lease, lease.agents.listAgents(lease.context, { runtimeId: ref.runtimeId }));
        if (catalog.projection.phase === 'ready' && catalog.projection.coverage === 'complete') {
          identityProjection = projectTurnIdentities(history.data.turns, ref.runtimeId, ownerDesktops[0], catalog.data);
        }
      } catch (error) {
        this.deps.assertEpoch(lease.authEpoch);
        if (lease.context.signal?.aborted || ['UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED', 'CANCELLED'].includes(String(record(error).code ?? ''))) throw error;
        // Optional identity enrichment must not make readable owner history
        // unavailable. Retain its original scope when this directory read fails.
      }
    }
    const supplemental = { turns: identityProjection.turns, artifacts: history.data.requested.artifacts ? history.data.artifacts! : [],
      fileSnapshots: history.data.requested.fileSnapshots ? history.data.fileSnapshots! : [] };
    const workspace = history.data.workspace;
    const nativeSummary = { ...this.summary(summary.data, directory), ...(workspace?.directory ? { workspace: workspace.directory } : {}),
      ...(workspace?.workspaceMode ? { workspaceMode: workspace.workspaceMode } : {}),
      ...(history.data.conversationMetadata?.agentName ? { agentName: history.data.conversationMetadata.agentName } : {}),
      ...(history.data.conversationMetadata?.conversationRole ? { conversationRole: history.data.conversationMetadata.conversationRole } : {}),
      ...(history.data.conversationMetadata?.parentConversationId !== undefined ? { parentConversationId: history.data.conversationMetadata.parentConversationId } : {}) };
    const desktop = nativeSummary.environmentType === 'cloud_desktop' ? directory.desktops.find(row => row.runtimeId === ref.runtimeId) : undefined;
    const commonExtra = { ...(desktop ? { remoteEnvironment: { environmentId: environmentId(desktop), desktopId: desktop.desktopId, regionId: desktop.regionId } } : {}),
      ...(workspace?.remoteSelection ? { remoteWorkspaceSelection: workspace.remoteSelection } : {}),
      ...(history.data.conversationMetadata?.groupActiveChildren !== undefined ? { groupActiveChildren: history.data.conversationMetadata.groupActiveChildren } : {}),
      ...(history.data.conversationMetadata?.coordinatorConversationId !== undefined ? { coordinatorConversationId: history.data.conversationMetadata.coordinatorConversationId } : {}),
      ...(identityProjection.sources.length ? { sdkTurnSourceEnvironments: identityProjection.sources } : {}),
      sdkHistoryProjection: history.projection, sdkHistoryRequested: history.data.requested,
      sdkPendingInteractionScope: pending.scope, sdkPendingInteractionProjection: pending.projection };
    const metadataFresh = summary.projection.phase === 'ready' && summary.projection.coverage === 'complete'
      && history.projection.phase === 'ready' && history.projection.coverage === 'complete'
      && pending.projection.phase === 'ready' && pending.projection.coverage === 'complete';
    if (params.itemLimit === 0) {
      if (!metadataFresh && params.allowStaleRead !== true) no('SYNC_NOT_READY', 'Conversation control metadata is not synchronized');
      // Zero is the original control-metadata query. Do not activate/download
      // transcript groups or claim that the unread configuration is complete.
      return { ...this.envelope(lease), data: { summary: nativeSummary, extra: { ...commonExtra,
        readProjection: metadataFresh ? null : { schemaVersion: 1, source: 'sdk_control_metadata', stale: true },
        sdkRequested: { transcriptItems: false, configuration: false, members: false, pendingInteractions: true } },
        sessionConfig: { sdkConfigurationState: 'not_read_for_control_metadata' }, chatItems: pending.items, hasMoreItems: false, ...supplemental } };
    }
    let activated = false;
    try {
      const sync = await this.checked(lease, lease.conversations.syncConversation(lease.context, ref));
      activated = sync.state === 'ready';
      if (!activated && params.allowStaleRead !== true) no('SYNC_NOT_READY', 'Conversation synchronization is incomplete');
    } catch (error) {
      this.deps.assertEpoch(lease.authEpoch);
      if (params.allowStaleRead !== true || ['FORBIDDEN', 'UNAUTHENTICATED', 'CLIENT_CLOSED'].includes(String((error as { code?: string })?.code))) throw error;
    }
    const messages = await this.checked(lease, lease.conversations.listMessages(lease.context, { ...ref,
      ...(typeof itemCursor.opaqueCursor === 'string' ? { cursor: itemCursor.opaqueCursor } : {}),
      limit: typeof params.itemLimit === 'number' ? Math.min(100, Math.max(1, params.itemLimit)) : 100 }));
    if (activated) {
      const agentId = string(summary.data.runtimeAgentId ?? summary.data.agentId ?? (summary.data.mode === 'group' ? 'auto' : undefined), 'Gateway conversation agentId');
      await this.interactions.watch(lease, ref);
      await this.process.watch(lease, ref, agentId);
      // A reopened pending conversation has no local send stream. Candidate
      // IDs are only lookup hints; an exact, fresh SDK Turn owns recovery.
      const candidates = [...new Set([
        ...history.data.turns.filter(turn => ['running', 'active', 'interrupted'].includes(turn.status)).map(turn => turn.id),
        ...pending.items.map(item => item.turn_id),
      ])];
      if (candidates.length > 32) no('UNSUPPORTED', 'Conversation recovery lookup budget exceeded');
      for (const turnId of candidates) {
        const result = await this.checked(lease, lease.conversations.getTurn(lease.context, { ...ref, turnId }));
        if (result.projection.phase !== 'ready' || result.projection.coverage !== 'complete' || !result.data) continue;
        if (result.data.turnId !== turnId || result.data.runtimeId !== ref.runtimeId || result.data.conversationId !== ref.conversationId) no('PROTOCOL_ERROR', 'Recovery Turn identity does not match its owner');
        this.observeInterrupted(lease, ref, agentId, result.data);
      }
    }
    let fresh = metadataFresh && activated
      && messages.projection.phase === 'ready' && messages.projection.coverage === 'complete';
    if (!fresh && params.allowStaleRead !== true) no('SYNC_NOT_READY', 'Conversation transcript is not synchronized');
    const members = summary.data.mode === 'group' ? await this.checked(lease, lease.conversations.listMembers(lease.context, ref)) : undefined;
    if (members && (members.projection.phase !== 'ready' || members.projection.coverage !== 'complete') && params.allowStaleRead !== true) no('SYNC_NOT_READY', 'Group roster is not synchronized');
    if (members) fresh = fresh && members.projection.phase === 'ready' && members.projection.coverage === 'complete';
    const configuration = await this.conversationConfiguration(lease, ref);
    fresh = fresh && configuration.fresh;
    if (!fresh && params.allowStaleRead !== true) no('SYNC_NOT_READY', 'Conversation configuration is not synchronized');
    const groupMembers = members?.data.flatMap(member => member.actor.kind === 'agent' ? [{ id: member.memberId, agentId: member.actor.agentId,
      identityName: member.displayName, role: member.role === 'coordinator' ? 'primary_receiver' : 'participant', status: member.status,
      ...(member.modelId ? { model: member.modelId } : {}),
      ...(member.configuration?.responsibility.text !== undefined ? { agentCard: { description: member.configuration.responsibility.text } } : {}) }] : []);
    const items = messages.data.items.map(message => this.item(message)).filter(Boolean);
    const oldest = [...messages.data.items].sort((a, b) => milliseconds(a.position) - milliseconds(b.position))[0];
    if (messages.data.nextCursor && !oldest) no('PROTOCOL_ERROR', 'SDK transcript continuation has no boundary message');
    return { ...this.envelope(lease), data: { summary: nativeSummary,
      extra: { ...commonExtra,
        readProjection: fresh ? null : { schemaVersion: 1, source: 'sdk_cache', stale: true },
        ...(groupMembers ? { groupMembers, sdkGroupMemberProjection: members!.projection } : {}),
        sdkConfiguration: configuration.metadata,
        sdkProjection: messages.projection, sdkMissingNativeMetadata: [
          ...(summary.data.createdAt === undefined ? ['createdAt'] : []), ...(summary.data.updatedAt === undefined ? ['updatedAt'] : []),
          ...(summary.data.runtimeAgentId === undefined ? ['runtimeAgentId'] : []), 'providerSessionId'] },
      sessionConfig: configuration.sessionConfig, chatItems: [...items, ...pending.items], hasMoreItems: messages.data.nextCursor !== null,
      ...(messages.data.nextCursor && oldest ? { olderCursor: { position: milliseconds(oldest.position), createdAt: milliseconds(oldest.createdAt), id: oldest.messageId, opaqueCursor: messages.data.nextCursor } } : {}),
      ...supplemental } };
  }
  private event(lease: Lease, agentId: string, conversationId: string, event: AgentChatEvent) {
    this.deps.assertEpoch(lease.authEpoch);
    this.deps.emit('agentcore:chat-event', { agentId, conversationId, event });
  }
  private publishMessage(lease: Lease, ref: ConversationRef, agentId: string, message: Message, progress: MessageProgress) {
    if (message.runtimeId !== ref.runtimeId || message.conversationId !== ref.conversationId || !/^\d{1,20}$/.test(message.revision)) no('PROTOCOL_ERROR', 'Message identity or revision is invalid');
    const item = this.item(message);
    if (item?.kind === 'user_message' && message.turnId && message.controlInputMessageId && message.state === 'completed') {
      const key=`control:${message.messageId}`, previous=progress.get(key), revision=BigInt(message.revision);
      if(previous&&revision<=previous.revision)return;
      progress.set(key,{revision,signature:message.controlInputMessageId,terminal:true});
      if(progress.size>256)no('UNSUPPORTED','Live message projection budget exceeded');
      this.event(lease,agentId,ref.conversationId,{type:'user_message',turn_id:message.turnId,message_id:message.controlInputMessageId,
        content:blocks({...message,blocks:[...(message.inputBlocks??message.blocks)]})});
      this.recoverySignals.report(lease.authEpoch,ref,message.turnId,'observer',{code:'SYNC_NOT_READY'},lease.context.signal);
      return;
    }
    if (!message.turnId || item?.kind !== 'assistant_message') return;
    const revision = BigInt(message.revision), previous = progress.get(message.messageId);
    if (message.committedSummary?.contentRedacted && previous && revision === previous.revision) {
      // A late owner Item can reveal redaction before the message row advances.
      // The original revision fence cannot apply that same-version replacement;
      // request its bounded exact readback instead of retaining the file card.
      this.recoverySignals.report(lease.authEpoch, ref, message.turnId, 'observer', {code: 'SYNC_NOT_READY'}, lease.context.signal);
    }
    const done = ['completed', 'folded', 'cancelled', 'failed', 'interrupted'].includes(message.state);
    const signature = JSON.stringify([message.revision, message.state, message.blocks]);
    if (previous && (revision < previous.revision || previous.signature === signature || previous.terminal && (!done || revision === previous.revision))) return;
    progress.set(message.messageId, { revision, signature, terminal: done });
    if (progress.size > 256) no('UNSUPPORTED', 'Live message projection budget exceeded');
    this.event(lease, agentId, ref.conversationId, { type: 'assistant_message_started', turn_id: message.turnId, message_id: message.messageId });
    this.event(lease, agentId, ref.conversationId, { type: 'assistant_message', turn_id: message.turnId, content: blocks(message), is_complete: false });
    if (done) this.event(lease, agentId, ref.conversationId, { type: 'assistant_message_ended', turn_id: message.turnId, message_id: message.messageId });
    const nativeRevision = Number(revision), status = message.state === 'streaming' ? 'running' : message.state;
    if (message.sender.memberId && Number.isSafeInteger(nativeRevision) && nativeRevision > 0
      && ['pending', 'running', 'folded', 'completed', 'failed', 'interrupted'].includes(status)) {
      this.event(lease, agentId, ref.conversationId, { type: 'custom', turn_id: message.turnId, name: 'conversation.message.upsert',
        payload: { item: { ...item, group_message: { ...record(item.group_message), id: message.messageId, conversationId: message.conversationId,
          memberId: message.sender.memberId, revision: nativeRevision, messageSequence: milliseconds(message.position),
          executionStatus: status, createdAt: milliseconds(message.createdAt) } } as unknown as JsonValue, partial: true } });
    }
  }
  private observeInterrupted(lease: Lease, ref: ConversationRef, agentId: string, turn: Turn) {
    if (turn.state !== 'interrupted' && turn.state !== 'active') return;
    const progress: MessageProgress = new Map();
    void this.recovery.watch(lease, turn, {
      onMessage: message => this.publishMessage(lease, ref, agentId, message, progress),
      onTurn: value => {
        const state = terminal(value);
        if (!state) this.event(lease, agentId, ref.conversationId, { type: 'turn_started', conversation_id: ref.conversationId, turn_id: value.turnId, agent_id: agentId, timestamp: Date.now() });
        else { this.indexChanged(lease, ref.conversationId, 'updated'); this.event(lease, agentId, ref.conversationId,
          { type: 'turn_finished', conversation_id: ref.conversationId, turn_id: value.turnId, status: state, result: null, timestamp: Date.now() }); }
      },
      onError: error => { try { this.recoverySignals.report(lease.authEpoch, ref, turn.turnId, 'observer', error, lease.context.signal); } catch {} },
    }).catch(() => { /* Caller can reopen the original owner snapshot; never replay a send. */ });
  }
  private consume(lease: Lease, ref: ConversationRef, agentId: string, stream: MessageStream, turnId: string, operation: symbol) {
    let complete = false;
    const progress: MessageProgress = new Map();
    const run = async () => {
      for await (const chunk of stream) {
        this.deps.assertEpoch(lease.authEpoch);
        if (chunk.kind === 'turn') {
          const state = terminal(chunk.turn);
          if (state && !complete) {
            complete = true;
            this.operationStage(operation, 'terminal');
            this.indexChanged(lease, ref.conversationId, 'updated');
            this.event(lease, agentId, ref.conversationId, { type: 'turn_finished', conversation_id: ref.conversationId, turn_id: chunk.turn.turnId, status: state, result: null,
              ...(chunk.turn.errorCode ? { error: chunk.turn.errorCode } : {}), timestamp: Date.now() });
            this.observeInterrupted(lease, ref, agentId, chunk.turn);
          }
          continue;
        }
        if (chunk.kind === 'message') {
          this.publishMessage(lease, ref, agentId, chunk.message, progress);
        } else if (chunk.kind === 'text.delta') {
          if (progress.get(chunk.messageId)?.terminal) continue;
          this.event(lease, agentId, ref.conversationId, { type: 'assistant_message_started', turn_id: chunk.turnId, message_id: chunk.messageId });
          this.event(lease, agentId, ref.conversationId, { type: 'assistant_message_delta', turn_id: chunk.turnId, message_id: chunk.messageId, delta: [{ type: 'text', text: chunk.delta }] });
        } else if (chunk.kind === 'text.replace') {
          if (progress.get(chunk.messageId)?.terminal) continue;
          this.event(lease, agentId, ref.conversationId, { type: 'assistant_message_started', turn_id: chunk.turnId, message_id: chunk.messageId });
          this.event(lease, agentId, ref.conversationId, { type: 'assistant_message', turn_id: chunk.turnId, content: [{ type: 'text', text: chunk.content }], is_complete: false });
        }
      }
      const turn = await stream.result;
      if (!complete && terminal(turn)) {
        complete = true;
        this.operationStage(operation, 'terminal');
        this.indexChanged(lease, ref.conversationId, 'updated');
        this.event(lease, agentId, ref.conversationId, { type: 'turn_finished', conversation_id: ref.conversationId, turn_id: turn.turnId, status: terminal(turn)!, result: null, timestamp: Date.now() });
        this.observeInterrupted(lease, ref, agentId, turn);
      }
    };
    void run().catch(async error => {
      if (complete) return;
      try {
        this.deps.assertEpoch(lease.authEpoch);
        const current = await this.checked(lease, lease.conversations.getTurn({ ...lease.context, timeout: 5000 }, { ...ref, turnId }));
        if (current.projection.phase === 'ready' && current.projection.coverage === 'complete' && current.data) {
          if (current.data.runtimeId !== ref.runtimeId || current.data.conversationId !== ref.conversationId || current.data.turnId !== turnId) no('PROTOCOL_ERROR', 'Recovery Turn identity does not match its owner', 'unknown');
          const state = terminal(current.data);
          if (state) { this.operationStage(operation, 'terminal'); this.indexChanged(lease, ref.conversationId, 'updated'); }
          else this.observeInterrupted(lease, ref, agentId, current.data);
        }
        // A Turn status read alone cannot cover lost reply content. Rebase the
        // original transcript instead of finishing an empty bubble or marking
        // an entire Agent unavailable because one observation failed.
        this.recoverySignals.report(lease.authEpoch, ref, turnId, 'stream', error, lease.context.signal);
      } catch (error) {
        try { this.deps.assertEpoch(lease.authEpoch); this.operationStage(operation, 'error', { errorCode: 'OUTCOME_UNKNOWN' }); this.recoverySignals.report(lease.authEpoch, ref, turnId, 'turn_read', error, lease.context.signal); }
        catch { /* Revoked generations never publish into the next account. */ }
      }
    }).finally(() => { if (this.streams.get(ref.conversationId)?.stream === stream) this.streams.delete(ref.conversationId); });
  }
  async invoke(command: string, args: RecordValue = {}): Promise<unknown> {
    const cloud = await this.cloudPages.invoke(command, args);
    if (cloud !== UNHANDLED) return cloud;
    if (!command.startsWith('agent_runtime_') && !command.startsWith('agentcore_') && !command.startsWith('agent_gateway_')) return UNHANDLED;
    const lease = this.deps.lease(); this.assertIdentity(lease, args);
    for (const adapter of [this.attachments, this.interactions, this.workspaceFiles, this.actions]) {
      const result = await adapter.invoke(command, args);
      if (result !== UNHANDLED) return result;
    }
    switch (command) {
      case 'agent_runtime_host_status': return { mode: 'embedded', transport: 'in_process', lifecycleOwner: 'app',
        // v1 uses implementation as the execution-contract family, separately
        // from the physical mode/transport. Gateway owns execution/workspaces.
        hostId: this.hostId, implementation: 'agentgateway', language: 'typescript', implementationVersion: '0.2.0',
        runtimeInfoName: 'browser-sdk-host', protocol: 'agent-runtime-v1' };
      case 'agent_runtime_initialize': {
        const directory = await this.directory(lease);
        return { ...this.envelope(lease), protocolVersion: 1, runtimeInfo: { name: 'browser-sdk-host', version: '0.2.0' },
          runtimeHomeId: `${this.hostId}:memory`, serverInstanceId: this.hostId, status: 'ready', capabilities: {
            baseContextEnvVersion: 0, agentCatalog: true, conversationList: true, conversationEvents: false, eventReplay: false, versionedEventReplay: false,
            turnExecution: directory.desktops.length > 0, capabilitySessionBinding: false, interactionResponse: true, agentConfiguration: true,
            aiToolCatalog: false, conversationConfiguration: true, attachments: true, diagnostics: false, runtimeIdAllocation: false,
            remoteEnvironments: directory.desktops.length > 0, providerContext: false, hostMcpServersVersion: 0, hostOperationApproval: false } };
      }
      case 'agent_gateway_get_environment_snapshot':
      case 'agent_gateway_list_environments': {
        const directory = await this.directory(lease), rows = directory.desktops.map(({ runtimeId: _runtime, ...row }) => ({ ...row, connectionStatus: 'unknown', discoveryStatus: 'unknown' }));
        return command === 'agent_gateway_list_environments' ? rows : { authEpoch: lease.authEpoch, environments: rows };
      }
      case 'agent_gateway_transport_get_state': return this.transport((await this.selected(lease)).desktop);
      case 'agent_gateway_list_workspaces': {
        const { runtime } = await this.workspaceTarget(lease, args.environmentId);
        const result = await this.checked(lease, lease.resources.listWorkspaces(lease.context, { runtimeId: runtime.runtimeId,
          ...(args.parentRef != null ? { parentWorkspaceId: string(args.parentRef, 'parentRef') } : {}) }));
        if (this.selectedRuntime !== runtime.runtimeId) no('CONFLICT', 'Workspace environment changed');
        return { current: this.workspace(result.data.current), entries: result.data.entries.map(value => this.workspace(value)), truncated: result.data.truncated,
          ...(result.data.parentWorkspaceId ? { parentRef: result.data.parentWorkspaceId } : {}) };
      }
      case 'agent_gateway_create_workspace': {
        const { runtime } = await this.workspaceTarget(lease, args.environmentId);
        const result = await this.checked(lease, lease.resources.createWorkspace(lease.context, { runtimeId: runtime.runtimeId, name: string(args.name, 'name') }));
        if (this.selectedRuntime !== runtime.runtimeId) no('CONFLICT', 'Workspace environment changed after creation', 'confirmed');
        return this.workspace(result);
      }
      case 'agent_gateway_select_environment': return this.selectEnvironment(lease, record(args.environment));
      case 'agent_runtime_list_agents':
      case 'agent_runtime_refresh_agents': {
        if (command === 'agent_runtime_refresh_agents') this.directoryTask = undefined;
        const { rows, desktop } = await this.agents(lease);
        return { ...this.envelope(lease), data: rows.map(row => this.descriptor(row, desktop)) };
      }
      case 'agent_runtime_get_agent_config': return this.profile(lease, args.agentId);
      case 'agent_runtime_get_agent_routing_config': {
        return { ...this.envelope(lease), config: await this.routing(lease) };
      }
      case 'agentcore_connect':
      case 'agentcore_warm_agent_config': {
        const profile = await this.profile(lease, args.agentId);
        return { definition: { id: profile.agent.id, name: profile.agent.displayName, command: '' }, status: 'Ready',
          handshake: { configOptions: profile.profile.configOptions,
            availableModels: { currentModelId: profile.profile.models.currentModelId, availableModels: profile.profile.models.availableModels.map(model => ({ modelId: model.id, name: model.label })) } } };
      }
      case 'agent_runtime_create_conversation': {
        const params = record(args.params);
        if (params.conversationRole && !['primary', 'group'].includes(String(params.conversationRole)) || params.conversationKind && params.conversationKind !== 'standard') no('UNSUPPORTED', 'This conversation category has no SDK contract');
        if (params.conversationRole === 'group' && !params.group) no('INVALID_ARGUMENT', 'Group creation parameters are required');
        const { value: agent, desktop } = await this.agent(lease, params.agentId);
        const expected = record(args.expectedExecutionTarget);
        if (args.expectedExecutionTarget && (!desktop || expected.kind !== 'desktop' || expected.desktopId !== desktop.desktopId || expected.regionId !== desktop.regionId)) no('FORBIDDEN', 'Execution target changed');
        const conversationId = string(params.conversationId, 'conversationId');
        const extra = record(params.extra), remote = record(extra.remoteEnvironment), selection = record(extra.remoteWorkspaceSelection);
        if (extra.remoteEnvironment && (!desktop || remote.environmentId !== environmentId(desktop) || remote.desktopId !== desktop.desktopId || remote.regionId !== desktop.regionId)) no('FORBIDDEN', 'Conversation environment metadata changed');
        if (params.group && params.subAgentId) no('UNSUPPORTED', 'Group expert routing needs an explicit SDK contract');
        if (extra.session_mode) no('UNSUPPORTED', 'Session mode has no SDK configuration contract');
        const config = this.config(params.config) ?? {};
        if (extra.current_model_id !== undefined) {
          const model = string(extra.current_model_id, 'current_model_id');
          if (config.modelId !== undefined && config.modelId !== model) no('INVALID_ARGUMENT', 'Model configuration disagrees with the selected model');
          config.modelId = model;
        }
        const groupTitle = record(params.group).title;
        const base = { runtimeId: agent.runtimeId, name: typeof groupTitle === 'string' && groupTitle.trim() ? groupTitle : string(params.title, 'title'), conversationId,
          ...(extra.remoteWorkspaceSelection ? { workspaceId: string(selection.workspaceRef, 'remoteWorkspaceSelection.workspaceRef') } : {}), ...(Object.keys(config).length ? { config } : {}) };
        const request: CreateRequest = params.group ? { ...base, mode: 'group', coordinatorAgentId: agent.agentId, members: this.group(params, agent.agentId) }
          : { ...base, mode: 'single', agentId: agent.agentId, ...(typeof params.subAgentId === 'string' ? { subAgentId: params.subAgentId } : {}) };
        const created = await this.checked(lease, lease.conversations.createConversation(lease.context, request, { mutationId: typeof params.idempotencyKey === 'string' ? params.idempotencyKey : conversationId }));
        if (created.conversationId !== conversationId || created.runtimeId !== agent.runtimeId) no('PROTOCOL_ERROR', 'Gateway did not preserve the requested conversation ID', 'unknown');
        this.deps.emit('demo:sdk-conversations-changed', { runtimeId: created.runtimeId });
        this.indexChanged(lease, created.conversationId, 'created');
        return { ...this.envelope(lease), conversationId: created.conversationId };
      }
      case 'agentcore_send_conversation_message': {
        if (args.agentTarget || args.toolRoutingRequest) no('UNSUPPORTED', 'Structured targeting needs an explicit SDK adapter');
        const content = Array.isArray(args.content) ? args.content.map(record) : [];
        if (content.some(block => block.type !== 'text') && !Array.isArray(args.inputParts)) no('UNSUPPORTED', 'Structured content requires prepared input parts');
        const authoredText = typeof args.inputText === 'string' ? args.inputText : content.map(block => typeof block.text === 'string' ? block.text : '').join('');
        const input = toSDKMessageInput(args.inputParts, authoredText);
        if (!input.text.trim() && !input.attachmentIds.length) no('INVALID_ARGUMENT', 'Message content is required');
        const conversationId = string(args.conversationId, 'conversationId'), turnId = string(args.turnId, 'turnId');
        const operation = this.beginOperation(lease, 'agentcore_send_conversation_message', conversationId, turnId);
        const submission = Symbol('SDK submission');
        let messageAttempted = false;
        try {
          this.operationStage(operation, 'reference');
          const ref = await this.reference(lease, conversationId);
          if (this.streams.has(conversationId) || this.submissions.has(conversationId)) no('CONFLICT', 'This conversation already has a local active submission');
          if (this.streams.size + this.submissions.size >= 32) no('CONFLICT', 'Browser active turn budget exceeded');
          this.submissions.set(conversationId, submission);
          this.operationStage(operation, 'sync');
          await this.activate(lease, ref);
          this.operationStage(operation, 'interactions');
          await this.interactions.watch(lease, ref);
          const config = this.config(args.config);
          if (config) for (const [key, value] of Object.entries(config)) {
            const optionId = key === 'modelId' ? 'model' : key === 'permissionPreset' ? 'runtime.permissionPreset' : 'runtime.thinkingLevel';
            this.operationStage(operation, 'setconfig', { optionId });
            await this.checked(lease, lease.conversations.setConversationConfigOption(lease.context, { ...ref, optionId, value }));
            this.indexChanged(lease, conversationId, 'updated');
          }
          this.operationStage(operation, 'summary');
          const bound = await this.checked(lease, lease.conversations.getConversationSummary(lease.context, ref));
          const agentId = string(bound.data.runtimeAgentId ?? bound.data.agentId ?? (bound.data.mode === 'group' ? 'auto' : undefined), 'Gateway conversation agentId');
          this.operationStage(operation, 'process');
          await this.process.watch(lease, ref, agentId);
          const request = { ...ref, ...input, turnId,
            ...(typeof args.clientUserMessageId === 'string' ? { clientMessageId: args.clientUserMessageId } : {}), clientCommandId: typeof args.idempotencyKey === 'string' ? args.idempotencyKey : turnId };
          // The SDK factory starts admission synchronously. Even a synchronous
          // throw after this cutoff has an unknown message outcome.
          messageAttempted = true;
          // SDK caps admission separately at 30 seconds. Execution observation
          // uses its supported one-hour stream budget, not a two-minute RPC wait.
          const stream = lease.conversations.sendMessageStream({ ...lease.context, timeout: 3_600_000 }, request);
          // SDK acceptance and completion are independent promises. Observe a
          // terminal rejection even when acceptance/iteration fails first.
          void stream.result.catch(() => {});
          this.operationStage(operation, 'stream.accepted');
          const accepted = await this.checked(lease, stream.accepted);
          if (accepted.runtimeId !== ref.runtimeId || accepted.turnId !== turnId || accepted.conversationId !== conversationId
            || typeof accepted.clientMessageId !== 'string' || !accepted.clientMessageId.trim()
            || request.clientMessageId !== undefined && accepted.clientMessageId !== request.clientMessageId) no('PROTOCOL_ERROR', 'Gateway did not preserve the requested turn/message identity', 'unknown');
          this.streams.set(conversationId, { epoch: lease.authEpoch, ref, stream });
          this.operationStage(operation, 'streaming');
          this.indexChanged(lease, conversationId, 'updated');
          // Original Shell clears its optimistic marker on the admitted input
          // echo. Without it the timeline sorts sequenced replies before that
          // optimistic user row, creating an extra empty assistant segment.
          // Use the original initial-input echo (no message_id): client command
          // IDs are not canonical message IDs. This also lets the original
          // reducer enrich a canonical user row that arrived before admission.
          this.event(lease, agentId, conversationId, { type: 'user_message', turn_id: accepted.turnId,
            content: content as unknown as ContentPart[], input_text: authoredText,
            ...(Array.isArray(args.inputParts) ? { input_parts: args.inputParts as NativeInputPart[] } : {}) });
          this.event(lease, agentId, conversationId, { type: 'turn_started', turn_id: turnId, conversation_id: conversationId, agent_id: agentId, timestamp: Date.now() });
          this.consume(lease, ref, agentId, stream, turnId, operation);
          return { conversationId, turnId: accepted.turnId };
        } catch (error) {
          try { this.operationStage(operation, 'error', { errorCode: String(record(error).code ?? 'UNKNOWN') }); } catch {}
          throw messageAttempted ? messageAdmissionAttempted(error) : messageAdmissionNotStarted(error);
        } finally { if (this.submissions.get(conversationId) === submission) this.submissions.delete(conversationId); }
      }
      case 'agentcore_cancel_conversation_turn': {
        const conversationId = string(args.conversationId, 'conversationId');
        const turnId = string(args.turnId, 'turnId'), ref = await this.reference(lease, conversationId);
        const result = await this.checked(lease, lease.conversations.cancelTurn(lease.context, { ...ref, turnId }));
        if (result.state !== 'already_finished') this.indexChanged(lease, conversationId, 'updated');
        return result.state !== 'already_finished';
      }
      case 'agentcore_steer_conversation_turn': {
        const conversationId=string(args.conversationId,'conversationId'),turnId=string(args.turnId,'turnId'),clientMessageId=string(args.clientUserMessageId,'clientUserMessageId');
        const text=string(args.inputText,'inputText');
        if(new TextEncoder().encode(text).length>262144)no('INVALID_ARGUMENT','Steer input exceeds its budget');
        const ref=await this.reference(lease,conversationId);await this.activate(lease,ref);
        const summary=await this.checked(lease,lease.conversations.getConversationSummary(lease.context,ref));
        if(args.agentId&&args.agentId!==summary.data.agentId&&args.agentId!==summary.data.runtimeAgentId)no('FORBIDDEN','Steer Agent does not match the Conversation owner');
        const current=await this.checked(lease,lease.conversations.getTurn(lease.context,{...ref,turnId}));
        if(current.data&&(current.data.runtimeId!==ref.runtimeId||current.data.conversationId!==conversationId||current.data.turnId!==turnId))no('PROTOCOL_ERROR','Steer Turn ownership mismatch');
        if(current.projection.phase!=='ready'||current.projection.coverage!=='complete'||!current.data||current.data.state!=='active')no('CONFLICT','Steer requires the exact active Turn');
        this.observeInterrupted(lease,ref,string(summary.data.runtimeAgentId??summary.data.agentId,'agentId'),current.data!);
        const accepted=await this.checked(lease,lease.conversations.steerTurn(lease.context,{...ref,turnId,text,clientMessageId,clientCommandId:clientMessageId}));
        if(accepted.state!=='accepted'||accepted.turnId!==turnId||accepted.messageId!==clientMessageId)no('PROTOCOL_ERROR','Steer receipt does not match the requested input','unknown');
        return true;
      }
      case 'agentcore_set_conversation_config_option': {
        const conversationId = string(args.conversationId, 'conversationId');
        const optionId = string(args.optionId, 'optionId');
        if (!['model', 'runtime.permissionPreset', 'runtime.thinkingLevel'].includes(optionId) || typeof args.value !== 'string') no('UNSUPPORTED', 'Unknown configuration option');
        const operation = this.beginOperation(lease, 'agentcore_set_conversation_config_option', conversationId);
        try {
          this.operationStage(operation, 'reference', { optionId });
          const ref = await this.reference(lease, conversationId);
          this.operationStage(operation, 'sync', { optionId });
          await this.activate(lease, ref);
          this.operationStage(operation, 'mutation', { optionId });
          await this.checked(lease, lease.conversations.setConversationConfigOption(lease.context, { ...ref, optionId: optionId as 'model', value: args.value as string }));
          this.indexChanged(lease, conversationId, 'updated');
          // A receipt does not confirm current selection; read the owner snapshot.
          this.operationStage(operation, 'confirm', { optionId });
          const result = await this.checked(lease, lease.conversations.getComposerCapabilities(lease.context, ref));
          if (result.projection.phase !== 'ready' || result.data.configOptions.find(option => option.optionId === optionId)?.value !== args.value) no('SYNC_NOT_READY', 'Gateway has not confirmed the configuration selection', 'unknown');
          this.operationStage(operation, 'done', { optionId });
          return { configOptions: result.data.configOptions.map(option => ({ id: option.optionId, name: option.name, label: option.name,
            type: option.type, ...(option.value !== undefined ? { currentValue: option.value } : {}), ...(option.options ? { options: option.options } : {}) })) };
        } catch (error) {
          try { this.operationStage(operation, 'error', { optionId, errorCode: String(record(error).code ?? 'UNKNOWN') }); } catch {}
          throw error;
        }
      }
      case 'agent_runtime_list_conversations': return this.page(lease, args);
      case 'agent_runtime_list_sidebar_groups': return this.sidebarGroups(lease, args);
      case 'agent_runtime_list_sidebar_conversations': return this.sidebarRows(lease, args);
      case 'agent_runtime_get_conversation': return this.conversation(lease, args);
      case 'agent_runtime_resolve_conversation_remote_environment': {
        const ref = await this.reference(lease, string(args.conversationId, 'conversationId'));
        const directory = await this.directory(lease), desktop = directory.desktops.find(row => row.runtimeId === ref.runtimeId);
        if (!desktop) return no('UNSUPPORTED', 'SDK does not expose a real desktop binding for this conversation');
        return { environmentId: environmentId(desktop), desktopId: desktop.desktopId, regionId: desktop.regionId };
      }
    }
    return no('UNSUPPORTED', `${command} has no browser SDK adapter`);
  }
}

const native = new NativeRuntime({ lease: getSDKNativeAccess, assertEpoch: assertSDKAuthEpoch, principal: getBrowserAuthSession, emit, readback: requestConversationReadback });
subscribe('demo:sdk-connection-changed', () => native.reset());
export const invokeNativeRuntime = (command: string, args: RecordValue = {}) => native.invoke(command, args);
/** Explicit read only: bounded, expiring adapter-await notes, never business state. */
export const inspectNativeRuntimeOperations = () => native.inspectOperations();
export const inspectNativeRecoveryOperations = () => native.inspectRecovery();
export const readNativePreviewResource = (handleId: string, path = '', range?: { begin: number; end: number }) => native.previewResource(handleId, path, range);

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import * as ts from 'typescript';
import type { Conversation, ConversationHistorySnapshot, ConversationHistorySnapshotQuery, Message, PendingInteractionSnapshot, Turn } from '@aliyun/wuying-sdk';
import type { AgentChatEvent, ChatItem } from '../../.cache/shell/src/types/chat-protocol';
vi.mock('./sdk-bridge', () => ({ getSDKNativeAccess: vi.fn(), assertSDKAuthEpoch: vi.fn(), UNHANDLED: Symbol('unhandled') }));
vi.mock('../platform/auth', () => ({ getBrowserAuthSession: vi.fn() }));
import { NativeRuntime } from './native-runtime';
import {runtimeSessionControlCapabilitiesForConversation, runtimePermissionFooterItem, runtimePermissionPreset} from '../../.cache/shell/src/lib/runtime-session-controls';
import { adapterRuntimeError, nativeRuntimeFailure } from '../platform/runtime-error';
import { messagePresentation } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/message-presentation';
import { nativeMessageSummaryArtifacts } from './native-message-summary';

let reduceOriginalEvents: (events: AgentChatEvent[], initialItems?: ChatItem[]) => ChatItem[];
let sortOriginalItems: (items: ChatItem[]) => ChatItem[];
let restoreOriginalRecord: (value: any) => any;
let originalDescriptor: (descriptor: any) => any;
let originalTurnIdentity: (agents: any[], conversation: any, turnId: string) => any;
let originalTaskStatus: (conversation: any, turn: any) => string;
beforeAll(async () => {
  const discovery = ts.createSourceFile('useAgentDiscovery.ts', readFileSync(new URL('../../.cache/shell/src/hooks/useAgentDiscovery.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true);
  const declarations = discovery.statements.filter(node => ts.isFunctionDeclaration(node) && ['runtimeDescriptorToAgentInfo', 'runtimeDescriptorAgentType'].includes(node.name?.text ?? '')
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => declaration.name.getText(discovery) === 'KNOWN_RUNTIME_AGENT_TYPES'));
  const converted = ts.transpileModule(declarations.map(node => node.getText(discovery).replace(/^export /, '')).join('\n'), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  originalDescriptor = new Function(converted + ';return runtimeDescriptorToAgentInfo;')();
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const output = await build({ stdin: { contents: "export { reduceAgentChatEvents, sortChatItemsChronologically } from './.cache/shell/src/lib/chat-event-reducer.ts'; export { runtimeConversationRecordToConversation } from './.cache/shell/src/lib/chat-db.ts'; export { resolveTurnAgentIdentity } from './.cache/shell/src/lib/agent-directory.ts'; export { conversationTurnTaskStatus } from './.cache/shell/src/lib/conversation-task.ts';", resolveDir: root },
    bundle: true, write: false, platform: 'node', format: 'cjs', alias: { '@': `${root}.cache/shell/src` },
    loader: { '.png': 'dataurl' },
    define: { 'import.meta.env': JSON.stringify({ DEV: false, PROD: true, MODE: 'test' }), 'import.meta.webpackHot': 'undefined' } });
  const module = { exports: {} as { reduceAgentChatEvents: typeof reduceOriginalEvents; sortChatItemsChronologically: typeof sortOriginalItems; runtimeConversationRecordToConversation: typeof restoreOriginalRecord; conversationTurnTaskStatus: typeof originalTaskStatus; resolveTurnAgentIdentity: typeof originalTurnIdentity } };
  new Function('module', 'exports', 'require', output.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url));
  reduceOriginalEvents = module.exports.reduceAgentChatEvents;
  sortOriginalItems = module.exports.sortChatItemsChronologically;
  restoreOriginalRecord = module.exports.runtimeConversationRecordToConversation;
  originalTaskStatus = module.exports.conversationTurnTaskStatus;
  originalTurnIdentity = module.exports.resolveTurnAgentIdentity;
});

/** Execute the actual pinned Shell listener, rather than reimplement its schema. */
function originalAgentErrorListener(updateAgentStatus: ReturnType<typeof vi.fn>, showToast: ReturnType<typeof vi.fn>) {
  const text = readFileSync(new URL('../../.cache/shell/src/hooks/useAcpEvents.ts', import.meta.url), 'utf8');
  const source = ts.createSourceFile('useAcpEvents.ts', text, ts.ScriptTarget.ES2022, true);
  let callback: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'listenAgentCoreEvent'
      && node.arguments[0]?.getText(source) === 'AGENTCORE_EVENTS.agentError') callback = node.arguments[1];
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!callback || !ts.isArrowFunction(callback)) throw new Error('Original Agent error listener contract moved');
  return new Function('useChatStore', 'shouldSuppressAgentErrorToast', 'isDuplicateAgentErrorToast', 'recentAgentErrorToasts', 'toast', 'i18n',
    `return (${callback.getText(source)});`)({ getState: () => ({ updateAgentStatus }) }, () => false, () => false, new Map(), { error: showToast }, { t: () => 'Agent error' }) as (payload: unknown) => void;
}
function originalReadbackConsumer(request: ReturnType<typeof vi.fn>) {
  const source = ts.createSourceFile('useAcpEvents.ts', readFileSync(new URL('../../.cache/shell/src/hooks/useAcpEvents.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true);
  let callback: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'onConversationReadback') callback = node.arguments[0];
    ts.forEachChild(node, visit);
  }; visit(source);
  if (!callback) throw new Error('Original readback listener contract moved');
  const compiled = ts.transpileModule('const callback = ' + callback.getText(source) + ';', {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
  return new Function('cancelled', 'chatDbHydratedRef', 'useChatStore', 'requestConversationRebase',
    compiled + ';return callback;')(false, {current: true}, {getState: () => ({conversations: [{id: conversation.conversationId}]})}, request) as (id: string) => void;
}
function originalIndexConsumer(schedule: ReturnType<typeof vi.fn>) {
  const source = ts.createSourceFile('sidebar-grouping-invalidation.ts', readFileSync(new URL('../../.cache/shell/src/lib/sidebar-grouping-invalidation.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true);
  let callback: ts.Expression | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'listen' && node.arguments[0]?.getText(source) === 'CONVERSATION_INDEX_CHANGED_EVENT') callback = node.arguments[1];
    ts.forEachChild(node, visit);
  }; visit(source);
  if (!callback) throw new Error('Original sidebar index listener moved');
  return new Function('current', 'getRuntimeHostConnectionStatusSnapshot', 'schedule', `let dirty = false, allParticipants = false; const changedIds = new Set();
    const receive = (${callback.getText(source)}); return { receive, state: () => ({dirty,allParticipants,changedIds:[...changedIds]}) };`)
    (() => true, () => ({ runtimeGeneration: 3 }), schedule) as { receive(event: unknown): void; state(): { dirty: boolean; changedIds: string[] } };
}

const projection = { phase: 'ready', coverage: 'complete', generation: 'fixture', viewVersion: '1', statusVersion: '1' };
const snapshot = <T, P extends object = {}>(data: T, extra: P = {} as P) => ({ data, projection: { ...projection, ...extra } });
const capability = { supported: true }, unavailable = { supported: false };
const runtime = { runtimeId: 'runtime-real', name: 'My desktop', state: 'online', capabilities: { agentQuery: capability, conversationCreate: capability, resourceQuery: unavailable } };
const agent = { runtimeId: runtime.runtimeId, agentId: 'main-agent-real', catalogId: 'catalog-real', slug: 'slug-real', routing: { role: 'primary', mode: 'direct', primaryAgentId: 'main-agent-real' }, name: 'Main Agent', enabled: true, availability: 'available', category: 'primary', probeStatus: 'available',
  capabilities: { group: unavailable, modelConfig: capability, cancel: capability, resources: unavailable }, revision: '1', presentation: { productId: 'product-from-sdk', source: 'instance' } };
const conversation: Conversation = { runtimeId: runtime.runtimeId, conversationId: 'conversation-real', name: 'Existing conversation', agentId: agent.agentId, runtimeAgentId: 'carrier-from-gateway', createdAt: '1699999900000', updatedAt: '1700000000000', mode: 'single', conversationRole: 'primary', revision: '1', executionState: 'idle', availability: 'unknown', archived: false, pinned: false, lastActivityAt: '1700000000000',
  capabilities: { send: capability, configure: capability, members: unavailable, resources: unavailable }, presentation: { kind: 'standard', visibleInSidebar: true, environmentId: 'desktop-real' } };
const finalTurn = { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn', state: 'completed', messageIds: ['message-real'], revision: '2' } as Turn & { state: 'completed' };
function setup() {
  let epoch = 3;
  const agents = {
    listRuntimes: vi.fn(async () => snapshot([runtime])),
    listAgents: vi.fn(async (_context: unknown, _request: { runtimeId: string }) => snapshot([agent])),
    getAgentModelCatalog: vi.fn(async () => snapshot({ defaultModelId: 'model-real', models: [{ modelId: 'model-real', name: 'Real model', available: true, revision: '1' }] })),
    getAgentRoutingConfig: vi.fn(async () => snapshot({ primaryAgent: { instanceId: agent.agentId, catalogId: 'catalog-real', slug: 'slug-real' } })),
  };
  const cloudAgents = { listAgentInstances: vi.fn(async () => ({ total: 1, agents: [{ runtimeId: runtime.runtimeId, regionId: 'cn-shanghai', runtimeResourceInfo: { resourceId: 'desktop-real', resourceName: 'My cloud desktop', resourceStatus: 'Running' } }] })) };
  const conversations = {
    listConversations: vi.fn(async (_context: unknown, _request: unknown) => snapshot({ items: [conversation], nextCursor: null as string | null })),
    listConversationGroups: vi.fn(async (_context: unknown, _request: unknown) => snapshot({ items: [{ groupKey: 'sdk-owner-opaque-group', kind: 'computer', displayName: 'Persisted history computer', count: 12, countAccuracy: 'exact', lastActivityAt: '1700000000000', runtimeId: runtime.runtimeId, environmentId: 'persisted-other-computer', environmentType: 'cloud_desktop' }], nextCursor: 'sdk-owner-group-cursor' as string | null })),
    listSidebarConversations: vi.fn(async (_context: unknown, _request: unknown) => snapshot({ items: [conversation], nextCursor: 'sdk-owner-row-cursor' as string | null })),
    resolveConversationRead: vi.fn(async () => ({ runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, groupId: 'owner-verified-group', controllerUserId: 'controller-real', membershipGeneration: 1 })),
    getConversationSummary: vi.fn(async () => snapshot(conversation)),
    getMessagePresentation: vi.fn(async (_context: unknown, _request: unknown) => snapshot(undefined as ReturnType<typeof messagePresentation> | undefined)),
    getPendingInteractionSnapshot: vi.fn(async (_context: unknown, _request: unknown) => snapshot({ ownerConversationId: conversation.conversationId, scope: 'conversation', items: [] } as PendingInteractionSnapshot)),
    listInteractions: vi.fn(async (_context: unknown, _request: unknown) => snapshot([] as import('@aliyun/wuying-sdk').Interaction[], { controlReady: undefined as boolean | undefined })),
    getConversationHistorySnapshot: vi.fn(async (_context: unknown, request: ConversationHistorySnapshotQuery) => snapshot({
      requested: { turnResults: request.includeTurnResults !== false, artifacts: request.includeArtifacts !== false, fileSnapshots: request.includeFileSnapshots !== false },
      turns: [{ id: 'owner-turn', conversationId: conversation.conversationId, startedAt: 1700000000000, status: 'completed',
        ...(request.includeTurnResults !== false ? { resultJson: '{"model":"model-real"}' } : {}) }],
      ...(request.includeArtifacts !== false ? { artifacts: [{ id: 'owner-artifact', conversationId: 'actual-owner-child', kind: 'file', data: { path: 'owner.txt' }, createdAt: 1700000000001 }] } : {}),
      ...(request.includeFileSnapshots !== false ? { fileSnapshots: [{ id: 'owner-file-snapshot', conversationId: conversation.conversationId, filePath: 'owner.txt', beforeHash: 'owner-before', afterHash: 'owner-after', createdAt: 1700000000002 }] } : {}),
      workspace: { directory: '/owner-controlled/workspace', workspaceMode: 'isolated', remoteSelection: { workspaceRef: 'sdk-opaque-workspace', displayPath: '/owner-controlled/workspace' } },
    } as ConversationHistorySnapshot)),
    syncConversation: vi.fn(async () => ({ state: 'ready' })),
    observeInteractions: vi.fn(async () => ({ unsubscribe: vi.fn() })),
    observeInteractionDecisionEvents: vi.fn(async () => ({ unsubscribe: vi.fn() })),
    observeLiveProcess: vi.fn(async () => ({ unsubscribe: vi.fn() })),
    observeTurn: vi.fn(async (_context: unknown, _request: unknown, _observer: any) => ({ unsubscribe: vi.fn() })),
    observeMessages: vi.fn(async (_context: unknown, _request: unknown, _observer: any) => ({ unsubscribe: vi.fn() })),
    listMembers: vi.fn(async () => snapshot([{ memberId: 'owner-coordinator-member', actor: { kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId }, displayName: 'Actual coordinator', role: 'coordinator', status: 'active', modelId: 'model-real', revision: '1' }])),
    listMessages: vi.fn(async (_context: unknown, _request: unknown) => snapshot({ items: [] as Message[], nextCursor: null as string | null })),
    createConversation: vi.fn(async (_context, request, _options: unknown) => ({ runtimeId: request.runtimeId, conversationId: request.conversationId })),
    sendMessageStream: vi.fn(),
    setConversationConfigOption: vi.fn(async (_context, request) => ({ runtimeId: request.runtimeId, conversationId: request.conversationId })),
    getConversationConfig: vi.fn(async () => snapshot({ desired: { modelId: 'model-real', permissionPreset: 'ask', thinkingLevel: 'medium' }, application: 'unknown', revision: '3' })),
    getComposerCapabilities: vi.fn(async () => snapshot({ agentId: agent.agentId, configOptions: [{ optionId: 'runtime.permissionPreset', name: 'Runtime permission', type: 'select', value: 'ask', options: [{ value: 'ask', label: 'Ask' }] }] })),
    cancelTurn: vi.fn(async () => ({ state: 'requested' })),
    steerTurn:vi.fn(async(_ctx:unknown,r:any)=>({state:'accepted',turnId:r.turnId,messageId:r.clientMessageId})),
    getTurn: vi.fn(async () => snapshot(finalTurn as Turn)),
  };
  const controller = new AbortController();
  const resources = { createWorkspace: vi.fn(async () => ({ workspaceId: 'sdk-opaque-workspace', name: 'Owner workspace', displayPath: '/owner-controlled/workspace' })),
    listWorkspaces: vi.fn(async () => snapshot({ current: { workspaceId: 'sdk-root-ref', name: 'Owner root', displayPath: '/owner-controlled' },
      entries: [{ workspaceId: 'sdk-opaque-workspace', name: 'Owner workspace', displayPath: '/owner-controlled/workspace' }], truncated: true })) };
  const emit = vi.fn(), readback = vi.fn();
  const lease = () => ({ authEpoch: epoch, context: { signal: controller.signal, timeout: 60_000 }, agents, cloudAgents, conversations, resources }) as unknown as ReturnType<typeof import('./sdk-bridge')['getSDKNativeAccess']>;
  const api = new NativeRuntime({ lease, assertEpoch: expected => { if (expected !== epoch) throw Object.assign(new Error('revoked'), { code: 'UNAUTHENTICATED' }); },
    principal: () => ({ accountId: 'acct-real', authEpoch: epoch }), emit, readback });
  return { api, agents, conversations, cloudAgents, resources, emit, readback, revoke: () => { epoch++; controller.abort(); } };
}
function stream(chunks: unknown[], result: Promise<unknown> = Promise.resolve(finalTurn)) {
  return { accepted: Promise.resolve({ runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn', messageId: 'message-real', clientMessageId: 'caller-user-message' }),
    result, cancel: vi.fn(), async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; } };
}
const create = { params: { conversationId: 'caller-conversation', agentId: agent.agentId, title: 'New conversation', conversationKind: 'standard', conversationRole: 'primary' }, expectedAuthEpoch: 3, expectedPrincipalKey: 'acct-real',
  expectedExecutionTarget: { kind: 'desktop', desktopId: 'desktop-real', regionId: 'cn-shanghai' } };
const send = { conversationId: conversation.conversationId, agentId: agent.agentId, turnId: 'caller-turn', clientUserMessageId: 'caller-user-message', idempotencyKey: 'submission-real',
  content: [{ type: 'text', text: 'Hello' }], inputText: 'Hello', inputParts: [{ type: 'text', text: 'Hello' }] };

function originalDetailConsumers(api: NativeRuntime) {
  const compile = (path: string, name: string, bindings: Record<string, unknown> = {}) => {
    const source = ts.createSourceFile(path, readFileSync(new URL(`../../.cache/shell/src/${path}`, import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true);
    const fn = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    if (!fn) throw new Error(`Original detail contract moved: ${name}`);
    const code = ts.transpileModule(fn.getText(source).replace(/^export\s+/, ''), {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None}}).outputText;
    return new Function(...Object.keys(bindings), `${code}; return ${name};`)(...Object.values(bindings));
  };
  const load = compile('lib/chat-db.ts', 'loadConversationMessageDetail', {initChatDb: async () => {}, getAgentRuntimeConversation: (params: unknown) => api.invoke('agent_runtime_get_conversation', {params})});
  const visible = compile('lib/process-activity-presentation.ts', 'hasVisibleAssistantContent');
  const answer = compile('hooks/useConversationMessageDetail.ts', 'messageDetailAnswer', {hasVisibleAssistantContent: visible});
  const partial = compile('hooks/useConversationMessageDetail.ts', 'isMessageDetailPartial');
  const copy = compile('hooks/useConversationMessageDetail.ts', 'readConversationMessageAnswer', {
    captureMessageDetailScope: () => ({}), assertConversationRecoveryScope: () => {}, isMessageDetailPartial: partial, messageDetailAnswer: answer,
    messageDetailQuery: (_scope: unknown, conversationId: string, messageId: string) => ({conversationId, messageId}),
    queryClient: {fetchQuery: async (query: {conversationId: string; messageId: string}) => ({record: await load(query.conversationId, query.messageId)})},
  });
  return {load, answer, partial, copy};
}

function ownerMessageDetail(text = 'The complete owner reply, beyond the preview.') {
  const message: Message = {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn', messageId: 'owner-product-message',
    sender: {actor: {kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId}, memberId: 'owner-member'},
    blocks: [{kind: 'text', text: 'bounded preview'}], state: 'completed', position: '2', createdAt: '1700000000000', revision: '7'};
  return messagePresentation({message, authoritative: true, detail: {conversationId: 'actual-source-child', messageId: message.messageId, turnId: message.turnId,
    items: [
      {id: 'actual-reasoning-item', conversationId: 'actual-source-child', turnId: message.turnId, position: '1', kind: 'reasoning', status: 'completed', visibility: 'customer_visible', data: {text: 'Owner reasoning'}},
      {id: 'actual-answer-item', conversationId: 'actual-source-child', turnId: message.turnId, position: '2', kind: 'assistant_message', status: 'completed', visibility: 'customer_visible', data: {text}},
    ]}});
}

describe('native Runtime facade over the single public SDK owner', () => {
  it('steers once with the exact original queue ID and only renders consumption after the owner user span arrives',async()=>{
    const s=setup();s.conversations.getTurn.mockResolvedValue(snapshot({...finalTurn,state:'active'}));
    let observer:any;s.conversations.observeMessages.mockImplementation(async(_c,_r,o)=>{observer=o;return {unsubscribe:vi.fn()};});
    const args={conversationId:conversation.conversationId,agentId:agent.agentId,turnId:'caller-turn',clientUserMessageId:'original-queue-id',inputText:'Change direction'};
    expect(await s.api.invoke('agentcore_steer_conversation_turn',args)).toBe(true);
    expect(s.conversations.steerTurn).toHaveBeenCalledWith(expect.anything(),{runtimeId:runtime.runtimeId,conversationId:conversation.conversationId,turnId:'caller-turn',clientMessageId:'original-queue-id',clientCommandId:'original-queue-id',text:'Change direction'});
    expect(s.emit.mock.calls.some(([,p])=>p.event?.type==='user_message')).toBe(false);
    await vi.waitFor(()=>expect(observer).toBeDefined());
    const consumed:Message={runtimeId:runtime.runtimeId,conversationId:conversation.conversationId,turnId:'caller-turn',messageId:'canonical-control-bubble',controlInputMessageId:'original-queue-id',revision:'2',position:'3',createdAt:'1700000000001',state:'completed',sender:{actor:{kind:'user',userId:'actual-user'},memberId:'__user__'},blocks:[{kind:'text',text:'Summary'}],inputBlocks:[{kind:'text',text:'Change direction'}]};
    observer.onSnapshot(snapshot({items:[consumed],nextCursor:null}));
    await vi.waitFor(()=>expect(s.emit.mock.calls.filter(([,p])=>p.event?.type==='user_message')).toHaveLength(1));
    observer.onSnapshot(snapshot({items:[consumed],nextCursor:null}));
    const events=s.emit.mock.calls.filter(([n])=>n==='agentcore:chat-event').map(([,p])=>p.event);
    const items=reduceOriginalEvents(events);expect(items.find(i=>i.kind==='user_message')).toMatchObject({id:'original-queue-id',turn_id:'caller-turn',content:[{type:'text',text:'Change direction'}]});
    expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();s.api.reset();
  });
  it('rejects a stale or foreign steer target before submitting input',async()=>{
    const s=setup(),args={conversationId:conversation.conversationId,agentId:agent.agentId,turnId:'caller-turn',clientUserMessageId:'queue-id',inputText:'New direction'};
    await expect(s.api.invoke('agentcore_steer_conversation_turn',args)).rejects.toMatchObject({code:'CONFLICT'});
    s.conversations.getTurn.mockResolvedValue(snapshot({...finalTurn,turnId:'foreign-turn',state:'active'}));
    await expect(s.api.invoke('agentcore_steer_conversation_turn',args)).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
    await expect(s.api.invoke('agentcore_steer_conversation_turn',{...args,agentId:'foreign-agent'})).rejects.toMatchObject({code:'FORBIDDEN'});
    expect(s.conversations.steerTurn).not.toHaveBeenCalled();s.api.reset();
  });
  it('does not announce consumption or return success for a revoked or mismatching steer receipt',async()=>{
    for(const revoked of [false,true]){
      const s=setup();s.conversations.getTurn.mockResolvedValue(snapshot({...finalTurn,state:'active'}));
      s.conversations.steerTurn.mockImplementation(async()=>{if(revoked)s.revoke();return {state:'accepted',turnId:'caller-turn',messageId:'wrong'};});
      await expect(s.api.invoke('agentcore_steer_conversation_turn',{conversationId:conversation.conversationId,turnId:'caller-turn',clientUserMessageId:'queue-id',inputText:'Direction'})).rejects.toBeDefined();
      expect(s.emit.mock.calls.some(([,p])=>p.event?.type==='user_message')).toBe(false);expect(s.conversations.steerTurn).toHaveBeenCalledOnce();s.api.reset();
    }
  });
  it.each([true, false, undefined])('projects exact approval feature %s through the original discovery and session-control gate', async approval => {
    const s = setup();
    s.agents.listAgents.mockResolvedValue(snapshot([Object.assign({...agent}, {adapterType: 'generic-ws',
      features: {steer: true, fork:true, ...(approval === undefined ? {} : {approval, thinking: approval})}})]));
    const value = await s.api.invoke('agent_runtime_list_agents') as any;
    const descriptor = value.data[0], originalAgent = originalDescriptor(descriptor);
    expect(originalAgent.capabilities.approval).toBe(approval === true);
    const capabilities = runtimeSessionControlCapabilitiesForConversation({agentId: agent.agentId}, [originalAgent]);
    expect(capabilities.approval).toBe(approval === true);
    expect(capabilities.thinking).toBe(approval === true);
    expect(originalAgent.capabilities.steer).toBe(false);
    expect(descriptor.capabilities.steer).toBe(false);
    expect(descriptor.capabilities.sessionFork).toBe(false);
    expect(descriptor.id).toBe(agent.agentId);
    expect(s.conversations.setConversationConfigOption).not.toHaveBeenCalled();
  });
  it.each(['ask', 'approve-for-me', 'full-access'])('keeps the original permission menu and persisted selection %s', async preset => {
    const s = setup();
    s.conversations.getConversationConfig.mockResolvedValue(snapshot({desired: {modelId: 'model-real', permissionPreset: preset as 'ask', thinkingLevel: 'medium'}, application: 'unknown', revision: '3'}));
    s.conversations.getComposerCapabilities.mockResolvedValue(snapshot({agentId: agent.agentId,
      configOptions: [{optionId: 'runtime.permissionPreset', name: 'Runtime permission', type: 'select', value: preset, options: []}]}));
    const value = await s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId}}) as any;
    const current = runtimePermissionPreset(value.data.sessionConfig.configOptions);
    expect(current).toBe(preset);
    const labels = {ask: 'Ask', 'approve-for-me': 'Approve for me', 'full-access': 'Full access'};
    const item = runtimePermissionFooterItem({currentValue: current, labels, descriptions: labels, onSelect: vi.fn()});
    expect(item.value?.({} as any)).toBe(preset);
    expect(item.options?.({} as any)).toMatchObject([{id: 'ask'}, {id: 'approve-for-me'}, {id: 'full-access', confirmation: 'full-access'}]);
    expect(s.conversations.setConversationConfigOption).not.toHaveBeenCalled();
  });
  it('keeps a committed redaction authoritative when the original refresh/copy consumer receives older detail Items', async () => {
    const s = setup(), original = originalDetailConsumers(s.api), p = ownerMessageDetail();
    const value = messagePresentation({message: {...p.message, blocks: [], committedSummary: {artifacts: [], contentRedacted: true}},
      authoritative: true, detail: {conversationId: 'actual-source-child', messageId: p.message.messageId, turnId: p.message.turnId,
        items: [{id: 'old-answer', conversationId: 'actual-source-child', turnId: p.message.turnId, position: '2',
          kind: 'assistant_message', status: 'completed', visibility: 'customer_visible', data: {text: 'Previously visible answer'}}]}});
    s.conversations.getMessagePresentation.mockResolvedValue(snapshot(value));
    const result = await original.load(conversation.conversationId, p.message.messageId);
    expect(result.chatItems).toEqual([]);
    expect(original.answer(result)).toBeUndefined();
    await expect(original.copy(conversation.conversationId, p.message.messageId, 7)).rejects.toThrow();
    expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
  });
  it('carries late same-version redaction through the real recovery observer to the original readback consumer', async () => {
    const s = setup(), rebase = vi.fn();
    s.readback.mockImplementation(originalReadbackConsumer(rebase));
    const base = (await s.conversations.getConversationHistorySnapshot({}, {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId})).data;
    s.conversations.getConversationHistorySnapshot.mockResolvedValue(snapshot({...base, turns: [{...base.turns[0], id: 'caller-turn', status: 'active'}]}));
    s.conversations.getTurn.mockResolvedValue(snapshot({...finalTurn, state: 'active'}));
    let observer: any;
    s.conversations.observeMessages.mockImplementation(async (_ctx, _ref, value) => {observer = value; return {unsubscribe: vi.fn()};});
    await s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId}});
    await vi.waitFor(() => expect(observer).toBeDefined());
    const message: Message = {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn',
      messageId: 'message-real', revision: '3', position: '2', createdAt: '1700000000000', state: 'completed',
      sender: {actor: {kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId}, memberId: 'owner-member'},
      blocks: [{kind: 'text', text: 'Owner reply'}], committedSummary: {sourceConversationId: conversation.conversationId,
        artifacts: [{path: '/owner/Welcome.java', sourceConversationId: conversation.conversationId}]}};
    observer.onSnapshot(snapshot({items: [message], nextCursor: null}));
    await vi.waitFor(() => expect(s.emit.mock.calls.some(([, p]) => p.event?.name === 'conversation.message.upsert')).toBe(true));
    expect(rebase).not.toHaveBeenCalled();
    const redacted = {...message, blocks: [], committedSummary: {artifacts: [], contentRedacted: true}};
    s.conversations.listMessages.mockResolvedValue(snapshot({items: [redacted as Message], nextCursor: null}));
    for (let i = 0; i < 10; i++) observer.onSnapshot(snapshot({items: [redacted], nextCursor: null}));
    await vi.waitFor(() => expect(rebase).toHaveBeenCalledWith([conversation.conversationId], {kind: 'delivery-gap'}));
    expect(rebase).toHaveBeenCalledOnce();
    const ownerRead = await s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId}}) as any;
    expect(ownerRead.data.chatItems[0]).toMatchObject({content: [], group_message: {summaryOutput: {artifacts: [], contentRedacted: true}}});
    expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
    expect(s.emit.mock.calls.some(([name]) => name === 'agentcore:agent-error')).toBe(false);
    s.api.reset();
  });
  it('requests bounded owner readback when late redaction keeps the same terminal message revision', async () => {
    const s = setup();
    const message: Message = {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn',
      messageId: 'message-real', revision: '3', position: '2', createdAt: '1700000000000', state: 'completed',
      sender: {actor: {kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId}, memberId: 'owner-member'},
      blocks: [{kind: 'text', text: 'Owner reply'}], committedSummary: {sourceConversationId: conversation.conversationId,
        artifacts: [{path: '/owner/Welcome.java', sourceConversationId: conversation.conversationId}]}};
    const redacted: Message = {...message, blocks: [], committedSummary: {artifacts: [], contentRedacted: true}};
    s.conversations.listMessages.mockResolvedValue(snapshot({items: [redacted], nextCursor: null}));
    s.conversations.sendMessageStream.mockReturnValue(stream([{kind: 'message', message},
      ...Array.from({length: 10}, () => ({kind: 'message', message: redacted})), {kind: 'turn', turn: finalTurn}]));
    await s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(s.readback).toHaveBeenCalled());
    expect(s.api.inspectRecovery()).toEqual([expect.objectContaining({source: 'observer', errorCode: 'SYNC_NOT_READY', readbacks: 1})]);
    expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
    expect(s.emit.mock.calls.some(([name]) => name === 'agentcore:agent-error')).toBe(false);
    s.api.reset();
  });
  it('preserves committed file summaries on historical and live messages for the original file-card reader', async () => {
    const s = setup();
    const message: Message = { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn',
      messageId: 'owner-message', revision: '3', position: '2', createdAt: '1700000000000', state: 'completed',
      sender: { actor: { kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId }, memberId: 'owner-member' },
      blocks: [{ kind: 'text', text: 'Owner reply' }], committedSummary: { sourceConversationId: 'owner-child',
        artifacts: [{ path: 'Welcome.java', previewPath: 'C:\\owner\\Welcome.java', sourceConversationId: 'owner-child', artifactId: 'owner-file' }] } };
    s.conversations.listMessages.mockResolvedValue(snapshot({ items: [message], nextCursor: null }));
    const result = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } }) as any;
    expect(result.data.chatItems[0]).toMatchObject({ group_message: { id: message.messageId, executionStatus: 'completed',
      sourceConversationId: 'owner-child', summaryOutput: { artifacts: [{ path: 'Welcome.java', preview_path: 'C:\\owner\\Welcome.java', source_conversation_id: 'owner-child' }] } } });
    expect(nativeMessageSummaryArtifacts(message)).toMatchObject([{ conversationId: 'owner-child', content: 'C:\\owner\\Welcome.java' }]);
    s.conversations.sendMessageStream.mockReturnValue(stream([{ kind: 'message', message }, { kind: 'turn', turn: finalTurn }]));
    await s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(s.emit.mock.calls.some(([, p]) => p.event?.type === 'turn_finished')).toBe(true));
    const items = reduceOriginalEvents(s.emit.mock.calls.filter(([n]) => n === 'agentcore:chat-event').map(([, p]) => p.event));
    const reply = items.find(item => item.kind === 'assistant_message') as any;
    expect(reply.group_message.summaryOutput.artifacts).toEqual(result.data.chatItems[0].group_message.summaryOutput.artifacts);
    expect(items.filter(item => item.kind === 'assistant_message')).toHaveLength(1);
  });
  it('keeps the committed file card in the original expanded-message path without replacing its answer', async () => {
    const s = setup(), original = originalDetailConsumers(s.api), presentation = ownerMessageDetail();
    Object.assign(presentation.message, { committedSummary: { sourceConversationId: 'actual-source-child', artifacts: [
      { path: 'Welcome.java', previewPath: 'C:\\owner\\Welcome.java', sourceConversationId: 'actual-source-child' }] } });
    s.conversations.getMessagePresentation.mockResolvedValue(snapshot(presentation));
    const value = await original.load(conversation.conversationId, presentation.message.messageId);
    expect(original.answer(value)).toMatchObject({ content: [{ type: 'text', text: 'The complete owner reply, beyond the preview.' }] });
    expect(value.chatItems.find((item: ChatItem) => item.kind === 'artifact')).toMatchObject({ kind: 'artifact',
      artifact: { kind: 'present_files', conversationId: 'actual-source-child', content: 'C:\\owner\\Welcome.java' } });
    expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
  });
  it('serves the original full-reply control cursor and copy consumer from the exact authorized owner answer', async () => {
    const s = setup(), original = originalDetailConsumers(s.api), presentation = ownerMessageDetail();
    s.conversations.getMessagePresentation.mockResolvedValue(snapshot(presentation));
    const result = await original.load(conversation.conversationId, presentation.message.messageId);
    expect(original.partial(result)).toBe(false);
    expect(original.answer(result)).toMatchObject({id: 'actual-answer-item', turn_id: 'caller-turn', content: [{type: 'text', text: 'The complete owner reply, beyond the preview.'}]});
    expect(result.chatItems[0]).toMatchObject({kind: 'reasoning', id: 'actual-reasoning-item', text: 'Owner reasoning'});
    expect(await original.copy(conversation.conversationId, presentation.message.messageId, 7)).toEqual(original.answer(result));
    expect(s.conversations.getMessagePresentation).toHaveBeenCalledWith(expect.any(Object), {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId,
      messageId: presentation.message.messageId, consistency: 'refresh', limit: 100});
    expect(s.conversations.listMessages).not.toHaveBeenCalled(); expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
    expect(JSON.stringify(result.chatItems)).not.toContain('bounded preview');
  });
  it('preserves explicit partial coverage and refuses original full-copy instead of treating a preview as full', async () => {
    const s = setup(), original = originalDetailConsumers(s.api), presentation = ownerMessageDetail();
    presentation.answer = {...presentation.answer, state: 'unknown', blocks: [{kind: 'text', text: 'bounded preview'}], coverage: {state: 'partial'}};
    s.conversations.getMessagePresentation.mockResolvedValue(snapshot(presentation));
    const result = await original.load(conversation.conversationId, presentation.message.messageId);
    expect(original.partial(result)).toBe(true); expect(original.answer(result)).toBeUndefined();
    await expect(original.copy(conversation.conversationId, presentation.message.messageId, 7)).rejects.toThrow('Message detail incomplete');
  });
  it('honors the original explicit full-read option while retaining the owner transport and body safety budgets', async () => {
    const s = setup(), original = originalDetailConsumers(s.api), text = 'F'.repeat(600 * 1024), presentation = ownerMessageDetail(text);
    s.conversations.getMessagePresentation.mockResolvedValue(snapshot(presentation));
    const bounded = await original.load(conversation.conversationId, presentation.message.messageId);
    expect(original.partial(bounded)).toBe(true);
    const full = await original.load(conversation.conversationId, presentation.message.messageId, {skipDetailBound: true});
    expect(original.partial(full)).toBe(false); expect(original.answer(full).content).toEqual([{type: 'text', text}]);
    expect(s.conversations.getMessagePresentation.mock.calls.every(([, request]) => (request as any).consistency === 'refresh')).toBe(true);
  });
  it.each(['runtime', 'conversation', 'message', 'process-message', 'process-turn'] as const)('rejects a mismatched %s detail identity', async field => {
    const s = setup(), original = originalDetailConsumers(s.api), presentation = ownerMessageDetail();
    if (field === 'runtime') presentation.message.runtimeId = 'foreign-runtime';
    else if (field === 'conversation') presentation.message.conversationId = 'foreign-conversation';
    else if (field === 'message') presentation.message.messageId = 'foreign-message';
    else if (field === 'process-message') presentation.process.items[0].messageId = 'foreign-message';
    else presentation.process.items[0].turnId = 'foreign-turn';
    s.conversations.getMessagePresentation.mockResolvedValue(snapshot(presentation));
    await expect(original.load(conversation.conversationId, 'owner-product-message')).rejects.toMatchObject({code: 'PROTOCOL_ERROR'});
  });
  it('continues an authorized detail snapshot with its opaque cursor and rejects a changed source revision', async () => {
    const s = setup(), original = originalDetailConsumers(s.api), first = ownerMessageDetail();
    first.process.nextCursor = 'sdk-authorized-detail-cursor';
    const next = {...first, process: {...first.process, items: [], nextCursor: null}};
    s.conversations.getMessagePresentation.mockResolvedValueOnce(snapshot(first)).mockResolvedValueOnce(snapshot(next));
    const result = await original.load(conversation.conversationId, first.message.messageId, {skipDetailBound: true});
    expect(original.partial(result)).toBe(false); expect(original.answer(result).id).toBe('actual-answer-item');
    expect(s.conversations.getMessagePresentation.mock.calls[1][1]).toMatchObject({cursor: 'sdk-authorized-detail-cursor', messageId: first.message.messageId});
    s.conversations.getMessagePresentation.mockResolvedValueOnce(snapshot(first)).mockResolvedValueOnce(snapshot({...next, snapshotRevision: 'changed-owner-snapshot'}));
    await expect(original.load(conversation.conversationId, first.message.messageId, {skipDetailBound: true})).rejects.toMatchObject({code: 'CURSOR_EXPIRED'});
  });
  it('keeps missing, revoked and retired detail reads as failures and never falls back to the message preview', async () => {
    const s = setup(), original = originalDetailConsumers(s.api);
    await expect(original.load(conversation.conversationId, 'owner-product-message')).rejects.toMatchObject({code: 'SYNC_NOT_READY'});
    s.conversations.getMessagePresentation.mockRejectedValueOnce(Object.assign(new Error('private owner detail denial'), {code: 'FORBIDDEN'}));
    await expect(original.load(conversation.conversationId, 'owner-product-message')).rejects.toMatchObject({code: 'FORBIDDEN'});
    let reply!: (value: unknown) => void;
    s.conversations.getMessagePresentation.mockImplementationOnce(() => new Promise(resolve => {reply = resolve;}) as any);
    const late = original.load(conversation.conversationId, 'owner-product-message');
    await vi.waitFor(() => expect(s.conversations.getMessagePresentation).toHaveBeenCalledTimes(3));
    s.revoke(); reply(snapshot(ownerMessageDetail())); await expect(late).rejects.toMatchObject({code: 'UNAUTHENTICATED'});
  });
  it('rejects malformed detail control cursors without allowing them to bypass ordinary transcript continuation rules', async () => {
    const s = setup();
    for (const cursor of [{position: 1, createdAt: 0, id: 'conversation-message:owner-product-message'},
      {position: 0, createdAt: 0, id: 'conversation-message:'}]) {
      await expect(s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId, itemPageOnly: true, itemCursor: cursor}})).rejects.toMatchObject({code: 'INVALID_ARGUMENT'});
    }
    await expect(s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId, itemCursor: {position: 0, createdAt: 0, id: 'ordinary-item'}}})).rejects.toMatchObject({code: 'CURSOR_EXPIRED'});
    expect(s.conversations.getMessagePresentation).not.toHaveBeenCalled(); expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
  });
  it('keeps an actual prefix-bearing Message ID on the ordinary SDK continuation path and preserves owner cursor rejection', async () => {
    const s = setup(), message = ownerMessageDetail().message;
    message.messageId = 'conversation-message:actual-sdk-message-id';
    s.conversations.listMessages.mockResolvedValueOnce(snapshot({items: [message], nextCursor: 'sdk-owned-opaque-continuation'}))
      .mockResolvedValueOnce(snapshot({items: [], nextCursor: null}));
    const first = await s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId, itemPageOnly: true, itemLimit: 1}}) as any;
    expect(first.data.olderCursor).toMatchObject({id: message.messageId, opaqueCursor: 'sdk-owned-opaque-continuation'});
    const request = {params: {conversationId: conversation.conversationId, itemPageOnly: true, itemLimit: 1, itemCursor: first.data.olderCursor}};
    await s.api.invoke('agent_runtime_get_conversation', request);
    expect(s.conversations.listMessages.mock.calls[1][1]).toMatchObject({runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, cursor: 'sdk-owned-opaque-continuation', limit: 1});
    expect(s.conversations.getMessagePresentation).not.toHaveBeenCalled();
    s.conversations.listMessages.mockRejectedValueOnce(Object.assign(new Error('SDK owner rejected the cursor generation'), {code: 'CURSOR_EXPIRED'}));
    await expect(s.api.invoke('agent_runtime_get_conversation', request)).rejects.toMatchObject({code: 'CURSOR_EXPIRED'});
    expect(s.conversations.getMessagePresentation).not.toHaveBeenCalled();
  });
  it('joins real resource/region metadata to authorized Runtime IDs without making up Local', async () => {
    const s = setup();
    const environments = await s.api.invoke('agent_gateway_get_environment_snapshot') as any;
    expect(environments).toEqual({ authEpoch: 3, environments: [{ desktopId: 'desktop-real', desktopName: 'My cloud desktop', regionId: 'cn-shanghai', resourceStatus: 'Running', connectionStatus: 'unknown', discoveryStatus: 'unknown' }] });
    expect(s.cloudAgents.listAgentInstances).toHaveBeenCalledWith(expect.any(Object), { agentPlatform: 'ENTERPRISE_AGENTIC_COMPUTER', queryFotaUpdate: false });
    const state = await s.api.invoke('agent_gateway_transport_get_state') as any;
    expect(state.environment).toMatchObject({ kind: 'desktop', desktop_id: 'desktop-real', region_id: 'cn-shanghai' });
    expect(state.cloudOnly).toBe(true);
  });
  it('rejects a Runtime without real desktop metadata instead of reusing Runtime ID as desktop ID', async () => {
    const s = setup(); s.cloudAgents.listAgentInstances.mockResolvedValue({ total: 0, agents: [] });
    await expect(s.api.invoke('agent_gateway_transport_get_state')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
  it('serializes environment choices and releases the previous catalog observer without publishing late snapshots', async () => {
    const s = setup(), other = { ...runtime, runtimeId: 'runtime-other', name: 'Other owner desktop' };
    s.agents.listRuntimes.mockResolvedValue(snapshot([runtime, other]));
    s.cloudAgents.listAgentInstances.mockResolvedValue({ total: 2, agents: [
      { runtimeId: runtime.runtimeId, regionId: 'cn-shanghai', runtimeResourceInfo: { resourceId: 'desktop-real', resourceName: 'First desktop', resourceStatus: 'Running' } },
      { runtimeId: other.runtimeId, regionId: 'cn-shanghai', runtimeResourceInfo: { resourceId: 'desktop-other', resourceName: 'Other desktop', resourceStatus: 'Running' } },
    ] });
    const stops = new Map<string, ReturnType<typeof vi.fn>>(), observers = new Map<string, any>();
    Object.assign(s.agents, { observeAgents: vi.fn(async (_context: unknown, request: { runtimeId: string }, observer: unknown) => {
      const stop = vi.fn(); stops.set(request.runtimeId, stop); observers.set(request.runtimeId, observer); return { unsubscribe: stop };
    }) });
    let release!: (value: unknown) => void;
    s.agents.listAgents.mockImplementation(async (_context, request) => snapshot([{ ...agent, runtimeId: request.runtimeId }]));
    s.agents.listAgents.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }) as any);
    const first = s.api.invoke('agent_gateway_select_environment', { environment: { kind: 'desktop', desktop_id: 'desktop-real', region_id: 'cn-shanghai' } });
    await vi.waitFor(() => expect(s.agents.listAgents).toHaveBeenCalledOnce());
    const second = s.api.invoke('agent_gateway_select_environment', { environment: { kind: 'desktop', desktop_id: 'desktop-other', region_id: 'cn-shanghai' } });
    expect(s.agents.listAgents).toHaveBeenCalledOnce();
    release(snapshot([agent]));
    expect(await first).toMatchObject({ environment: { desktop_id: 'desktop-real' } });
    expect(await second).toMatchObject({ environment: { desktop_id: 'desktop-other' } });
    expect(stops.get(runtime.runtimeId)).toHaveBeenCalledOnce(); expect(stops.get(other.runtimeId)).not.toHaveBeenCalled();
    const eventsBefore = s.emit.mock.calls.length;
    observers.get(runtime.runtimeId).onSnapshot(snapshot([{ ...agent, name: 'Late previous directory' }]));
    expect(s.emit.mock.calls).toHaveLength(eventsBefore);
    expect(await s.api.invoke('agent_gateway_transport_get_state')).toMatchObject({ environment: { desktop_id: 'desktop-other' } });
  });
  it('reports the physical browser Host as in-process instead of claiming native stdio or binaries', async () => {
    const s = setup(), host = await s.api.invoke('agent_runtime_host_status') as any;
    expect(host).toMatchObject({ mode: 'embedded', transport: 'in_process', lifecycleOwner: 'app', implementation: 'agentgateway', language: 'typescript', runtimeInfoName: 'browser-sdk-host' });
    expect(host).not.toHaveProperty('binaryPath'); expect(host).not.toHaveProperty('processId');
  });
  it('keeps the original Gateway workspace/cwd consumers remote without claiming managed stdio admission', async () => {
    const s = setup(), host = await s.api.invoke('agent_runtime_host_status') as any;
    const source = ts.createSourceFile('useAcpChat.ts', readFileSync(new URL('../../.cache/shell/src/hooks/useAcpChat.ts', import.meta.url), 'utf8'), ts.ScriptTarget.ES2022, true);
    let ensureWorkspace: ts.Expression | undefined, providerWorkspace: ts.Expression | undefined, managed: ts.Expression | undefined;
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'ensureWorkspaceForSend' && node.initializer && ts.isCallExpression(node.initializer)) ensureWorkspace = node.initializer.arguments[0];
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'providerWorkspace') providerWorkspace = node.initializer;
      if (ts.isBinaryExpression(node) && node.left.getText(source) === 'managedRuntimeRef.current' && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) managed = node.right;
      ts.forEachChild(node, visit);
    }; visit(source);
    if (!ensureWorkspace || !providerWorkspace || !managed) throw new Error('Original Runtime workspace consumers moved');
    const createLocal = vi.fn(async () => '/incorrect-local-workspace'), runtimeImplementationRef = { current: host.implementation };
    const callbackText = ts.transpileModule(`const callback = ${ensureWorkspace.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const ensure = new Function('assertConversationNotStale', 'conversationId', 'useChatStore', 'conversation', 'canUseLocalWorkspaceTooling',
      'runtimeImplementationRef', 'shouldPassWorkspaceToProvider', 'agent', 'composerInputTitleText', 'createManagedWorkspace', 'setConversationWorkspace', 'workspaceSnapshotInit',
      `${callbackText}; return callback;`)(() => {}, conversation.conversationId, { getState: () => ({ conversations: [] }) }, { title: 'New conversation' }, true,
        runtimeImplementationRef, () => true, {}, () => 'New conversation', createLocal, vi.fn(), vi.fn(async () => {}));
    expect(await ensure({ text: 'Hello' })).toBeNull(); expect(createLocal).not.toHaveBeenCalled();
    const cwd = new Function('runtimeImplementationRef', 'shouldPassWorkspaceToProvider', 'agent', 'currentWorkspace', `return (${providerWorkspace.getText(source)});`)
      (runtimeImplementationRef, () => true, {}, '/actual-remote-owner-workspace');
    expect(cwd).toBeNull();
    const isManaged = new Function('runtimeHost', `return (${managed.getText(source)});`)(host);
    expect(isManaged).toBe(false);
  });
  it('gets catalog and current primary identity from SDK facts without hard-coded provider routing', async () => {
    const s = setup(), catalog = await s.api.invoke('agent_runtime_list_agents') as any;
    expect(catalog.data).toHaveLength(1);
    expect(catalog.data[0]).toMatchObject({ id: agent.agentId, productId: 'product-from-sdk', availability: 'available', envType: 'cloud_desktop', envId: 'desktop-real' });
    const primary = await s.api.invoke('agent_runtime_get_agent_routing_config') as any;
    expect(primary.config.primaryAgent).toEqual({ instanceId: agent.agentId, catalogId: 'catalog-real', slug: 'slug-real' });
    expect(catalog.data[0].routing).toEqual({ role: 'primary', mode: 'direct', primaryAgentId: agent.agentId });
  });
  it('exposes model IDs, labels and the actual default model', async () => {
    const s = setup(), profile = await s.api.invoke('agent_runtime_get_agent_config', { agentId: agent.agentId }) as any;
    expect(profile.profile.models).toEqual({ currentModelId: 'model-real', availableModels: [{ id: 'model-real', label: 'Real model' }] });
    expect(profile.profile.configOptions[0]).toMatchObject({ id: 'model', currentValue: 'model-real', options: [{ value: 'model-real', label: 'Real model' }] });
  });
  it('forwards caller conversation ID through the reviewed additive SDK contract', async () => {
    const s = setup(), accepted = await s.api.invoke('agent_runtime_create_conversation', create) as any;
    expect(accepted.conversationId).toBe('caller-conversation');
    expect(s.conversations.createConversation.mock.calls[0][1]).toMatchObject({ conversationId: 'caller-conversation', runtimeId: runtime.runtimeId, agentId: agent.agentId });
    expect(s.conversations.createConversation.mock.calls[0][2]).toEqual({ mutationId: 'caller-conversation' });
  });
  it('invalidates the original sidebar index consumer after owner create, accepted send and terminal state', async () => {
    const s = setup(), schedule = vi.fn(), consumer = originalIndexConsumer(schedule);
    s.emit.mockImplementation((name, payload) => { if (name === 'shell:conversation-index-changed') consumer.receive({ payload }); });
    await s.api.invoke('agent_runtime_create_conversation', create);
    expect(consumer.state()).toMatchObject({ dirty: true, changedIds: ['caller-conversation'] });
    s.conversations.sendMessageStream.mockReturnValue(stream([{ kind: 'turn', turn: finalTurn }]));
    await s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(s.emit.mock.calls.filter(([name]) => name === 'shell:conversation-index-changed')).toHaveLength(3));
    expect(consumer.state().changedIds).toContain(conversation.conversationId); expect(schedule).toHaveBeenCalled();
    expect(s.emit.mock.calls.filter(([name]) => name === 'shell:conversation-index-changed').map(([, value]) => value.change)).toEqual(['created', 'updated', 'updated']);
  });
  it('creates/lists workspaces only on the exact selected authorized environment using owner handles', async () => {
    const s = setup(), args = { environmentId: 'desktop:cn-shanghai:desktop-real' };
    expect(await s.api.invoke('agent_gateway_create_workspace', { ...args, name: 'New work' })).toEqual({ workspaceRef: 'sdk-opaque-workspace', name: 'Owner workspace', displayPath: '/owner-controlled/workspace' });
    expect(s.resources.createWorkspace).toHaveBeenCalledWith(expect.any(Object), { runtimeId: runtime.runtimeId, name: 'New work' });
    expect(await s.api.invoke('agent_gateway_list_workspaces', args)).toEqual({ current: { workspaceRef: 'sdk-root-ref', name: 'Owner root', displayPath: '/owner-controlled' },
      entries: [{ workspaceRef: 'sdk-opaque-workspace', name: 'Owner workspace', displayPath: '/owner-controlled/workspace' }], truncated: true });
    await expect(s.api.invoke('agent_gateway_create_workspace', { environmentId: 'desktop:cn-shanghai:unauthorized', name: 'New work' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(s.resources.createWorkspace).toHaveBeenCalledOnce();
  });
  it('passes the selected opaque remote workspace into the owner conversation create request', async () => {
    const s = setup();
    await s.api.invoke('agent_runtime_create_conversation', { ...create, params: { ...create.params, extra: {
      remoteEnvironment: { environmentId: 'desktop:cn-shanghai:desktop-real', desktopId: 'desktop-real', regionId: 'cn-shanghai' },
      remoteWorkspaceSelection: { workspaceRef: 'sdk-opaque-workspace', displayPath: '/display-only-not-a-local-path' } } } });
    expect(s.conversations.createConversation.mock.calls[0][1]).toMatchObject({ workspaceId: 'sdk-opaque-workspace' });
    expect(s.conversations.createConversation.mock.calls[0][1]).not.toHaveProperty('directory');
  });
  it('preserves ordinary original Home group members, roles, title and model/responsibility intent', async () => {
    const s = setup();
    await s.api.invoke('agent_runtime_create_conversation', { ...create, params: { ...create.params, conversationRole: 'group', group: {
      title: 'Original full group title', coordinatorAgentId: agent.agentId, members: [{ agentId: agent.agentId, memberRole: 'primary_receiver', identityName: 'Coordinator name', model: 'model-real', agentCard: { description: 'Coordinator responsibility' } },
        { agentId: 'other-owner-agent', memberRole: 'participant', identityName: 'Reviewer', agentCard: { description: '' } }] } } });
    expect(s.conversations.createConversation.mock.calls[0][1]).toMatchObject({ mode: 'group', coordinatorAgentId: agent.agentId, name: 'Original full group title', members: [
      { agentId: agent.agentId, displayName: 'Coordinator name', modelId: 'model-real', responsibility: { mode: 'override', text: 'Coordinator responsibility' } },
      { agentId: 'other-owner-agent', displayName: 'Reviewer', responsibility: { mode: 'inherit' } }] });
  });
  it('rejects unsupported group cards and ambiguous repeated coordinator roles before owner create', async () => {
    const s = setup();
    for (const members of [[{ agentId: agent.agentId, agentCard: { customUnknown: true } }], [{ agentId: agent.agentId, memberRole: 'primary_receiver' }, { agentId: agent.agentId, memberRole: 'participant' }]]) {
      await expect(s.api.invoke('agent_runtime_create_conversation', { ...create, params: { ...create.params, group: { members } } })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    }
    expect(s.conversations.createConversation).not.toHaveBeenCalled();
  });
  it('rejects a create receipt that changes the caller ID', async () => {
    const s = setup(); s.conversations.createConversation.mockResolvedValue({ runtimeId: runtime.runtimeId, conversationId: 'different' });
    await expect(s.api.invoke('agent_runtime_create_conversation', create)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', outcome: 'unknown' });
  });
  it('checks optional principal, epoch and exact authorized execution target before create', async () => {
    const s = setup();
    for (const args of [{ ...create, expectedPrincipalKey: 'other' }, { ...create, expectedAuthEpoch: 2 }]) {
      await expect(s.api.invoke('agent_runtime_create_conversation', args)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    }
    await expect(s.api.invoke('agent_runtime_create_conversation', { ...create, expectedExecutionTarget: { kind: 'local' } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(s.conversations.createConversation).not.toHaveBeenCalled();
  });
  it('preserves native caller turn/message IDs and emits whole-message replacement events', async () => {
    const s = setup();
    const message = { ...conversation, messageId: 'message-real', turnId: 'caller-turn', sender: { actor: { kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId } }, position: '1', createdAt: '1700000000000' };
    s.conversations.sendMessageStream.mockReturnValue(stream([
      { kind: 'message', message: { ...message, blocks: [{ kind: 'text', text: 'Hel' }], state: 'streaming', revision: '1' } },
      { kind: 'message', message: { ...message, blocks: [{ kind: 'text', text: 'Hello' }], state: 'completed', revision: '2' } },
      { kind: 'turn', turn: finalTurn },
    ]));
    expect(await s.api.invoke('agentcore_send_conversation_message', send)).toEqual({ conversationId: conversation.conversationId, turnId: 'caller-turn' });
    await vi.waitFor(() => expect(s.emit.mock.calls.some(([name, payload]) => name === 'agentcore:chat-event' && payload.event.type === 'turn_finished')).toBe(true));
    expect(s.conversations.sendMessageStream.mock.calls[0][1]).toMatchObject({ turnId: 'caller-turn', clientMessageId: 'caller-user-message', clientCommandId: 'submission-real', inputParts: [{ kind: 'text', text: 'Hello' }] });
    expect(s.conversations.sendMessageStream.mock.calls[0][0]).toMatchObject({timeout: 3_600_000});
    const events = s.emit.mock.calls.filter(([name]) => name === 'agentcore:chat-event').map(([, payload]) => payload.event);
    expect(events.filter(event => event.type === 'assistant_message').map(event => event.content[0].text)).toEqual(['Hel', 'Hello']);
    expect(events.filter(event => event.type === 'assistant_message_delta')).toHaveLength(0);
    expect(events.filter(event => event.type === 'turn_finished')).toHaveLength(1);
  });
  it.each([false, true].flatMap(history => [false, true].flatMap(canonical =>
    ['user:caller-turn', 'caller-user-message'].map(clientId => ({ history, canonical, clientId })))))
  ('echoes admitted input once before sequenced replies with %j', async ({ history, canonical, clientId }) => {
    const s = setup();
    const base = { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn',
      createdAt: '1700000000000', revision: '1', state: 'streaming' as const };
    const reply: Message = { ...base, messageId: 'owner-reply', position: '2',
      sender: { actor: { kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId }, memberId: 'owner-member' }, blocks: [{ kind: 'text', text: 'Reply' }] };
    const checkpoints: AgentChatEvent[][] = [];
    const chunks = [
      { kind: 'message', message: reply },
      { kind: 'message', message: { ...reply, revision: '2', state: 'completed' } },
      { kind: 'turn', turn: finalTurn },
    ];
    const inputParts = [{ type: 'text', text: 'Hello' },
      { type: 'attachment', attachmentId: 'owner-attachment', name: 'fixture.txt', kind: 'file', mime: 'text/plain', size: 5 }];
    s.conversations.sendMessageStream.mockReturnValue({ ...stream([]),
      accepted: Promise.resolve({ ...await stream([]).accepted, clientMessageId: clientId }), async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) { yield chunk; checkpoints.push(s.emit.mock.calls.filter(([name]) => name === 'agentcore:chat-event').map(([, p]) => p.event)); }
    } });
    await s.api.invoke('agentcore_send_conversation_message', { ...send, clientUserMessageId: clientId, inputParts });
    await vi.waitFor(() => expect(s.emit.mock.calls.some(([, p]) => p.event?.type === 'turn_finished')).toBe(true));
    const events = s.emit.mock.calls.filter(([name]) => name === 'agentcore:chat-event').map(([, p]) => p.event);
    const seed = [...(history ? [{ kind: 'assistant_message', id: 'previous-owner-reply', turn_id: 'previous-turn', timestamp: 1699999999999,
      content: [{ type: 'text', text: 'Previous reply' }], status: 'complete', group_message_sequence: 0, _conversation_message_id: 'previous-owner-reply' }] : []),
      { kind: 'user_message', id: canonical ? 'owner-user' : 'user:caller-turn', turn_id: 'caller-turn', timestamp: 1700000000000,
      content: [{ type: 'text', text: 'Hello' }], ...(canonical
        ? { _conversation_message_id: 'owner-user', group_member_id: '__user__', group_message_sequence: 1 } : { _optimistic: true }),
      _inputParts: inputParts }] as unknown as ChatItem[];
    let items = seed;
    for (const batch of [...checkpoints, events]) {
      items = sortOriginalItems(reduceOriginalEvents(batch, seed));
      const userIndex = items.findIndex(item => item.kind === 'user_message');
      const replyIndex = items.findIndex(item => item.kind === 'assistant_message' && item.turn_id === 'caller-turn');
      if (replyIndex >= 0) expect(userIndex).toBeLessThan(replyIndex);
      expect(items.filter(item => item.kind === 'user_message')).toHaveLength(1);
    }
    expect(items.filter(item => item.kind === 'assistant_message' && item.turn_id === 'caller-turn')).toHaveLength(1);
    expect(items.find(item => item.kind === 'user_message')).toMatchObject({ id: canonical ? 'owner-user' : 'user:caller-turn',
      _inputParts: [{ type: 'text', text: 'Hello' }, { attachmentId: 'owner-attachment' }] });
    expect(items.find(item => item.kind === 'user_message')).not.toHaveProperty('_optimistic');
    expect(events.filter(e => e.type === 'user_message')).toHaveLength(1);
    expect(events.find(e => e.type === 'user_message')).not.toHaveProperty('message_id');
    expect(events.filter(e => e.type === 'custom' && e.name === 'conversation.message.upsert')
      .map(e => (e as any).payload.item.id)).toEqual(['owner-reply', 'owner-reply']);
    expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
    expect(s.conversations.sendMessageStream.mock.calls[0][1]).toMatchObject({ clientMessageId: clientId });
  });
  it('rebases a confirmed failed Turn without publishing terminal state before its lost content is read', async () => {
    const s = setup(); s.conversations.getTurn.mockResolvedValue(snapshot({ ...finalTurn, state: 'failed', errorCode: 'MODEL_FAILED' }));
    s.conversations.sendMessageStream.mockReturnValue({ ...stream([]), async *[Symbol.asyncIterator]() { throw new Error('stream failed'); } });
    await s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(s.readback.mock.calls.length > 0).toBe(true));
    expect(s.emit.mock.calls.some(([, payload]) => payload.event?.type === 'turn_finished')).toBe(false);
    expect(s.emit.mock.calls.some(([name]) => name === 'agentcore:agent-error')).toBe(false);
  });
  it('uses the original read-gap consumer without marking the Agent unavailable when stream and turn reads fail', async () => {
    const s = setup(); s.conversations.getTurn.mockRejectedValue(new Error('network unavailable'));
    const updateStatus = vi.fn(), toast = vi.fn(), listener = originalAgentErrorListener(updateStatus, toast), rebase = vi.fn(), readback = originalReadbackConsumer(rebase);
    s.readback.mockImplementation(readback);
    s.emit.mockImplementation((name, payload) => { if (name === 'agentcore:agent-error') listener(payload); });
    s.conversations.sendMessageStream.mockReturnValue({ ...stream([]), async *[Symbol.asyncIterator]() { throw new Error('stream failed'); } });
    await s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(rebase).toHaveBeenCalledWith([conversation.conversationId], {kind: 'delivery-gap'}));
    expect(toast).not.toHaveBeenCalled(); expect(updateStatus).not.toHaveBeenCalled();
    expect(s.api.inspectRecovery()).toEqual([expect.objectContaining({conversationId: conversation.conversationId, turnId: 'caller-turn', source: 'turn_read', errorCode: 'UNKNOWN', readbacks: 1})]);
    expect(s.emit.mock.calls.some(([, payload]) => payload.event?.type === 'turn_finished')).toBe(false);
    expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
  });
  it('maps a temporary recovery observer error to the original read-gap path while keeping SDK subscriptions', async () => {
    const s = setup(), rebase = vi.fn(), listener = originalReadbackConsumer(rebase), updateStatus = vi.fn(), toast = vi.fn();
    const agentError = originalAgentErrorListener(updateStatus, toast);
    s.readback.mockImplementation(listener);
    s.emit.mockImplementation((name, payload) => {if(name === 'agentcore:agent-error') agentError(payload);});
    const base = (await s.conversations.getConversationHistorySnapshot({}, {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId})).data;
    s.conversations.getConversationHistorySnapshot.mockResolvedValue(snapshot({...base, turns: [{...base.turns[0], id: 'caller-turn', status: 'active'}]}));
    s.conversations.getTurn.mockResolvedValue(snapshot({...finalTurn, state: 'active'}));
    let observer: any; const stop = vi.fn();
    s.conversations.observeTurn.mockImplementation(async (_ctx, _ref, value) => {observer = value; return {unsubscribe: stop};});
    await s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId}});
    await vi.waitFor(() => expect(observer).toBeDefined());
    observer.onError(Object.assign(new Error('Transient read'), {code: 'SYNC_NOT_READY'}));
    expect(rebase).toHaveBeenCalledOnce(); expect(stop).not.toHaveBeenCalled();
    expect(updateStatus).not.toHaveBeenCalled(); expect(toast).not.toHaveBeenCalled();
    expect(s.api.inspectRecovery()).toEqual([expect.objectContaining({source: 'observer', errorCode: 'SYNC_NOT_READY', readbacks: 1})]);
    s.api.reset(); expect(stop).toHaveBeenCalledOnce();
  });
  it('keeps observing the same owner after an active stream ends and rejects a foreign Turn read', async () => {
    for (const foreign of [false, true]) {
      const s = setup();
      s.conversations.getTurn.mockResolvedValue(snapshot({...finalTurn, state: 'active', ...(foreign ? {runtimeId: 'foreign-runtime'} : {})}));
      s.conversations.sendMessageStream.mockReturnValue({...stream([]), async *[Symbol.asyncIterator]() {throw Object.assign(new Error('Read disconnected'), {code: 'TIMEOUT'});}});
      await s.api.invoke('agentcore_send_conversation_message', send);
      await vi.waitFor(() => expect(s.readback.mock.calls.length > 0).toBe(true));
      expect(s.emit.mock.calls.some(([name,payload]) => name === 'agentcore:agent-error' || payload.event?.type === 'turn_finished')).toBe(false);
      expect(s.conversations.observeTurn).toHaveBeenCalledTimes(foreign ? 0 : 1);
      expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
      s.api.reset();
    }
  });
  it('keeps interleaved message identities and final revision monotonic in the original Shell reducer', async () => {
    const s = setup();
    const message: Message = { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn',
      messageId: 'm1', sender: { actor: { kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId } },
      blocks: [{ kind: 'text', text: 'draft one' }], state: 'streaming', revision: '1', position: '1', createdAt: '1700000000000' };
    s.conversations.sendMessageStream.mockReturnValue(stream([
      { kind: 'message', message },
      { kind: 'message', message: { ...message, messageId: 'm2', position: '2', blocks: [{ kind: 'text', text: 'draft two' }] } },
      { kind: 'message', message: { ...message, blocks: [{ kind: 'text', text: 'final one' }], state: 'completed', revision: '3' } },
      // A terminal snapshot must not be reopened by a stale replay or raw tail.
      { kind: 'message', message: { ...message, blocks: [{ kind: 'text', text: 'stale one' }], revision: '2' } },
      { kind: 'text.replace', messageId: 'm1', turnId: 'caller-turn', content: 'late old raw replacement', sequence: '4', itemId: 'tail' },
      { kind: 'message', message: { ...message, messageId: 'm2', position: '2', blocks: [{ kind: 'text', text: 'final two' }], state: 'completed', revision: '3' } },
      { kind: 'turn', turn: finalTurn },
    ]));
    await s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(s.emit.mock.calls.some(([, payload]) => payload.event?.type === 'turn_finished')).toBe(true));
    const events = s.emit.mock.calls.filter(([name]) => name === 'agentcore:chat-event').map(([, payload]) => payload.event);
    const items = reduceOriginalEvents(events).filter(item => item.kind === 'assistant_message');
    expect(items.map(item => ({ id: item._messageId, content: item.content, status: item.status }))).toEqual([
      { id: 'm1', content: [{ type: 'text', text: 'final one' }], status: 'complete' },
      { id: 'm2', content: [{ type: 'text', text: 'final two' }], status: 'complete' },
    ]);
    expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
  });
  it('does not submit a second message while the first SDK acceptance is pending', async () => {
    const s = setup(); let accept!: (value: unknown) => void;
    const active = stream([]); active.accepted = new Promise(resolve => { accept = resolve; }) as any;
    s.conversations.sendMessageStream.mockReturnValue(active);
    const first = s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce());
    expect(s.emit.mock.calls.some(([, payload]) => payload.event?.type === 'user_message')).toBe(false);
    await expect(s.api.invoke('agentcore_send_conversation_message', { ...send, turnId: 'second-turn' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
    accept({ runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn', clientMessageId: 'caller-user-message', messageId: 'message-real' });
    await first;
  });
  it.each([{ runtimeId: 'foreign-runtime' }, { clientMessageId: '' }, { clientMessageId: undefined }])('does not echo input from an invalid SDK admission receipt: %j', async patch => {
    const s = setup(), accepted = await stream([]).accepted;
    s.conversations.sendMessageStream.mockReturnValue({ ...stream([]), accepted: Promise.resolve({ ...accepted, ...patch }) });
    await expect(s.api.invoke('agentcore_send_conversation_message', send)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', outcome: 'unknown' });
    expect(s.emit.mock.calls.some(([, payload]) => payload.event?.type === 'user_message')).toBe(false);
    expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
  });
  it('requires exact public conversation readiness before configuration mutations or first send', async () => {
    const s = setup(); s.conversations.syncConversation.mockResolvedValue({ state: 'initializing' });
    await expect(s.api.invoke('agentcore_send_conversation_message', send)).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    await expect(s.api.invoke('agentcore_set_conversation_config_option', { conversationId: conversation.conversationId, optionId: 'runtime.permissionPreset', value: 'ask' })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    expect(s.conversations.setConversationConfigOption).not.toHaveBeenCalled(); expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
    s.conversations.syncConversation.mockResolvedValue({ state: 'ready' });
    await s.api.invoke('agentcore_set_conversation_config_option', { conversationId: conversation.conversationId, optionId: 'runtime.permissionPreset', value: 'ask' });
    expect(s.conversations.syncConversation.mock.invocationCallOrder.at(-1)!).toBeLessThan(s.conversations.setConversationConfigOption.mock.invocationCallOrder[0]);
    s.conversations.sendMessageStream.mockReturnValue(stream([]));
    await s.api.invoke('agentcore_send_conversation_message', send);
    expect(s.conversations.syncConversation.mock.invocationCallOrder.at(-1)!).toBeLessThan(s.conversations.sendMessageStream.mock.invocationCallOrder[0]);
  });
  it.each(['resolveConversationRead', 'syncConversation', 'observeInteractions', 'setConversationConfigOption', 'getConversationSummary', 'observeLiveProcess'] as const)
  ('proves message non-submission when the SDK %s prerequisite fails, retaining its actual outcome', async method => {
    const s = setup();
    const original = Object.assign(new Error('private SDK prerequisite failure'), {code: 'PROTOCOL_ERROR', outcome: 'unknown'});
    s.conversations[method].mockRejectedValueOnce(original);
    let failure: unknown;
    try { await s.api.invoke('agentcore_send_conversation_message', {...send, config: [{id: 'model', currentValue: 'model-real'}]}); }
    catch (error) {failure = error;}
    expect(failure).toMatchObject({code: 'PROTOCOL_ERROR', outcome: 'unknown', cause: original});
    expect(original.outcome).toBe('unknown');
    expect(nativeRuntimeFailure(failure)).toMatchObject({code: 'runtime.protocol_mismatch', detail: {admissionPhase: 'notSubmitted'}});
    expect(JSON.stringify(nativeRuntimeFailure(failure))).not.toContain('private SDK prerequisite failure');
    expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
    if (method === 'setConversationConfigOption') expect(s.conversations.setConversationConfigOption).toHaveBeenCalledOnce();
    const failedStage = {resolveConversationRead: 'reference', syncConversation: 'sync', observeInteractions: 'interactions', setConversationConfigOption: 'setconfig', getConversationSummary: 'summary', observeLiveProcess: 'process'}[method];
    expect(s.api.inspectOperations()[0]).toMatchObject({stage: 'error', failedStage, errorCode: 'PROTOCOL_ERROR'});
    // The handler releases its local submission slot. A later explicit intent
    // can be admitted; this invocation never retries the failed prerequisite.
    s.conversations.sendMessageStream.mockReturnValue(stream([]));
    await s.api.invoke('agentcore_send_conversation_message', send);
    expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
  });
  it.each(['constructor', 'accepted', 'accepted-identity', 'accepted-publication'] as const)
  ('never forwards a reused preflight marker after the SDK %s boundary', async boundary => {
    const s = setup(), reused = adapterRuntimeError('SYNC_NOT_READY', 'old command private failure', 'not_started');
    if (boundary === 'constructor') s.conversations.sendMessageStream.mockImplementationOnce(() => {throw reused;});
    else if (boundary === 'accepted') s.conversations.sendMessageStream.mockReturnValue({...stream([]), accepted: Promise.reject(reused)});
    else if (boundary === 'accepted-identity') s.conversations.sendMessageStream.mockReturnValue({...stream([]), accepted: Promise.resolve({...await stream([]).accepted, turnId: 'wrong-owner-turn'})});
    else {
      s.conversations.sendMessageStream.mockReturnValue(stream([]));
      s.emit.mockImplementation((name, value) => {if (name === 'agentcore:chat-event' && value.event?.type === 'turn_started') throw reused;});
    }
    let failure: unknown;
    try {await s.api.invoke('agentcore_send_conversation_message', send);} catch (error) {failure = error;}
    expect(failure).toBeDefined();
    expect(nativeRuntimeFailure(failure)).not.toHaveProperty('detail.admissionPhase');
    expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
    expect(s.emit.mock.calls.some(([, value]) => value.event?.type === 'turn_finished')).toBe(false);
  });
  it('exposes only bounded, expiring await-stage metadata including original pre-send configuration', async () => {
    const s = setup(); let finish!: (value: unknown) => void;
    s.conversations.setConversationConfigOption.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }) as any);
    const pending = s.api.invoke('agentcore_set_conversation_config_option', { conversationId: conversation.conversationId, optionId: 'runtime.permissionPreset', value: 'ask' });
    await vi.waitFor(() => expect(s.api.inspectOperations()[0]).toMatchObject({ command: 'agentcore_set_conversation_config_option', conversationId: conversation.conversationId, stage: 'mutation', optionId: 'runtime.permissionPreset' }));
    expect(s.api.inspectOperations()[0]).not.toHaveProperty('value'); expect(s.api.inspectOperations()[0]).not.toHaveProperty('password');
    finish({ runtimeId: runtime.runtimeId, conversationId: conversation.conversationId }); await pending;
    expect(s.api.inspectOperations()[0].stage).toBe('done');
    for (let i = 0; i < 34; i++) await s.api.invoke('agentcore_set_conversation_config_option', { conversationId: conversation.conversationId, optionId: 'runtime.permissionPreset', value: 'ask' });
    expect(s.api.inspectOperations()).toHaveLength(32);
    const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now + 300001);
    try { expect(s.api.inspectOperations()).toEqual([]); } finally { clock.mockRestore(); }
    s.revoke(); expect(s.api.inspectOperations()).toEqual([]);
  });
  it('uses account reads even when the execution Runtime directory is empty', async () => {
    const s = setup(); s.agents.listRuntimes.mockResolvedValue(snapshot([]));
    const page = await s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'hydrate', conversationKind: 'standard', conversationRole: 'primary' } }) as any;
    expect(s.conversations.listConversations).toHaveBeenCalledOnce();
    expect(s.conversations.listConversations.mock.calls[0][1]).not.toHaveProperty('runtimeId');
    expect(page.data[0].id).toBe(conversation.conversationId);
    expect(page.data[0]).toMatchObject({ createdAt: 1699999900000, updatedAt: 1700000000000, runtimeAgentId: 'carrier-from-gateway' });
    expect(page.projection).toMatchObject(projection);
  });
  it('preserves cache partial/stale metadata rather than claiming an empty complete history', async () => {
    const s = setup(); s.conversations.listConversations.mockResolvedValue(snapshot({ items: [], nextCursor: null }, { phase: 'stale', coverage: 'partial' }));
    const page = await s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'hydrate' } }) as any;
    expect(page.projection).toMatchObject({ phase: 'stale', coverage: 'partial' });
  });
  it('reads cold pinned history from the explicit owner index even when the account transcript cache is empty', async () => {
    const s = setup(), pinned = { ...conversation, pinned: true };
    s.conversations.listConversations.mockResolvedValue(snapshot({ items: [], nextCursor: null }, { phase: 'stale', coverage: 'partial' }));
    s.conversations.listSidebarConversations.mockResolvedValue(snapshot({ items: [pinned], nextCursor: null }));
    const result = await s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-cold', pinned: true,
      archived: false, conversationKind: 'standard', conversationRole: 'primary' } }) as any;
    expect(result.data).toMatchObject([{ id: conversation.conversationId, pinned: true }]);
    expect(result.data[0]).not.toHaveProperty('sortOrder');
    expect(s.conversations.listSidebarConversations).toHaveBeenCalledWith(expect.any(Object), {
      runtimeId: runtime.runtimeId, archive: 'active', pin: 'pinned', order: 'activity', category: 'standard', limit: 100 });
    expect(result.sdkSourceProjections).toEqual([{ runtimeId: runtime.runtimeId, projection }]);
    expect(s.conversations.listConversations).not.toHaveBeenCalled();
    expect(s.conversations.syncConversation).not.toHaveBeenCalled(); expect(s.conversations.listMessages).not.toHaveBeenCalled();
    expect(s.conversations.getConversationSummary).not.toHaveBeenCalled();
  });
  it('merges every authorized Runtime and owner page before applying the original activity/ID keyset', async () => {
    const s = setup(), other = { ...runtime, runtimeId: 'runtime-other' };
    s.agents.listRuntimes.mockResolvedValue(snapshot([runtime, other]));
    const row = (id: string, time: number, source = runtime.runtimeId): Conversation => ({ ...conversation, runtimeId: source,
      conversationId: id, pinned: true, lastActivityAt: String(time) });
    s.conversations.listSidebarConversations.mockImplementation(async (_context, raw) => {
      const req = raw as { runtimeId: string; cursor?: string };
      if (req.runtimeId === runtime.runtimeId) return snapshot(req.cursor
        ? { items: [row('a', 100), row('z', 10)], nextCursor: null }
        : { items: [row('b', 100)], nextCursor: 'owner-only-next' });
      // The second index source may return the SDK-resolved first Runtime owner.
      return snapshot({ items: [row('a', 100), row('c', 100, other.runtimeId), row('d', 90, other.runtimeId)], nextCursor: null });
    });
    const params = { requestId: 'pinned-merged', pinned: true, limit: 2 };
    const first = await s.api.invoke('agent_runtime_list_conversations', { params }) as any;
    expect(first.data.map((item: any) => item.id)).toEqual(['a', 'b']);
    expect(first.nextCursor).toEqual({ lastActivityAt: 100, conversationId: 'b' });
    const second = await s.api.invoke('agent_runtime_list_conversations', { params: { ...params, cursor: first.nextCursor } }) as any;
    expect(second.data.map((item: any) => item.id)).toEqual(['c', 'd']);
    expect(second.nextCursor).toEqual({ lastActivityAt: 90, conversationId: 'd' });
    const third = await s.api.invoke('agent_runtime_list_conversations', { params: { ...params, cursor: second.nextCursor } }) as any;
    expect(third.data.map((item: any) => item.id)).toEqual(['z']); expect(third).not.toHaveProperty('nextCursor');
    const requests = s.conversations.listSidebarConversations.mock.calls.map(([, value]) => value as any);
    expect(requests).toHaveLength(9);
    expect(requests.filter(req => req.runtimeId === other.runtimeId)).toHaveLength(3);
    expect(requests.filter(req => req.cursor).map(req => req.cursor)).toEqual(['owner-only-next', 'owner-only-next', 'owner-only-next']);
    expect(s.conversations.syncConversation).not.toHaveBeenCalled(); expect(s.conversations.listMessages).not.toHaveBeenCalled();
  });
  it.each([{ phase: 'stale', coverage: 'complete' }, { phase: 'ready', coverage: 'partial' }])('rejects a nonfresh pinned owner page rather than returning an incomplete merged list %#', async stale => {
    const s = setup(), other = { ...runtime, runtimeId: 'runtime-other' };
    s.agents.listRuntimes.mockResolvedValue(snapshot([runtime, other]));
    s.conversations.listSidebarConversations.mockImplementation(async (_context, raw) => {
      const req = raw as { runtimeId: string };
      return snapshot({ items: [{ ...conversation, runtimeId: req.runtimeId, conversationId: req.runtimeId, pinned: true }], nextCursor: null }, req.runtimeId === other.runtimeId ? stale : {});
    });
    await expect(s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-stale', pinned: true } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    expect(s.conversations.listConversations).not.toHaveBeenCalled();
  });
  it('fences pinned owner cursor loops, changing generations and conflicting duplicate facts', async () => {
    const loop = setup(); loop.conversations.listSidebarConversations.mockResolvedValue(snapshot({ items: [], nextCursor: 'repeated' }));
    await expect(loop.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-loop', pinned: true } })).rejects.toMatchObject({ code: 'CURSOR_EXPIRED' });
    expect(loop.conversations.listSidebarConversations).toHaveBeenCalledTimes(2);
    const generation = setup(); generation.conversations.listSidebarConversations.mockResolvedValueOnce(snapshot({ items: [], nextCursor: 'owner-next' }))
      .mockResolvedValueOnce(snapshot({ items: [], nextCursor: null }, { generation: 'changed-owner-generation' }));
    await expect(generation.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-generation', pinned: true } })).rejects.toMatchObject({ code: 'CURSOR_EXPIRED' });
    const conflict = setup(), other = { ...runtime, runtimeId: 'runtime-other' };
    conflict.agents.listRuntimes.mockResolvedValue(snapshot([runtime, other]));
    conflict.conversations.listSidebarConversations.mockImplementation(async (_context, raw) => {
      const req = raw as { runtimeId: string }; return snapshot({ items: [{ ...conversation, pinned: true, runtimeId: req.runtimeId,
        name: req.runtimeId === other.runtimeId ? 'Conflicting owner title' : conversation.name }], nextCursor: null });
    });
    await expect(conflict.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-conflict', pinned: true } })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('does not merge visually identical pinned DTOs with different SDK owners when environment provenance is absent', async () => {
    const s = setup(), other = { ...runtime, runtimeId: 'runtime-other' };
    s.agents.listRuntimes.mockResolvedValue(snapshot([runtime, other]));
    s.conversations.listSidebarConversations.mockImplementation(async (_context, raw) => {
      const req = raw as { runtimeId: string }; return snapshot({ items: [{ ...conversation, pinned: true, runtimeId: req.runtimeId,
        presentation: { kind: 'standard', visibleInSidebar: true } }], nextCursor: null });
    });
    await expect(s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-owner-conflict', pinned: true } })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('shares one bounded read deadline across pinned sources and stops after a late owner page', async () => {
    const s = setup(), start = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    s.agents.listRuntimes.mockResolvedValue(snapshot([runtime, { ...runtime, runtimeId: 'runtime-other' }, { ...runtime, runtimeId: 'runtime-third' }]));
    let pages = 0;
    s.conversations.listSidebarConversations.mockImplementation(async () => {
      clock.mockReturnValue(start + (++pages === 1 ? 40000 : 61000));
      return snapshot({ items: [], nextCursor: null });
    });
    try {
      await expect(s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-deadline', pinned: true } })).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(s.conversations.listSidebarConversations).toHaveBeenCalledTimes(2);
      expect(s.conversations.listSidebarConversations.mock.calls.map(([context]) => (context as { timeout: number }).timeout)).toEqual([60000, 20000]);
      expect(s.conversations.syncConversation).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  });
  it('rejects mismatched pinned source identities and incomplete queries at the fixed page budget', async () => {
    const foreign = setup(); foreign.conversations.listSidebarConversations.mockResolvedValue(snapshot({ items: [{ ...conversation, pinned: true, runtimeId: 'foreign-runtime' }], nextCursor: null }));
    await expect(foreign.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-foreign', pinned: true } })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    const bounded = setup(); let count = 0;
    bounded.conversations.listSidebarConversations.mockImplementation(async () => snapshot({ items: [], nextCursor: `owner-${++count}` }));
    await expect(bounded.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-budget', pinned: true } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    expect(bounded.conversations.listSidebarConversations).toHaveBeenCalledTimes(20);
  });
  it('retains authorized account-cache pinned reads and their stale marker when no Runtime can serve an index', async () => {
    const s = setup(); s.agents.listRuntimes.mockResolvedValue(snapshot([]));
    s.conversations.listConversations.mockResolvedValue(snapshot({ items: [{ ...conversation, pinned: true }], nextCursor: null }, { phase: 'stale', coverage: 'partial' }));
    const result = await s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-account-cache', pinned: true } }) as any;
    expect(result.data[0].id).toBe(conversation.conversationId); expect(result.projection).toMatchObject({ phase: 'stale', coverage: 'partial' });
    expect(s.conversations.listConversations.mock.calls[0][1]).toMatchObject({ pin: 'pinned', order: 'activity' });
    expect(s.conversations.listSidebarConversations).not.toHaveBeenCalled();
  });
  it.each([undefined, false, true])('reads cold archived owner rows with the original optional pin filter %s', async pinned => {
    const s = setup(), archived = { ...conversation, archived: true, pinned: pinned === true };
    s.conversations.listConversations.mockResolvedValue(snapshot({ items: [], nextCursor: null }, { phase: 'stale', coverage: 'partial' }));
    s.conversations.listSidebarConversations.mockResolvedValue(snapshot({ items: [archived], nextCursor: null }));
    const result = await s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'cold-archived', archived: true,
      ...(pinned === undefined ? {} : { pinned }) } }) as any;
    expect(result.data[0]).toMatchObject({ id: conversation.conversationId, archived: true, pinned: pinned === true });
    expect(s.conversations.listSidebarConversations).toHaveBeenCalledWith(expect.any(Object), { runtimeId: runtime.runtimeId,
      archive: 'archived', pin: pinned === undefined ? 'all' : pinned ? 'pinned' : 'unpinned', order: 'activity', limit: 100 });
    expect(s.conversations.listConversations).not.toHaveBeenCalled(); expect(s.conversations.syncConversation).not.toHaveBeenCalled(); expect(s.conversations.listMessages).not.toHaveBeenCalled();
  });
  it('preserves the original public Agent membership filter instead of approximating it with the cold row coordinator', async () => {
    const s = setup(); s.conversations.listConversations.mockResolvedValue(snapshot({ items: [{ ...conversation, pinned: true,
      mode: 'group', conversationRole: 'group', agentId: 'actual-coordinator' }], nextCursor: null }, { coverage: 'partial' }));
    const result = await s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'pinned-member-filter', pinned: true,
      agentId: 'actual-participant', conversationRole: 'group' } }) as any;
    expect(result.data[0]).toMatchObject({ id: conversation.conversationId, agentId: 'actual-coordinator' });
    expect(result.projection.coverage).toBe('partial');
    expect(s.conversations.listConversations.mock.calls[0][1]).toMatchObject({ agentId: 'actual-participant', pin: 'pinned' });
    expect(s.conversations.listSidebarConversations).not.toHaveBeenCalled();
  });
  it('retains legacy nonstandard archived categories without querying the standard-only owner index', async () => {
    const s = setup();
    s.conversations.listConversations.mockResolvedValue(snapshot({ items: [{ ...conversation, archived: true,
      presentation: { ...conversation.presentation!, kind: 'cron' as any } }], nextCursor: null }));
    const result = await s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'legacy-archived-cron', archived: true, conversationKind: 'cron' } }) as any;
    expect(result.data[0]).toMatchObject({ id: conversation.conversationId, archived: true, conversationKind: 'cron' });
    expect(s.conversations.listSidebarConversations).not.toHaveBeenCalled();
    expect(s.conversations.listConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ archive: 'archived' }));
  });
  it('uses the SDK authoritative sidebar aggregation and keeps group keys/cursors opaque', async () => {
    const s = setup();
    const page = await s.api.invoke('agent_runtime_list_sidebar_groups', { params: { dimension: 'computer', limit: 10,
      appConversationOnlyAgentIds: ['caller-configured-hook'], search: 'history', cursor: 'sdk-continuation-input' } }) as any;
    expect(s.conversations.listConversationGroups).toHaveBeenCalledWith(expect.any(Object), {
      runtimeId: runtime.runtimeId, archive: 'active', pin: 'unpinned', category: 'standard', dimension: 'computer', limit: 10,
      appConversationOnlyAgentIds: ['caller-configured-hook'], groupSearch: 'history', cursor: 'sdk-continuation-input' });
    expect(page.groups).toEqual([{ key: 'sdk-owner-opaque-group', kind: 'computer', name: 'Persisted history computer', count: 12,
      lastActivityAt: 1700000000000, environmentId: 'persisted-other-computer', environmentType: 'cloud_desktop', environmentName: 'Persisted history computer' }]);
    expect(page.nextCursor).toBe('sdk-owner-group-cursor'); expect(page.sdkProjection).toMatchObject(projection);
    // The directory-serving Runtime is not asserted to be the grouped computer.
    expect(page.groups[0].environmentId).not.toBe('desktop-real');
  });
  it('reads sidebar rows with the exact SDK group/cursor and pre-pagination visibility filter', async () => {
    const s = setup();
    const page = await s.api.invoke('agent_runtime_list_sidebar_conversations', { params: { dimension: 'computer', groupKey: 'sdk-owner-opaque-group', cursor: 'sdk-row-input', limit: 5,
      appConversationOnlyAgentIds: ['caller-configured-hook'], titleQuery: 'literal_%' } }) as any;
    expect(s.conversations.listSidebarConversations).toHaveBeenCalledWith(expect.any(Object), {
      runtimeId: runtime.runtimeId, archive: 'active', pin: 'unpinned', category: 'standard', titleQuery: 'literal_%', appConversationOnlyAgentIds: ['caller-configured-hook'],
      group: { dimension: 'computer', groupKey: 'sdk-owner-opaque-group' }, cursor: 'sdk-row-input', limit: 5 });
    expect(page.data[0].id).toBe(conversation.conversationId); expect(page.nextCursor).toBe('sdk-owner-row-cursor');
  });
  it('displays the explicit owner-local computer category as its authorized cloud desktop without changing its owner key', async () => {
    const s = setup();
    s.conversations.listConversationGroups.mockResolvedValue(snapshot({ items: [{ groupKey: 'opaque-owner-local-group', kind: 'computer',
      displayName: 'local', count: 7, countAccuracy: 'exact', lastActivityAt: '1700000000000', runtimeId: runtime.runtimeId,
      environmentType: 'local', environmentId: 'local' }], nextCursor: 'owner-cursor' }));
    const page = await s.api.invoke('agent_runtime_list_sidebar_groups', { params: { dimension: 'computer' } }) as any;
    expect(page.groups[0]).toMatchObject({ key: 'opaque-owner-local-group', environmentType: 'cloud_desktop', environmentId: 'desktop-real',
      name: 'My cloud desktop', environmentName: 'My cloud desktop', count: 7 });
    expect(page.nextCursor).toBe('owner-cursor');
    await s.api.invoke('agent_runtime_list_sidebar_conversations', { params: { dimension: 'computer', groupKey: page.groups[0].key } });
    expect((s.conversations.listSidebarConversations.mock.calls[0][1] as any).group).toEqual({ dimension: 'computer', groupKey: 'opaque-owner-local-group' });
  });
  it('keeps local-looking unknown/foreign index groups and missing conversation provenance unchanged', async () => {
    const s = setup();
    s.conversations.listConversationGroups.mockResolvedValue(snapshot({ items: [{ groupKey: 'foreign-key', kind: 'computer', displayName: 'Foreign source',
      count: 2, countAccuracy: 'exact', lastActivityAt: '1700000000000', runtimeId: 'unmapped-controller', environmentType: 'local', environmentId: 'local' }], nextCursor: null }));
    const page = await s.api.invoke('agent_runtime_list_sidebar_groups', { params: { dimension: 'computer' } }) as any;
    expect(page.groups[0]).toMatchObject({ environmentType: 'local', environmentId: 'local', name: 'Foreign source' });
    s.conversations.listSidebarConversations.mockResolvedValue(snapshot({ items: [{ ...conversation, presentation: { kind: 'standard', visibleInSidebar: true } }], nextCursor: null }));
    const rows = await s.api.invoke('agent_runtime_list_sidebar_conversations', { params: {} }) as any;
    expect(rows.data[0]).not.toHaveProperty('environmentType');
  });
  it('does not represent partial sidebar cache counts or an empty cache as authoritative history', async () => {
    const s = setup(); s.agents.listRuntimes.mockResolvedValue(snapshot([]));
    s.conversations.listConversationGroups.mockResolvedValue(snapshot({ items: [], nextCursor: null }, { phase: 'stale', coverage: 'partial' }));
    await expect(s.api.invoke('agent_runtime_list_sidebar_groups', { params: { dimension: 'computer' } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    expect(s.conversations.listConversationGroups.mock.calls[0][1]).not.toHaveProperty('runtimeId');
  });
  it('does not relabel persisted history from another computer with the serving Runtime desktop', async () => {
    const s = setup(); s.conversations.listSidebarConversations.mockResolvedValue(snapshot({ items: [{ ...conversation,
      presentation: { ...conversation.presentation!, environmentId: 'remote-owner-environment', environmentName: 'Original history computer' } }], nextCursor: null }));
    const page = await s.api.invoke('agent_runtime_list_sidebar_conversations', { params: {} }) as any;
    expect(page.data[0]).toMatchObject({ environmentId: 'remote-owner-environment', environmentName: 'Original history computer' });
    expect(page.data[0]).not.toHaveProperty('environmentType');
  });
  it('explicitly rejects unsupported sidebar categories, dimensions, display filters and label searches', async () => {
    const s = setup();
    for (const params of [{ dimension: 'project' }, { dimension: 'computer', dataScope: 'remote_account' }, { dimension: 'computer', labelMatches: ['local'] }]) {
      await expect(s.api.invoke('agent_runtime_list_sidebar_groups', { params })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    }
    await expect(s.api.invoke('agent_runtime_list_sidebar_conversations', { params: { conversationKind: 'cron' } })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(s.conversations.listConversationGroups).not.toHaveBeenCalled(); expect(s.conversations.listSidebarConversations).not.toHaveBeenCalled();
  });
  it('leaves absent Gateway timestamps/carrier unknown instead of inventing zero or agentId', async () => {
    const s = setup();
    const { createdAt: _created, updatedAt: _updated, runtimeAgentId: _carrier, ...unknownMetadata } = conversation;
    s.conversations.listConversations.mockResolvedValue(snapshot({ items: [unknownMetadata], nextCursor: null }));
    const page = await s.api.invoke('agent_runtime_list_conversations', { params: { requestId: 'hydrate' } }) as any;
    expect(page.data[0]).not.toHaveProperty('createdAt'); expect(page.data[0]).not.toHaveProperty('updatedAt'); expect(page.data[0]).not.toHaveProperty('runtimeAgentId');
  });
  it('marks a fresh transcript with native readProjection null, keeping SDK metadata separate', async () => {
    const s = setup(), value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } }) as any;
    expect(value.data.extra.readProjection).toBeNull(); expect(value.data.extra.sdkProjection).toMatchObject(projection);
  });
  it('restores persisted model, permission and thinking selections through the original record converter', async () => {
    const s = setup();
    s.agents.getAgentModelCatalog.mockResolvedValue(snapshot({ defaultModelId: 'different-default', models: [
      { modelId: 'model-real', name: 'Real model', available: true, revision: '1' },
      { modelId: 'different-default', name: 'Another default', available: true, revision: '1' }] }));
    const value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } }) as any;
    const restored = restoreOriginalRecord(value.data);
    expect(restored.models.currentModelId).toBe('model-real');
    expect(restored.models.availableModels.map((model: any) => model.id)).toEqual(['model-real', 'different-default']);
    expect(restored.configOptions.find((option: any) => option.id === 'runtime.permissionPreset').currentValue).toBe('ask');
    expect(restored.configOptions.find((option: any) => option.id === 'runtime.thinkingLevel').currentValue).toBe('medium');
    expect(value.data.extra.sdkConfiguration.persisted.data.application).toBe('unknown');
    expect(value.data.extra.readProjection).toBeNull();
  });
  it('restores historical executor name and product through the unchanged scoped Shell resolver', async () => {
    const s = setup();
    const catalog = { ...agent, sourceEnvironment: { type: 'local' as const, id: 'owner-hostname' } };
    s.agents.listAgents.mockResolvedValue(snapshot([catalog]));
    const base = (await s.conversations.getConversationHistorySnapshot({}, {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId})).data;
    const raw = { ...base.turns[0], agentId: agent.agentId, environmentType: 'local', environmentId: 'owner-hostname' };
    s.conversations.getConversationHistorySnapshot.mockResolvedValue(snapshot({...base, turns: [raw]}));
    const value = await s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId}}) as any;
    expect(value.data.turns[0]).toEqual({...raw, environmentType: 'cloud_desktop', environmentId: 'desktop-real'});
    expect(raw.environmentType).toBe('local');
    expect(value.data.extra.sdkTurnSourceEnvironments).toEqual([{turnId: raw.id, runtimeId: runtime.runtimeId, environmentType: 'local', environmentId: 'owner-hostname'}]);
    const restored = restoreOriginalRecord(value.data);
    const descriptors = (await s.api.invoke('agent_runtime_list_agents') as any).data;
    const identity = originalTurnIdentity(descriptors.map(originalDescriptor), restored, raw.id);
    expect(identity.name).toBe(agent.name);
    expect(identity.productId).toBe(agent.presentation.productId);
    expect(identity.allowBundledIcon).not.toBe(false);
  });
  it('keeps source scopes when the owner catalog is incomplete and fences identity reads on logout', async () => {
    const s = setup();
    const base = (await s.conversations.getConversationHistorySnapshot({}, {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId})).data;
    const raw = {...base.turns[0], agentId: agent.agentId, environmentType: 'local', environmentId: 'owner-hostname'};
    s.conversations.getConversationHistorySnapshot.mockResolvedValue(snapshot({...base, turns: [raw]}));
    s.agents.listAgents.mockResolvedValue({...snapshot([{...agent, sourceEnvironment: {type: 'local', id: 'owner-hostname'}}]), projection: {...snapshot([]).projection, coverage: 'partial'}} as any);
    const value = await s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId, itemLimit: 0}}) as any;
    expect(value.data.turns).toEqual([raw]);
    expect(value.data.extra.sdkTurnSourceEnvironments).toBeUndefined();
    s.agents.listAgents.mockImplementation(async () => {s.revoke(); return snapshot([agent]);});
    await expect(s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId, itemLimit: 0}})).rejects.toMatchObject({code: 'UNAUTHENTICATED'});
  });
  it('keeps readable owner history when optional identity catalog reads fail, but propagates cancellation', async () => {
    for (const code of ['TIMEOUT', 'STORAGE_UNAVAILABLE', 'PROTOCOL_ERROR']) {
      for (const itemLimit of [undefined, 0]) {
        const s = setup();
        const base = (await s.conversations.getConversationHistorySnapshot({}, {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId})).data;
        const raw = {...base.turns[0], agentId: agent.agentId, environmentType: 'local', environmentId: 'owner-hostname'};
        s.conversations.getConversationHistorySnapshot.mockResolvedValue(snapshot({...base, turns: [raw]}));
        s.agents.listAgents.mockRejectedValue(Object.assign(new Error('Optional identity catalog unavailable'), {code}));
        const value = await s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId, ...(itemLimit === undefined ? {} : {itemLimit})}}) as any;
        expect(value.data.turns).toEqual([raw]);
        expect(value.data.extra.sdkTurnSourceEnvironments).toBeUndefined();
      }
    }
    for (const code of ['CANCELLED', 'UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED']) {
      const s = setup();
      const base = (await s.conversations.getConversationHistorySnapshot({}, {runtimeId: runtime.runtimeId, conversationId: conversation.conversationId})).data;
      s.conversations.getConversationHistorySnapshot.mockResolvedValue(snapshot({...base, turns: [{...base.turns[0], agentId: agent.agentId, environmentType: 'local', environmentId: 'owner-hostname'}]}));
      s.agents.listAgents.mockRejectedValue(Object.assign(new Error('Read authorization revoked'), {code}));
      await expect(s.api.invoke('agent_runtime_get_conversation', {params: {conversationId: conversation.conversationId, itemLimit: 0}})).rejects.toMatchObject({code});
    }
  });
  it('uses owner Turns/artifacts/file snapshots and restores the remote workspace through the original converter', async () => {
    const s = setup(), value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } }) as any;
    expect(value.data.turns).toEqual([{ id: 'owner-turn', conversationId: conversation.conversationId, startedAt: 1700000000000, status: 'completed', resultJson: '{"model":"model-real"}' }]);
    expect(value.data.artifacts[0]).toMatchObject({ id: 'owner-artifact', conversationId: 'actual-owner-child', data: { path: 'owner.txt' } });
    expect(value.data.fileSnapshots[0]).toMatchObject({ id: 'owner-file-snapshot', beforeHash: 'owner-before', afterHash: 'owner-after' });
    const restored = restoreOriginalRecord(value.data);
    expect(restored.workspace).toBe('/owner-controlled/workspace'); expect(restored.workspaceMode).toBe('isolated');
    expect(restored.extra.remoteWorkspaceSelection).toEqual({ workspaceRef: 'sdk-opaque-workspace', displayPath: '/owner-controlled/workspace' });
    expect(s.conversations.syncConversation).toHaveBeenCalledWith(expect.any(Object), { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId });
    expect(s.conversations.syncConversation.mock.invocationCallOrder[0]).toBeLessThan(s.conversations.listMessages.mock.invocationCallOrder[0]);
  });
  it('preserves canonical user attachment input when the owner message summary contains text only', async () => {
    const s = setup();
    const message: Message = { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn',
      messageId: 'owner-user-message', sender: { actor: { kind: 'unresolved' }, memberId: '__user__' },
      blocks: [{ kind: 'text', text: 'Owner summary' }], inputBlocks: [{ kind: 'text', text: 'before' },
        { kind: 'attachment', attachmentId: 'actual-owner-attachment', name: 'test.txt', attachmentKind: 'text', size: '3', mime: 'text/plain' },
        { kind: 'text', text: 'after' }], state: 'completed', revision: '1', position: '1', createdAt: '1700000000000' };
    s.conversations.listMessages.mockResolvedValue(snapshot({ items: [message], nextCursor: null }));
    const value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } }) as any;
    expect(value.data.chatItems[0]).toMatchObject({ kind: 'user_message', _inputText: 'beforeafter', _inputParts: [
      { type: 'text', text: 'before' }, { type: 'attachment', attachmentId: 'actual-owner-attachment', name: 'test.txt', kind: 'text', size: 3, mime: 'text/plain' }, { type: 'text', text: 'after' }] });
    const restored = restoreOriginalRecord(value.data);
    expect(JSON.stringify(restored)).toContain('actual-owner-attachment');
  });
  it('reopens an interrupted owner Turn and renders the resumed reply and completion without another send', async () => {
    const s = setup();
    const history = await s.conversations.getConversationHistorySnapshot({}, { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId });
    s.conversations.getConversationHistorySnapshot.mockResolvedValue({ ...history, data: { ...history.data,
      turns: [{ id: 'caller-turn', conversationId: conversation.conversationId, startedAt: 1700000000000, status: 'interrupted' }] } });
    s.conversations.getTurn.mockResolvedValue(snapshot({ ...finalTurn, state: 'interrupted', revision: '1' }));
    await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } });
    await vi.waitFor(() => expect(s.conversations.observeTurn).toHaveBeenCalledOnce());
    const observer = s.conversations.observeTurn.mock.calls[0][2];
    const message: Message = { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn',
      messageId: 'message-real', sender: { actor: { kind: 'agent', runtimeId: runtime.runtimeId, agentId: agent.agentId }, memberId: 'owner-member' },
      blocks: [{ kind: 'text', text: 'Resumed after reopening' }], state: 'completed', revision: '3', position: '2', createdAt: '1700000000000' };
    s.conversations.listMessages.mockResolvedValue(snapshot({ items: [message], nextCursor: null }));
    observer.onSnapshot(snapshot({ ...finalTurn, state: 'active', revision: '2' }));
    observer.onSnapshot(snapshot({ ...finalTurn, state: 'completed', revision: '3' }));
    await vi.waitFor(() => expect(s.emit.mock.calls.some(([name, payload]) => name === 'agentcore:chat-event' && payload.event.type === 'turn_finished' && payload.event.status === 'completed')).toBe(true));
    const events = s.emit.mock.calls.filter(([name]) => name === 'agentcore:chat-event').map(([, payload]) => payload.event);
    const restored = reduceOriginalEvents(events);
    expect(restored.some(item => item.kind === 'assistant_message' && item.content.some(part => part.type === 'text' && part.text === 'Resumed after reopening'))).toBe(true);
    expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
  });
  it('honors itemLimit zero without transcript activation and passes explicit history inclusion flags unchanged', async () => {
    const s = setup(), value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId,
      itemLimit: 0, includeTurnResults: false, includeArtifacts: false, includeFileSnapshots: false } }) as any;
    expect(s.conversations.getConversationHistorySnapshot).toHaveBeenCalledWith(expect.any(Object), { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId,
      includeTurnResults: false, includeArtifacts: false, includeFileSnapshots: false });
    expect(value.data.turns).toHaveLength(1); expect(value.data.turns[0]).not.toHaveProperty('resultJson');
    expect(value.data.artifacts).toEqual([]); expect(value.data.fileSnapshots).toEqual([]); expect(value.data.chatItems).toEqual([]);
    expect(value.data.extra.sdkHistoryRequested).toEqual({ turnResults: false, artifacts: false, fileSnapshots: false });
    expect(value.data.extra.readProjection).toBeNull();
    expect(s.conversations.listMessages).not.toHaveBeenCalled(); expect(s.conversations.listMembers).not.toHaveBeenCalled();
    expect(s.conversations.syncConversation).not.toHaveBeenCalled(); expect(s.conversations.getConversationConfig).not.toHaveBeenCalled(); expect(s.conversations.getComposerCapabilities).not.toHaveBeenCalled();
  });
  it('preserves exact owner child/control metadata and display name without changing Agent IDs or guessing absent arrays', async () => {
    const s = setup(); s.conversations.getConversationSummary.mockResolvedValue(snapshot({ ...conversation, conversationRole: 'child', parentConversationId: 'owner-parent', agentName: 'Owner display name' }));
    let value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId, itemLimit: 0 } }) as any;
    expect(value.data.summary).toMatchObject({ conversationRole: 'child', parentConversationId: 'owner-parent', agentId: agent.agentId, agentName: 'Owner display name' });
    expect(value.data.extra).not.toHaveProperty('groupActiveChildren');
    const original = s.conversations.getConversationHistorySnapshot.getMockImplementation()!;
    s.conversations.getConversationHistorySnapshot.mockImplementation(async (context, request) => {
      const result = await original(context, request);
      return snapshot({ ...result.data, conversationMetadata: { conversationRole: 'child', parentConversationId: 'owner-parent', agentName: 'Owner latest name',
        groupActiveChildren: [], coordinatorConversationId: 'owner-coordinator-child' } });
    });
    value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId, itemLimit: 0 } }) as any;
    expect(value.data.extra.groupActiveChildren).toEqual([]); expect(value.data.extra.coordinatorConversationId).toBe('owner-coordinator-child');
    const restored = restoreOriginalRecord(value.data);
    expect(restored.agentName).toBe('Owner latest name'); expect(restored.agentId).toBe(agent.agentId); expect(restored.runtimeAgentId).toBe('carrier-from-gateway');
  });
  it('preserves scope-local pending interaction evidence in the original task consumer without reading transcripts', async () => {
    const s = setup(), original = s.conversations.getConversationHistorySnapshot.getMockImplementation()!;
    s.conversations.getConversationHistorySnapshot.mockImplementation(async (context, request) => {
      const result = await original(context, request);
      return snapshot({ ...result.data, turns: [{ id: 'owner-turn', conversationId: conversation.conversationId, startedAt: 1700000000000, status: 'active' }] });
    });
    s.conversations.getPendingInteractionSnapshot.mockResolvedValue(snapshot({ ownerConversationId: conversation.conversationId, scope: 'conversation', items: [
      { id: 'owner-permission', conversationId: conversation.conversationId, turnId: 'owner-turn', interactionType: 'approval', title: 'Owner approval', permission: 'shell', allowedDecisions: ['allow-once', 'deny'],
        command: 'Write-Output FIXTURE', approvalArguments: { cmd: 'Write-Output FIXTURE' }, approvalSessionScope: { zh: '同一命令和目录' } },
      { id: 'owner-question', conversationId: conversation.conversationId, turnId: 'owner-turn', interactionType: 'question', expiresAtMs: 1, questions: [
        { questionId: 'owner-question-id', text: 'Owner question', multiple: true, allowCustom: false, options: [{ id: 'owner-option-id', value: 'owner-answer-value', label: 'Owner answer label' }] }] },
    ] }));
    const value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId, itemLimit: 0 } }) as any;
    const restored = restoreOriginalRecord(value.data);
    expect(originalTaskStatus(restored, restored.turns[0])).toBe('awaiting_confirmation');
    expect(value.data.extra.sdkPendingInteractionScope).toEqual({ ownerConversationId: conversation.conversationId, scope: 'conversation' });
    expect(value.data.chatItems[0].request).toMatchObject({ title: 'Owner approval', options: [{ id: 'allow-once', kind: 'allow_once' }, { id: 'deny', kind: 'reject_once' }],
      context: { command: 'Write-Output FIXTURE', extra: { approvalArguments: { cmd: 'Write-Output FIXTURE' }, approvalSessionScope: { zh: '同一命令和目录' }, rpcRequestId: 'owner-permission' } } });
    expect(JSON.stringify(value.data.chatItems[0].request)).not.toMatch(/sdkPendingInteraction|sdkInteractionVersion/);
    expect(value.data.chatItems[1].request.expiresAt).toBeNull();
    expect(value.data.chatItems[1].request.context.questions[0]).toMatchObject({ id: 'owner-question-id', multiple: true, allowCustom: false,
      options: [{ id: 'owner-option-id', value: 'owner-answer-value', label: 'Owner answer label' }] });
    expect(s.conversations.listMessages).not.toHaveBeenCalled(); expect(s.conversations.syncConversation).not.toHaveBeenCalled();
    s.conversations.getPendingInteractionSnapshot.mockRejectedValue(Object.assign(new Error('unsupported owner read'), { code: 'UNSUPPORTED' }));
    await expect(s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId, itemLimit: 0 } })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
  it('restores complete SDK-owned inline approval details when an optional owner read is unavailable', async () => {
    const s=setup();
    const history=s.conversations.getConversationHistorySnapshot.getMockImplementation()!;
    s.conversations.getConversationHistorySnapshot.mockImplementation(async(ctx,req)=>{const value=await history(ctx,req);return {...value,data:{...value.data,turns:[{id:'owner-turn',conversationId:conversation.conversationId,startedAt:1700000000000,status:'active'}]}};});
    s.conversations.getPendingInteractionSnapshot.mockRejectedValue(Object.assign(new Error('optional pending read unsupported'),{code:'UNSUPPORTED'}));
    const item:import('@aliyun/wuying-sdk').Interaction={runtimeId:runtime.runtimeId,conversationId:conversation.conversationId,ownerConversationId:conversation.conversationId,
      agentId:agent.agentId,turnId:'owner-turn',interactionId:'owner-permission',kind:'permission',state:'pending',revision:'1',deliveryState:'delivered',title:'exec_command',writeVersion:'sdk-version',
      options:[{optionId:'allow-once',label:'allow-once'}],displayDetails:{id:'owner-permission',conversationId:conversation.conversationId,turnId:'owner-turn',interactionType:'approval',permission:'exec_command',command:'Write-Output FIXTURE'}};
    s.conversations.listInteractions.mockResolvedValue({...snapshot([item]),projection:{...snapshot([]).projection,controlReady:true}});
    const value=await s.api.invoke('agent_runtime_get_conversation',{params:{conversationId:conversation.conversationId,itemLimit:0}}) as any;
    expect(value.data.chatItems[0].request).toMatchObject({title:'exec_command: Write-Output FIXTURE',context:{command:'Write-Output FIXTURE'},options:[{id:'allow-once',kind:'allow_once'}]});
    for(const change of [[],[{...item,ownerConversationId:'foreign'}]]) {
      s.conversations.listInteractions.mockResolvedValue({...snapshot(change),projection:{...snapshot([]).projection,controlReady:true}});
      await expect(s.api.invoke('agent_runtime_get_conversation',{params:{conversationId:conversation.conversationId,itemLimit:0}})).rejects.toMatchObject({code:'UNSUPPORTED'});
    }
    for(const projection of [{phase:'initializing'},{coverage:'partial'},{controlReady:false}]){
      s.conversations.listInteractions.mockResolvedValue({...snapshot([item]),projection:{...snapshot([]).projection,controlReady:true,...projection}} as any);
      await expect(s.api.invoke('agent_runtime_get_conversation',{params:{conversationId:conversation.conversationId,itemLimit:0}})).rejects.toMatchObject({code:'UNSUPPORTED'});
    }
    s.conversations.listInteractions.mockResolvedValue({...snapshot([item]),projection:{...snapshot([]).projection,controlReady:true}});
    s.conversations.getConversationHistorySnapshot.mockImplementation(history);
    await expect(s.api.invoke('agent_runtime_get_conversation',{params:{conversationId:conversation.conversationId,itemLimit:0}})).rejects.toMatchObject({code:'UNSUPPORTED'});
    s.conversations.getPendingInteractionSnapshot.mockRejectedValue(Object.assign(new Error('authorization denied'),{code:'FORBIDDEN'}));
    await expect(s.api.invoke('agent_runtime_get_conversation',{params:{conversationId:conversation.conversationId,itemLimit:0}})).rejects.toMatchObject({code:'FORBIDDEN'});
  });
  it('never replaces an unavailable authoritative history snapshot with fresh empty arrays', async () => {
    const s = setup(); s.conversations.getConversationHistorySnapshot.mockRejectedValue(Object.assign(new Error('owner unsupported'), { code: 'UNSUPPORTED' }));
    await expect(s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(s.conversations.listMessages).not.toHaveBeenCalled();
  });
  it('keeps unavailable or conflicting configuration explicitly readonly instead of a fresh empty object', async () => {
    const s = setup(); s.conversations.getConversationConfig.mockRejectedValue(new Error('unavailable'));
    await expect(s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    const cached = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId, allowStaleRead: true } }) as any;
    expect(cached.data.extra.readProjection).toMatchObject({ stale: true });
    expect(cached.data.sessionConfig.sdkConfigurationState).toBe('unavailable_or_stale');
    expect(cached.data.extra.sdkConfiguration.persistedUnavailable).toBe(true);
    s.conversations.getConversationConfig.mockResolvedValue(snapshot({ desired: { modelId: 'model-real', permissionPreset: 'full-access', thinkingLevel: 'medium' }, application: 'unknown', revision: '4' }));
    await expect(s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
  });
  it('retains unresolved member messages and their exact member identity in hydrated history and the original live reducer', async () => {
    const s = setup();
    const message: Message = { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, messageId: 'unresolved-owner-message', turnId: 'caller-turn',
      sender: { actor: { kind: 'unresolved' }, memberId: 'owner-member-id', displayName: 'Owner supplied name' }, blocks: [{ kind: 'text', text: 'Retained answer' }],
      state: 'completed', revision: '5', position: '3', createdAt: '1700000000000' };
    s.conversations.listMessages.mockResolvedValue(snapshot({ items: [message], nextCursor: null }));
    const record = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } }) as any;
    expect(record.data.chatItems).toHaveLength(1);
    expect(record.data.chatItems[0]).toMatchObject({ group_member_id: 'owner-member-id', content: [{ type: 'text', text: 'Retained answer' }] });
    s.conversations.sendMessageStream.mockReturnValue(stream([{ kind: 'message', message }, { kind: 'turn', turn: finalTurn }]));
    await s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(s.emit.mock.calls.some(([, payload]) => payload.event?.type === 'turn_finished')).toBe(true));
    const items = reduceOriginalEvents(s.emit.mock.calls.filter(([name]) => name === 'agentcore:chat-event').map(([, payload]) => payload.event));
    expect(items.filter(item => item.kind === 'assistant_message')).toHaveLength(1);
    expect(items.find(item => item.kind === 'assistant_message')).toMatchObject({ group_member_id: 'owner-member-id', content: [{ type: 'text', text: 'Retained answer' }], status: 'complete' });
  });
  it('hydrates and sends a Gateway group root through the original auto sentinel and real member IDs', async () => {
    const s = setup(), { agentId: _agent, runtimeAgentId: _carrier, ...root } = conversation;
    s.conversations.getConversationSummary.mockResolvedValue(snapshot({ ...root, mode: 'group', conversationRole: 'group' }));
    const value = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } }) as any;
    expect(value.data.summary.agentId).toBe('auto'); expect(value.data.summary).not.toHaveProperty('runtimeAgentId');
    expect(value.data.extra.groupMembers).toEqual([{ id: 'owner-coordinator-member', agentId: agent.agentId, identityName: 'Actual coordinator', role: 'primary_receiver', status: 'active', model: 'model-real' }]);
    s.conversations.sendMessageStream.mockReturnValue(stream([]));
    await s.api.invoke('agentcore_send_conversation_message', send);
    expect(s.emit.mock.calls.find(([, payload]) => payload.event?.type === 'turn_started')![1]).toMatchObject({ agentId: 'auto', conversationId: conversation.conversationId });
    expect(s.conversations.sendMessageStream.mock.calls[0][1]).not.toHaveProperty('agentId');
  });
  it('never uses a stale transcript as a fresh executable record', async () => {
    const s = setup(); s.conversations.listMessages.mockResolvedValue(snapshot({ items: [], nextCursor: null }, { phase: 'stale', coverage: 'partial' }));
    await expect(s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    const cached = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId, allowStaleRead: true } }) as any;
    expect(cached.data.extra.readProjection).toMatchObject({ source: 'sdk_cache', stale: true });
  });
  it('carries SDK transcript cursors unchanged in the native opaque continuation', async () => {
    const s = setup();
    const message: Message = { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, messageId: 'message-oldest', turnId: 'turn-oldest', sender: { actor: { kind: 'user', userId: 'user-real' } }, blocks: [{ kind: 'text', text: 'Earlier message' }], state: 'completed', position: '3', createdAt: '1700000000000', revision: '1' };
    s.conversations.listMessages.mockResolvedValueOnce(snapshot({ items: [message], nextCursor: 'sdk-owner-opaque' }));
    const first = await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId } }) as any;
    expect(first.data.olderCursor).toEqual({ position: 3, createdAt: 1700000000000, id: 'message-oldest', opaqueCursor: 'sdk-owner-opaque' });
    await s.api.invoke('agent_runtime_get_conversation', { params: { conversationId: conversation.conversationId, itemCursor: first.data.olderCursor } });
    expect(s.conversations.listMessages.mock.calls[1][1]).toMatchObject({ cursor: 'sdk-owner-opaque' });
  });
  it('rejects stale epoch replies and unsupported native operations', async () => {
    const s = setup(); let finish!: (value: unknown) => void;
    s.agents.listRuntimes.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }) as any);
    const pending = s.api.invoke('agent_runtime_list_agents');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    s.revoke(); finish(snapshot([runtime]));
    await expect(pending).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(setup().api.invoke('agent_runtime_restart')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
  it('does not call a completed create not-started when its receipt arrives after auth revocation', async () => {
    const s = setup(); let finish!: (value: unknown) => void;
    s.conversations.createConversation.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }) as any);
    const pending = s.api.invoke('agent_runtime_create_conversation', create);
    await vi.waitFor(() => expect(s.conversations.createConversation).toHaveBeenCalledOnce());
    s.revoke(); finish({ runtimeId: runtime.runtimeId, conversationId: 'caller-conversation' });
    await expect(pending).rejects.toMatchObject({ code: 'UNAUTHENTICATED', outcome: 'unknown' });
    expect(s.emit).not.toHaveBeenCalled(); expect(s.conversations.createConversation).toHaveBeenCalledOnce();
  });
  it('does not publish or resubmit a late accepted send after auth revocation', async () => {
    const s = setup(); let accept!: (value: unknown) => void;
    const pendingStream = stream([]); pendingStream.accepted = new Promise(resolve => { accept = resolve; }) as any;
    s.conversations.sendMessageStream.mockReturnValue(pendingStream);
    const pending = s.api.invoke('agentcore_send_conversation_message', send);
    await vi.waitFor(() => expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce());
    s.revoke(); accept({ runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn', clientMessageId: 'caller-user-message', messageId: 'message-real' });
    await expect(pending).rejects.toMatchObject({ code: 'UNAUTHENTICATED', outcome: 'unknown' });
    expect(s.emit).not.toHaveBeenCalled(); expect(s.conversations.sendMessageStream).toHaveBeenCalledOnce();
  });
  it('never treats an in-flight SDK auth/closed rejection as proof of non-submission', async () => {
    const s = setup(); s.conversations.createConversation.mockRejectedValue(Object.assign(new Error('SDK closed'), { code: 'CLIENT_CLOSED', outcome: 'not_started' }));
    await expect(s.api.invoke('agent_runtime_create_conversation', create)).rejects.toMatchObject({ code: 'CLIENT_CLOSED', outcome: 'unknown' });
    expect(s.conversations.createConversation).toHaveBeenCalledOnce(); expect(s.emit).not.toHaveBeenCalled();
  });
  it('rejects unprepared local files before any message is submitted', async () => {
    const s = setup();
    await expect(s.api.invoke('agentcore_send_conversation_message', { ...send, inputParts: [{ type: 'local_path', path: '/unselected/file.txt' }] })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(s.conversations.sendMessageStream).not.toHaveBeenCalled();
  });
  it('submits ordered owner attachments, including attachment-only messages, without altering caller identity', async () => {
    const s = setup(); s.conversations.sendMessageStream.mockReturnValue(stream([]));
    await s.api.invoke('agentcore_send_conversation_message', { ...send, inputText: '', content: [],
      inputParts: [{ type: 'attachment', attachmentId: 'owner-attachment' }] });
    expect(s.conversations.sendMessageStream).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ text: '',
      inputParts: [{ kind: 'attachment', attachmentId: 'owner-attachment' }], attachmentIds: ['owner-attachment'],
      turnId: send.turnId, clientMessageId: send.clientUserMessageId }));
    expect(s.conversations.observeInteractions).toHaveBeenCalledOnce();
  });
  it('cancels the exact SDK-owned conversation/turn without creating an alias', async () => {
    const s = setup(); expect(await s.api.invoke('agentcore_cancel_conversation_turn', { conversationId: conversation.conversationId, turnId: 'caller-turn' })).toBe(true);
    expect(s.conversations.cancelTurn).toHaveBeenCalledWith(expect.any(Object), { runtimeId: runtime.runtimeId, conversationId: conversation.conversationId, turnId: 'caller-turn' });
    s.conversations.cancelTurn.mockResolvedValue({ state: 'already_finished' });
    expect(await s.api.invoke('agentcore_cancel_conversation_turn', { conversationId: conversation.conversationId, turnId: 'caller-turn' })).toBe(false);
  });
  it('confirms configuration through the Gateway composer snapshot rather than an empty receipt', async () => {
    const s = setup();
    const value = await s.api.invoke('agentcore_set_conversation_config_option', { conversationId: conversation.conversationId, optionId: 'runtime.permissionPreset', value: 'ask' }) as any;
    expect(value.configOptions).toEqual([{ id: 'runtime.permissionPreset', name: 'Runtime permission', label: 'Runtime permission', type: 'select', currentValue: 'ask', options: [{ value: 'ask', label: 'Ask' }] }]);
    await expect(s.api.invoke('agentcore_set_conversation_config_option', { conversationId: conversation.conversationId, optionId: 'runtime.permissionPreset', value: 'full-access' })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentManager, ConversationManager, ResourceManager } from '@aliyun/wuying-sdk';
vi.mock('@aliyun/wuying-sdk', () => ({ Client: { create: () => { throw new Error('Real SDK should not be used in unit tests'); } } }));
vi.mock('../platform/events', () => ({ emit: vi.fn() }));
vi.mock('../platform/files', () => ({ getBrowserFile: vi.fn(), clearBrowserFiles: vi.fn() }));
import { emit } from '../platform/events';
import { SDKBridge, UNHANDLED } from './sdk-bridge';

function fixture() {
  const unsubscribe = vi.fn();
  const runtime = { runtimeId: 'runtime-a', name: 'Runtime A', state: 'unknown', capabilities: {} };
  const agent = { runtimeId: 'runtime-a', agentId: 'agent-a', name: 'A', enabled: true, availability: 'available', category: 'primary', revision: '1',
    capabilities: { group: { supported: false }, modelConfig: { supported: true }, cancel: { supported: true } } };
  const agents = { listRuntimes: vi.fn(async () => ({ data: [runtime] })), listAgents: vi.fn(async () => ({ data: [agent] })) };
  const conversations = {
    observeConversations: vi.fn(async () => ({ unsubscribe })),
    observeMessages: vi.fn(async () => ({ unsubscribe })),
    observeTurn: vi.fn(async (_ctx: any, _req: any, _observer: any) => ({ unsubscribe })),
    sendMessageStream: vi.fn(),
    createConversation: vi.fn(async () => ({ runtimeId: 'runtime-a', conversationId: 'owner-conversation' })),
    getConversation: vi.fn(async () => ({ data: undefined })),
    getComposerCapabilities: vi.fn(),
    getTurn: vi.fn(async () => ({ data: undefined })),
  };
  const resources = {};
  const close = vi.fn(async () => {});
  const bridge = new SDKBridge(() => ({
    buildAgentManager: async () => agents as unknown as AgentManager,
    buildConversationManager: async () => conversations as unknown as ConversationManager,
    buildResourceManager: async () => resources as ResourceManager,
    close,
  }));
  return { bridge, agents, conversations, close, unsubscribe };
}
afterEach(() => vi.clearAllMocks());

describe('SDK browser bridge lifecycle', () => {
  it('returns unknown commands explicitly without manufacturing success', async () => {
    const { bridge } = fixture();
    expect(await bridge.invoke('unimplemented')).toBe(UNHANDLED);
    expect(await bridge.invoke('agent_runtime_initialize')).toBe(UNHANDLED);
    await expect(bridge.conversation('conversation-a')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
  it('does not expose caller credentials or a fabricated principal in snapshots', async () => {
    const { bridge } = fixture();
    await bridge.configure({ loginToken: 'private-token', sessionId: 'private-session', endUserId: 'unverified-user' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    const snapshot = JSON.stringify(bridge.snapshot());
    expect(snapshot).not.toMatch(/private-token|private-session|unverified-user|aliUid|wyId/);
    expect(bridge.snapshot()).toMatchObject({ status: 'authenticated', runtimeId: 'runtime-a' });
    await bridge.disconnect();
  });
  it('accepts only directory-authorized Runtime selection', async () => {
    const { bridge, agents } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await expect(bridge.selectRuntime('not-authorized')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(agents.listAgents).not.toHaveBeenCalled();
    await bridge.disconnect();
  });
  it('uses the public composer capability snapshot independently of unknown conversation availability', async () => {
    const { bridge, conversations } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    // Fixed SDK NativeProjection exposes availability=unknown and omits reserved resource capabilities;
    // neither represents the owner-issued send/draft-attachment capability.
    const conversation = { availability: 'unknown', capabilities: { } };
    const snapshot = { projection: { phase: 'ready', coverage: 'partial', controlReady: true }, data: {
      runtimeId: 'runtime-a', conversationId: 'conversation-a',
      capabilities: { send: { supported: true }, draftAttachments: { supported: true } },
    } };
    conversations.getComposerCapabilities.mockResolvedValueOnce(snapshot);
    expect(conversation.availability).toBe('unknown');
    expect(conversation.capabilities).not.toHaveProperty('resources');
    const result = await bridge.composerCapabilities('conversation-a');
    expect(result).toBe(snapshot);
    expect(result.data.capabilities.send.supported).toBe(true);
    expect(result.data.capabilities.draftAttachments.supported).toBe(true);
    expect(conversations.getComposerCapabilities.mock.calls[0][1]).toEqual({ runtimeId: 'runtime-a', conversationId: 'conversation-a' });
    await bridge.disconnect();
  });
  it('returns owner-allocated IDs and leaves native creation unsupported', async () => {
    const { bridge, conversations } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    expect(await bridge.invoke('agent_runtime_create_conversation', { params: { conversationId: 'caller-id', agentId: 'agent-a' } })).toBe(UNHANDLED);
    expect(conversations.createConversation).not.toHaveBeenCalled();
    expect(await bridge.createConversation('agent-a', 'Customer demo')).toEqual({ runtimeId: 'runtime-a', conversationId: 'owner-conversation' });
    await bridge.disconnect();
  });
  it('passes stable clientCommandId into the SDK and deduplicates a repeated submission', async () => {
    const { bridge, conversations } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    const accepted = { runtimeId: 'runtime-a', conversationId: 'conversation-a', turnId: 'owner-turn', messageId: 'owner-message', clientMessageId: 'stable-command' };
    const turn = { runtimeId: 'runtime-a', conversationId: 'conversation-a', turnId: 'owner-turn', messageIds: ['owner-message'], state: 'completed', revision: '1' };
    conversations.sendMessageStream.mockReturnValueOnce({ accepted: Promise.resolve(accepted), result: Promise.resolve(turn),
      async *[Symbol.asyncIterator]() { yield { kind: 'turn', turn }; } });
    const [a, b] = await Promise.all([bridge.send('conversation-a', 'Hello', [], 'stable-command'), bridge.send('conversation-a', 'Hello', [], 'stable-command')]);
    expect(a).toEqual(accepted); expect(b).toEqual(accepted);
    expect(conversations.sendMessageStream).toHaveBeenCalledOnce();
    expect(conversations.sendMessageStream.mock.calls[0][1]).toMatchObject({ runtimeId: 'runtime-a', conversationId: 'conversation-a', clientCommandId: 'stable-command' });
    await expect(bridge.send('conversation-a', 'Different message', [], 'stable-command')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(conversations.sendMessageStream).toHaveBeenCalledOnce();
    await bridge.disconnect();
  });
  it('keeps unknown send outcomes and never automatically issues a second write', async () => {
    const { bridge, conversations } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    const error = Object.assign(new Error('Receipt was lost'), { code: 'OUTCOME_UNKNOWN', outcome: 'unknown' });
    conversations.sendMessageStream.mockImplementationOnce(() => ({ accepted: Promise.reject(error), result: Promise.reject(error),
      async *[Symbol.asyncIterator]() { throw error; } }));
    await expect(bridge.send('conversation-a', 'Hello', [], 'stable-command')).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    await expect(bridge.send('conversation-a', 'Hello', [], 'stable-command')).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(conversations.sendMessageStream).toHaveBeenCalledOnce();
    expect(vi.mocked(emit).mock.calls.filter(([name, payload]) => name === 'demo:sdk-stream' && (payload as any).chunk?.turn?.state === 'failed')).toHaveLength(0);
    await bridge.disconnect();
  });
  it('does not turn a proven not-started admission rejection into unknown execution', async () => {
    const { bridge, conversations } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    const error = Object.assign(new Error('Rejected before submission'), { code: 'INVALID_ARGUMENT', outcome: 'not_started' });
    conversations.sendMessageStream.mockReturnValueOnce({ accepted: Promise.reject(error), result: Promise.reject(error),
      async *[Symbol.asyncIterator]() { throw error; } });
    await expect(bridge.send('conversation-a', 'Hello', [], 'stable-command')).rejects.toMatchObject({ outcome: 'not_started' });
    await Promise.resolve(); await Promise.resolve();
    expect(vi.mocked(emit).mock.calls.filter(([name]) => name === 'demo:sdk-execution-unavailable')).toHaveLength(0);
    expect(conversations.getTurn).not.toHaveBeenCalled();
    await bridge.disconnect();
  });
  it.each(['failed', 'cancelled', 'interrupted'] as const)('retains confirmed %s terminal facts when stream completion rejects', async state => {
    const { bridge, conversations } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    const accepted = { runtimeId: 'runtime-a', conversationId: 'conversation-a', turnId: 'owner-turn', messageId: 'owner-message', clientMessageId: 'stable-command' };
    const turn = { runtimeId: 'runtime-a', conversationId: 'conversation-a', turnId: 'owner-turn', messageIds: ['owner-message'], state, revision: '1' };
    const error = Object.assign(new Error('Confirmed terminal'), { code: 'BUSINESS_REJECTED', outcome: 'confirmed' });
    conversations.sendMessageStream.mockReturnValueOnce({ accepted: Promise.resolve(accepted), result: Promise.reject(error),
      async *[Symbol.asyncIterator]() { yield { kind: 'turn', turn }; throw error; } });
    await bridge.send('conversation-a', 'Hello', [], 'stable-command');
    await Promise.resolve(); await Promise.resolve();
    expect(vi.mocked(emit).mock.calls.filter(([name, payload]) => name === 'demo:sdk-stream' && (payload as any).chunk?.turn?.state === state)).toHaveLength(1);
    expect(vi.mocked(emit).mock.calls.filter(([name]) => name === 'demo:sdk-execution-unavailable')).toHaveLength(0);
    expect(conversations.getTurn).not.toHaveBeenCalled();
    await bridge.disconnect();
  });
  it('recovers a discarded failed terminal chunk through one public Turn read', async () => {
    const { bridge, conversations } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    const accepted = { runtimeId: 'runtime-a', conversationId: 'conversation-a', turnId: 'owner-turn', messageId: 'owner-message', clientMessageId: 'stable-command' };
    const turn = { runtimeId: 'runtime-a', conversationId: 'conversation-a', turnId: 'owner-turn', messageIds: ['owner-message'], state: 'failed', revision: '1' };
    const error = Object.assign(new Error('Confirmed failure'), { code: 'BUSINESS_REJECTED', outcome: 'confirmed' });
    conversations.getTurn.mockResolvedValueOnce({ data: turn, projection: { phase: 'ready' } } as any);
    conversations.sendMessageStream.mockReturnValueOnce({ accepted: Promise.resolve(accepted), result: Promise.reject(error),
      async *[Symbol.asyncIterator]() { throw error; } });
    await bridge.send('conversation-a', 'Hello', [], 'stable-command');
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(conversations.getTurn).toHaveBeenCalledOnce();
    expect(vi.mocked(emit).mock.calls.filter(([name, payload]) => name === 'demo:sdk-stream' && (payload as any).chunk?.turn?.state === 'failed')).toHaveLength(1);
    expect(vi.mocked(emit).mock.calls.filter(([name]) => name === 'demo:sdk-execution-unavailable')).toHaveLength(0);
    await bridge.disconnect();
  });
  it('rejects late mutation receipts after logout and releases observers', async () => {
    const { bridge, conversations, unsubscribe, close } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    let finish!: (value: { runtimeId: string; conversationId: string }) => void;
    conversations.createConversation.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const pending = bridge.createConversation('agent-a', 'Title');
    await bridge.disconnect();
    finish({ runtimeId: 'runtime-a', conversationId: 'late-id' });
    await expect(pending).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(unsubscribe).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
    expect(vi.mocked(emit).mock.calls.filter(([name, payload]) => name === 'shell:conversation-index-changed' && (payload as any).conversationId === 'late-id')).toHaveLength(0);
  });
  it('blocks writes during selection and rejects receipts from the previous Runtime', async () => {
    const { bridge, agents, conversations } = fixture();
    agents.listRuntimes.mockResolvedValueOnce({ data: [
      { runtimeId: 'runtime-a', name: 'Runtime A', state: 'unknown', capabilities: {} },
      { runtimeId: 'runtime-b', name: 'Runtime B', state: 'unknown', capabilities: {} },
    ] });
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    let resolveRead!: (value: { data: undefined }) => void;
    conversations.getConversation.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
    const oldRead = bridge.conversation('old-conversation');
    let resolveSelection!: (value: any) => void;
    agents.listAgents.mockImplementationOnce(() => new Promise(resolve => { resolveSelection = resolve; }));
    const pendingSelection = bridge.selectRuntime('runtime-b');
    await expect(bridge.createConversation('agent-a', 'Blocked during selection')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(conversations.createConversation).not.toHaveBeenCalled();
    resolveSelection({ data: [] }); await pendingSelection;
    resolveRead({ data: undefined });
    await expect(oldRead).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(bridge.snapshot().runtimeId).toBe('runtime-b');
    await bridge.disconnect();
  });
  it('allows only the last concurrent Runtime selection to commit', async () => {
    const { bridge, agents } = fixture();
    agents.listRuntimes.mockResolvedValueOnce({ data: [
      { runtimeId: 'runtime-a', name: 'Runtime A', state: 'unknown', capabilities: {} },
      { runtimeId: 'runtime-b', name: 'Runtime B', state: 'unknown', capabilities: {} },
    ] });
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    let finishFirst!: (value: any) => void;
    agents.listAgents.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
    const first = bridge.selectRuntime('runtime-a');
    await bridge.selectRuntime('runtime-b');
    finishFirst({ data: [] });
    await expect(first).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(bridge.snapshot().runtimeId).toBe('runtime-b');
    await bridge.disconnect();
  });
  it('closes an in-flight authentication Client immediately on disconnect', async () => {
    const { bridge, agents, close } = fixture();
    let finishDirectory!: (value: any) => void;
    agents.listRuntimes.mockImplementationOnce(() => new Promise(resolve => { finishDirectory = resolve; }));
    const configuring = bridge.configure({ authCode: 'one-shot' }, 'demo');
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    await bridge.disconnect();
    expect(close).toHaveBeenCalled();
    finishDirectory({ data: [] });
    await expect(configuring).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(bridge.snapshot().status).toBe('disconnected');
  });
  it('observes real Turn state and retires the listener on disconnect', async () => {
    const { bridge, conversations, unsubscribe } = fixture();
    await bridge.configure({ authCode: 'one-shot' }, 'demo');
    await bridge.selectRuntime('runtime-a');
    let ownerObserver: any;
    conversations.observeTurn.mockImplementationOnce(async (_ctx: any, _req: any, observer: any) => { ownerObserver = observer; return { unsubscribe }; });
    const observer = { onSnapshot: vi.fn(), onError: vi.fn() };
    await bridge.watchTurn('conversation-a', 'owner-turn', observer);
    const snapshot = { data: { runtimeId: 'runtime-a', conversationId: 'conversation-a', turnId: 'owner-turn', state: 'completed', revision: '1', messageIds: [] } };
    ownerObserver.onSnapshot(snapshot);
    expect(observer.onSnapshot).toHaveBeenCalledWith(snapshot);
    await bridge.disconnect();
    ownerObserver.onSnapshot(snapshot);
    expect(observer.onSnapshot).toHaveBeenCalledOnce();
    // One directory subscription and one exact Turn subscription were released.
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });
});

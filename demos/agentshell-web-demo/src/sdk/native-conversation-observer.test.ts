import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Message, Page, Snapshot, Turn } from '@aliyun/wuying-sdk';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import type { AgentChatEvent, ChatItem } from '../../.cache/shell/src/types/chat-protocol';
vi.mock('./sdk-bridge', () => ({ getSDKNativeAccess: vi.fn() }));
import { NativeConversationObserver } from './native-conversation-observer';
const ref = { runtimeId: 'runtime', conversationId: 'root' };
const interrupted: Turn = { ...ref, turnId: 'turn', state: 'interrupted', revision: '2', messageIds: ['message'] };
const snapshot = <T>(data: T, extra = {}): Snapshot<T> => ({ data, projection: { phase: 'ready', coverage: 'complete',
  generation: 'generation', statusVersion: '1', viewVersion: '1', ...extra } });
const message = (extra: Partial<Message> = {}): Message => ({ ...ref, messageId: 'message', turnId: 'turn', sender: { actor: { kind: 'agent', runtimeId: 'runtime', agentId: 'agent' }, memberId: 'actual-member' },
  blocks: [{ kind: 'text', text: 'resumed answer' }], state: 'completed', position: '1', createdAt: '1700000000000', revision: '4', ...extra });
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
let reduceOriginal: (events: AgentChatEvent[]) => ChatItem[];
beforeAll(async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const output = await build({ stdin: { contents: "export { reduceAgentChatEvents } from './.cache/shell/src/lib/chat-event-reducer.ts';", resolveDir: root },
    bundle: true, write: false, platform: 'node', format: 'cjs', alias: { '@': `${root}.cache/shell/src` },
    loader: { '.png': 'dataurl' }, define: { 'import.meta.env': JSON.stringify({ DEV: false, PROD: true, MODE: 'test' }), 'import.meta.webpackHot': 'undefined' } });
  const module = { exports: {} as { reduceAgentChatEvents: typeof reduceOriginal } };
  new Function('module', 'exports', 'require', output.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url)); reduceOriginal = module.exports.reduceAgentChatEvents;
});
function setup() {
  let epoch = 1;
  const controller = new AbortController(), onMessage = vi.fn(), onTurn = vi.fn(), onError = vi.fn();
  const observers: { messages?: { onSnapshot(value: Snapshot<Page<Message>>): void; onError(error: unknown): void }; turn?: { onSnapshot(value: Snapshot<Turn | undefined>): void; onError(error: unknown): void } } = {};
  const stopMessages = vi.fn(), stopTurn = vi.fn();
  const conversations = {
    listMessages: vi.fn(async (_ctx: unknown, _ref: unknown) => snapshot({ items: [message()], nextCursor: null })),
    observeMessages: vi.fn(async (_ctx: unknown, _ref: unknown, observer: any) => { observers.messages = observer; return { unsubscribe: stopMessages }; }),
    observeTurn: vi.fn(async (_ctx: unknown, _ref: unknown, observer: any) => { observers.turn = observer; observer.onSnapshot(snapshot(interrupted)); return { unsubscribe: stopTurn }; }),
  };
  type Lease = ReturnType<typeof import('./sdk-bridge')['getSDKNativeAccess']>;
  const lease = (): Lease => ({ authEpoch: epoch, context: { signal: controller.signal }, conversations }) as unknown as Lease;
  const api = new NativeConversationObserver({ lease, checked: async (current, task) => {
    const value = await task; if (current.authEpoch !== epoch || controller.signal.aborted) throw Object.assign(new Error('revoked'), { code: 'UNAUTHENTICATED' }); return value;
  } });
  const callbacks = { onMessage, onTurn, onError };
  return { api, lease, conversations, callbacks, onMessage, onTurn, onError, observers, stopMessages, stopTurn,
    revoke: () => { epoch++; controller.abort(); }, async start() { await api.watch(lease(), interrupted, callbacks); } };
}
describe('SDK-only observation after an interrupted send stream', () => {
  it('never lets a late same-version control identity restore a redacted body',async()=>{
    const s=setup();s.conversations.observeTurn.mockImplementation(async(_ctx,_ref,observer)=>{s.observers.turn=observer;return {unsubscribe:s.stopTurn};});
    await s.api.watch(s.lease(),{...interrupted,state:'active'},s.callbacks);
    s.observers.messages!.onSnapshot(snapshot({items:[message({blocks:[],committedSummary:{artifacts:[],contentRedacted:true}})],nextCursor:null}));
    await vi.waitFor(()=>expect(s.onMessage).toHaveBeenCalledOnce());
    s.observers.messages!.onSnapshot(snapshot({items:[message({controlInputMessageId:'late-control'})],nextCursor:null}));
    await new Promise(resolve=>setTimeout(resolve,5));expect(s.onMessage).toHaveBeenCalledOnce();
    expect(s.onMessage.mock.calls[0][0].blocks).toEqual([]);s.api.reset();
  });
  it('allows the first exact control identity to arrive late without inventing a Message revision',async()=>{
    const s=setup();s.conversations.observeTurn.mockImplementation(async(_ctx,_ref,observer)=>{s.observers.turn=observer;return {unsubscribe:s.stopTurn};});
    await s.api.watch(s.lease(),{...interrupted,state:'active'},s.callbacks);
    s.observers.messages!.onSnapshot(snapshot({items:[message()],nextCursor:null}));
    await vi.waitFor(()=>expect(s.onMessage).toHaveBeenCalledOnce());
    for(let i=0;i<3;i++)s.observers.messages!.onSnapshot(snapshot({items:[message({controlInputMessageId:'owner-control'})],nextCursor:null}));
    await vi.waitFor(()=>expect(s.onMessage).toHaveBeenCalledTimes(2));
    expect(s.onMessage.mock.calls[1][0]).toMatchObject({revision:'4',controlInputMessageId:'owner-control'});s.api.reset();
  });
  it('keeps interrupted silent and catches active messages once before publishing terminal state', async () => {
    const s = setup(), order: string[] = [];
    s.onMessage.mockImplementation(() => order.push('message')); s.onTurn.mockImplementation(turn => order.push(turn.state));
    await s.start(); expect(s.onMessage).not.toHaveBeenCalled(); expect(s.onTurn).not.toHaveBeenCalled();
    expect(s.conversations.observeTurn.mock.calls[0][1]).toEqual({ ...ref, turnId: 'turn' });
    s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'active', revision: '3' }));
    await vi.waitFor(() => expect(order).toEqual(['active', 'message']));
    s.observers.messages!.onSnapshot(snapshot({ items: [message()], nextCursor: null }));
    s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'completed', revision: '4' }));
    await vi.waitFor(() => expect(order).toEqual(['active', 'message', 'completed']));
    expect(s.conversations.listMessages).toHaveBeenCalledTimes(2);
    expect(s.stopMessages).toHaveBeenCalledOnce(); expect(s.stopTurn).toHaveBeenCalledOnce();
  });
  it('reads final messages before terminal even when the active snapshot was missed', async () => {
    const s = setup(), order: string[] = []; s.onMessage.mockImplementation(() => order.push('message')); s.onTurn.mockImplementation(turn => order.push(turn.state));
    await s.start(); s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'completed', revision: '4' }));
    await vi.waitFor(() => expect(order).toEqual(['message', 'completed'])); expect(s.onError).not.toHaveBeenCalled();
  });
  it('reflects repeated active/interrupted boundaries without cancelling or creating a second observer', async () => {
    const s = setup(); await s.start();
    for (const [state, revision] of [['active', '3'], ['interrupted', '4'], ['active', '5'], ['completed', '6']] as const) {
      s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state, revision }));
    }
    await vi.waitFor(() => expect(s.onTurn.mock.calls.map(([turn]) => turn.state)).toEqual(['active', 'interrupted', 'active', 'completed']));
    expect(s.conversations.observeTurn).toHaveBeenCalledOnce(); expect(s.stopTurn).toHaveBeenCalledOnce();
    expect(s.onError).not.toHaveBeenCalled();
  });
  it('lets actual owner message revisions replace an interrupted bubble in the original Shell reducer', async () => {
    const s = setup(), events: AgentChatEvent[] = [
      { type: 'turn_started', conversation_id: 'root', turn_id: 'turn', timestamp: 1700000000000 },
      { type: 'assistant_message_started', turn_id: 'turn', message_id: 'message' },
      { type: 'assistant_message', turn_id: 'turn', content: [{ type: 'text', text: 'before question' }], is_complete: false },
      { type: 'turn_finished', conversation_id: 'root', turn_id: 'turn', status: 'interrupted', result: null, timestamp: 1700000000001 },
    ];
    s.onTurn.mockImplementation(turn => events.push(turn.state === 'active'
      ? { type: 'turn_started', conversation_id: turn.conversationId, turn_id: turn.turnId, timestamp: 1700000000002 }
      : { type: 'turn_finished', conversation_id: turn.conversationId, turn_id: turn.turnId, status: 'completed', result: null, timestamp: 1700000000003 }));
    s.onMessage.mockImplementation((actual: Message) => events.push({ type: 'custom', turn_id: actual.turnId!, name: 'conversation.message.upsert', payload: {
      partial: true, item: { kind: 'assistant_message', id: actual.messageId, turn_id: actual.turnId!, content: actual.blocks.map(block => ({ type: 'text', text: block.kind === 'text' ? block.text : '' })),
        status: 'complete', _messageId: actual.messageId, group_member_id: 'actual-member', group_message_sequence: 1,
        group_message: { id: actual.messageId, conversationId: actual.conversationId, memberId: 'actual-member', revision: Number(actual.revision), messageSequence: 1,
          executionStatus: actual.state, createdAt: 1700000000000 } } } }));
    await s.start(); s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'active', revision: '3' }));
    s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'completed', revision: '4' }));
    await vi.waitFor(() => expect(s.stopTurn).toHaveBeenCalledOnce());
    const items = reduceOriginal(events), answers = items.filter(item => item.kind === 'assistant_message');
    expect(answers).toHaveLength(1); expect(answers[0]).toMatchObject({ content: [{ type: 'text', text: 'resumed answer' }], status: 'complete' });
  });
  it('fences owner/Turn/revision and ignores unrelated Turns or stale projection snapshots', async () => {
    const s = setup(); await s.start();
    s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'active', revision: '3' }, { coverage: 'partial' }));
    await Promise.resolve(); expect(s.onTurn).not.toHaveBeenCalled();
    s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'active', revision: '3' }));
    await vi.waitFor(() => expect(s.onMessage).toHaveBeenCalledOnce());
    s.observers.messages!.onSnapshot(snapshot({ items: [message({ turnId: 'foreign-turn' }), message({ revision: '3' })], nextCursor: null }));
    await Promise.resolve(); expect(s.onMessage).toHaveBeenCalledOnce();
    s.observers.turn!.onSnapshot(snapshot({ ...interrupted, conversationId: 'foreign', revision: '5', state: 'completed' }));
    await vi.waitFor(() => expect(s.onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'PROTOCOL_ERROR' })));
    expect(s.stopMessages).toHaveBeenCalledOnce();
  });
  it('does not accept different projection generations as newer execution evidence', async () => {
    const s = setup(); await s.start();
    s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'active', revision: '3' }, { generation: 'new-generation' }));
    await vi.waitFor(() => expect(s.onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'SYNC_NOT_READY' })));
    expect(s.onMessage).not.toHaveBeenCalled();
  });
  it('keeps SDK subscriptions across temporary query errors and publishes the later owner reply', async () => {
    const s = setup(); await s.start();
    for (const code of ['TIMEOUT', 'SYNC_NOT_READY', 'RUNTIME_OFFLINE', 'STORAGE_UNAVAILABLE']) s.observers.messages!.onError(Object.assign(new Error('Read gap'), {code}));
    expect(s.stopMessages).not.toHaveBeenCalled(); expect(s.stopTurn).not.toHaveBeenCalled();
    s.observers.turn!.onSnapshot(snapshot({...interrupted, state: 'completed', revision: '4'}));
    await vi.waitFor(() => expect(s.onTurn).toHaveBeenCalledWith(expect.objectContaining({state: 'completed'})));
    expect(s.onMessage).toHaveBeenCalledOnce(); expect(s.onError).toHaveBeenCalledTimes(4);
  });
  it('does not consume a terminal revision until all owner messages can be read', async () => {
    const s = setup(); await s.start();
    s.conversations.listMessages.mockResolvedValueOnce(snapshot({items: [], nextCursor: null}));
    const terminal = snapshot({...interrupted, state: 'completed' as const, revision: '4'});
    s.observers.turn!.onSnapshot(terminal);
    await vi.waitFor(() => expect(s.onError).toHaveBeenCalledWith(expect.objectContaining({code: 'SYNC_NOT_READY'})));
    expect(s.stopTurn).not.toHaveBeenCalled(); expect(s.onTurn).not.toHaveBeenCalled();
    // SDK can re-publish this same execution revision after its projection catches up.
    s.observers.turn!.onSnapshot(terminal);
    await vi.waitFor(() => expect(s.onTurn).toHaveBeenCalledWith(expect.objectContaining({state: 'completed'})));
    expect(s.onMessage).toHaveBeenCalledOnce();
  });
  it('stops on a generation fence or actual authorization failure', async () => {
    const s = setup(); await s.start(); s.observers.turn!.onSnapshot(snapshot({...interrupted, state: 'active', revision: '3'}, {generation: 'other'}));
    await vi.waitFor(() => expect(s.stopTurn).toHaveBeenCalledOnce());
    const other = setup(); await other.start(); other.observers.turn!.onError(Object.assign(new Error('Revoked'), {code: 'FORBIDDEN'}));
    expect(other.stopTurn).toHaveBeenCalledOnce(); expect(other.onMessage).not.toHaveBeenCalled();
  });
  it('cancels observer subscriptions on revoke/reset and drops an already-started late read', async () => {
    const s = setup(), read = deferred<any>(); s.conversations.listMessages.mockImplementation(() => read.promise);
    await s.start(); s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'active', revision: '3' }));
    await vi.waitFor(() => expect(s.conversations.listMessages).toHaveBeenCalledOnce()); s.revoke();
    read.resolve(snapshot({ items: [message()], nextCursor: null }));
    await Promise.resolve(); expect(s.onMessage).not.toHaveBeenCalled(); expect(s.stopMessages).toHaveBeenCalledOnce(); expect(s.stopTurn).toHaveBeenCalledOnce();
    s.api.reset(); expect(s.stopTurn).toHaveBeenCalledOnce();
  });
  it('cleans a successful subscription when the other registration fails', async () => {
    const s = setup(); s.conversations.observeTurn.mockRejectedValue(Object.assign(new Error('offline'), { code: 'RUNTIME_OFFLINE' }));
    await expect(s.start()).rejects.toMatchObject({ code: 'RUNTIME_OFFLINE' });
    expect(s.onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'RUNTIME_OFFLINE' })); expect(s.stopMessages).toHaveBeenCalledOnce();
  });
  it('coalesces repeated watch registration and rejects a non-interrupted starting point', async () => {
    const s = setup(); await Promise.all([s.start(), s.start()]); expect(s.conversations.observeTurn).toHaveBeenCalledOnce();
    await expect(s.api.watch(s.lease(), { ...interrupted, state: 'completed' }, s.callbacks)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' }); s.api.reset();
  });
  it('reopens an actual active SDK Turn without synthesizing another start, then tracks its terminal result', async () => {
    const s = setup(); s.conversations.observeTurn.mockImplementation(async (_ctx, _ref, observer) => {
      s.observers.turn = observer; observer.onSnapshot(snapshot({ ...interrupted, state: 'active' })); return { unsubscribe: s.stopTurn };
    });
    await s.api.watch(s.lease(), { ...interrupted, state: 'active' }, s.callbacks);
    s.observers.messages!.onSnapshot(snapshot({ items: [message()], nextCursor: null }));
    await vi.waitFor(() => expect(s.onMessage).toHaveBeenCalledOnce()); expect(s.onTurn).not.toHaveBeenCalled();
    s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'completed', revision: '4' }));
    await vi.waitFor(() => expect(s.onTurn).toHaveBeenCalledWith(expect.objectContaining({ state: 'completed' })));
    expect(s.onError).not.toHaveBeenCalled();
  });
  it('follows owner continuations until all exact Turn messages are covered before reporting completion', async () => {
    const s = setup(), older = message({ messageId: 'older-message', revision: '3' });
    s.conversations.listMessages.mockResolvedValueOnce(snapshot({ items: [message()], nextCursor: 'owner-next-cursor' } as any))
      .mockResolvedValueOnce(snapshot({ items: [older], nextCursor: null }));
    await s.start(); s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'completed', revision: '4', messageIds: ['message', 'older-message'] }));
    await vi.waitFor(() => expect(s.onTurn).toHaveBeenCalledWith(expect.objectContaining({ state: 'completed' })));
    expect(s.conversations.listMessages.mock.calls[1][1]).toEqual({ ...ref, limit: 100, cursor: 'owner-next-cursor' });
    expect(s.onMessage.mock.calls.map(([value]) => value.messageId)).toEqual(['message', 'older-message']);
  });
  it('never reports completed when an owner-declared message is missing or the continuation repeats', async () => {
    for (const continuation of [null, 'repeated-cursor']) {
      const s = setup(); s.conversations.listMessages.mockResolvedValue(snapshot({ items: [message()], nextCursor: continuation } as any));
      await s.start(); s.observers.turn!.onSnapshot(snapshot({ ...interrupted, state: 'completed', revision: '4', messageIds: ['message', 'missing'] }));
      await vi.waitFor(() => expect(s.onError).toHaveBeenCalledWith(expect.objectContaining({ code: continuation ? 'PROTOCOL_ERROR' : 'SYNC_NOT_READY' })));
      expect(s.onTurn).not.toHaveBeenCalled();
    }
  });
});

import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { LiveProcessItem, LiveProcessSnapshot, Snapshot } from '@aliyun/wuying-sdk';
import type { AgentChatEvent, ChatItem } from '../../.cache/shell/src/types/chat-protocol';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
vi.mock('./sdk-bridge', () => ({ getSDKNativeAccess: vi.fn() }));
import { NativeProcessProjection, nativeProcessTool } from './native-process-projection';
const ref = { runtimeId: 'runtime', conversationId: 'root' };
const tool = (extra: Partial<LiveProcessItem> = {}): LiveProcessItem => ({ processId: 'sdk-process-tool', sourceConversationId: 'child', runId: 'provider-run', turnId: 'actual-turn', scope: 'message',
  messageId: 'message', toolCallId: 'actual-tool-call', order: '3', orderDomain: 'hub', revision: '1', state: 'running', kind: 'tool',
  payload: { kind: 'tool', name: 'actual-tool', input: { query: 'offline fixture' }, output: false, error: 0 }, coverage: { state: 'partial' }, ...extra });
const reasoning = (text: string, extra: Partial<LiveProcessItem> = {}): LiveProcessItem => ({ ...tool(), processId: 'sdk-process-reasoning', kind: 'reasoning',
  toolCallId: undefined, payload: { kind: 'reasoning', text }, ...extra });
const snapshot = (items: LiveProcessItem[], revision = '1', extra = {}): Snapshot<LiveProcessSnapshot> => ({ data: { ...ref, schemaVersion: '1', revision, items,
  coverage: { state: 'partial', reasonCode: 'LIVE_OBSERVATION' }, diagnostics: { received: 1, accepted: 1, duplicates: 0, rejected: 0, gaps: 0, reasoning: 0, tools: 1, recoveries: 0, limited: false } },
  projection: { phase: 'ready', coverage: 'complete', generation: 'generation', viewVersion: '1', statusVersion: '1', ...extra } });
let reduceOriginal: (events: AgentChatEvent[]) => ChatItem[];
beforeAll(async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const output = await build({ stdin: { contents: "export { reduceAgentChatEvents } from './.cache/shell/src/lib/chat-event-reducer.ts';", resolveDir: root },
    bundle: true, write: false, platform: 'node', format: 'cjs', alias: { '@': `${root}.cache/shell/src` }, loader: { '.png': 'dataurl' },
    define: { 'import.meta.env': JSON.stringify({ DEV: false, PROD: true, MODE: 'test' }), 'import.meta.webpackHot': 'undefined' } });
  const module = { exports: {} as { reduceAgentChatEvents: typeof reduceOriginal } };
  new Function('module', 'exports', 'require', output.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url)); reduceOriginal = module.exports.reduceAgentChatEvents;
});
function setup() {
  let epoch = 1;
  const controller = new AbortController(), unsubscribe = vi.fn(), emit = vi.fn(), onError = vi.fn();
  let observer!: { onSnapshot(value: Snapshot<LiveProcessSnapshot>): void };
  const conversations = { observeLiveProcess: vi.fn(async (_ctx: unknown, _query: unknown, next: typeof observer) => { observer = next; return { unsubscribe }; }) };
  type Lease = ReturnType<typeof import('./sdk-bridge')['getSDKNativeAccess']>;
  const lease = (): Lease => ({ authEpoch: epoch, context: { signal: controller.signal }, conversations }) as unknown as Lease;
  const api = new NativeProcessProjection({ lease, checked: async (_current, task) => await task, emit, onError });
  return { api, lease, conversations, emit, onError, unsubscribe, publish: (value: Snapshot<LiveProcessSnapshot>) => observer.onSnapshot(value),
    revoke: () => { epoch++; controller.abort(); }, events: () => emit.mock.calls.map(([, payload]) => payload.event as AgentChatEvent),
    async start() { await api.watch(lease(), ref, 'actual-root-agent'); } };
}
describe('actual SDK process metadata projected into unchanged Shell tool/reasoning consumers', () => {
  it('retains real tool identity, structured values, exact optional times and truncation', () => {
    expect(nativeProcessTool(tool({ state: 'completed', timing: { startedAt: '1700000000000', finishedAt: '1700000000010' },
      payload: { kind: 'tool', name: 'actual-tool', input: { value: 0 }, output: false, error: 0, truncated: true } }))).toEqual({
      id: 'actual-tool-call', name: 'actual-tool', displayName: null, status: 'complete', input: '{"value":0}', inputPreview: null, output: 'false',
      outputPreview: null, locations: [], isOutputTruncated: true, startedAt: 1700000000000, completedAt: 1700000000010, error: '0' });
    expect(nativeProcessTool(tool())).toMatchObject({ startedAt: null, completedAt: null });
    expect(nativeProcessTool(tool({ toolCallId: undefined }))).toBeUndefined();
    expect(nativeProcessTool(tool({ state: 'interrupted' }))).toBeUndefined();
  });
  it('replaces a running tool snapshot exactly once in the original reducer', async () => {
    const s = setup(); await s.start(); s.publish(snapshot([tool()]));
    await vi.waitFor(() => expect(s.events()).toHaveLength(1));
    s.publish(snapshot([tool({ state: 'completed', payload: { kind: 'tool', name: 'actual-tool', output: 'actual output' } })], '2'));
    await vi.waitFor(() => expect(s.events()).toHaveLength(2)); s.publish(snapshot([tool()], '1'));
    expect(reduceOriginal(s.events())).toMatchObject([{ kind: 'tool_call', turn_id: 'actual-turn', tool: { id: 'actual-tool-call', status: 'complete', output: 'actual output' } }]);
    expect(s.emit.mock.calls[0]).toMatchObject(['agentcore:chat-event', { agentId: 'actual-root-agent', conversationId: 'root' }]);
    s.api.reset();
  });
  it('turns verified append-only reasoning snapshots into deltas and a real completion', async () => {
    const s = setup(); await s.start();
    s.publish(snapshot([reasoning('first')])); await vi.waitFor(() => expect(s.events()).toHaveLength(1));
    s.publish(snapshot([reasoning('first next')], '2')); await vi.waitFor(() => expect(s.events()).toHaveLength(2));
    s.publish(snapshot([reasoning('first next', { state: 'completed', timing: { durationMs: '25', finishedAt: '1700000000025' } })], '3'));
    await vi.waitFor(() => expect(s.events()).toHaveLength(3));
    expect(s.events()).toMatchObject([{ type: 'reasoning_delta', text: 'first' }, { type: 'reasoning_delta', text: ' next' },
      { type: 'reasoning_done', text: 'first next', duration_ms: 25, timestamp: 1700000000025 }]);
    expect(reduceOriginal(s.events())).toMatchObject([{ kind: 'reasoning', text: 'first next', is_complete: true, duration_ms: 25 }]); s.api.reset();
  });
  it('does not append a revised prefix or fake completion from a running correction', async () => {
    const s = setup(); await s.start(); s.publish(snapshot([reasoning('initial')]));
    await vi.waitFor(() => expect(s.events()).toHaveLength(1)); s.publish(snapshot([reasoning('changed prefix')], '2'));
    s.publish(snapshot([reasoning('changed prefix', { state: 'completed' })], '3'));
    await vi.waitFor(() => expect(s.events()).toHaveLength(2));
    expect(reduceOriginal(s.events())).toMatchObject([{ kind: 'reasoning', text: 'changed prefix', is_complete: true }]); s.api.reset();
  });
  it('skips unknown bindings and never promotes a provider run into a canonical Turn', async () => {
    const s = setup(); await s.start(); s.publish(snapshot([tool({ turnId: undefined }), tool({ processId: 'another', scope: 'unknown' })]));
    await Promise.resolve(); expect(s.events()).toEqual([]);
    s.publish(snapshot([tool()], '2')); await vi.waitFor(() => expect(s.events()).toHaveLength(1));
    expect(s.events()[0].turn_id).toBe('actual-turn'); s.api.reset();
  });
  it('rejects unknown root/generation, excessive body size and unrepresentable shorter final reasoning', async () => {
    const foreign = setup(); await foreign.start(); const source = snapshot([tool()]); source.data.conversationId = 'foreign'; foreign.publish(source);
    await vi.waitFor(() => expect(foreign.onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'PROTOCOL_ERROR' })));
    const s = setup(); await s.start(); s.publish(snapshot([reasoning('long previous text')])); await vi.waitFor(() => expect(s.events()).toHaveLength(1));
    s.publish(snapshot([reasoning('short', { state: 'completed' })], '2'));
    await vi.waitFor(() => expect(s.onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'UNSUPPORTED' })));
    expect(nativeProcessTool.bind(null, tool({ payload: { kind: 'tool', name: 'actual', input: 'x'.repeat(262145) } }))).toThrow(/budget/);
  });
  it('coalesces registration, releases SDK subscriptions and drops late auth snapshots', async () => {
    const s = setup(); await Promise.all([s.start(), s.start()]); expect(s.conversations.observeLiveProcess).toHaveBeenCalledOnce();
    s.revoke(); s.publish(snapshot([tool()])); await Promise.resolve(); expect(s.emit).not.toHaveBeenCalled();
    expect(s.unsubscribe).toHaveBeenCalledOnce(); s.api.reset(); expect(s.unsubscribe).toHaveBeenCalledOnce();
  });
});

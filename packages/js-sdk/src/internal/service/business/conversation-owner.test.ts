import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationOwnerResolver, type OwnerGroup, type OwnerPorts } from './conversation-owner';

const group = (id: string, cid = 'conversation', controller = 'AG-A', generation = 1): OwnerGroup =>
  ({ groupId: id, conversationId: cid, controllerUserId: controller, membershipGeneration: generation, status: 'ready' });
function harness(rows: OwnerGroup[] = [group('g')]) {
  const state = { rows, valid: true };
  const ports: OwnerPorts = {
    known: vi.fn(() => []),
    page: vi.fn(async () => ({ groups: state.rows, nextCursor: null, hasMore: false })),
    batch: vi.fn(async ids => ({ groups: state.rows.filter(g => ids.includes(g.groupId)), unavailable: [] })),
    valid: () => state.valid,
  };
  return { state, ports, owner: new ConversationOwnerResolver(ports) };
}
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('conversation owner metadata authority', () => {
  it('does no work before explicit resolve and ignores a wrong hint when CID is unique', async () => {
    const h = harness(); expect(h.ports.page).not.toHaveBeenCalled();
    expect(await h.owner.resolve('conversation', 'wrong-display-owner')).toEqual(group('g'));
    expect(h.ports.batch).toHaveBeenCalledExactlyOnceWith(['g']); h.owner.close();
  });
  it('does not treat a partial known group set as a uniqueness proof', async () => {
    const h = harness([group('g'), group('uncached', 'conversation', 'AG-A')]);
    h.ports.known = () => [group('g')];
    await expect(h.owner.resolve('conversation', 'AG-A')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(h.ports.page).toHaveBeenCalledTimes(1); expect(h.ports.batch).not.toHaveBeenCalled(); h.owner.close();
  });
  it('coalesces identical lookups and shares the account scan between different CIDs', async () => {
    const h = harness([group('a', 'a'), group('b', 'b')]), gate = deferred<Awaited<ReturnType<OwnerPorts['page']>>>();
    h.ports.page = vi.fn(() => gate.promise);
    const a = h.owner.resolve('a'), same = h.owner.resolve('a'), b = h.owner.resolve('b');
    expect(a).toBe(same); expect(h.ports.page).toHaveBeenCalledTimes(1);
    gate.resolve({ groups: h.state.rows, nextCursor: null, hasMore: false });
    expect((await Promise.all([a, b])).map(g => g.conversationId)).toEqual(['a', 'b']);
    expect(h.ports.batch).toHaveBeenCalledTimes(2); h.owner.close();
  });
  it('accepts empty advancing pages, then proves uniqueness only after the last page', async () => {
    const h = harness(); h.ports.page = vi.fn(async q => q.cursor ? { groups: [group('g')], nextCursor: null, hasMore: false } : { groups: [], nextCursor: 'next', hasMore: true });
    await expect(h.owner.resolve('conversation')).resolves.toMatchObject({ groupId: 'g' });
    expect(h.ports.page).toHaveBeenCalledTimes(2); h.owner.close();
  });
  it('rejects a non-advancing cursor rather than claiming an empty directory', async () => {
    const h = harness(); h.ports.page = vi.fn(async () => ({ groups: [], nextCursor: 'same', hasMore: true }));
    await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    expect(h.ports.batch).not.toHaveBeenCalled(); h.owner.close();
  });
  it('uses controller only for multiple CID matches and rejects unresolved ambiguity', async () => {
    const h = harness([group('a'), group('b', 'conversation', 'AG-B')]);
    await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(h.owner.resolve('conversation', 'not-a-controller')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(h.owner.resolve('conversation', 'AG-B')).resolves.toMatchObject({ groupId: 'b', controllerUserId: 'AG-B' });
    expect(h.ports.page).toHaveBeenCalledTimes(1); h.owner.close();
  });
  it('rejects two groups for the same CID and controller', async () => {
    const h = harness([group('a'), group('b')]);
    await expect(h.owner.resolve('conversation', 'AG-A')).rejects.toMatchObject({ code: 'CONFLICT' }); h.owner.close();
  });
  it('deduplicates identical groups across pages but rejects changing metadata', async () => {
    const h = harness(); h.ports.page = vi.fn(async q => ({ groups: [group('g')], nextCursor: q.cursor ? null : 'next', hasMore: !q.cursor }));
    await expect(h.owner.resolve('conversation')).resolves.toMatchObject({ groupId: 'g' }); h.owner.close();
    const changed = harness(); changed.ports.page = vi.fn(async q => ({ groups: [group('g', 'conversation', q.cursor ? 'AG-B' : 'AG-A')], nextCursor: q.cursor ? null : 'next', hasMore: !q.cursor }));
    await expect(changed.owner.resolve('conversation')).rejects.toMatchObject({ code: 'CONFLICT' }); changed.owner.close();
  });
  it('revalidates every positive cache hit using the authoritative batch endpoint', async () => {
    const h = harness(); await h.owner.resolve('conversation'); await h.owner.resolve('conversation');
    expect(h.ports.page).toHaveBeenCalledTimes(1); expect(h.ports.batch).toHaveBeenCalledTimes(2); h.owner.close();
  });
  it('never falls back to old metadata after authoritative revocation', async () => {
    const h = harness(); await h.owner.resolve('conversation');
    h.ports.batch = vi.fn(async () => ({ groups: [], unavailable: [{ groupId: 'g', code: 'NOT_VIRTUAL_GROUP_MEMBER' }] }));
    await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    h.state.rows = []; await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(h.ports.page).toHaveBeenCalledTimes(2); h.owner.close();
  });
  it.each(['controller', 'conversation', 'generation', 'closed'])('rejects changed batch authority: %s', async kind => {
    const h = harness(); const changed = group('g');
    if (kind === 'controller') changed.controllerUserId = 'AG-B';
    if (kind === 'conversation') changed.conversationId = 'other';
    if (kind === 'generation') changed.membershipGeneration++;
    if (kind === 'closed') changed.status = 'closed';
    h.ports.batch = vi.fn(async () => ({ groups: [changed], unavailable: [] }));
    await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'FORBIDDEN' }); h.owner.close();
  });
  it('does not route closed or controller-less scan metadata', async () => {
    const h = harness([{ ...group('g'), status: 'closed' }]);
    await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'NOT_FOUND' }); h.owner.close();
    const missing = harness([{ ...group('g'), controllerUserId: undefined }]);
    await expect(missing.owner.resolve('conversation')).rejects.toMatchObject({ code: 'SYNC_NOT_READY' }); missing.owner.close();
  });
  it('expires positive proof at thirty seconds and negative proof within one second', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0); const h = harness();
    await h.owner.resolve('conversation'); vi.setSystemTime(29999); await h.owner.resolve('conversation'); expect(h.ports.page).toHaveBeenCalledTimes(1);
    vi.setSystemTime(30000); await h.owner.resolve('conversation'); expect(h.ports.page).toHaveBeenCalledTimes(2);
    await expect(h.owner.resolve('new')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    h.state.rows = [...h.state.rows, group('new', 'new')]; vi.setSystemTime(31001);
    await expect(h.owner.resolve('new')).resolves.toMatchObject({ conversationId: 'new' }); h.owner.close();
  });
  it('does not claim a false miss when another CID starts a concurrent cache rebuild', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0); const h = harness(); await h.owner.resolve('conversation');
    vi.setSystemTime(1001); const gate = deferred<Awaited<ReturnType<OwnerPorts['page']>>>(); h.ports.page = vi.fn(() => gate.promise);
    const positive = h.owner.resolve('conversation'), added = h.owner.resolve('new');
    h.state.rows = [...h.state.rows, group('new', 'new')]; gate.resolve({ groups: h.state.rows, nextCursor: null, hasMore: false });
    expect((await Promise.all([positive, added])).map(g => g.conversationId)).toEqual(['conversation', 'new']); h.owner.close();
  });
  it('retains the cursor when the per-run page budget is exhausted', async () => {
    const h = harness(); let pages = 0;
    h.ports.page = vi.fn(async q => { const n = Number(q.cursor ?? 0); pages++; return n < 64 ? { groups: [], nextCursor: String(n + 1), hasMore: true } : { groups: [group('g')], nextCursor: null, hasMore: false }; });
    await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'SYNC_NOT_READY' }); expect(pages).toBe(64);
    await expect(h.owner.resolve('conversation')).resolves.toMatchObject({ groupId: 'g' }); expect(pages).toBe(65); h.owner.close();
  });
  it('retains progress when the time budget is exhausted between pages', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0); const h = harness();
    h.ports.page = vi.fn(async q => { if (!q.cursor) { vi.setSystemTime(8001); return { groups: [], nextCursor: 'next', hasMore: true }; } return { groups: [group('g')], nextCursor: null, hasMore: false }; });
    await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    await expect(h.owner.resolve('conversation')).resolves.toMatchObject({ groupId: 'g' }); h.owner.close();
  });
  it('releases a failed page so the next explicit lookup can retry', async () => {
    const h = harness(); h.ports.page = vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValue({ groups: [group('g')], nextCursor: null, hasMore: false });
    await expect(h.owner.resolve('conversation')).rejects.toThrow('temporary');
    await expect(h.owner.resolve('conversation')).resolves.toMatchObject({ groupId: 'g' }); h.owner.close();
  });
  it('fences a batch result if the owner index is invalidated before it returns', async () => {
    const h = harness(), gate = deferred<Awaited<ReturnType<OwnerPorts['batch']>>>(); h.ports.batch = vi.fn(() => gate.promise);
    const pending = expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await vi.waitFor(() => expect(h.ports.batch).toHaveBeenCalledTimes(1)); h.owner.invalidate(); await pending;
    gate.resolve({ groups: [group('g')], unavailable: [] }); h.owner.close();
  });
  it('bounds a stalled page and does not start overlapping requests after timeout', async () => {
    vi.useFakeTimers(); const h = harness(), gate = deferred<Awaited<ReturnType<OwnerPorts['page']>>>(); h.ports.page = vi.fn(() => gate.promise);
    const pending = expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    await vi.advanceTimersByTimeAsync(8000); await pending;
    await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'SYNC_NOT_READY' }); expect(h.ports.page).toHaveBeenCalledTimes(1);
    gate.resolve({ groups: [group('g')], nextCursor: null, hasMore: false }); await Promise.resolve(); await Promise.resolve();
    h.owner.close();
  });
  it('bounds distinct pending CID requests at 128 and cancels them on close', async () => {
    const h = harness(), gate = deferred<Awaited<ReturnType<OwnerPorts['page']>>>(); h.ports.page = vi.fn(() => gate.promise);
    const pending = Array.from({ length: 128 }, (_, i) => h.owner.resolve(String(i)).catch(e => e.code));
    await expect(h.owner.resolve('overflow')).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    h.owner.close(); expect(await Promise.all(pending)).toEqual(Array(128).fill('CLIENT_CLOSED'));
    gate.resolve({ groups: [], nextCursor: null, hasMore: false });
  });
  it('rejects stale authorization and invalidation without publishing an old page', async () => {
    const h = harness(), gate = deferred<Awaited<ReturnType<OwnerPorts['page']>>>(); h.ports.page = vi.fn(() => gate.promise);
    const pending = expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'FORBIDDEN' }); h.owner.invalidate(); await pending;
    gate.resolve({ groups: [group('old')], nextCursor: null, hasMore: false }); await Promise.resolve(); await Promise.resolve();
    h.ports.page = vi.fn(async () => ({ groups: [group('g')], nextCursor: null, hasMore: false }));
    await expect(h.owner.resolve('conversation')).resolves.toMatchObject({ groupId: 'g' });
    h.state.valid = false; await expect(h.owner.resolve('conversation')).rejects.toMatchObject({ code: 'FORBIDDEN' }); h.owner.close();
  });
  it('enforces the total metadata row bound without returning partial uniqueness', async () => {
    const h = harness(); h.ports.page = vi.fn(async q => { const p = Number(q.cursor ?? 0); return { groups: Array.from({ length: 200 }, (_, i) => group(`g${p * 200 + i}`, `c${p * 200 + i}`)), nextCursor: String(p + 1), hasMore: true }; });
    await expect(h.owner.resolve('missing')).rejects.toMatchObject({ code: 'SYNC_NOT_READY' }); expect(h.ports.page).toHaveBeenCalledTimes(50); expect(h.ports.batch).not.toHaveBeenCalled(); h.owner.close();
  });
  it('enforces UTF-8 metadata bytes before committing an oversized page', async () => {
    const h = harness(); const text = '界'.repeat(168);
    h.ports.page = vi.fn(async q => { const p = Number(q.cursor ?? 0); return { groups: Array.from({ length: 200 }, (_, i) => group(text + String(p * 200 + i), text + 'C', text + 'A')), nextCursor: String(p + 1), hasMore: true }; });
    await expect(h.owner.resolve('missing')).rejects.toMatchObject({ code: 'SYNC_NOT_READY' }); expect(vi.mocked(h.ports.page).mock.calls.length).toBeLessThan(51); expect(h.ports.batch).not.toHaveBeenCalled(); h.owner.close();
  });
});

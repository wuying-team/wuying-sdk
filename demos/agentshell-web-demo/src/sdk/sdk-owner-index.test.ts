import { describe, expect, it, vi } from 'vitest';
import { summarySidebar } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/summary-sidebar';
import { testScope } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';

const row = (id: string, archived = 1, pinned = 0) => ({ id, name: 'Owner history', agentId: 'actual-agent',
  conversationRole: 'primary', conversationKind: 'standard', originType: 'shell', archived, pinned,
  lastActivityAt: 1700000000000, updatedAt: 1700000000000, createdAt: 1699999999000 });

describe('cold archived metadata through the existing authorized owner index', () => {
  it('reads archived owner rows without requiring hot transcript cache or fabricating pin ordering', async () => {
    const rpc = vi.fn(async () => ({ conversations: [row('archived-cold'), row('archived-pinned', 1, 1)] }));
    const result = await summarySidebar(testScope, 'sidebarRows', { runtimeId: testScope.runtimeId, archive: 'archived', pin: 'all', order: 'activity', limit: 100 }, rpc);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('gateway.listSessions', { archived: true, conversationKind: 'standard', dataScope: 'local_root', limit: 100 });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({ conversationId: 'archived-cold', archived: true });
  });
  it('retains exact archive and pin predicates and refuses a mismatched owner page', async () => {
    const request = { runtimeId: testScope.runtimeId, archive: 'archived' as const, pin: 'unpinned' as const, order: 'activity' as const, limit: 100 };
    const rpc = vi.fn(async () => ({ conversations: [row('actual-archived')] }));
    await summarySidebar(testScope, 'sidebarRows', request, rpc);
    expect(rpc.mock.calls[0]).toEqual(['gateway.listSessions', { archived: true, pinned: false, conversationKind: 'standard', dataScope: 'local_root', limit: 100 }]);
    await expect(summarySidebar(testScope, 'sidebarRows', request, async () => ({ conversations: [row('wrong-archive', 0)] }))).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    await expect(summarySidebar(testScope, 'sidebarRows', request, async () => ({ conversations: [row('wrong-pin', 1, 1)] }))).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });
  it('binds archived cursors to their query and rejects grouped or unsupported ordering', async () => {
    const request = { runtimeId: testScope.runtimeId, archive: 'archived' as const, pin: 'all' as const, order: 'activity' as const, limit: 1 };
    const rpc = vi.fn(async () => ({ conversations: [row('a'), row('b')] }));
    const first = await summarySidebar(testScope, 'sidebarRows', request, rpc);
    const second = await summarySidebar(testScope, 'sidebarRows', { ...request, cursor: first.nextCursor! }, rpc);
    expect(first.items[0]).toMatchObject({ conversationId: 'a' }); expect(second.items[0]).toMatchObject({ conversationId: 'b' });
    await expect(summarySidebar(testScope, 'sidebarRows', { ...request, pin: 'unpinned', cursor: first.nextCursor! }, rpc)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(summarySidebar(testScope, 'sidebarRows', { ...request, order: 'pinned' }, rpc)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    const { order: _order, ...groupRequest } = request;
    await expect(summarySidebar(testScope, 'sidebarGroups', { ...groupRequest, dimension: 'computer' }, rpc)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});

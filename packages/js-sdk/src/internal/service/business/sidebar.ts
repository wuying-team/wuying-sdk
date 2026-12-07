import type * as M from '../../../model/business';
import type { View } from './view';
import { BusinessError, canonical, fields, sortKey, text } from './common';
import { page } from './service';
export function sidebarFilter(req: M.SidebarFilter) {
    if (req.runtimeId !== undefined)
        text(req.runtimeId, 'runtimeId');
    if (req.titleQuery !== undefined && typeof req.titleQuery !== 'string')
        throw new BusinessError('INVALID_ARGUMENT', 'Invalid titleQuery');
    if (req.archive && !['active', 'archived', 'all'].includes(req.archive) || req.pin && !['all', 'pinned', 'unpinned'].includes(req.pin) || req.category && req.category !== 'standard')
        throw new BusinessError('INVALID_ARGUMENT', 'Invalid sidebar filter');
}
function matches(c: M.Conversation, req: M.SidebarFilter) {
    return c.presentation?.visibleInSidebar === true && (!req.runtimeId || c.runtimeId === req.runtimeId) &&
        (req.archive === 'all' || c.archived === (req.archive === 'archived')) &&
        (!req.pin || req.pin === 'all' || c.pinned === (req.pin === 'pinned')) &&
        (!req.titleQuery || c.name.toLowerCase().includes(req.titleQuery.trim().toLowerCase()));
}
/** Resolve only explicit, unambiguous environment evidence from this authorized view.
 * Query filters must not change group identity between the directory and its rows. */
function computerEnvironments(v: View) {
    const environments = new Map<string, string | null>();
    for (const c of v.conversations) {
        const id = c.presentation?.environmentId;
        if (!c.presentation?.visibleInSidebar || !id) continue;
        const previous = environments.get(c.runtimeId);
        environments.set(c.runtimeId, previous === undefined ? id : previous === id ? id : null);
    }
    return environments;
}
const environment = (c: M.Conversation, environments: Map<string, string | null>) => c.presentation?.environmentId || environments.get(c.runtimeId) || undefined;
const key = (c: M.Conversation, dimension: 'computer' | 'agent', environments: Map<string, string | null>) => canonical(dimension === 'computer'
    ? ['sidebar-v1', 'computer', environment(c, environments) ?? 'runtime:' + c.runtimeId]
    : c.mode === 'group' ? ['sidebar-v1', 'group'] : c.presentation?.productId ? ['sidebar-v1', 'agent', c.presentation.productId] : ['sidebar-v1', 'unknown']);
export function selectGroups(req: M.ConversationGroupQuery) {
    fields(req, ['runtimeId', 'titleQuery', 'archive', 'pin', 'category', 'dimension', 'groupSearch', 'specialLabelMatches', 'limit', 'cursor'], ['dimension']);
    sidebarFilter(req);
    if (!['computer', 'agent'].includes(req.dimension) || req.groupSearch !== undefined && typeof req.groupSearch !== 'string' || req.specialLabelMatches && (!Array.isArray(req.specialLabelMatches) || req.specialLabelMatches.some(v => !['group', 'unknown'].includes(v))))
        throw new BusinessError('INVALID_ARGUMENT', 'Invalid group query');
    return (v: View, p: M.Projection) => {
        const environments = req.dimension === 'computer' ? computerEnvironments(v) : new Map<string, string | null>();
        const groups = new Map<string, M.SidebarGroup>();
        for (const c of v.conversations.filter(c => matches(c, req))) {
            const groupKey = key(c, req.dimension, environments), previous = groups.get(groupKey);
            if (previous) {
                previous.count!++;
                if (BigInt(c.lastActivityAt) > BigInt(previous.lastActivityAt))
                    previous.lastActivityAt = c.lastActivityAt;
                if (previous.runtimeId !== c.runtimeId)
                    delete previous.runtimeId;
                continue;
            }
            const kind = req.dimension === 'computer' ? 'computer' : c.mode === 'group' ? 'group' : c.presentation?.productId ? 'agent' : 'unknown';
            groups.set(groupKey, { groupKey, kind, count: 1, countAccuracy: p.coverage === 'complete' ? 'exact' : 'partial', lastActivityAt: c.lastActivityAt, runtimeId: c.runtimeId,
                ...(kind === 'computer' ? { displayName: c.presentation?.environmentName || environment(c, environments) || c.runtimeId } : kind === 'agent' ? { productId: c.presentation?.productId, displayName: c.presentation?.productId } : {}), });
        }
        const search = req.groupSearch?.trim().toLowerCase();
        const list = [...groups.values()].filter(g => !search || (g.displayName ?? '').toLowerCase().includes(search) || req.specialLabelMatches?.includes(g.kind as 'group' | 'unknown'));
        return page(list, req, { ...req, cursor: undefined, limit: undefined }, p.generation, g => [sortKey((18446744073709551615n - BigInt(g.lastActivityAt)).toString()), g.groupKey]);
    };
}
export function selectSidebarRows(req: M.SidebarRowsQuery) {
    if (req.order !== undefined && req.order !== 'activity' && req.order !== 'pinned')
        throw new BusinessError('INVALID_ARGUMENT', 'Invalid sidebar order');
    fields(req, ['runtimeId', 'titleQuery', 'archive', 'pin', 'category', 'group', 'limit', 'cursor', 'order']);
    sidebarFilter(req);
    if (req.group) {
        fields(req.group, ['dimension', 'groupKey'], ['dimension', 'groupKey']);
        if (!['computer', 'agent'].includes(req.group.dimension))
            throw new BusinessError('INVALID_ARGUMENT', 'Invalid dimension');
        text(req.group.groupKey, 'groupKey');
    }
    return (v: View, p: M.Projection) => {
        const environments = req.group?.dimension === 'computer' ? computerEnvironments(v) : new Map<string, string | null>();
        return page(v.conversations.filter(c => matches(c, req) && (!req.group || key(c, req.group.dimension, environments) === req.group.groupKey)), req, { ...req, cursor: undefined, limit: undefined }, p.generation, c => [...(req.order === 'pinned' ? [c.pinned ? '0' : '1', c.presentation?.pinOrder?.padStart(20, '0') ?? '18446744073709551615'] : []), sortKey((18446744073709551615n - BigInt(c.lastActivityAt)).toString()), c.runtimeId, c.conversationId]);
    };
}

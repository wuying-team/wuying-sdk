import type * as M from '../../../model/business';
import { BusinessError, canonical, record } from './common';
import { sha256Hex } from '../../integrate/agentim/message/canonical';
export const executionRevision = (owner: string, turn: string, role: string) => BigInt('0x' + sha256Hex(new TextEncoder().encode(canonical([owner, turn, role]))).slice(0, 15)).toString();
export function executionSnapshot(value: unknown, ref: M.ConversationRef): M.ActiveExecutionSnapshot {
    const r = record(value), c = record(r.conversation);
    if (c.id !== ref.conversationId)
        throw new BusinessError('PROTOCOL_ERROR', 'Execution conversation mismatch');
    if ((r.readProjection as any)?.stale === true || !['primary', 'group'].includes(String(c.conversationRole)))
        return { executions: [], complete: false };
    const executions: M.ActiveExecution[] = [];
    for (const wire of Array.isArray(r.turns) ? r.turns : []) {
        // SessionResult contains the Store Turn DTO with exported Go field names.
        const t = { conversationId: wire.ConversationID ?? wire.conversationId, id: wire.ID ?? wire.id, status: wire.Status ?? wire.status };
        if (t.conversationId !== ref.conversationId || t.status !== 'active' || typeof t.id !== 'string')
            continue;
        const owner = ref.conversationId, role = 'single';
        executions.push({ ...ref, executionId: canonical([owner, t.id]), ownerConversationId: owner, turnId: t.id, role, state: 'active', cancel: { supported: true }, revision: executionRevision(owner, t.id, role) });
    }
    for (const t of Array.isArray(r.groupActiveChildren) ? r.groupActiveChildren : []) {
        if (t.parentConversationId !== ref.conversationId || !['child', 'child_delegated'].includes(t.conversationRole) || typeof t.conversationId !== 'string' || typeof t.turnId !== 'string' || typeof t.memberId !== 'string')
            continue;
        const role = t.conversationId === r.coordinatorConversationId ? 'coordinator' : 'participant';
        executions.push({ ...ref, executionId: canonical([t.conversationId, t.turnId]), ownerConversationId: t.conversationId, turnId: t.turnId, memberId: t.memberId, role, state: 'active', cancel: { supported: true }, revision: executionRevision(t.conversationId, t.turnId, role) });
    }
    return { executions, complete: Array.isArray(r.turns) && (c.conversationRole === 'primary' || Array.isArray(r.groupActiveChildren)) };
}

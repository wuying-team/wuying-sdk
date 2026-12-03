import type * as M from '../../../model/business';
import { BusinessError, int64, record, text } from './common';
import type { ReplicaRow, Scope } from './ports';
import { emptyView, type ProjectionRecipe, type View } from './view';
/** Source-specific derivations belong to the authorized export recipe, never to a Manager. */
export interface AGExportBindings {
  visibleConversation(raw: Record<string, unknown>): boolean;
  conversationCapabilities(raw: Record<string, unknown>): M.Conversation['capabilities'];
  sender(raw: Record<string, unknown>): M.Sender;
  blocks(raw: Record<string, unknown>, field: 'summaryOutput' | 'dataJson'): M.Block[];
  /** Only an exact, authorized bubble span may associate an Item with a product conversation. */
  item(raw: Record<string, unknown>): { conversationId: string; messageId: string } | undefined;
  turn(raw: Record<string, unknown>): { conversationId: string; turnId: string; state: M.Turn['state']; messageIds: string[] } | undefined;
  extend(view: View, rows: readonly ReplicaRow[], scope: Scope): void;
}
/** Explicit AG JSON projection recipe. int64 normalization is performed before persistence by the wire decoder.
 * Directory/config/permission schemas are provided through bindings when the authorized export is frozen.
 * Raw AG rows remain untouched in IndexedDB; this class builds read-only business DTOs.
 */
export class AGProjectionRecipe implements ProjectionRecipe {
  constructor(private bindings: AGExportBindings) {}
  decode(rows: readonly ReplicaRow[], scope: Scope): View {
    const view = emptyView();
    for (const row of rows) {
      if (row.deleted) continue;
      const r = record(row.data), runtimeId = scope.runtimeId, revision = int64(row.version);
      if (row.table === 'conversations') {
        if (!this.bindings.visibleConversation(r)) continue;
        if (r.conversationRole !== 'primary' && r.conversationRole !== 'group') continue;
        const state = 'unknown';
        view.conversations.push({ runtimeId, conversationId: text(r.id, 'id'), name: typeof r.name === 'string' ? r.name : '', mode: r.conversationRole === 'group' ? 'group' : 'single', agentId: typeof r.agentId === 'string' ? r.agentId : undefined, revision, executionState: state, availability: 'unknown', archived: r.archived === 1, pinned: r.pinned === 1, lastActivityAt: int64(r.lastActivityAt), capabilities: this.bindings.conversationCapabilities(r) });
      } else if (row.table === 'conversation_messages') {
        if (r.deletedAt !== undefined && int64(r.deletedAt) !== '0') continue;
        const states: Record<string, M.Message['state']> = { pending: 'pending', running: 'streaming', folded: 'folded', completed: 'completed', failed: 'failed', interrupted: 'interrupted', cancelled: 'cancelled' };
        view.messages.push({ runtimeId, conversationId: text(r.conversationId, 'conversationId'), messageId: text(r.id, 'id'), turnId: typeof r.turnId === 'string' && r.turnId ? r.turnId : undefined, sender: this.bindings.sender(r), blocks: this.bindings.blocks(r, 'summaryOutput'), state: states[String(r.executionStatus)] ?? 'unknown', position: int64(r.messageSequence), createdAt: int64(r.createdAt), revision });
      } else if (row.table === 'turn_items') {
        const association = this.bindings.item(r); if (!association) continue;
        const states: Record<string, M.Item['state']> = { streaming: 'streaming', completed: 'completed', error: 'failed', cancelled: 'cancelled', pending: 'pending', resolving: 'resolving', resolved: 'resolved', expired: 'expired', orphaned: 'orphaned' };
        view.items.push({ runtimeId, ...association, itemId: text(r.id, 'id'), turnId: text(r.turnId, 'turnId'), position: int64(r.position), revision, blocks: this.bindings.blocks(r, 'dataJson'), state: states[String(r.status)] ?? 'unknown' });
      } else if (row.table === 'turns') {
        const association = this.bindings.turn(r); if (association) view.turns.push({ runtimeId, ...association, revision });
      }
    }
    this.bindings.extend(view, rows, scope);
    for (const list of Object.values(view)) for (const value of list) {
      if ('runtimeId' in value && value.runtimeId !== scope.runtimeId) throw new BusinessError('PROTOCOL_ERROR', 'Export recipe produced a foreign runtime');
    }
    return view;
  }
}

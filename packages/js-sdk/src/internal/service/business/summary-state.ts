import type * as M from '../../../model/business';
import { Bus, clone } from './common';

type Entry = { request: number; row: M.Conversation };
type Coverage = { scope: string; conversations: Map<string, M.ConversationRef>; provides: boolean };
export interface SummaryChange { scope: string; ownership?: boolean }

/** One authorized display source, retained only by active readers and observers. */
export class ConversationSummaries {
  readonly bus = new Bus<SummaryChange>();
  private sequence = 0;
  private entries = new Map<string, Map<string, Entry>>();
  private barriers = new Map<string, number>();
  private owners = new Map<symbol, Coverage>();
  private activeOwners = new Set<symbol>();
  private readers = new Map<string, number>();

  begin(): number { return ++this.sequence; }
  retain(owner: symbol): void { this.activeOwners.add(owner); }

  hold(scope: string): () => void {
    this.readers.set(scope, (this.readers.get(scope) ?? 0) + 1);
    return () => {
      const count = (this.readers.get(scope) ?? 1) - 1;
      if (count) this.readers.set(scope, count); else this.readers.delete(scope);
      this.prune(scope);
    };
  }

  accept(scope: string, request: number, rows: M.Conversation[]): void {
    if (request < (this.barriers.get(scope) ?? 0)) return;
    const entries = this.entries.get(scope) ?? new Map<string, Entry>();
    this.entries.set(scope, entries);
    let changed = false;
    for (const row of rows) {
      const key = this.key(row), prior = entries.get(key);
      if (prior && prior.request > request) continue;
      entries.set(key, { request, row: clone(row) });
      changed = true;
    }
    if (changed) this.bus.emit({ scope });
  }

  row(scope: string, ref: M.ConversationRef): M.Conversation | undefined {
    const row = this.entries.get(scope)?.get(this.key(ref))?.row;
    return row && clone(row);
  }

  project(scope: string, row: M.Conversation): M.Conversation {
    const latest = this.row(scope, row);
    return { ...row, executionState: latest?.executionState ?? 'unknown' };
  }

  cover(owner: symbol, scope: string, rows: M.ConversationRef[], provides = true): void {
    if (!this.activeOwners.has(owner)) return;
    const previous = this.owners.get(owner);
    const conversations = new Map(rows.map(row => [this.key(row), {runtimeId:row.runtimeId,conversationId:row.conversationId}]));
    this.owners.set(owner, { scope, conversations, provides });
    const changed = !previous || previous.scope !== scope || previous.conversations.size !== conversations.size
      || [...previous.conversations.keys()].some(key => !conversations.has(key));
    if (previous && previous.scope !== scope) { this.prune(previous.scope); this.bus.emit({scope:previous.scope,ownership:true}); }
    if (changed) this.bus.emit({ scope, ownership: true });
    this.prune(scope);
  }

  refs(owner: symbol): M.ConversationRef[] { return [...(this.owners.get(owner)?.conversations.values() ?? [])]; }

  release(owner: symbol): void {
    this.activeOwners.delete(owner);
    const coverage = this.owners.get(owner);
    if (!coverage) return;
    this.owners.delete(owner);
    this.bus.emit({ scope: coverage.scope, ownership: true });
    this.prune(coverage.scope);
  }

  covered(scope: string, ref: M.ConversationRef): boolean {
    const key = this.key(ref);
    return [...this.owners.values()].some(owner => owner.provides && owner.scope === scope && owner.conversations.has(key));
  }

  failed(scope: string, request: number, refs: M.ConversationRef[]): void {
    let changed = false;
    for (const ref of refs) {
      const entry = this.entries.get(scope)?.get(this.key(ref));
      if (!entry || entry.request > request) continue;
      entry.request = request;
      entry.row = { ...entry.row, executionState: 'unknown' };
      changed = true;
    }
    if (changed) this.bus.emit({ scope });
  }

  unavailable(scope: string): void {
    const barrier = this.begin();
    this.barriers.set(scope, barrier);
    for (const entry of this.entries.get(scope)?.values() ?? []) {
      entry.request = barrier;
      entry.row = { ...entry.row, executionState: 'unknown' };
    }
    this.bus.emit({ scope });
    this.prune(scope);
  }

  close(): void { this.entries.clear(); this.barriers.clear(); this.owners.clear(); this.activeOwners.clear(); this.readers.clear(); this.bus.clear(); }
  private key(ref: M.ConversationRef): string { return JSON.stringify([ref.runtimeId, ref.conversationId]); }
  private prune(scope: string): void {
    if (this.readers.has(scope)) return;
    const owners = [...this.owners.values()].filter(owner => owner.scope === scope);
    const entries = this.entries.get(scope);
    for (const key of entries?.keys() ?? []) if (!owners.some(owner => owner.conversations.has(key))) entries!.delete(key);
    if (!owners.length) { this.entries.delete(scope); this.barriers.delete(scope); }
  }
}

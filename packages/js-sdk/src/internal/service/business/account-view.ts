import { canonical } from './common';
import type { ReplicaRow, Scope } from './ports';
export interface SourceReplica { scope: Scope; generation: string; commit: string; rows: ReplicaRow[] }
/** Source archives own cursors; business identity belongs to the authenticated user. */
export function mergeSources(sources: SourceReplica[]): ReplicaRow[] {
  const merged = new Map<string, ReplicaRow>();
  for (const source of sources) for (const row of source.rows) {
    // Hub/control records remain source-specific. Hub projection handles delivery dedup.
    const key = row.data.Source === 'hub' ? canonical([source.scope.installationId,row.table,row.key]) : canonical([row.table,row.key]);
    const old = merged.get(key);
    if (!old) { merged.set(key,row); continue; }
    if (canonical(row.data) === canonical(old.data) && !!row.deleted === !!old.deleted) continue;
    const payload = (r: ReplicaRow) => { try { return r.data.Source === 'store' ? JSON.parse(String(r.data.Payload)) : r.data; } catch { return {}; } };
    const a=payload(row), b=payload(old);
    if (canonical(a) === canonical(b) && !!row.deleted === !!old.deleted) continue;
    const time = (p: Record<string, unknown>) => {
      const v = p.updated_at ?? p.updatedAt;
      return typeof v === 'string' && /^\d+$/.test(v) || typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? BigInt(v as string | number) : undefined;
    };
    const next=time(a), prior=time(b);
    if (next !== undefined && prior !== undefined && next < prior) continue;
    // Store business rows arrive here already canonicalized; fallback records use input order.
    merged.set(key,row);
  }
  return [...merged.values()];
}

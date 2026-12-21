import { BusinessError, canonical } from './common';
import { decimal, object, nativeEntityKey, nativePayload } from './native-projection';
import { sha256Hex } from '../../integrate/agentim/message/canonical';
import type { Change, PushSink, ReplicaRow, Scope } from './ports';

export const recoveryType = 'gateway.outbox.agmessage.v2.recovery';
function bad(): never { throw new BusinessError('PROTOCOL_ERROR', 'Invalid AG recovery envelope'); }
const label = (v: unknown): string => typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : bad();
interface Round {
  group: string; root: string; machine: string; recovery: string; sequence: string;
  generation: string; h: string; phase: string; pages: number; total?: number; k?: string;
}

/** Business recovery metadata shares the existing replica transaction owner.
 * The AG inbox remains the sole received/applied cursor owner. */
export class AGRecovery {
  private active = new Set<string>();
  private owners = new Map<string,string>();
  private loaded = new Map<string, Promise<void>>();
  constructor(private readonly sink: () => PushSink | undefined) {}
  private owner(): PushSink { const sink = this.sink(); if (!sink) throw new BusinessError('CLIENT_CLOSED', 'Receiver closed'); return sink; }
  async restore(scope: Scope): Promise<void> {
    const key = canonical([scope]);
    let task = this.loaded.get(key);
    if (!task) {
      task = this.owner().rows(scope, 'ag_recovery').then(rows => {
        for (const row of rows) {
          this.owners.set(String(row.data.group),this.scopeKey(scope));
          if (row.data.phase !== 'covered') this.active.add(String(row.data.group));
          else this.active.delete(String(row.data.group));
        }
      });
      this.loaded.set(key, task);
      task.catch(() => { this.loaded.delete(key); });
    }
    await task;
  }
  recovering(group: string): boolean { return this.active.has(group); }
  private scopeKey(scope:Scope):string {return canonical([scope.tenantId,scope.userId,scope.runtimeId,scope.installationId]);}
  recoveringScope(scope:Scope):boolean {return [...this.active].some(group=>this.owners.get(group)===this.scopeKey(scope));}
  private async round(scope: Scope, group: string): Promise<Round | undefined> {
    return (await this.owner().rows(scope, 'ag_recovery')).find(r => r.key === group)?.data as unknown as Round | undefined;
  }
  private key(r: Round, part: string): string { return canonical([r.group, r.recovery, part]); }
  private async save(scope: Scope, seq: string, round: Round, changes: Change[] = [], reset = false): Promise<void> {
    const sink = this.owner(), streamId = 'agmsg:recovery:' + round.group;
    const previous = await sink.checkpoint(scope, streamId);
    if (previous && BigInt(previous) >= BigInt(seq)) return;
    await sink.store({ scope, streamId, predecessor: previous, checkpoint: seq, phase: { kind: 'incremental' },
      ...(reset ? { recoveryResetGroup: round.group } : {}), changes: [
      ...changes, { op: 'upsert', row: { table: 'ag_recovery', key: round.group, version: seq, data: { ...round } } },
    ] });
  }
  /** Store deltas received inside a recovery are durable, but not a partial baseline. */
  async delta(scope: Scope, group: string, seq: string, rows: Record<string, any>[], cleanup: Change[] = []): Promise<boolean> {
    const r = await this.round(scope, group);
    if (!r || r.phase === 'covered') return false;
    this.active.add(group);
    const changes: Change[] = [];
    for (const row of rows) {
      if (row.Source !== 'store' || row.RootConversationID !== r.root || row.GroupID && row.GroupID !== group) bad();
      if (typeof row.Payload !== 'string' || typeof row.EntityKey !== 'string' || typeof row.DataType !== 'string') bad();
      nativePayload(row); decimal(row.ID);
      changes.push({ op: 'upsert', row: { table: 'ag_recovery_delta', key: this.key(r, nativeEntityKey(row)), version: seq,
        data: { group, recovery: r.recovery, row: {table:'native_outbox',key:nativeEntityKey(row),version:decimal(row.ID),data:row} } } });
    }
    await this.save(scope, seq, r, [...changes,...cleanup]);
    return true;
  }
  async receive(scope: Scope, group: string, root: string, machine: string, seq: string, raw: unknown): Promise<void> {
    const e = object(raw);
    if (e.type !== recoveryType || e.machineId !== machine || e.rootConversationId !== root) bad();
    this.owners.set(group,this.scopeKey(scope));
    const incoming: Round = { group, root, machine, recovery: label(e.recoveryId), sequence: decimal(e.recoverySequence),
      generation: label(e.sourceGeneration), h: decimal(e.h), phase: label(e.phase), pages: 0 };
    if (BigInt(incoming.sequence) < 1n || !['begin', 'page', 'baseline_end', 'covered', 'chunk'].includes(incoming.phase)) bad();
    let r = await this.round(scope, group);
    if (r && r.generation === incoming.generation && BigInt(incoming.sequence) < BigInt(r.sequence)) return;
    if (e.phase === 'begin') {
      if (r && r.recovery === incoming.recovery) {
        if (r.sequence !== incoming.sequence || r.generation !== incoming.generation || r.h !== incoming.h) bad();
        if (r.phase !== 'covered') this.active.add(group);
        return;
      }
      if (r && r.generation === incoming.generation && BigInt(incoming.sequence) <= BigInt(r.sequence)) bad();
      this.active.add(group);
      this.owner().status(scope,{phase:'initializing',coverage:'partial'});
      await this.save(scope, seq, incoming, [], true);
      return;
    }
    if (!r || r.recovery !== incoming.recovery || r.sequence !== incoming.sequence || r.generation !== incoming.generation || r.h !== incoming.h) bad();
    if (r.phase !== 'covered') this.active.add(group);
    if (e.phase === 'chunk') {
      if (!Number.isInteger(e.chunkIndex) || !Number.isInteger(e.chunkCount) || e.chunkCount < 2 || e.chunkCount > 128 || e.chunkIndex < 0 || e.chunkIndex >= e.chunkCount ||
          typeof e.chunkDigest !== 'string' || !/^[a-f0-9]{64}$/.test(e.chunkDigest) || typeof e.chunkData !== 'string' || e.chunkData.length > 24576 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(e.chunkData)) bad();
      const key = this.key(r, canonical([e.page, e.chunkIndex]));
      const parts = (await this.owner().rows(scope, 'ag_recovery_chunk')).filter(x => x.data.group === group && x.data.recovery === r!.recovery && x.data.page === e.page);
      const prior = parts.find(x => x.key === key);
      const data = { group, recovery: r.recovery, page: e.page, index: e.chunkIndex, count: e.chunkCount, digest: e.chunkDigest, bytes: e.chunkData };
      if (prior && canonical(prior.data) !== canonical(data)) bad();
      if (!prior) parts.push({ table: 'ag_recovery_chunk', key, version: seq, data });
      if (parts.some(x => x.data.count !== e.chunkCount || x.data.digest !== e.chunkDigest)) bad();
      if (parts.length < e.chunkCount) {
        await this.save(scope, seq, r, [{ op: 'upsert', row: { table: 'ag_recovery_chunk', key, version: seq, data } }]);
        return;
      }
      const binary = parts.sort((a,b) => Number(a.data.index)-Number(b.data.index)).map((x,i) => {
        if (x.data.index !== i) bad(); return atob(String(x.data.bytes));
      }).join('');
      if (binary.length > 1048576) bad();
      const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
      if (sha256Hex(bytes) !== e.chunkDigest) bad();
      const page = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (page.phase !== 'page' || page.page !== e.page) bad();
      // The final fragment's commit includes the page; no ACK of a failed page.
      await this.receive(scope, group, root, machine, seq, page);
      return;
    }
    const sink = this.owner();
    if (e.phase === 'page') {
      if (!Number.isInteger(e.page) || e.page < 1 || e.page > 100000 || !Array.isArray(e.rows) || e.rows.length > 1024) bad();
      const pageKey = this.key(r, 'page:' + e.page), digest = sha256Hex(new TextEncoder().encode(canonical(e.rows)));
      const prior = (await sink.rows(scope, 'ag_recovery_page')).find(x => x.key === pageKey);
      if (prior) { if (prior.data.digest !== digest) bad(); return; }
      if (r.phase !== 'begin' && r.phase !== 'page' || e.page !== r.pages + 1) bad();
      const changes: Change[] = [];
      for (const value of e.rows) {
        const f = object(value), version = decimal(f.version);
        if (BigInt(version) < 1n || BigInt(version) > BigInt(r.h) || typeof f.payload !== 'string' || f.payload.length > 1048576) bad();
        const wire = { ID: Number.isSafeInteger(f.version) ? f.version : version, Source: 'store', DataType: label(f.dataType), EntityKey: label(f.entityKey),
          RootConversationID: root, GroupID: group, Payload: f.payload };
        label(f.conversationId); nativePayload(wire);
        const payload = object(JSON.parse(f.payload));
        if (payload.conversation_id !== undefined && payload.conversation_id !== f.conversationId) bad();
        changes.push({ op: 'upsert', row: { table: 'ag_recovery_fact', key: this.key(r, nativeEntityKey(wire)), version: seq,
          data: { group, recovery: r.recovery, row: {table:'native_outbox',key:nativeEntityKey(wire),version,data:wire} } } });
      }
      changes.push({ op: 'upsert', row: { table: 'ag_recovery_page', key: pageKey, version: seq, data: { group, recovery: r.recovery, digest } } });
      await this.save(scope, seq, { ...r, phase: 'page', pages: e.page }, changes);
      return;
    }
    const total = e.totalPages ?? 0;
    if (!Number.isInteger(total) || total < 0 || total !== r.pages) bad();
    if (e.phase === 'baseline_end') {
      if (!['begin','page','baseline_end','covered'].includes(r.phase)) bad();
      if (r.phase !== 'covered') await this.save(scope, seq, { ...r, phase: 'baseline_end', total });
      return;
    }
    const k = decimal(e.k ?? 0);
    if (BigInt(k) < BigInt(r.h) || !['baseline_end','covered'].includes(r.phase) || r.total !== total) bad();
    if (r.phase === 'covered') { if (r.k !== k) bad(); return; }
    // Source-complete root replacement is committed by the existing database
    // owner, without synthesized entity versions or transport cursor edits.
    const streamId = 'agmsg:recovery:' + group, previous = await sink.checkpoint(scope, streamId);
    await sink.store({ scope,streamId,predecessor:previous,checkpoint:seq,phase:{kind:'incremental'},
      rootReplacement: { root, sourceGeneration:r.generation, storeStream:'agmsg:'+group+':store', coveredThrough:k, staged:{group,recovery:r.recovery} }, changes:[
        {op:'upsert',row:{table:'ag_recovery',key:group,version:seq,data:{...r,phase:'covered',k}}},
      ] });
    this.active.delete(group);
    sink.invalidate?.(scope, [root]);
  }
}

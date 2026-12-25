import { mergeSources } from './account-view';
import type * as M from '../../../model/business';
import { Bus, BusinessError, canonical, clone, compare, int64, sortKey, text } from './common';
import { Database, type CommittedRow } from '../../storage/business-database';
import { scopeKey, type LiveFrame, type ReplicaRow, type Scope, type StoreBatch } from './ports';
import type { ProjectionRecipe, View } from './view';
interface Overlay { frame: LiveFrame; content: string; sequence: string; lastWire: string; received: number; obsoleteEpochs: Set<string> }
const runtimeCatalogTables = new Set(['agent_catalog', 'runtime_agent_catalog', 'runtime_model_catalog']);
interface State { scope: Scope; allowed: boolean; phase: M.Projection['phase']; coverage: M.Projection['coverage']; liveVersion: number; statusVersion: number; syncedAt?: string; overlays: Map<string, Overlay>; previews: Map<string, { row: ReplicaRow; at: number }>; previewVersion: number; storeVersion: number; reads: Map<string, ReturnType<Database['readAccount']>>; cached?: { size: number; conversationId: string; sources: Awaited<ReturnType<Database['readAccount']>>; previewVersion: number; storeVersion: number } }
export interface ReplicaChange { runtimeId: string; conversationIds?: readonly string[] }
type Sources = Awaited<ReturnType<Database['readAccount']>>;
export class Replica {
  readonly bus = new Bus<ReplicaChange>();
  readonly previewBus = new Bus<ReplicaChange>();
  // 只随同一个已读取快照共享投影；不缓存后续独立查询，其他标签页提交仍会被重新读取。
  private projections = new WeakMap<Sources, {state:State; key:string; expiresAt:number; value:{view:View;projection:M.Projection}}>();
  private sourceSizes = new WeakMap<Sources, number | undefined>();
  private states = new Map<string, State>();
  private closed = false;
  constructor(readonly database: Database, private readonly recipe: ProjectionRecipe) {}
  authorize(scopes: Scope[]) {
    for (const scope of scopes) {
      const old = this.states.get(scope.runtimeId);
      if (old && (scopeKey(old.scope) !== scopeKey(scope) || old.scope.authGeneration !== scope.authGeneration)) { old.allowed = false; old.overlays.clear(); old.previews.clear(); old.cached = undefined; }
      this.states.set(scope.runtimeId, { scope: clone(scope), allowed: true, phase: 'initializing', coverage: 'partial', liveVersion: 0, statusVersion: 0, overlays: new Map(), previews: new Map(), previewVersion: 0, storeVersion: 0, reads: new Map() });
    }
  }
  scope(runtimeId: string): Scope { return clone(this.state(runtimeId).scope); }
  invalidate(scope:Scope,conversationIds?:readonly string[]){this.verify(scope);this.bus.emit({runtimeId:scope.runtimeId,conversationIds});}
  runtimes(): string[] { return [...this.states.values()].filter(s => s.allowed).map(s => s.scope.runtimeId); }
  private state(runtime: string): State {
    if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Replica is closed');
    const s = this.states.get(runtime);
    if (!s?.allowed) throw new BusinessError('FORBIDDEN', 'Runtime is not authorized');
    return s;
  }
  private verify(scope: Scope): State {
    const s = this.state(scope.runtimeId);
    if (canonical(s.scope) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Stale identity or installation');
    return s;
  }
  status(scope: Scope, next: Pick<M.Projection, 'phase' | 'coverage'>) {
    const s = this.verify(scope);
    if (!['initializing', 'ready', 'stale', 'resyncing', 'unavailable'].includes(next.phase) || !['partial', 'complete'].includes(next.coverage)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid sync status');
    if (s.phase !== next.phase || s.coverage !== next.coverage) { s.phase = next.phase; s.coverage = next.coverage; s.statusVersion++; this.bus.emit({runtimeId:s.scope.runtimeId}); }
  }
  revoke(scope: Scope) { const s = this.verify(scope); s.allowed = false; s.overlays.clear(); s.previews.clear(); s.cached = undefined; s.liveVersion++; this.bus.emit({runtimeId:s.scope.runtimeId}); }
  previewRows(scope: Scope, table: string): ReplicaRow[] {
    const s = this.verify(scope);
    return [...s.previews.values()].filter(p => p.row.table === table && Date.now() - p.at < 120_000).map(p => clone(p.row));
  }
  /** A provisional display view. Durable inbox/Store cursors remain the only recovery facts. */
  preview(scope: Scope, rows: ReplicaRow[]) {
    const s = this.verify(scope);
    let changed = false;
    const roots=new Set<string>();
    for (const row of rows) {
      const detail = row.table === 'interaction_details' && typeof row.data.rootConversationId === 'string' && typeof row.data.ownerConversationId === 'string' && typeof row.data.requestId === 'string' && new TextEncoder().encode(JSON.stringify(row.data)).byteLength <= 262144;
      if (!detail && (row.table !== 'native_outbox' || row.data.Source !== 'hub' || row.data.DataType !== 'hub_frame' ||
          typeof row.data.RootConversationID !== 'string' || !row.data.RootConversationID ||
          typeof row.data.Payload !== 'string' || row.data.Payload.length > 262144)) continue;
      if (s.previews.has(row.key) && !detail) continue;
      const includeRoot=(entry:ReplicaRow)=>{const root=entry.data.RootConversationID??entry.data.rootConversationId;if(typeof root==='string'&&root)roots.add(root);};
      const previous=s.previews.get(row.key);if(previous)includeRoot(previous.row);
      includeRoot(row);
      s.previews.set(row.key, { row: clone(row), at: Date.now() });
      // 淘汰/覆盖的旧会话也要收到清除通知，不能只通知本批新包所属会话。
      while (s.previews.size > 2048) {const oldest=s.previews.keys().next().value!;includeRoot(s.previews.get(oldest)!.row);s.previews.delete(oldest);}
      changed = true;
    }
    if (changed) { s.previewVersion++; s.liveVersion++; const change={runtimeId:s.scope.runtimeId,conversationIds:[...roots]};this.previewBus.emit(change);this.bus.emit(change); }
  }
  async store(batch: StoreBatch) {
    const s = this.verify(batch.scope);
    text(batch.checkpoint, 'checkpoint'); text(batch.streamId, 'streamId');
    if (batch.changes.length > 500 || new TextEncoder().encode(canonical(batch)).byteLength > 1_048_576) throw new BusinessError('PROTOCOL_ERROR', 'Store batch exceeds its budget');
    for (const c of batch.changes) {
      if (c.op !== 'upsert' && c.op !== 'delete') throw new BusinessError('PROTOCOL_ERROR', 'Unsupported store operation');
      const r = c.op === 'upsert' ? c.row : c;
      text(r.table, 'table'); text(r.key, 'key'); int64(r.version);
    }
    let committed: CommittedRow[] = [];
    const visible = await this.database.apply(clone(batch), () => { this.verify(batch.scope); }, rows => { committed = rows; });
    this.verify(batch.scope);
    for (const change of batch.changes) if (change.op === 'upsert') s.previews.delete(change.row.key);
    if (!visible) return;
    s.storeVersion++;
    if (batch.rootReplacement) s.cached = undefined;
    // Advance the preview baseline from the database's accepted commit receipt.
    // Rejected/stale writes are absent; no second persistence/version policy.
    const cached = s.cached;
    if (cached && cached.storeVersion === s.storeVersion - 1 && batch.phase.kind === 'incremental') {
      const source = cached.sources.find(x => x.scope.installationId === batch.scope.installationId);
      if (source) {
        const sources = cached.sources.map(x => ({ ...x, rows: [...x.rows] }));
        const target = sources[cached.sources.indexOf(source)];
        for (const { row, replaced, business } of committed) {
          for (const x of sources) {
            x.rows = x.rows.filter(old => !replaced.some(prior => prior.table === old.table && prior.key === old.key) &&
              (business || x !== target || old.table !== row.table || old.key !== row.key));
          }
          if (!row.deleted && (row.table !== 'native_outbox' || !row.data.RootConversationID || row.data.RootConversationID === cached.conversationId)) target.rows.push(clone(row));
        }
        target.commit = (BigInt(target.commit) + 1n).toString();
        const size = this.cacheSize(sources);
        s.cached = size !== undefined ? { ...cached, sources, size, storeVersion: s.storeVersion } : undefined;
      }
    }
    // Most AG Hub/Store deliveries have no transient overlay. The committed
    // IndexedDB transaction is already the source of truth; reading and
    // decoding every row again here makes catch-up quadratic in history size.
    if (!s.overlays.size) { s.syncedAt = String(Date.now()); s.liveVersion++; this.publishCommitted(s); this.notifyCommitted(s,batch,committed); return committed; }
    // Only a committed row can retire memory. A stale/duplicate update cannot acknowledge newer live data.
    const current = await this.database.read(batch.scope); this.verify(batch.scope);
    for (const c of batch.changes) {
      if (c.op === 'delete') {
        // Exact message/item keys are defined by the export recipe; no substring matching.
        for (const [id, o] of s.overlays) {
          if ((c.table === 'conversation_messages' && c.key === o.frame.messageId) || (c.table === 'turn_items' && c.key === o.frame.itemId)) s.overlays.delete(id);
        }
      } else {
        const row = current.rows.find(r => r.table === c.row.table && r.key === c.row.key);
        if (!row || row.version !== c.row.version) continue;
        for (const coverage of c.coverage ?? []) {
          int64(coverage.through);
          for (const [id, o] of s.overlays) {
            if (o.frame.conversationId === coverage.conversationId && o.frame.messageId === coverage.messageId && o.frame.itemId === coverage.itemId && (BigInt(o.frame.epochRevision) < BigInt(coverage.epochRevision) || (o.frame.epoch === coverage.epoch && BigInt(coverage.through) >= BigInt(o.sequence)))) s.overlays.delete(id);
          }
        }
      }
    }
    // Snapshot chunk coverage becomes visible only at cutover; inspect the committed view, not only the end envelope.
    for (const row of current.rows) for (const coverage of row.liveCoverage ?? []) {
      for (const [id, o] of s.overlays) if (o.frame.conversationId === coverage.conversationId && o.frame.messageId === coverage.messageId && o.frame.itemId === coverage.itemId && (BigInt(o.frame.epochRevision) < BigInt(coverage.epochRevision) || (o.frame.epoch === coverage.epoch && BigInt(o.sequence) <= BigInt(coverage.through)))) s.overlays.delete(id);
    }
    const committedView = this.recipe.decode(current.rows.filter(r => !r.deleted), batch.scope);
    if ([...s.overlays.values()].some(o => committedView.items.some(i => i.conversationId === o.frame.conversationId && i.itemId === o.frame.itemId && BigInt(i.revision) > BigInt(o.frame.baseVersion)))) {
      if (s.phase !== 'stale') { s.phase = 'stale'; s.statusVersion++; }
    }
    s.syncedAt = String(Date.now()); s.liveVersion++; this.publishCommitted(s); this.notifyCommitted(s,batch,committed);
    return committed;
  }
  private notifyCommitted(s:State,batch:StoreBatch,rows:CommittedRow[]){
    // 快照切换可改变整个账号物化视图，继续使用全域失效；增量才使用提交回执里的新旧归属。
    if(batch.rootReplacement||batch.phase.kind==='snapshot'||!rows.length||rows.some(row=>!row.affected)){
      for(const state of this.states.values())if(state!==s){state.cached=undefined;state.storeVersion++;state.liveVersion++;}
      this.bus.emit();return;
    }
    const affected=new Map<string,Set<string>|null>();
    for(const row of rows)for(const scope of row.affected!){
      if(!scope.conversationId){affected.set(scope.runtimeId,null);continue;}
      if(affected.get(scope.runtimeId)===null)continue;
      const ids=affected.get(scope.runtimeId)??new Set<string>();ids.add(scope.conversationId);affected.set(scope.runtimeId,ids);
    }
    for(const [runtimeId,ids]of affected){
      const old=this.states.get(runtimeId);
      // Store实体可以在同账号设备之间迁移，旧设备缓存也必须失效，不能只通知写入者。
      if(old&&old!==s){old.cached=undefined;old.storeVersion++;old.liveVersion++;}
      this.bus.emit({runtimeId,conversationIds:ids?[...ids]:undefined});
    }
  }
  private publishCommitted(s: State) {
    // This baseline was advanced from the accepted database commit receipt.
    // Notify it without waiting behind another query, while ordinary readers
    // still reconcile against IndexedDB. Snapshot cutovers cannot use it.
    if (s.cached?.storeVersion === s.storeVersion) this.previewBus.emit({runtimeId:s.scope.runtimeId,conversationIds:[s.cached.conversationId]});
  }
  async live(frame: LiveFrame) {
    const s = this.verify(frame.scope);
    if (frame.runtimeId !== frame.scope.runtimeId) throw new BusinessError('PROTOCOL_ERROR', 'Live runtime mismatch');
    for (const k of ['conversationId', 'turnId', 'messageId', 'itemId', 'epoch'] as const) text(frame[k], k);
    int64(frame.sequence); int64(frame.baseVersion); int64(frame.epochRevision);
    if (frame.kind === 'end') return; // Not a durable Turn terminal fact.
    if (frame.kind !== 'replace' && frame.kind !== 'delta') throw new BusinessError('PROTOCOL_ERROR', 'Unknown live frame');
    if (typeof frame.text !== 'string') throw new BusinessError('PROTOCOL_ERROR', 'Live text must be a string');
    const persisted = await this.database.read(frame.scope); this.verify(frame.scope);
    const covers = persisted.rows.flatMap(r => r.liveCoverage ?? []).filter(c => c.conversationId === frame.conversationId && c.messageId === frame.messageId && c.itemId === frame.itemId);
    const covered = covers.sort((a, b) => BigInt(a.epochRevision) > BigInt(b.epochRevision) ? -1 : BigInt(a.epochRevision) < BigInt(b.epochRevision) ? 1 : BigInt(a.through) > BigInt(b.through) ? -1 : 1)[0];
    if (covered) {
      if (BigInt(frame.epochRevision) < BigInt(covered.epochRevision)) return;
      if (frame.epochRevision === covered.epochRevision) {
        if (frame.epoch !== covered.epoch) throw new BusinessError('PROTOCOL_ERROR', 'Conflicting epoch revision');
        if (BigInt(frame.sequence) <= BigInt(covered.through)) return;
      }
    }
    const view = this.recipe.decode(persisted.rows.filter(r => !r.deleted), frame.scope);
    const knownMessage = view.messages.find(m => m.conversationId === frame.conversationId && m.messageId === frame.messageId);
    const knownItem = view.items.find(i => i.conversationId === frame.conversationId && i.itemId === frame.itemId);
    const message = frame.messageBase ?? knownMessage, item = frame.itemBase ?? knownItem;
    if (!message || !item) { this.status(frame.scope, { phase: 'stale', coverage: 'partial' }); return; }
    if (message.runtimeId !== frame.runtimeId || message.conversationId !== frame.conversationId || message.messageId !== frame.messageId || (message.turnId && message.turnId !== frame.turnId) || item.turnId !== frame.turnId || item.messageId !== frame.messageId || item.itemId !== frame.itemId) throw new BusinessError('PROTOCOL_ERROR', 'Live metadata mismatch');
    int64(message.position); int64(message.revision); int64(message.createdAt); int64(item.position); int64(item.revision);
    const id = JSON.stringify([frame.conversationId, frame.messageId, frame.itemId]);
    let prior = s.overlays.get(id);
    if (prior && BigInt(frame.epochRevision) < BigInt(prior.frame.epochRevision)) return;
    if (prior && frame.epochRevision === prior.frame.epochRevision && frame.epoch !== prior.frame.epoch) throw new BusinessError('PROTOCOL_ERROR', 'Conflicting epoch revision');
    if (!prior && frame.kind === 'delta' && covered?.epoch === frame.epoch && covered.baseline && BigInt(frame.sequence) === BigInt(covered.through) + 1n) {
      const baselineRows = persisted.rows.filter(r => !(r.table === covered.baseline!.table && r.key === covered.baseline!.key));
      const baselineView = this.recipe.decode([...baselineRows, covered.baseline], frame.scope);
      const baselineItem = baselineView.items.find(i => i.conversationId === frame.conversationId && i.messageId === frame.messageId && i.itemId === frame.itemId);
      if (baselineItem) prior = { frame: { ...clone(frame), sequence: covered.through, baseVersion: covered.baseline.version, itemBase: baselineItem }, sequence: covered.through, content: baselineItem.blocks.filter(b => b.kind === 'text').map(b => b.text).join(''), lastWire: '', received: Date.now(), obsoleteEpochs: new Set() };
    }
    if (prior?.obsoleteEpochs.has(frame.epoch)) return;
    if (prior && prior.frame.epoch === frame.epoch) {
      if (BigInt(frame.sequence) < BigInt(prior.sequence)) return;
      if (frame.sequence === prior.sequence) { if (prior.lastWire !== canonical(frame)) throw new BusinessError('PROTOCOL_ERROR', 'Conflicting live sequence'); return; }
    }
    if (frame.kind === 'delta' && (!prior || prior.frame.epoch !== frame.epoch || BigInt(frame.sequence) !== BigInt(prior.sequence) + 1n)) { this.status(frame.scope, { phase: 'stale', coverage: s.coverage }); return; }
    const content = frame.kind === 'replace' ? frame.text : prior!.content + frame.text;
    const bytes = new TextEncoder().encode(content).byteLength;
    let total = bytes;
    for (const [key, o] of s.overlays) if (key !== id) total += new TextEncoder().encode(o.content).byteLength;
    if (bytes > 1_048_576 || total > 16_777_216 || (!prior && s.overlays.size >= 1000)) { this.status(frame.scope, { phase: 'stale', coverage: s.coverage }); throw new BusinessError('STORAGE_UNAVAILABLE', 'Realtime buffer is full'); }
    const obsoleteEpochs = new Set<string>(); // Monotonic epochRevision rejects all older epochs without an unbounded history.
    s.overlays.set(id, { frame: clone({ ...frame, baseVersion: prior?.frame.epoch === frame.epoch ? prior.frame.baseVersion : frame.baseVersion, messageBase: message, itemBase: item }), content, sequence: frame.sequence, lastWire: canonical(frame), received: Date.now(), obsoleteEpochs });
    s.liveVersion++; this.bus.emit({runtimeId:s.scope.runtimeId,conversationIds:[frame.conversationId]});
  }
  /** 仅返回提交/连接版本，不为展示元数据再次解码整群历史。 */
  async projection(runtimeId:string):Promise<M.Projection>{
    const s=this.state(runtimeId),meta=await this.database.readMetadata(s.scope);this.verify(s.scope);
    return {phase:s.phase,coverage:s.coverage,generation:meta.generation,commitId:meta.commit,viewVersion:String(s.liveVersion),statusVersion:String(s.statusVersion),lastSyncedAt:s.syncedAt};
  }
  /** shared 仅供 SDK 内部只读 selector；对外结果仍在 Service 边界克隆。 */
  async read(runtimeId: string, conversationId?: string, purpose: 'all' | 'summary' | 'catalog' = 'all', shared = false): Promise<{ view: View; projection: M.Projection }> {
    const s = this.state(runtimeId);
    // IndexedDB returns one transactionally consistent committed snapshot.
    // Do not wait for a quiet writer: a busy stream may commit continuously,
    // and rejecting each snapshot can starve subscribers until the run ends.
    // A new Hub preview can use the last committed conversation snapshot in
    // memory, so a busy IndexedDB write queue does not hold up the first text.
    // The next durable change forces a fresh read and reconciles the preview.
    const cached = conversationId && s.cached?.conversationId === conversationId &&
      s.cached.previewVersion < s.previewVersion && s.cached.storeVersion === s.storeVersion ? s.cached : undefined;
    const storeVersionAtRead = s.storeVersion;
    const sources = cached?.sources ?? await this.readSources(s, conversationId, purpose); this.verify(s.scope);
    if (conversationId && !cached) {
      const size = this.cacheSize(sources);
      if (storeVersionAtRead === s.storeVersion) s.cached = size !== undefined ?
        { conversationId, sources, size, previewVersion: s.previewVersion, storeVersion: s.storeVersion } : undefined;
    } else if (cached) cached.previewVersion = s.previewVersion;
    const latest = conversationId && s.cached?.conversationId === conversationId && s.cached.storeVersion === s.storeVersion ? s.cached.sources : sources;
    return this.project(s, latest, conversationId, purpose, shared);
  }
  /** Share only simultaneous reads of the same authorized committed view.
   * Never retain a settled result: a later read still observes other sources/tabs.
   * A new Store commit uses another key and cannot join an older transaction. */
  private readSources(s: State, conversationId: string | undefined, purpose: 'all' | 'summary' | 'catalog'): ReturnType<Database['readAccount']> {
    const key = JSON.stringify([conversationId ?? null, s.storeVersion, purpose]);
    const pending = s.reads.get(key);
    if (pending) return pending;
    const read = this.database.readAccount(s.scope, s.scope.runtimeId, conversationId, purpose);
    if (s.reads.size < 64) {
      s.reads.set(key, read);
      const clear = () => { if (s.reads.get(key) === read) s.reads.delete(key); };
      void read.then(clear, clear);
    }
    return read;
  }
  /** Synchronous preview notification; never joins the database query queue. */
  readPreview(runtimeId: string, conversationId: string, shared = false) {
    const s = this.state(runtimeId), cached = s.cached;
    if (!cached || cached.conversationId !== conversationId || cached.storeVersion !== s.storeVersion) return undefined;
    return this.project(s, cached.sources, conversationId, 'all', shared);
  }
  private cacheSize(sources: Sources) {
    if (this.sourceSizes.has(sources)) return this.sourceSizes.get(sources);
    let size = 0;
    for (const source of sources) for (const row of source.rows) {
      size += JSON.stringify(row).length;
      if (size > 8_388_608) { this.sourceSizes.set(sources,undefined); return undefined; }
    }
    this.sourceSizes.set(sources,size);
    return size;
  }
  /** 版本、授权State或预览有效期不同都必须重新计算；不会复用撤权后的数据。 */
  private project(s:State,sources:Sources,conversationId:string|undefined,purpose:'all'|'summary'|'catalog',shared:boolean):{view:View;projection:M.Projection} {
    this.verify(s.scope);
    const now=Date.now(),key=JSON.stringify([conversationId??null,purpose,s.liveVersion,s.statusVersion,s.previewVersion,s.storeVersion]);
    let cached=this.projections.get(sources);
    if(!cached||cached.state!==s||cached.key!==key||now>=cached.expiresAt){
      const value=this.buildProjection(s,sources,conversationId,purpose);
      const expiry=[...s.previews.values()].filter(p=>p.at+120_000>now).reduce((at,p)=>Math.min(at,p.at+120_000),Infinity);
      cached={state:s,key,expiresAt:expiry,value};this.projections.set(sources,cached);
    }
    return shared?cached.value:clone(cached.value);
  }
  private buildProjection(s: State, sources: Sources, conversationId?: string, purpose: 'all' | 'summary' | 'catalog' = 'all'): { view: View; projection: M.Projection } {
    const runtimeId = s.scope.runtimeId;
    const version = s.liveVersion, statusVersion = s.statusVersion;
    const overlays = (purpose !== 'all' ? [] : [...s.overlays.values()]).map(o => ({ ...o, frame: clone(o.frame) }));
    const previews = (purpose !== 'all' ? [] : [...s.previews.values()]).filter(p => Date.now() - p.at < 120_000 && (!conversationId || (p.row.data.RootConversationID ?? p.row.data.rootConversationId) === conversationId)).map(p => p.row);
      const persisted = sources.find(source=>source.scope.installationId===s.scope.installationId) ?? {generation:'empty',commit:'0',rows:[]};
      // Conversation observers need only that conversation's AG archive. The
      // account remains the physical storage boundary; this is a query filter
      // that avoids decoding every unrelated Hub frame on each UI update.
      // Catalogs describe the connected installation, not account history.
      // Old installations remain valid conversation sources, but their control
      // snapshots must not override current availability, primary or models.
      const relevant = sources.map(source => ({ ...source, rows: source.rows.filter(row =>
        (!runtimeCatalogTables.has(row.table) || scopeKey(source.scope) === scopeKey(s.scope)) &&
        (!conversationId || row.table !== 'native_outbox' || !row.data.RootConversationID || row.data.RootConversationID === conversationId),
      ) }));
      const committed = mergeSources(relevant).filter(r => !r.deleted);
      const keys = new Set(committed.map(row => row.key));
      const view = this.recipe.decode([...committed, ...previews.filter(row => !keys.has(row.key))], s.scope);
      const touched = new Set<string>();
      for (const o of overlays) {
        const f = o.frame;
        if (!f.messageBase || !f.itemBase) continue;
        // Read uses the same committed snapshot for both rows and coverage, even before store() retires memory.
        if (persisted.rows.some(r => r.liveCoverage?.some(c => c.conversationId === f.conversationId && c.messageId === f.messageId && c.itemId === f.itemId && (BigInt(c.epochRevision) > BigInt(f.epochRevision) || (c.epoch === f.epoch && BigInt(c.through) >= BigInt(o.sequence)))))) continue;
        // Deleted entities cannot be resurrected by an in-memory base.
        if (persisted.rows.some(r => r.deleted && ((r.table === 'conversation_messages' && r.key === f.messageId) || (r.table === 'turn_items' && r.key === f.itemId)))) continue;
        let message = view.messages.find(m => m.messageId === f.messageId && m.conversationId === f.conversationId);
        if (!message) { message = clone(f.messageBase); view.messages.push(message); }
        let item = view.items.find(i => i.itemId === f.itemId && i.conversationId === f.conversationId);
        if (!item) { item = { ...clone(f.itemBase), runtimeId, conversationId: f.conversationId }; view.items.push(item); }
        // Never replace a newer persistent revision without a live coverage relationship.
        // A newer store version alone is not live coverage. Retain the last verified live replacement.

        const nonText = item.blocks.filter(b => b.kind !== 'text');
        item.blocks = [{ kind: 'text', text: o.content }, ...nonText]; touched.add(JSON.stringify([f.conversationId, f.messageId]));
      }
      for (const message of view.messages) {
        if (!touched.has(JSON.stringify([message.conversationId, message.messageId]))) continue;
        const items = view.items.filter(i => i.messageId === message.messageId && i.conversationId === message.conversationId).sort((a, b) => compare(sortKey(a.position), sortKey(b.position)) || compare(a.itemId, b.itemId));
        message.blocks = items.flatMap(i => i.blocks);
      }
      return { view, projection: { phase: s.phase, coverage: s.coverage, generation: persisted.generation, commitId: persisted.commit, viewVersion: String(version), statusVersion: String(statusVersion), lastSyncedAt: s.syncedAt } };
  }
  close() { this.closed = true; for (const s of this.states.values()) { s.overlays.clear(); s.previews.clear(); s.cached = undefined; } this.bus.emit(); this.bus.clear(); this.previewBus.clear(); }
}

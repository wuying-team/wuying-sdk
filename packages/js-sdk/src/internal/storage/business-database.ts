import { agTables, agIndexes, createAGTables, exported, materialize, syncAGRow, tableFor, type AGRow, type AGTable } from '../service/business/ag-tables';
import { BusinessError, canonical, clone, int64, uuid } from '../service/business/common';
import { sha256Hex } from '../integrate/agentim/message/canonical';
import { accountKey, scopeKey, type ReplicaRow, type Scope, type StoreBatch, type Change } from '../service/business/ports';
interface StoredRow extends ReplicaRow { id: string; partition: string; account?: string; receivedAt?: number }
interface ReplicaMeta {
  id: string; generation: string; commit: number;
  streams: Record<string, string>;
  completedSnapshot?: { id: string; stream: string; checkpoint: string };
  snapshot?: { id: string; generation: string; stream: string; cursor: string; origin: string | null };
}
/** 归属提示仅用于本地订阅失效；复用已有读取结果，不增加数据库操作。 */
export interface CommittedScope { runtimeId: string; conversationId?: string }
export interface CommittedRow { business: boolean; row: ReplicaRow; replaced: { table: string; key: string }[]; affected?: CommittedScope[] }
function notificationScope(runtimeId:string,row:ReplicaRow):CommittedScope {
  // 只使用明确信封根ID；没有完整归属时保守唤醒整个Runtime，不能猜子会话归属。
  const root=row.table==='native_outbox'?row.data.RootConversationID:row.data.conversationId;
  return {runtimeId,...(typeof root==='string'&&root?{conversationId:root}:{})};
}
export interface OperationRecord {
  id: string; scope: Scope; kind: string; traceId: string; paramsHash: string;
  state: 'pending' | 'succeeded' | 'failed'; createdAt: number;
  target?: string; errorCode?: string; notified?: boolean; retryable?: boolean;
  mutationId?: string; result?: unknown; failureEffect?: 'none' | 'partial' | 'unknown';
  correlation?: { memberId?: string; conversationId?: string; clientMessageId?: string; hasAttachments?:boolean; turnId?:string; interactionId?:string; ownerConversationId?:string; nativeId?:string; agentId?:string; expectedVersion?:string; mode?:unknown; members?:unknown };
}
function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
}
const partition = (scope: string, generation: string) => JSON.stringify([scope, generation]);
const rowId = (part: string, table: string, key: string) => JSON.stringify([part, table, key]);
const storageError = () => new BusinessError('STORAGE_UNAVAILABLE', 'IndexedDB operation failed');
let receiptSequence = 0;
class EntityVersionConflict extends BusinessError {
  constructor(readonly diagnostics: {
    table: string; entityKeyHash: string; version: string; priorHash: string; incomingHash: string;
    changedFields: string[]; dataType?: string; source?: string;
  }) { super('PROTOCOL_ERROR', 'Same entity version has different content'); }
}
const digest = (value: unknown) => sha256Hex(new TextEncoder().encode(canonical(value))).slice(0, 16);
/** The only persistent replica writer. No transport or provider policy belongs here. */
export class Database {
  private opening?: Promise<IDBDatabase>;
  private closed = false;
  private transactions = new Set<IDBTransaction>();
  constructor(private readonly factory: IDBFactory | undefined, private readonly name = 'wuying-mindcenter-v2') {}
  private open(): Promise<IDBDatabase> {
    if (this.closed) return Promise.reject(new BusinessError('CLIENT_CLOSED', 'Database is closed'));
    if (!this.factory) return Promise.reject(storageError());
    if (!this.opening) this.opening = new Promise((resolve, reject) => {
      const req = this.factory!.open(this.name, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('rows')) {
          const rows = db.createObjectStore('rows', { keyPath: 'id' });
          rows.createIndex('partition', 'partition');
          rows.createIndex('account', 'account');
          const meta = db.createObjectStore('meta', { keyPath: 'id' });
          meta.createIndex('account', 'account');
          db.createObjectStore('operations', { keyPath: 'id' });
          createAGTables(db);
        }
        const rows = req.transaction!.objectStore('rows');
        if (!rows.indexNames.contains('accountRoot')) rows.createIndex('accountRoot', ['account', 'data.RootConversationID']);
        if (!rows.indexNames.contains('accountConversation')) rows.createIndex('accountConversation', ['account', 'data.conversationId']);
        if (!rows.indexNames.contains('accountAGConversation')) rows.createIndex('accountAGConversation', ['account', 'data.conversation_id']);
        if (!rows.indexNames.contains('accountTable')) rows.createIndex('accountTable', ['account', 'table']);
      };
      req.onsuccess = () => { if (this.closed) { req.result.close(); reject(new BusinessError('CLIENT_CLOSED', 'Database is closed')); return; } req.result.onversionchange = () => req.result.close(); resolve(req.result); };
      req.onerror = () => reject(storageError());
      req.onblocked = () => reject(new BusinessError('STORAGE_UNAVAILABLE', 'Database upgrade is blocked'));
    });
    return this.opening;
  }
  private async tx<T>(stores: string[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    const db = await this.open();
    if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Database is closed');
    const tx = db.transaction(stores, mode); this.transactions.add(tx);
    const completion = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(storageError()); tx.onerror = () => { /* abort reports failure */ };
    });
    void completion.catch(() => {});
    try { const value = await fn(tx); await completion; return value; }
    catch (e) { try { tx.abort(); } catch {} throw e instanceof BusinessError ? e : storageError(); }
    finally { this.transactions.delete(tx); }
  }
  async read(scope: Scope): Promise<{ generation: string; commit: string; rows: ReplicaRow[] }> {
    const id = scopeKey(scope);
    return this.tx(['meta', 'rows', ...agTables], 'readonly', async tx => {
      const meta = await result<ReplicaMeta | undefined>(tx.objectStore('meta').get(id));
      if (!meta) return { generation: 'empty', commit: '0', rows: [] };
      const rows: StoredRow[] = await result(tx.objectStore('rows').index('partition').getAll(partition(id, meta.generation)));
      const materialized = (await Promise.all(agTables.map(table =>
        result<AGRow[]>(tx.objectStore(table).index('partition').getAll(accountKey(scope)))))).flat()
        .filter(row => row._sync.runtimeId === scope.runtimeId);
      return { generation: meta.generation, commit: String(meta.commit), rows: [
        ...rows.filter(r => !tableFor(r)).map(({ id: _id, partition: _p, ...row }) => row),
        ...materialized.map(exported),
      ] };
    });
  }
  /** 展示元数据不需要读取正文；用于RPC完成后的Projection一致性边界。 */
  async readMetadata(scope:Scope):Promise<{generation:string;commit:string}>{
    return this.tx(['meta'],'readonly',async tx=>{const meta=await result<ReplicaMeta|undefined>(tx.objectStore('meta').get(scopeKey(scope)));return {generation:meta?.generation??'empty',commit:String(meta?.commit??0)};});
  }
  /** 复用现有主键精确取消息、根会话和成员。没有新增Object Store或索引。 */
  async readPresentationRows(scope:Scope,conversationId:string,messageId:string):Promise<ReplicaRow[]>{
    return this.tx(['meta','conversations','conversation_messages','conversation_member'],'readonly',async tx=>{
      const account=accountKey(scope);
      const [meta,conversation,message]=await Promise.all([
        result<ReplicaMeta|undefined>(tx.objectStore('meta').get(scopeKey(scope))),
        result<AGRow|undefined>(tx.objectStore('conversations').get([account,conversationId])),
        result<AGRow|undefined>(tx.objectStore('conversation_messages').get([account,messageId])),
      ]);
      // 业务行允许保留旧安装的历史，但不得跨Runtime/根会话读取同名ID。
      if(!meta||!conversation||!message||conversation._sync.runtimeId!==scope.runtimeId||message._sync.runtimeId!==scope.runtimeId||conversation.conversation_id!==conversationId||message.conversation_id!==conversationId)return [];
      const rows=[exported(conversation),exported(message)];
      // 完整投影会按根/来源/展示会话删除事实抑制消息，点读也必须保留同一语义。
      const linkedIds=[...new Set([message.root_conversation_id,message.source_conversation_id,message.presentation_conversation_id,message._sync.wire.RootConversationID].filter((id):id is string=>typeof id==='string'&&!!id&&id!==conversationId))];
      const linked=await Promise.all(linkedIds.map(id=>result<AGRow|undefined>(tx.objectStore('conversations').get([account,id]))));
      for(const row of linked)if(row&&row._sync.runtimeId===scope.runtimeId)rows.push(exported(row));
      if(typeof message.member_id==='string'){
        const member=await result<AGRow|undefined>(tx.objectStore('conversation_member').get([account,message.member_id]));
        if(member&&member._sync.runtimeId===scope.runtimeId&&(member.root_conversation_id??member.conversation_id)===conversationId)rows.push(exported(member));
      }
      return rows;
    });
  }
  /** Business rows have one user-owned copy; source archives only retain transport recovery state. */
  async readAccount(principal: Pick<Scope, 'tenantId' | 'userId'>, runtimeId?: string, conversationId?: string, purpose: 'all' | 'conversation-list' | 'summary' | 'catalog' = 'all'): Promise<{ scope: Scope; generation: string; commit: string; rows: ReplicaRow[] }[]> {
    // Sidebar browsing must not load the potentially large Hub/message archive.
    // Reuse existing indexes; all other readers retain the full replica view.
    const tables: readonly AGTable[] = purpose === 'catalog' ? [] : purpose !== 'all' ? ['conversations', 'conversation_member'] : agTables;
    return this.tx(['meta','rows',...tables], 'readonly', async tx => {
      const account = accountKey(principal);
      const metas = await result<(ReplicaMeta & {account: string})[]>(tx.objectStore('meta').index('account').getAll(account));
      const rowStore = tx.objectStore('rows');
      const selectedRecords = purpose !== 'all' ? (await Promise.all(
        (purpose === 'catalog'
          ? ['agent_catalog', 'runtime_agent_catalog', 'runtimes', 'agents', 'models', 'runtime_model_catalog']
          : purpose === 'summary'
          ? ['conversations', 'members', 'agent_catalog', 'runtime_agent_catalog', 'runtimes', 'agents', 'models', 'runtime_model_catalog', 'resources']
          : ['conversations', 'members', 'agent_catalog', 'runtime_agent_catalog']).map(table =>
          result<StoredRow[]>(rowStore.index('accountTable').getAll([account, table]))),
      )).flat() : conversationId ? (await Promise.all([
        result<StoredRow[]>(rowStore.index('accountRoot').getAll([account, conversationId])),
        result<StoredRow[]>(rowStore.index('accountConversation').getAll([account, conversationId])),
        result<StoredRow[]>(rowStore.index('accountAGConversation').getAll([account, conversationId])),
        ...['runtimes','agents','models','runtime_agent_catalog','runtime_model_catalog','agent_catalog'].map(table =>
          result<StoredRow[]>(rowStore.index('accountTable').getAll([account, table]))),
      ])).flat() : await result<StoredRow[]>(rowStore.index('account').getAll(account));
      if (purpose !== 'all') selectedRecords.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const records = conversationId ? [...new Map(selectedRecords.map(row => [row.id, row])).values()] : selectedRecords;
      const materializedByTable = await Promise.all(tables.map(async table => {
        const store = tx.objectStore(table);
        if (!conversationId) return result<AGRow[]>(store.index('partition').getAll(account));
        const [root, direct] = await Promise.all([
          result<AGRow[]>(store.index('root_conversation_id').getAll([account, conversationId])),
          result<AGRow[]>(store.index('conversation_id').getAll([account, conversationId])),
        ]);
        return [...new Map([...root, ...direct].map(row => [row._sync.archiveId, row])).values()];
      }));
      const materialized = materializedByTable.flat();
      const assigned = new Set<string>();
      return metas.flatMap(meta => {
        const [tenantId,userId,runtime,installationId] = JSON.parse(meta.id);
        if (runtimeId && runtime !== runtimeId) return [];
        const part = partition(meta.id,meta.generation);
        const business = assigned.has(runtime) ? [] : materialized.filter(row => row._sync.runtimeId === runtime).map(exported);
        assigned.add(runtime);
        return [{scope:{tenantId,userId,runtimeId:runtime,installationId,authGeneration:''}, generation:meta.generation,commit:String(meta.commit),
          rows: [...records.filter(r=>r.partition===part && !r.deleted && !tableFor(r)).map(({id,partition,account,receivedAt,...r})=>r),...business]}];
      });
    });
  }
  /** Exact active-installation catalog validation, without opening any AG/body store. */
  async readCatalogRows(scope:Scope,table:string):Promise<ReplicaRow[]> {
    if(!['agent_catalog','runtime_agent_catalog','runtime_model_catalog'].includes(table))throw new BusinessError('INVALID_ARGUMENT','Unknown catalog table');
    return this.tx(['meta','rows'],'readonly',async tx=>{
      const id=scopeKey(scope),meta=await result<ReplicaMeta|undefined>(tx.objectStore('meta').get(id));
      if(!meta)return [];
      const rows=await result<StoredRow[]>(tx.objectStore('rows').index('accountTable').getAll([accountKey(scope),table]));
      return rows.filter(row=>row.partition===partition(id,meta.generation)&&!row.deleted).map(({id,partition,account,receivedAt,...row})=>row);
    });
  }
  async checkpoint(scope: Scope, streamId: string): Promise<string | null> {
    return this.tx(['meta'], 'readonly', async tx => {
      const meta: ReplicaMeta | undefined = await result(tx.objectStore('meta').get(scopeKey(scope)));
      return meta?.streams[streamId] ?? null;
    });
  }
  async apply(batch: StoreBatch, valid: () => void, committed?: (rows: CommittedRow[]) => void): Promise<boolean> {
    const accepted: CommittedRow[] = [];
    const id = scopeKey(batch.scope);
    const visible = await this.tx(['meta', 'rows', ...agTables], 'readwrite', async tx => {
      valid();
      const metas = tx.objectStore('meta'), rows = tx.objectStore('rows');
      const meta: ReplicaMeta = await result(metas.get(id)) ?? { id, generation: uuid(), commit: 0, streams: {} };
      const phase = batch.phase;
      if (phase.kind === 'snapshot' && phase.stage === 'end' && meta.completedSnapshot?.id === phase.id && meta.completedSnapshot.stream === batch.streamId && meta.completedSnapshot.checkpoint === batch.checkpoint) return false;
      if (phase.kind === 'incremental') {
        if (meta.streams[batch.streamId] === batch.checkpoint) return false;
        if ((meta.streams[batch.streamId] ?? null) !== batch.predecessor) throw new BusinessError('PROTOCOL_ERROR', 'Store checkpoint gap');
        if (batch.recoveryResetGroup !== undefined) {
          if (!batch.recoveryResetGroup || batch.recoveryResetGroup.length > 256)
            throw new BusinessError('PROTOCOL_ERROR','Invalid recovery staging reset');
          const staged = new Set(['ag_recovery_fact','ag_recovery_delta','ag_recovery_page','ag_recovery_chunk']);
          const existing = await result<StoredRow[]>(rows.index('partition').getAll(partition(id, meta.generation)));
          for (const row of existing) if (staged.has(row.table) && row.data.group === batch.recoveryResetGroup) rows.delete(row.id);
        }
        if (batch.rootReplacement) {
          const replacement = batch.rootReplacement;
          int64(replacement.coveredThrough);
          if (!replacement.root || !replacement.sourceGeneration || !replacement.storeStream.startsWith('agmsg:') || meta.snapshot)
            throw new BusinessError('PROTOCOL_ERROR', 'Invalid recovery replacement');
          const existing = await result<StoredRow[]>(rows.index('partition').getAll(partition(id, meta.generation)));
          const candidates = new Map<string, ReplicaRow>();
          const stageTables = new Set(['ag_recovery_fact','ag_recovery_delta','ag_recovery_page','ag_recovery_chunk']);
          let bytes = 0;
          for (const row of existing) {
            if (!stageTables.has(row.table) || row.data.group !== replacement.staged.group || row.data.recovery !== replacement.staged.recovery) continue;
            if (!row.deleted && (row.table === 'ag_recovery_fact' || row.table === 'ag_recovery_delta')) {
              const incoming = row.data.row as ReplicaRow;
              if (!incoming || incoming.table !== 'native_outbox' || incoming.data.Source !== 'store' || incoming.data.RootConversationID !== replacement.root || incoming.data.GroupID !== replacement.staged.group)
                throw new BusinessError('PROTOCOL_ERROR','Invalid recovery staged row');
              int64(incoming.version);
              if (BigInt(incoming.version) > BigInt(replacement.coveredThrough)) throw new BusinessError('PROTOCOL_ERROR','Recovery exceeds coverage');
              const prior = candidates.get(incoming.key);
              if (!prior || BigInt(incoming.version) > BigInt(prior.version)) candidates.set(incoming.key,incoming);
              else if (prior.version === incoming.version && prior.data.Payload !== incoming.data.Payload)
                throw new BusinessError('PROTOCOL_ERROR','Conflicting recovery fact');
              bytes += new TextEncoder().encode(canonical(incoming)).byteLength;
              if (bytes > 67108864 || candidates.size > 100000) throw new BusinessError('STORAGE_UNAVAILABLE','Recovery baseline exceeds storage budget');
            }
            rows.delete(row.id);
          }
          for (const row of existing) if (row.table === 'native_outbox' && row.data.Source === 'store' && row.data.RootConversationID === replacement.root) rows.delete(row.id);
          for (const row of candidates.values()) {
            const committed = await this.change(rows,partition(id,meta.generation),{op:'upsert',row},true);
            if (committed) accepted.push(committed);
          }
          // Only a validated covered(K) may install this source watermark.
          meta.streams[replacement.storeStream] = replacement.coveredThrough;
        }
        for (const change of batch.changes) {
          const row = await this.change(rows, partition(id, meta.generation), change, true);
          if (row) accepted.push(row);
          // Catch-up writes reach the staging generation too; late snapshot rows cannot replace newer versions.
          if (meta.snapshot) await this.change(rows, partition(id, meta.snapshot.generation), change, false);
        }
        meta.streams[batch.streamId] = batch.checkpoint; meta.commit++;
        if (batch.rootReplacement) await this.rebuildBusinessTables(tx, batch.scope, meta);
      } else {
        if (phase.stage === 'begin') {
          if (meta.snapshot?.id === phase.id && meta.snapshot.cursor === batch.checkpoint) return false;
          if (meta.snapshot) throw new BusinessError('PROTOCOL_ERROR', 'Another snapshot is active');
          meta.snapshot = { id: phase.id, generation: uuid(), stream: batch.streamId, cursor: batch.checkpoint, origin: meta.streams[batch.streamId] ?? null };
        } else {
          if (!meta.snapshot || meta.snapshot.id !== phase.id || meta.snapshot.stream !== batch.streamId) throw new BusinessError('PROTOCOL_ERROR', 'Unknown snapshot');
          if (meta.snapshot.cursor === batch.checkpoint) return false;
          if (meta.snapshot.cursor !== batch.predecessor) throw new BusinessError('PROTOCOL_ERROR', 'Snapshot checkpoint gap');
          meta.snapshot.cursor = batch.checkpoint;
        }
        for (const change of batch.changes) await this.change(rows, partition(id, meta.snapshot!.generation), change, false);
        if (phase.stage === 'end') {
          if (phase.cutoverCheckpoint === undefined || phase.cutoverCheckpoint !== (meta.streams[batch.streamId] ?? null)) throw new BusinessError('PROTOCOL_ERROR', 'Snapshot has not reached the active cutover barrier');
          const oldPartition = partition(id, meta.generation);
          meta.completedSnapshot = { id: meta.snapshot!.id, stream: batch.streamId, checkpoint: batch.checkpoint };
          meta.generation = meta.snapshot!.generation; meta.streams[batch.streamId] = batch.checkpoint; meta.snapshot = undefined; meta.commit++;
          const oldRows: StoredRow[] = await result(rows.index('partition').getAll(oldPartition));
          for (const old of oldRows) rows.delete(old.id);
          await this.rebuildBusinessTables(tx, batch.scope, meta);
        }
      }
      valid(); metas.put({...meta,account:accountKey(batch.scope)});
      return phase.kind === 'incremental' || phase.stage === 'end';
    });
    if (visible) committed?.(accepted);
    return visible;
  }
  private async change(store: IDBObjectStore, part: string, change: Change, visible: boolean): Promise<CommittedRow | undefined> {
    const incoming: ReplicaRow = change.op === 'upsert' ? clone({ ...change.row, liveCoverage: change.coverage?.map(c => ({ ...c, baseline: { table: change.row.table, key: change.row.key, version: change.row.version, data: change.row.data } })) }) : { table: change.table, key: change.key, version: change.version, data: {}, deleted: true };
    int64(incoming.version);
    const id = rowId(part, incoming.table, incoming.key);
    const old: StoredRow | undefined = await result(store.get(id));
    if (old && BigInt(old.version) > BigInt(incoming.version)) return;
    if (!incoming.deleted) {
      const coverage = new Map<string, NonNullable<ReplicaRow['liveCoverage']>[number]>();
      for (const c of [...(old?.liveCoverage ?? []), ...(incoming.liveCoverage ?? [])]) {
        int64(c.through); int64(c.epochRevision);
        const key = JSON.stringify([c.conversationId, c.messageId, c.itemId, c.epoch]);
        const previous = coverage.get(key);
        if (!previous || BigInt(c.through) > BigInt(previous.through)) coverage.set(key, c);
      }
      // One newest authoritative epoch per Item is sufficient to reject older epochs.
      const current = new Map<string, NonNullable<ReplicaRow['liveCoverage']>[number]>();
      for (const c of coverage.values()) {
        const key = JSON.stringify([c.conversationId, c.messageId, c.itemId]), previous = current.get(key);
        if (previous && previous.epochRevision === c.epochRevision && previous.epoch !== c.epoch) throw new BusinessError('PROTOCOL_ERROR', 'Conflicting epoch revision');
        if (!previous || BigInt(c.epochRevision) > BigInt(previous.epochRevision)) current.set(key, c);
      }
      if (current.size > 64) throw new BusinessError('PROTOCOL_ERROR', 'Too many coverage anchors in one row');
      incoming.liveCoverage = current.size ? [...current.values()] : undefined;
    }
    if (new TextEncoder().encode(canonical(incoming)).byteLength > 2_097_152) throw new BusinessError('PROTOCOL_ERROR', 'Stored row and coverage anchors exceed their budget');
    if (old && old.version === incoming.version) {
      if (canonical(old.data) !== canonical(incoming.data) || canonical(old.liveCoverage) !== canonical(incoming.liveCoverage) || !!old.deleted !== !!incoming.deleted) {
        const fields = ['ID','Source','DataType','EntityKey','Payload','RootConversationID','GroupID']
          .filter(field => canonical(old.data[field]) !== canonical(incoming.data[field]));
        if (canonical(old.liveCoverage) !== canonical(incoming.liveCoverage)) fields.push('liveCoverage');
        if (!!old.deleted !== !!incoming.deleted) fields.push('deleted');
        throw new EntityVersionConflict({ table: incoming.table, entityKeyHash: digest(incoming.key), version: incoming.version,
          priorHash: digest([old.data,old.liveCoverage,!!old.deleted]), incomingHash: digest([incoming.data,incoming.liveCoverage,!!incoming.deleted]),
          changedFields: fields, dataType: typeof incoming.data.DataType === 'string' ? incoming.data.DataType : undefined,
          source: typeof incoming.data.Source === 'string' ? incoming.data.Source : undefined });
      }
      return;
    }
    const stored = { ...incoming, id, partition: part, account: JSON.stringify(JSON.parse(JSON.parse(part)[0]).slice(0,2)), receivedAt: Date.now() * 1000 + receiptSequence++ % 1000 };
    store.put(stored);
    if (!visible) return;
    const runtimeId=JSON.parse(JSON.parse(part)[0])[2] as string;
    const affected:CommittedScope[]=[notificationScope(runtimeId,incoming)];
    if(old)affected.push(notificationScope(runtimeId,old));
    const priorScope=(prior:AGRow)=>{affected.push(notificationScope(prior._sync.runtimeId,{table:'native_outbox',key:prior._sync.key,version:prior._sync.version,data:prior._sync.wire}));};
    const replaced: CommittedRow['replaced'] = [];
    let visibleRow = incoming;
    if (incoming.deleted && old) {
      const table = tableFor(old);
      if (table) {
        const target = store.transaction.objectStore(table);
        const prior = await result<AGRow | undefined>(target.index('archiveId').get(id));
        if (prior) { replaced.push({ table: 'native_outbox', key: prior._sync.key }); priorScope(prior); }
        const key = await result<IDBValidKey | undefined>(target.index('archiveId').getKey(id));
        if (key !== undefined) target.delete(key);
      }
    } else {
      const mapped = materialize(stored);
      if (mapped) {
        visibleRow = exported(mapped.row);
        const primary = mapped.table === 'agent_session' ? mapped.row.conversation_id : mapped.row.id;
        const prior = await result<AGRow | undefined>(store.transaction.objectStore(mapped.table).get([mapped.row._sync.partition, primary as string]));
        if (prior) { replaced.push({ table: 'native_outbox', key: prior._sync.key }); priorScope(prior); }
      }
      await syncAGRow(store.transaction, stored);
    }
    return { business: !!tableFor(incoming.deleted && old ? old : incoming), row: visibleRow, replaced, affected };
  }
  private async rebuildBusinessTables(tx: IDBTransaction, scope: Scope, replacing: ReplicaMeta): Promise<void> {
    const account = accountKey(scope);
    for (const table of agTables) {
      const store = tx.objectStore(table);
      const keys = await result<IDBValidKey[]>(store.index('partition').getAllKeys(account));
      for (const key of keys) store.delete(key);
    }
    const metas = await result<(ReplicaMeta & {account: string})[]>(tx.objectStore('meta').index('account').getAll(account));
    const active = new Set(metas.map(m => partition(m.id, m.id === replacing.id ? replacing.generation : m.generation)));
    active.add(partition(replacing.id, replacing.generation));
    const records = await result<StoredRow[]>(tx.objectStore('rows').index('account').getAll(account));
    for (const record of records.filter(r => active.has(r.partition) && !r.deleted).sort((a,b)=>(a.receivedAt ?? 0)-(b.receivedAt ?? 0)))
      await syncAGRow(tx, record);
  }
  /** Internal indexed read; user owns the physical partition, Runtime is an optional business filter. */
  async readTable(scope: Scope, table: AGTable, filter?: { field: typeof agIndexes[number]; value: string }): Promise<AGRow[]> {
    if (!agTables.includes(table) || (filter && !agIndexes.includes(filter.field))) throw new BusinessError('INVALID_ARGUMENT', 'Unknown table or index');
    return this.tx([table], 'readonly', async tx => {
      const rows = await result<AGRow[]>(tx.objectStore(table).index('partition').getAll(accountKey(scope)));
      return rows.filter(row => !row._sync.deleted && (!filter || row[filter.field] === filter.value));
    });
  }
  async claimOperation(record: OperationRecord): Promise<{ record: OperationRecord; created: boolean }> {
    return this.tx(['operations'], 'readwrite', async tx => {
      const store = tx.objectStore('operations');
      const prior = await result<OperationRecord | undefined>(store.get(record.id));
      if (prior) {
        if (scopeKey(prior.scope) !== scopeKey(record.scope) || prior.kind !== record.kind || prior.paramsHash !== record.paramsHash)
          throw new BusinessError('CONFLICT', 'Mutation identity is already bound to another operation');
        return { record: prior, created: false };
      }
      // Retain receipts instead of evicting unknown operations and enabling a replay.
      if (record.mutationId && (await result<OperationRecord[]>(store.getAll())).filter(r => accountKey(r.scope) === accountKey(record.scope) && r.mutationId).length >= 10000)
        throw new BusinessError('STORAGE_UNAVAILABLE', 'Mutation receipt capacity reached');
      store.add(clone(record)); return { record, created: true };
    });
  }
  async operation(id: string): Promise<OperationRecord | undefined> {
    return this.tx(['operations'], 'readonly', tx => result<OperationRecord | undefined>(tx.objectStore('operations').get(id)));
  }
  async saveOperation(record: OperationRecord): Promise<void> { await this.tx(['operations'], 'readwrite', async tx => { tx.objectStore('operations').put(clone(record)); }); }
  async operations(scope: Scope): Promise<OperationRecord[]> {
    return this.tx(['operations'], 'readonly', async tx => (await result<OperationRecord[]>(tx.objectStore('operations').getAll())).filter(r => scopeKey(r.scope) === scopeKey(scope)));
  }
  async close() { this.closed = true; for (const tx of this.transactions) { try { tx.abort(); } catch {} } if (this.opening) { try { (await this.opening).close(); } catch {} } }
}

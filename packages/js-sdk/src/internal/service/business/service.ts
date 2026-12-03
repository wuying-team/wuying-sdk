import { mergeSources } from './account-view';
import { emptyView } from './view';
import type * as M from '../../../model/business';
import { Bus, BusinessError, canonical, clone, compare, context, fields, Lifetime, record, sortKey, text, wait } from './common';
import { Database } from '../../storage/business-database';
import { Operations } from './operations';
import type { CommandKind, Integration, Scope } from './ports';
import { ConversationSummaries } from './summary-state';
import { Replica } from './replica';
import type { View } from './view';
import { LiveProcessRegistry, type LiveProcessProjection } from './live-process';
import { ProcessReadScheduler } from './process-read-scheduler';
import { messagePresentation } from './message-presentation';
export class Service {
  paginationOwner(): string | undefined { this.life.check(); return this.principal ? canonical(this.principal) : undefined; }
  private readonly summaryBus=new Bus();
  private readonly summaries=new ConversationSummaries();
  private readonly summaryReads=new ProcessReadScheduler();
  private readonly liveProcesses = new LiveProcessRegistry();
  private readonly processReads = new ProcessReadScheduler();
  private readonly processViews=new WeakMap<LiveProcessProjection,{turns:M.Turn[];presentations:M.MessagePresentation[]}>();
  private readonly processSeeds = new WeakMap<LiveProcessProjection,Promise<void>>();
  private readonly processRecovery = new WeakMap<LiveProcessProjection,{window:number;count:number;messages:Map<string,{at:number;key:string;attempts:number;verified?:boolean;pending?:Promise<void>;next?:()=>void}>}>();
  async resolveConversationRead(ctx:M.Context,req:M.ConversationReadQuery):Promise<M.ConversationReadBinding>{
    const c=context(ctx),frozen=clone(req);
    return wait((async()=>{await this.ready();this.life.check();if(!this.integration.conversationHistory)throw new BusinessError('UNSUPPORTED','Independent IM history is unavailable');return clone(await this.integration.conversationHistory.resolve(frozen,this.life.controller.signal));})(),c,this.life);
  }
  async listConversationHistory(ctx:M.Context,req:M.ConversationHistoryQuery):Promise<M.Snapshot<M.ConversationHistory>>{
    const c=context(ctx),frozen=clone(req);
    return wait((async()=>{await this.ready();this.life.check();if(!this.integration.conversationHistory)throw new BusinessError('UNSUPPORTED','Independent IM history is unavailable');return clone(await this.integration.conversationHistory.list(frozen,this.life.controller.signal));})(),c,this.life);
  }
  async subscribeConversationHistory(ctx:M.Context,req:M.ConversationHistoryQuery,observer:M.SubscriptionListener<M.ConversationHistory>):Promise<M.Subscription>{
    context(ctx);if(typeof observer?.onSnapshot!=='function'||typeof observer?.onError!=='function')throw new BusinessError('INVALID_ARGUMENT','SubscriptionListener requires both callbacks');
    await wait(this.ready(),context(ctx),this.life);this.life.check();
    if(!this.integration.conversationHistory)throw new BusinessError('UNSUPPORTED','Independent IM history is unavailable');
    const frozen=clone(req);let stopped=false,running=false,dirty=false,timer:ReturnType<typeof setTimeout>|undefined,signature='',dispose=()=>{};
    const schedule=()=>{if(stopped)return;dirty=true;if(!timer&&!running)timer=setTimeout(()=>{timer=undefined;void run();},100);};
    const run=async(initial=false)=>{if(stopped||running)return;running=true;dirty=false;try{const value=await this.listConversationHistory(initial?ctx:{signal:ctx.signal},frozen);if(!stopped){const next=canonical(value);if(next!==signature){signature=next;try{observer.onSnapshot(value);}catch{}}}}catch(error){if(initial)throw error;if(!stopped)try{observer.onError(error instanceof BusinessError?error:new BusinessError('PROTOCOL_ERROR','IM history read failed'));}catch{}}finally{running=false;if(dirty)schedule();}};
    const unsubscribe=()=>{if(stopped)return;stopped=true;clearTimeout(timer);dispose();ctx.signal?.removeEventListener('abort',unsubscribe);this.subscriptions.delete(unsubscribe);};
    this.subscriptions.add(unsubscribe);ctx.signal?.addEventListener('abort',unsubscribe,{once:true});
    try{if(ctx.signal?.aborted)unsubscribe();else{dispose=await this.integration.conversationHistory.observe(frozen,schedule,this.life.controller.signal);if(stopped)dispose();else await run(true);}return {unsubscribe};}catch(error){unsubscribe();throw error;}
  }
  /** 先准备Runtime处理器，不等待全局Ready，避免首次应用与业务接入互相等待。 */
  async listGroupSyncStates(ctx: M.Context, req: M.RuntimeRef): Promise<M.GroupSyncState[]> {
    return wait((async()=>{await this.ensureRuntime(req.runtimeId);if(!this.integration.groupSync)throw new BusinessError('SYNC_NOT_READY','Group synchronization is unavailable');
      return this.integration.groupSync.list(this.replica.scope(req.runtimeId));})(),context(ctx),this.life);
  }
  async syncConversation(ctx: M.Context, req: M.ConversationRef): Promise<M.GroupSyncState> {
    return wait((async()=>{await this.ensureRuntime(req.runtimeId);if(!this.integration.groupSync)throw new BusinessError('SYNC_NOT_READY','Group synchronization is unavailable');
      return this.integration.groupSync.sync(this.replica.scope(req.runtimeId),req.conversationId);})(),context(ctx),this.life);
  }
  async syncGroup(ctx: M.Context, req: M.GroupRef): Promise<M.GroupSyncState> {
    return wait((async()=>{await this.ensureRuntime(req.runtimeId);
      if(!this.integration.groupSync?.syncGroup)throw new BusinessError('UNSUPPORTED','Explicit group synchronization is unavailable');
      return this.integration.groupSync.syncGroup(this.replica.scope(req.runtimeId),req.groupId);
    })(),context(ctx),this.life);
  }
  /** 目录分页只依赖鉴权与AG链路，不连接Runtime、不等待业务Ready、不下载群历史。 */
  async listGroups(ctx: M.Context, req: M.GroupDirectoryQuery): Promise<M.GroupDirectoryPage> {
    const c = context(ctx);
    if(req.runtimeId!==undefined)text(req.runtimeId,'runtimeId');
    if(req.conversationId!==undefined&&!req.runtimeId)throw new BusinessError('INVALID_ARGUMENT','conversationId requires a Runtime scope');
    if (req.limit !== undefined && (!Number.isSafeInteger(req.limit) || req.limit < 1 || req.limit > 100))
      throw new BusinessError('INVALID_ARGUMENT', 'limit must be within [1,100]');
    if (req.cursor !== undefined) text(req.cursor, 'cursor');
    if (req.conversationId !== undefined) text(req.conversationId, 'conversationId');
    return wait((async () => {
      await this.ready(); this.life.check();
      if (!this.integration.groupDirectory) throw new BusinessError('UNSUPPORTED', 'Group directory is unavailable');
      const page = await this.integration.groupDirectory.list(req.runtimeId, req, this.life.controller.signal);
      this.life.check();
      return clone(page);
    })(), c, this.life);
  }
  async listRecentGroups(ctx: M.Context, limit: number): Promise<M.RecentGroup[]> {
    const request = context(ctx);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new BusinessError('INVALID_ARGUMENT', 'Recent group limit must be within [1,100]');
    }
    return wait((async () => {
      await this.ready();
      this.life.check();
      const directory = this.integration.groupDirectory;
      if (!directory?.recent) throw new BusinessError('UNSUPPORTED', 'Recent group directory is unavailable');
      const rows = await directory.recent(limit, this.life.controller.signal);
      this.life.check();
      return clone(rows);
    })(), request, this.life);
  }

  async subscribeGroupSyncStates(ctx: M.Context, req: M.RuntimeRef, handler:(state:M.GroupSyncState)=>void):Promise<M.Subscription> {
    context(ctx);if(typeof handler!=='function')throw new BusinessError('INVALID_ARGUMENT','Group state handler is required');
    await wait(this.ensureRuntime(req.runtimeId),context(ctx),this.life);
    if(!this.integration.groupSync)throw new BusinessError('SYNC_NOT_READY','Group synchronization is unavailable');
    let stopped=false,dispose:(()=>void)|undefined,identity='';
    const bind=()=>{
      if(stopped)return;
      let scope:import('./ports').Scope;
      try{scope=this.replica.scope(req.runtimeId);}catch{dispose?.();dispose=undefined;identity='';return;}
      const key=canonical(scope);if(identity===key&&dispose)return;
      dispose?.();dispose=undefined;identity=key;
      try{dispose=this.integration.groupSync!.observe(scope,state=>{try{if(!stopped&&identity===key&&canonical(this.replica.scope(req.runtimeId))===key)handler(state);}catch{/* Retired scopes and consumer exceptions do not escape the receive loop. */}});}catch{identity='';}
    };
    const off=this.replica.bus.subscribe(bind);
    const unsubscribe=()=>{stopped=true;dispose?.();off();ctx.signal?.removeEventListener('abort',unsubscribe);this.subscriptions.delete(unsubscribe);};
    this.subscriptions.add(unsubscribe);ctx.signal?.addEventListener('abort',unsubscribe,{once:true});
    if(ctx.signal?.aborted)unsubscribe();else bind();return {unsubscribe};
  }
  readonly life = new Lifetime();
  readonly replica: Replica;
  readonly operations: Operations;
  private readyTask?: Promise<void>;
  private runtimeTasks = new Map<string, Promise<void>>();
  private principal?: { tenantId: string; userId: string };
  private subscriptions = new Set<() => void>();
  constructor(private integration: Integration, factory?: IDBFactory, databaseName?: string) {
    const database = new Database(factory, databaseName);
    this.replica = new Replica(database, integration.recipe);
    this.operations = new Operations(database, integration.command, this.life, scope => {
      if (canonical(this.replica.scope(scope.runtimeId)) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Stale command authorization');
    });
  }
  private ready(): Promise<void> {
    this.life.check();
    if (!this.readyTask) this.readyTask = (async () => {
      const identity = await this.integration.ready(this.life.controller.signal); this.life.check();
      if (identity.scopes.length || !this.integration.directory) text(identity.principal.tenantId, 'tenantId');
      text(identity.principal.userId, 'userId'); this.principal = identity.principal;
      for (const s of identity.scopes) {
        if (s.tenantId !== identity.principal.tenantId || s.userId !== identity.principal.userId) throw new BusinessError('FORBIDDEN', 'Directory principal mismatch');
        text(s.runtimeId, 'runtimeId'); text(s.installationId, 'installationId'); text(s.authGeneration, 'authGeneration');
      }
      this.replica.authorize(identity.scopes);
      await this.integration.start({ summaryInvalidated:s=>{if(canonical(this.replica.scope(s.runtimeId))===canonical(s))this.summaryBus.emit();}, invalidate:(s,conversationIds)=>{if(canonical(this.replica.scope(s.runtimeId))===canonical(s))this.replica.invalidate(s,conversationIds);}, reactivate: runtimeId => this.ensureRuntime(runtimeId), checkpoint: (s, stream) => { this.replica.scope(s.runtimeId); return this.replica.database.checkpoint(s, stream); }, rows: async (s, table, conversationId) => { if (canonical(this.replica.scope(s.runtimeId)) !== canonical(s)) throw new BusinessError('FORBIDDEN', 'Stale replica scope'); const value = conversationId?{rows:mergeSources(await this.replica.database.readAccount(s,s.runtimeId,conversationId))}:this.integration.scopedReadiness&&['agent_catalog','runtime_agent_catalog','runtime_model_catalog'].includes(table)?{rows:await this.replica.database.readCatalogRows(s,table)}:await this.replica.database.read(s); if (canonical(this.replica.scope(s.runtimeId)) !== canonical(s)) throw new BusinessError('FORBIDDEN', 'Stale replica scope'); return value.rows.filter(r => r.table === table && !r.deleted); },
        store: async b => {const committed=await this.replica.store(b);if(!committed)return;
          if(committed.some(c=>['conversations','agent_catalog','runtime_agent_catalog'].includes(c.row.table)||c.row.table==='native_outbox'&&c.row.data.DataType==='conversation'))this.summaryBus.emit();
          if(b.phase.kind==='snapshot'){const rows=mergeSources(await this.replica.database.readAccount(b.scope,b.scope.runtimeId));if(canonical(this.replica.scope(b.scope.runtimeId))!==canonical(b.scope))return;this.liveProcesses.store(b.scope,rows,true);}
          else this.liveProcesses.store(b.scope,committed.map(c=>c.row));},
        presentationMessage:async(s,conversationId,messageId)=>{
          if(canonical(this.replica.scope(s.runtimeId))!==canonical(s))throw new BusinessError('FORBIDDEN','Stale replica scope');
          const rows=await this.replica.database.readPresentationRows(s,conversationId,messageId);
          if(canonical(this.replica.scope(s.runtimeId))!==canonical(s))throw new BusinessError('FORBIDDEN','Stale replica scope');
          return this.integration.recipe.decode(rows,s).messages.find(message=>message.conversationId===conversationId&&message.messageId===messageId);
        },
        process:(s,input)=>{if(canonical(this.replica.scope(s.runtimeId))===canonical(s))this.liveProcesses.consume(s,input);},
        preview: (s, rows) => this.replica.preview(s, rows), previewRows: (s, table) => this.replica.previewRows(s, table), live: f => this.replica.live(f), status: (s, status) => { this.replica.status(s, status); if (status.phase === 'ready') { this.summaryBus.emit(); void this.operations.recover(s).catch(() => {}); } else this.summaries.unavailable(this.summaryIdentity(s)); }, revoke: s => { try { if (canonical(this.replica.scope(s.runtimeId)) !== canonical(s)) return; this.summaries.unavailable(this.summaryIdentity(s));this.liveProcesses.revoke(s);this.replica.revoke(s);this.summaryBus.emit(); this.operations.revoke(s); } catch (e) { if (!(e instanceof BusinessError && e.code === 'FORBIDDEN')) throw e; } } }, this.life.controller.signal);
      this.life.check();
      for (const s of identity.scopes) void this.operations.recover(s).catch(() => {});
    })().catch(error => { this.readyTask = undefined; throw error; });
    return this.readyTask;
  }
  private async ensureRuntime(runtimeId: string) {
    await this.ready(); this.life.check();
    if (!this.integration.connectRuntime) return;
    try { this.replica.scope(runtimeId); if (!this.runtimeTasks.has(runtimeId)) return; } catch {}
    let task = this.runtimeTasks.get(runtimeId);
    if (!task) {
      task = (async () => {
        const scope = await this.integration.connectRuntime!(runtimeId, this.life.controller.signal); this.life.check();
        if (scope.runtimeId !== runtimeId || scope.tenantId !== this.principal?.tenantId || scope.userId !== this.principal?.userId) throw new BusinessError('FORBIDDEN', 'Runtime principal mismatch');
        text(scope.installationId,'installationId'); text(scope.authGeneration,'authGeneration');
        this.replica.authorize([scope]);
        try { await this.integration.initializeRuntime?.(scope); this.life.check(); }
        catch (error) { try { this.replica.revoke(scope); } catch {} throw error; }
      })().finally(() => { this.runtimeTasks.delete(runtimeId); });
      this.runtimeTasks.set(runtimeId, task);
    }
    await task;
  }
  private async activateConversation(runtimeId: string, conversationId?: string): Promise<void> {
    if (!conversationId || !this.integration.groupSync) return;
    const scope = this.replica.scope(runtimeId);
    const groupSync = this.integration.groupSync;
    if (groupSync.activate) await groupSync.activate(scope, conversationId);
    else await groupSync.sync(scope, conversationId);
    this.life.check();
    if (canonical(this.replica.scope(runtimeId)) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Conversation authorization changed');
  }
  async query<T>(ctx: M.Context, req: M.RuntimeRef & { conversationId?: string }, select: (view: View, projection: M.Projection) => T, purpose: 'all' | 'summary' | 'catalog' | 'models' = 'all'): Promise<M.Snapshot<T>> {
    const c = context(ctx); text(req.runtimeId, 'runtimeId');
    return wait((async () => { await this.ensureRuntime(req.runtimeId); if(purpose==='all')await this.activateConversation(req.runtimeId,req.conversationId); const scope=this.replica.scope(req.runtimeId); const {view,projection:base}=await this.replica.read(req.runtimeId,req.conversationId,purpose==='catalog'||purpose==='models'?(this.integration.scopedReadiness?'catalog':'summary'):purpose,true); this.life.check(); if(canonical(this.replica.scope(req.runtimeId))!==canonical(scope))throw new BusinessError('FORBIDDEN','Read authorization changed'); const projection=this.domainProjection(req.runtimeId,base,req.conversationId,purpose==='models'?'models':purpose==='catalog'?'agents':undefined); return clone({data:select(view,projection),projection}); })(), c, this.life);
  }
  get scopedReadiness(){return this.integration.scopedReadiness===true;}
  private domainProjection(runtimeId:string, base:M.Projection, conversationId?:string, domain?:'agents'|'models'):M.Projection {
    return this.integration.scopedProjection && (conversationId||domain) ? this.integration.scopedProjection(this.replica.scope(runtimeId),base,conversationId?'conversation':domain!,conversationId) : base;
  }
  catalogQuery<T>(ctx:M.Context,req:M.RuntimeRef,select:(v:View,p:M.Projection)=>T,models=false){return this.query(ctx,req,select,models?'models':'catalog');}
  catalogObserve<T>(ctx:M.Context,req:M.RuntimeRef,select:(v:View,p:M.Projection)=>T,observer:M.SubscriptionListener<T>){return this.observe(ctx,req,select,observer,'catalog');}
  /** Explicit lightweight selectors; preserve connection and projection lifecycle. */
  summaryQuery<T>(ctx: M.Context, req: M.RuntimeRef, select: (view: View, projection: M.Projection) => T) {
    return this.query(ctx, {runtimeId: req.runtimeId}, select, 'summary');
  }
  summaryObserve<T>(ctx: M.Context, req: M.RuntimeRef, select: (view: View, projection: M.Projection) => T, observer: M.SubscriptionListener<T>) {
    return this.observe(ctx, {runtimeId: req.runtimeId}, select, observer, 'summary');
  }
  private summaryIdentity(scope: Scope): string {
    return canonical([scope, this.integration.scopeGeneration?.(scope) ?? 'summary']);
  }
  private summarySnapshot<T>(scope: Scope, data: T): M.Snapshot<T> {
    return { data, projection: { phase: 'ready', coverage: 'complete', readinessDomain: 'summaries',
      generation: this.integration.scopeGeneration?.(scope) ?? 'summary', viewVersion: 'summary', statusVersion: '0' } as M.Projection };
  }
  private async summaryValue<T>(ctx: M.Context, req: M.RuntimeRef, kind: 'conversationSummary'|'sidebarGroups'|'sidebarRows', params: Record<string, unknown>, owner?: symbol): Promise<M.Snapshot<T>> {
    const c = context(ctx), frozen = clone(params), runtimeId = text(req.runtimeId, 'runtimeId'), deadlineAt = Date.now() + c.timeout!;
    return wait((async () => {
      await this.ensureRuntime(runtimeId);
      const scope = this.replica.scope(runtimeId), identity = this.summaryIdentity(scope);
      const check = () => {
        this.life.check();
        if (canonical(this.replica.scope(runtimeId)) !== canonical(scope) || this.summaryIdentity(scope) !== identity)
          throw new BusinessError('FORBIDDEN', 'Summary authorization changed');
      };
      if (!this.integration.read) throw new BusinessError('UNSUPPORTED', 'Cold summary is unavailable');
      const release = this.summaries.hold(identity);
      try {
        const result = await this.summaryReads.run(canonical([identity, kind, frozen]), async () => {
          check();
          const request = this.summaries.begin();
          try {
            const value = await this.integration.read!(scope, kind, frozen, this.life.controller.signal, deadlineAt);
            check();
            const rows = kind === 'conversationSummary' ? [value as M.Conversation]
              : kind === 'sidebarRows' ? (value as M.Page<M.Conversation>).items : [];
            this.summaries.accept(identity, request, rows);
            return { ok: true as const, value, request };
          } catch (error) {
            check();
            return { ok: false as const, error, request };
          }
        });
        check();
        if (!result.ok) {
          const refs = kind === 'conversationSummary' ? [{runtimeId,conversationId:String(frozen.conversationId)}]
            : owner ? this.summaries.refs(owner) : [];
          this.summaries.failed(identity, result.request, refs);
          throw result.error;
        }
        const value = result.value;
        if (owner && kind !== 'sidebarGroups') {
          const rows = kind === 'conversationSummary' ? [value as M.Conversation] : (value as M.Page<M.Conversation>).items;
          this.summaries.cover(owner, identity, rows, kind === 'sidebarRows');
        }
        const projected = kind === 'conversationSummary' ? this.summaries.project(identity, value as M.Conversation)
          : kind === 'sidebarRows' ? { ...(value as M.Page<M.Conversation>), items: (value as M.Page<M.Conversation>).items.map(row => this.summaries.project(identity, row)) } : value;
        return clone(this.summarySnapshot(scope, projected as T));
      } finally { release(); }
    })(), c, this.life);
  }
  summaryPage<T>(ctx: M.Context, req: M.ConversationGroupQuery|M.SidebarRowsQuery, kind: 'sidebarGroups'|'sidebarRows', owner?: symbol) {
    return this.summaryValue<M.Page<T>>(ctx, {runtimeId:text(req.runtimeId,'runtimeId')}, kind, req as unknown as Record<string,unknown>, owner);
  }
  conversationSummary(ctx: M.Context, req: M.ConversationRef, owner?: symbol) {
    return this.summaryValue<M.Conversation>(ctx, req, 'conversationSummary', {conversationId:req.conversationId}, owner);
  }
  async subscribeSummaryPage<T>(ctx: M.Context, req: M.ConversationGroupQuery|M.SidebarRowsQuery, kind: 'sidebarGroups'|'sidebarRows', observer: M.SubscriptionListener<M.Page<T>>): Promise<M.Subscription> {
    context(ctx);
    if (typeof observer?.onSnapshot !== 'function' || typeof observer?.onError !== 'function') throw new BusinessError('INVALID_ARGUMENT', 'SubscriptionListener requires both callbacks');
    const owner = Symbol('sidebar summary'), runtimeId = text(req.runtimeId,'runtimeId');
    this.summaries.retain(owner);
    let stopped = false, running = false, dirty = false, signature = '', lastRead = 0;
    let timer: ReturnType<typeof setTimeout>|undefined, current: M.Snapshot<M.Page<T>>|undefined, identity = '';
    const publish = () => {
      if (stopped || !current || this.summaryIdentity(this.replica.scope(runtimeId)) !== identity) return;
      const value = kind === 'sidebarRows' ? { ...current, data: { ...current.data,
        items: current.data.items.map(row => this.summaries.project(identity, row as M.Conversation)) as T[] } } : current;
      const next = canonical(value);
      if (signature !== next) { signature = next; try { observer.onSnapshot(clone(value)); } catch {} }
    };
    const schedule = () => {
      dirty = true;
      if (stopped || timer) return;
      timer = setTimeout(() => { timer = undefined; void run(); }, Math.max(500,5000-(Date.now()-lastRead)));
    };
    const run = async (initial = false) => {
      if (stopped || running) return;
      running = true; dirty = false; lastRead = Date.now();
      try {
        const value = await this.summaryPage<T>(initial ? ctx : {signal:ctx.signal}, req, kind, owner);
        if (stopped) { this.summaries.release(owner); return; }
        identity = this.summaryIdentity(this.replica.scope(runtimeId));
        current = value;
        publish();
      } catch (error) {
        if (initial) throw error;
        if (!stopped) try { observer.onError(error instanceof BusinessError ? error : new BusinessError('PROTOCOL_ERROR','Summary read failed')); } catch {}
      } finally { running = false; if (dirty) schedule(); }
    };
    const off = this.summaryBus.subscribe(schedule);
    const offState = this.summaries.bus.subscribe(change => { if (change?.scope === identity) publish(); });
    const unsubscribe = () => {
      stopped = true; clearTimeout(timer); off(); offState(); this.summaries.release(owner);
      ctx.signal?.removeEventListener('abort', unsubscribe); this.subscriptions.delete(unsubscribe);
    };
    this.subscriptions.add(unsubscribe); ctx.signal?.addEventListener('abort', unsubscribe, {once:true});
    try { if (ctx.signal?.aborted) unsubscribe(); else await run(true); return {unsubscribe}; }
    catch (error) { unsubscribe(); throw error; }
  }
  async subscribeConversationSummary(ctx: M.Context, req: M.ConversationRef, observer: M.SubscriptionListener<M.Conversation>): Promise<M.Subscription> {
    context(ctx);
    if (typeof observer?.onSnapshot !== 'function' || typeof observer?.onError !== 'function') throw new BusinessError('INVALID_ARGUMENT','SubscriptionListener requires both callbacks');
    await wait(this.ensureRuntime(req.runtimeId), context(ctx), this.life);
    const owner = Symbol('conversation summary');
    this.summaries.retain(owner);
    let stopped = false, running = false, dirty = false, signature = '', lastRead = 0;
    let timer: ReturnType<typeof setTimeout>|undefined;
    const observedIdentity = this.summaryIdentity(this.replica.scope(req.runtimeId));
    const identity = () => {
      const current = this.summaryIdentity(this.replica.scope(req.runtimeId));
      if (current !== observedIdentity) throw new BusinessError('FORBIDDEN','Summary observation authorization changed');
      return current;
    };
    this.summaries.cover(owner, identity(), [req], false);
    const publish = () => {
      if (stopped) return;
      const scope = this.replica.scope(req.runtimeId), row = this.summaries.row(identity(), req);
      if (!row) return;
      const value = this.summarySnapshot(scope, row), next = canonical(value);
      if (next !== signature) { signature = next; try { observer.onSnapshot(clone(value)); } catch {} }
    };
    const schedule = () => {
      dirty = true;
      if (stopped || timer) return;
      timer = setTimeout(() => { timer = undefined; void run(); }, Math.max(500,5000-(Date.now()-lastRead)));
    };
    const run = async (initial = false) => {
      if (stopped || running) return;
      running = true; dirty = false; lastRead = Date.now();
      try {
        if (!this.summaries.covered(identity(), req) || !this.summaries.row(identity(), req))
          await this.conversationSummary(initial ? ctx : {signal:ctx.signal}, req, owner);
        if (stopped) { this.summaries.release(owner); return; }
        publish();
      } catch (error) {
        const failure = error instanceof BusinessError ? error : new BusinessError('PROTOCOL_ERROR','Summary read failed');
        const recoverable = ['TIMEOUT','SYNC_NOT_READY','RUNTIME_OFFLINE','STORAGE_UNAVAILABLE'].includes(failure.code);
        if (!stopped) try { observer.onError(failure); } catch {}
        if (!recoverable) { unsubscribe(); if (initial) throw failure; }
      } finally { running = false; if (dirty) schedule(); }
    };
    const off = this.summaryBus.subscribe(schedule);
    const offState = this.summaries.bus.subscribe(change => {
      if (!change || stopped || change.scope !== identity()) return;
      publish();
      if (change.ownership && !this.summaries.covered(change.scope, req)) schedule();
    });
    const unsubscribe = () => {
      stopped = true; clearTimeout(timer); off(); offState(); this.summaries.release(owner);
      ctx.signal?.removeEventListener('abort', unsubscribe); this.subscriptions.delete(unsubscribe);
    };
    this.subscriptions.add(unsubscribe); ctx.signal?.addEventListener('abort', unsubscribe, {once:true});
    try { if (ctx.signal?.aborted) unsubscribe(); else await run(true); return {unsubscribe}; }
    catch (error) { unsubscribe(); throw error; }
  }

  /** Reads all cached sources owned by the authenticated account; never connects other devices. */
  async accountQuery<T>(ctx: M.Context, req: {runtimeId?: string}, select: (view: View, projection: M.Projection) => T): Promise<M.Snapshot<T>> {
    const c=context(ctx);
    return wait((async()=>{
      await this.ready();this.life.check();
      const sources=await this.replica.database.readAccount(this.principal!,req.runtimeId,undefined,'conversation-list');this.life.check();
      const view=emptyView();
      for(const runtimeId of new Set(sources.map(s=>s.scope.runtimeId))){
        const group=sources.filter(s=>s.scope.runtimeId===runtimeId);
        // Account browsing needs only conversation/member facts.
        const listSources=group.map(source=>({...source,rows:source.rows.filter(r=>['conversations','members','agent_catalog','runtime_agent_catalog'].includes(r.table)||r.table==='native_outbox'&&r.data.DataType==='conversation_member'||r.table==='native_outbox'&&r.data.DataType==='conversation'&&(()=>{try{const p=JSON.parse(String(r.data.Payload));return p.op==='delete'||['primary','group'].includes(p.conversation_role)}catch{return true}})())}));
        const decoded=this.integration.recipe.decode(mergeSources(listSources).filter(r=>!r.deleted),group[0].scope);
        for(const key of Object.keys(view) as (keyof View)[]) if(Array.isArray(view[key])) (view[key] as unknown[]).push(...decoded[key] as unknown[]);
      }
      const projection: M.Projection={phase:'stale',coverage:'partial',generation:canonical(sources.map(s=>[s.scope.runtimeId,s.scope.installationId,s.generation])),commitId:canonical(sources.map(s=>s.commit)),viewVersion:canonical(sources.map(s=>s.commit)),statusVersion:'0'};
      return clone({data:select(view,projection),projection});
    })(),c,this.life);
  }
  async subscribeAccount<T>(ctx: M.Context, req: {runtimeId?:string}, select: (view:View,projection:M.Projection)=>T, observer:M.SubscriptionListener<T>): Promise<M.Subscription> {
    context(ctx);if(typeof observer?.onSnapshot!=='function'||typeof observer?.onError!=='function')throw new BusinessError('INVALID_ARGUMENT','SubscriptionListener requires both callbacks');
    let stopped=false,running=false,dirty=false,signature='',timer:ReturnType<typeof setTimeout>|undefined;
    const notifyError=(e:unknown)=>{if(!stopped){try{observer.onError(e instanceof BusinessError?e:new BusinessError('PROTOCOL_ERROR','Account query failed'))}catch{}}};
    const schedule=()=>{dirty=true;if(timer||stopped)return;timer=setTimeout(()=>{timer=undefined;void run()},40)};
    const run=async(initial=false)=>{if(running||stopped)return;running=true;dirty=false;try{const value=await this.accountQuery(initial?ctx:{signal:ctx.signal},req,select);if(stopped)return;const next=canonical(value);if(next!==signature){signature=next;try{observer.onSnapshot(value)}catch{}}}catch(e){if(initial)throw e;notifyError(e)}finally{running=false;if(dirty)schedule()}};
    const off=this.replica.bus.subscribe(schedule);
    const offErrors=this.operations.subscribe(n=>{if(stopped||req.runtimeId&&req.runtimeId!==n.runtimeId)return false;notifyError(n.error);return true});
    const unsubscribe=()=>{stopped=true;clearTimeout(timer);off();offErrors();ctx.signal?.removeEventListener('abort',unsubscribe);this.subscriptions.delete(unsubscribe)};
    this.subscriptions.add(unsubscribe);ctx.signal?.addEventListener('abort',unsubscribe,{once:true});
    try{if(ctx.signal?.aborted)unsubscribe();else await run(true);return {unsubscribe}}catch(e){unsubscribe();throw e}
  }

  async runtimes(ctx: M.Context): Promise<M.Snapshot<M.Runtime[]>> {
    const c = context(ctx);
    return wait((async () => {
      await this.ready(); if (this.integration.directory) return clone(this.integration.directory.snapshot());
      const ids = this.replica.runtimes();
      const snapshots = await Promise.all(ids.map(id => this.replica.read(id))); this.life.check();
      const phases = snapshots.map(s => s.projection.phase);
      return { data: snapshots.flatMap(s => s.view.runtimes), projection: {
        phase: phases.includes('stale') ? 'stale' : phases.includes('initializing') ? 'initializing' : phases.includes('resyncing') ? 'resyncing' : phases.includes('unavailable') ? 'unavailable' : 'ready',
        coverage: snapshots.every(s => s.projection.coverage === 'complete') ? 'complete' : 'partial',
        generation: canonical(snapshots.map(s => s.projection.generation)), viewVersion: canonical(snapshots.map(s => s.projection.viewVersion)), statusVersion: canonical(snapshots.map(s => s.projection.statusVersion)),
      } as M.Projection };
    })(), c, this.life);
  }
  async subscribeRuntimes(ctx: M.Context, observer: M.SubscriptionListener<M.Runtime[]>): Promise<M.Subscription> {
    const c = context(ctx);
    if (typeof observer?.onSnapshot !== 'function' || typeof observer?.onError !== 'function') throw new BusinessError('INVALID_ARGUMENT', 'SubscriptionListener requires both callbacks');
    await wait(this.ready(), c, this.life); this.life.check();
    let stopped = false, signature = '', running = false, dirty = false;
    const run = async () => {
      dirty = true; if (running || stopped) return; running = true;
      try { do {
        dirty = false; const snapshot = await this.runtimes({signal: ctx.signal});
        if (stopped) return; const next = canonical(snapshot);
        if (signature !== next) { signature = next; try { observer.onSnapshot(snapshot); } catch {} }
      } while (dirty && !stopped); }
      catch (e) { if (!stopped) { try { observer.onError(e instanceof BusinessError ? e : new BusinessError('PROTOCOL_ERROR','Directory query failed')); } catch {} } }
      finally { running = false; }
    };
    const off = (this.integration.directory?.bus ?? this.replica.bus).subscribe(() => { void run(); });
    const unsubscribe = () => { if (stopped) return; stopped = true; off(); ctx.signal?.removeEventListener('abort',unsubscribe); this.subscriptions.delete(unsubscribe); };
    this.subscriptions.add(unsubscribe); ctx.signal?.addEventListener('abort',unsubscribe,{once:true});
    if (ctx.signal?.aborted) unsubscribe(); else await run();
    return {unsubscribe};
  }
  async observe<T>(ctx: M.Context, req: M.RuntimeRef & { conversationId?: string }, select: (v: View, p: M.Projection) => T, observer: M.SubscriptionListener<T>, purpose: 'all' | 'summary' | 'catalog' | 'models' = 'all'): Promise<M.Subscription> {
    context(ctx); if (typeof observer?.onSnapshot !== 'function' || typeof observer?.onError !== 'function') throw new BusinessError('INVALID_ARGUMENT', 'SubscriptionListener requires both callbacks');
    let stopped = false, dirty = false, running = false, signature = '', timer: ReturnType<typeof setTimeout> | undefined;
    let previewRevision = 0, previewTimer: ReturnType<typeof setTimeout> | undefined;
    const publish = (value: M.Snapshot<T>) => {
      if (stopped) return;
      const next = canonical(value);
      if (signature !== next) { signature = next; try { observer.onSnapshot(value); } catch {} }
    };
    const notifyError = (e: unknown) => { if (!stopped) { try { observer.onError(e instanceof BusinessError ? e : new BusinessError('PROTOCOL_ERROR', 'Query failed')); } catch {} } };
    const schedule = () => { dirty = true; if (timer || stopped) return; timer = setTimeout(() => { timer = undefined; void run(); }, 40); };
    const run = async (initial = false) => {
      if (stopped || running) return; running = true;
      try {
        dirty = false; const before = previewRevision;
        const value = await this.query(initial ? ctx : { signal: ctx.signal }, req, select, purpose);
        if (stopped) return;
        if (before !== previewRevision) { dirty = true; return; }
        publish(value);
      } catch (e) { if (initial) throw e; notifyError(e); }
      finally { running = false; if (dirty) schedule(); }
    };
    // 无关群的恢复/状态通知不应重算当前会话；没有范围提示的权限变更仍全域处理。
    const relevant=(change?:import('./replica').ReplicaChange)=>!change||(change.runtimeId===req.runtimeId&&(!req.conversationId||!change.conversationIds||change.conversationIds.includes(req.conversationId)));
    const off = this.replica.bus.subscribe(change=>{if(!relevant(change))return;if(this.scopedReadiness&&signature){try{this.replica.scope(req.runtimeId);}catch(error){notifyError(error);}}schedule();});
    const offPreview = this.replica.previewBus.subscribe(change => {
      if (!relevant(change)) return;
      if (stopped || !req.conversationId || previewTimer) return;
      previewTimer = setTimeout(() => {
        previewTimer = undefined;
        if (stopped) return;
        try {
          const value = this.replica.readPreview(req.runtimeId, req.conversationId!,true);
          if (value) { const projection=this.domainProjection(req.runtimeId,value.projection,req.conversationId); previewRevision++; publish(clone({data:select(value.view,projection),projection})); }
        } catch (e) { notifyError(e); }
      }, 16);
    });
    const offErrors = this.operations.subscribe(n => {
      if (stopped || n.runtimeId !== req.runtimeId || (req.conversationId && n.conversationId !== req.conversationId)) return false;
      notifyError(n.error); return true;
    });
    const unsubscribe = () => { if (stopped) return; stopped = true; clearTimeout(timer); clearTimeout(previewTimer); off(); offPreview(); offErrors(); ctx.signal?.removeEventListener('abort', unsubscribe); this.subscriptions.delete(unsubscribe); };
    this.subscriptions.add(unsubscribe); ctx.signal?.addEventListener('abort', unsubscribe, { once: true });
    try { await run(true); if (ctx.signal?.aborted) unsubscribe(); return { unsubscribe }; } catch (e) { unsubscribe(); throw e; }
  }
  async command<T>(ctx: M.Context, req: M.RuntimeRef, kind: CommandKind, allowed: string[], required: string[], decode: (data: unknown) => T, options?: M.MutationOptions): Promise<T> {
    const c = context(ctx), deadline = Date.now() + c.timeout!;
    if (options) fields(options, ['mutationId'], ['mutationId']);
    const params = clone(fields(req, ['runtimeId', ...allowed], ['runtimeId', ...required]));
    const runtimeId = text(params.runtimeId, 'runtimeId'), mutation = options ? { mutationId: options.mutationId } : undefined;
    await wait(this.ensureRuntime(runtimeId), c, this.life); this.life.check();
    if (typeof params.conversationId === 'string') await wait(this.activateConversation(runtimeId,params.conversationId), {...c,timeout:Math.max(1,deadline-Date.now())},this.life);
    if (c.signal?.aborted) throw new BusinessError('CANCELLED', 'Call aborted before dispatch');
    const remaining = deadline - Date.now(); if (remaining <= 0) throw new BusinessError('TIMEOUT', 'Call timed out before dispatch');
    if (kind === 'interaction.refresh') {
      const scope = this.replica.scope(runtimeId);
      const result = await wait(this.integration.command.execute({ key: crypto.randomUUID(), traceId: c.traceId ?? crypto.randomUUID(), scope, kind, params, deadlineAt: deadline }, this.life.controller.signal), { ...c, timeout: remaining }, this.life);
      if (canonical(this.replica.scope(runtimeId)) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Interaction recovery authorization changed');
      if (result.state === 'failed') throw new BusinessError(result.code, 'Interaction detail recovery failed');
      if (result.state !== 'succeeded') throw new BusinessError('SYNC_NOT_READY', 'Interaction details remain unavailable');
      return decode(result.result);
    }
    const scope = this.replica.scope(runtimeId);
    let correlation: (()=>Promise<Record<string,unknown>>) | undefined;
    if (kind === 'interaction.question' && mutation) {
      if (!this.integration.command.prepareQuestion) throw new BusinessError('UNSUPPORTED', 'Stable question receipts are unavailable');
      correlation = async()=>{const value=await wait(this.integration.command.prepareQuestion!(scope,params),{...c,timeout:Math.max(1,deadline-Date.now())},this.life);if(canonical(this.replica.scope(runtimeId))!==canonical(scope))throw new BusinessError('FORBIDDEN','Question authorization changed');return value;};
    }
    return this.operations.run({ ...c, timeout: Math.max(0, deadline - Date.now()) }, scope, kind, params, decode, mutation, correlation);
  }
  async imGroupAttachment<T>(ctx:M.Context, req:M.ConversationRef, action:'prepare'|'attach'|'query', params:Record<string,unknown>, decode:(v:unknown)=>T):Promise<T> {
    const c=context(ctx), frozen=clone(params), runtimeId=text(req.runtimeId,'runtimeId');
    this.life.check();
    if(c.signal?.aborted)throw new BusinessError('CANCELLED','Attachment request cancelled');
    const started=Date.now();
    // A cancelled readiness wait must not dispatch a delayed write after the caller returns.
    await wait(this.ensureRuntime(runtimeId),c,this.life);
    this.life.check();
    if(c.signal?.aborted)throw new BusinessError('CANCELLED','Attachment request cancelled');
    const remaining=c.timeout!-(Date.now()-started);
    if(remaining<=0)throw new BusinessError('TIMEOUT','Attachment readiness timed out');
    const scope=this.replica.scope(runtimeId);
    if(!this.integration.imGroupAttachment)throw new BusinessError('UNSUPPORTED','imGroup ingress unavailable');
    return wait((async()=>{
      const result=await this.integration.imGroupAttachment!(scope,action,frozen,started+c.timeout!);
      try { this.life.check();
      if(canonical(this.replica.scope(runtimeId))!==canonical(scope))throw new BusinessError('FORBIDDEN','Attachment authorization changed');
      return decode(result);
      } catch(error) {
        if(action==='query')throw error;
        throw new BusinessError(error instanceof BusinessError?error.code:'PROTOCOL_ERROR','imGroup result cannot establish the write outcome','unknown');
      }
    })(),{...c,timeout:remaining},this.life,action!=='query');
  }
  get supportsRemoteRead() { return !!this.integration.read; }
  /** One process cache per exact authorization/root; ordinary Query remains the
   * owner of canonical message and Turn facts. No periodic detail polling. */
  async subscribeLiveProcess(ctx:M.Context, req:M.ConversationRef, observer:M.SubscriptionListener<M.LiveProcessSnapshot>):Promise<M.Subscription> {
    const c=context(ctx);
    if(typeof observer?.onSnapshot!=='function'||typeof observer?.onError!=='function')throw new BusinessError('INVALID_ARGUMENT','SubscriptionListener requires both callbacks');
    await wait(this.ensureRuntime(req.runtimeId),c,this.life);
    let owned:ReturnType<LiveProcessRegistry['acquire']>|undefined,scopeKey='',off=()=>{},viewStop:M.Subscription|undefined;
    let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,lastProjection:M.Projection|undefined,lastGaps=0,lastWithdrawal=0;
    let candidates:M.Message[]=[],recentMessages:M.Message[]=[];
    const recoveryTimers=new Set<ReturnType<typeof setTimeout>>();
    const deferred=new Set<{next?:()=>void}>();
    const later=(fn:()=>void,delay:number)=>{const t=setTimeout(()=>{recoveryTimers.delete(t);if(current())fn();},delay);recoveryTimers.add(t);};
    const current=()=>!stopped&&!this.life.closed&&!ctx.signal?.aborted;
    const publish=()=>{
      if(!current()||!owned||!lastProjection)return;
      const data=owned.projection.snapshot();
      try{observer.onSnapshot({data,projection:{...lastProjection,viewVersion:lastProjection.viewVersion+':process:'+data.revision}});}catch{}
      // Terminal detail may precede the last live frame. Refresh only when a
      // matching Turn has newly observed text, using the existing bounded scheduler.
      for(const m of recentMessages)if(['folded','completed','failed','cancelled','interrupted'].includes(m.state)&&m.turnId&&data.items.some(i=>i.kind==='progress_text'&&i.turnId===m.turnId))recover(m,'terminal-live:'+(data.liveProgress?.generation??'')+':'+(data.liveProgress?.revision??data.revision));
      if(data.diagnostics.gaps!==lastGaps){lastGaps=data.diagnostics.gaps;if(['STREAM_GAP','MISSING_STREAM_START','MEMBERSHIP_CHANGED','CONFLICTING_EVENT','CONFLICTING_IDENTITY'].includes(data.coverage.reasonCode??''))for(const m of candidates)recover(m,'gap:'+lastGaps);}
    };
    const schedule=()=>{if(!current())return;if(owned&&owned.projection.withdrawalVersion!==lastWithdrawal){lastWithdrawal=owned.projection.withdrawalVersion;clearTimeout(timer);timer=undefined;publish();return;}if(timer)return;timer=setTimeout(()=>{timer=undefined;publish();},50);};
    const recover=(message:M.Message,trigger:string)=>{
      if(!owned||!current()||!this.integration.read)return;
      const process=owned.projection,scope=process.scope;
      let state=this.processRecovery.get(process);
      if(!state){state={window:Date.now(),count:0,messages:new Map()};this.processRecovery.set(process,state);}
      const now=Date.now();if(now-state.window>=60000){state.window=now;state.count=0;}
      // 触发原因不是恢复身份；合法保留的中间进度文字不能让已验证详情永久轮询。
      const key=canonical([message.revision,message.state,process.recoveryIdentity(message.messageId,message.turnId)]),prior=state.messages.get(message.messageId);
      if(prior?.key===key&&(prior.verified||prior.pending||prior.attempts>=3))return;
      if(prior?.pending){prior.next=()=>recover(message,trigger);return;}
      const delay=Math.max(prior?5000-(now-prior.at):0,state.count>=12?60000-(now-state.window):0);
      if(delay>0){
        // 首次遇到预算满也只登记一个定时需求；不能靠重复changed事件轮询。
        const waiting=prior??{at:0,key:'',attempts:0,next:undefined as undefined|(()=>void)};
        if(!prior){state.messages.set(message.messageId,waiting);while(state.messages.size>128)state.messages.delete(state.messages.keys().next().value!);process.recoveryLimited();}
        const hadNext=!!waiting.next;waiting.next=()=>recover(message,trigger);
        if(!hadNext){deferred.add(waiting);later(()=>{deferred.delete(waiting);const next=waiting.next;waiting.next=undefined;next?.();},delay);}
        return;
      }
      const entry:{at:number;key:string;attempts:number;verified?:boolean;pending?:Promise<void>;next?:()=>void}={at:now,key,attempts:prior?.key===key?prior.attempts+1:1};state.messages.set(message.messageId,entry);state.count++;
      while(state.messages.size>128)state.messages.delete(state.messages.keys().next().value!);
      entry.pending=(async()=>{
        await new Promise<void>(resolve=>setTimeout(resolve,250));
        if(!current()||this.liveProcesses.get(scope,req)!==process)return;
        const reply=await this.remoteRead({signal:ctx.signal},req,'presentation',{conversationId:req.conversationId,messageId:message.messageId},v=>messagePresentation(record(v)),['pending','streaming'].includes(message.state)?0:2,()=>current()&&this.liveProcesses.get(scope,req)===process);
        entry.verified=reply.data.process.coverage.state==='complete';
        if(!entry.verified&&entry.attempts<3)entry.next=()=>recover(message,trigger);
      })().catch(error=>{
        if(current()&&this.liveProcesses.get(scope,req)===process){
          const code=error instanceof BusinessError?error.code:'PROTOCOL_ERROR';
          if(['FORBIDDEN','UNAUTHENTICATED'].includes(code))process.consume({conversationId:req.conversationId,source:'stream',rows:[],access:'revoked'});
          else if(code==='NOT_FOUND')process.messageUnavailable(message.messageId);
          else process.gap(code==='UNSUPPORTED'?'DETAIL_UNSUPPORTED':'DETAIL_UNAVAILABLE');
          if(['FORBIDDEN','UNAUTHENTICATED','NOT_FOUND'].includes(code))entry.attempts=3;else if(entry.attempts<3)entry.next=()=>recover(message,trigger);
        }
      }).finally(()=>{entry.pending=undefined;const next=entry.next;entry.next=undefined;next?.();});
    };
    const unsubscribe=()=>{if(stopped)return;stopped=true;clearTimeout(timer);recoveryTimers.forEach(clearTimeout);recoveryTimers.clear();for(const e of deferred){const next=e.next;e.next=undefined;next?.();}deferred.clear();off();viewStop?.unsubscribe();owned?.release();ctx.signal?.removeEventListener('abort',unsubscribe);this.subscriptions.delete(unsubscribe);};
    this.subscriptions.add(unsubscribe);ctx.signal?.addEventListener('abort',unsubscribe,{once:true});
    try{
      viewStop=await this.observe(ctx,req,v=>{
        const messages=v.messages.filter(m=>m.conversationId===req.conversationId&&m.sender.memberId!=='__user__'&&m.sender.actor.kind!=='user').sort((a,b)=>compare(sortKey(a.position),sortKey(b.position))||compare(a.messageId,b.messageId)).slice(-128),turns=new Set(messages.flatMap(m=>m.turnId?[m.turnId]:[]));
        return {turns:v.turns.filter(t=>t.conversationId===req.conversationId&&turns.has(t.turnId)),presentations:v.presentations.filter(x=>x.message.conversationId===req.conversationId&&messages.some(m=>m.messageId===x.message.messageId)),messages};
      },{
        onSnapshot:({data,projection})=>{
          if(!current())return;
          const scope=this.replica.scope(req.runtimeId),key=canonical(scope),reconnected=lastProjection?.phase!=='ready'&&projection.phase==='ready';lastProjection=projection;
          if(key!==scopeKey){
            off();owned?.release();owned=undefined;scopeKey='';
            try{owned=this.liveProcesses.acquire(scope,req);scopeKey=key;}catch(error){try{observer.onError(error as BusinessError);}catch{}return;}
            off=owned.projection.bus.subscribe(schedule);lastGaps=0;
            }
          const process=owned!.projection;this.processViews.set(process,data);
          {
            let seed=this.processSeeds.get(process);
            if(!seed){seed=(async()=>{
              const sources=await this.replica.database.readAccount(scope,req.runtimeId,req.conversationId);
              if(this.life.closed||this.liveProcesses.get(scope,req)!==process||canonical(this.replica.scope(req.runtimeId))!==key)return;
              const access=this.integration.processAccess?await this.integration.processAccess(scope,req.conversationId):undefined;
              if(this.life.closed||this.liveProcesses.get(scope,req)!==process||canonical(this.replica.scope(req.runtimeId))!==key)return;
              if(this.integration.processAccess&&!access){this.processSeeds.delete(process);process.gap('ACCESS_UNCONFIRMED');return;}
              const rows=mergeSources(sources).filter(r=>r.table==='native_outbox'&&(r.data.RootConversationID===req.conversationId||r.data.Source==='store'));
              process.consume({conversationId:req.conversationId,source:'durable',rows:[],membershipGeneration:access?.membershipGeneration});
              process.store(rows);
              const hub=rows.filter(r=>r.data.Source==='hub').sort((a,b)=>BigInt(a.version)<BigInt(b.version)?-1:BigInt(a.version)>BigInt(b.version)?1:0).slice(-4096);
              process.consume({conversationId:req.conversationId,source:'durable',rows:hub,membershipGeneration:access?.membershipGeneration});
              const latestData=this.processViews.get(process);if(latestData)process.reconcile(latestData.turns,latestData.presentations);
              schedule();
            })();this.processSeeds.set(process,seed);}
            void seed.catch(()=>{this.processSeeds.delete(process);if(current())process.gap('RECOVERY_UNAVAILABLE');});
          }
          process.reconcile(data.turns,data.presentations);
          recentMessages=data.messages.slice(-8);
          candidates=data.messages.filter(m=>m.state==='pending'||m.state==='streaming').slice(-8);
          for(const m of data.messages.slice(-8))if(candidates.includes(m)||process.snapshot().items.some(i=>i.turnId===m.turnId))recover(m,reconnected?'reconnect:'+projection.generation:'revision');
          publish();
        },onError:error=>{if(!current())return;off();owned?.release();owned=undefined;scopeKey='';try{observer.onError(error);}catch{}},
      });
      if(!current()){viewStop.unsubscribe();unsubscribe();}return {unsubscribe};
    }catch(error){unsubscribe();throw error;}
  }
  /** A scoped one-shot read, with no fabricated replica completeness claim. */
  async storageContext(ctx: M.Context, req: M.ConversationRef): Promise<M.ConversationStorageContext> {
    const c = context(ctx), frozen = clone(req), deadlineAt = Date.now() + c.timeout!;
    return wait((async () => {
      await this.ensureRuntime(frozen.runtimeId); this.life.check();
      const scope = this.replica.scope(frozen.runtimeId);
      if (!this.integration.read) throw new BusinessError('UNSUPPORTED', 'Storage context unavailable');
      // UI cancellation stops waiting, not the shared Relay transport.
      const raw = await this.integration.read(scope, 'storageContext', { schemaVersion: 1, conversationId: frozen.conversationId }, this.life.controller.signal, deadlineAt);
      this.life.check();
      if (canonical(this.replica.scope(frozen.runtimeId)) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Read authorization changed');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid storage context');
      const value = record(raw);
      if (value.schemaVersion !== 1 || value.conversationId !== frozen.conversationId) throw new BusinessError('PROTOCOL_ERROR', 'Storage context mismatch');
      if (value.state === 'ready' && value.productType === 'AIStorage' && value.driveType === 'imGroup' && typeof value.imGroupId === 'string' && value.imGroupId.trim() && (value.storageEnvironment === undefined || value.storageEnvironment === 'online' || value.storageEnvironment === 'pre')) {
        return { ...frozen, schemaVersion: 1, state: 'ready', productType: 'AIStorage', driveType: 'imGroup', imGroupId: value.imGroupId, ...(value.storageEnvironment === undefined ? {} : {storageEnvironment: value.storageEnvironment as 'online' | 'pre'}) };
      }
      if (value.state === 'unbound') return { ...frozen, schemaVersion: 1, state: 'unbound' };
      if (value.state === 'unavailable' && (value.reason === 'IM_CONTEXT_UNAVAILABLE' || value.reason === 'ENVIRONMENT_UNVERIFIED')) return { ...frozen, schemaVersion: 1, state: 'unavailable', reason: value.reason as 'IM_CONTEXT_UNAVAILABLE' | 'ENVIRONMENT_UNVERIFIED' };
      throw new BusinessError('PROTOCOL_ERROR', 'Invalid storage context');
    })(), c, this.life);
  }
  async remoteRead<T>(ctx: M.Context, req: M.RuntimeRef & { conversationId?: string }, kind: import('./ports').ReadKind, params: Record<string, unknown>, decode: (value: unknown) => T,priority=1,admit?:()=>boolean): Promise<M.Snapshot<T>> {
    const c = context(ctx), frozen = clone(params), runtimeId = text(req.runtimeId, 'runtimeId'), deadlineAt = Date.now() + c.timeout!;
    return wait((async () => {
      await this.ensureRuntime(runtimeId); this.life.check(); const scope = this.replica.scope(runtimeId);
      if (!this.integration.read) throw new BusinessError('UNSUPPORTED', 'Gateway read capability unavailable');
      const process=this.liveProcesses.get(scope,{runtimeId,conversationId:String(frozen.conversationId??'')});
      const processRevision=Number(process?.snapshot().revision??'0');
      const result = kind==='presentation' ? await this.processReads.run(canonical([scope,frozen]),()=>{
        this.life.check();if(admit&&!admit())throw new BusinessError('CANCELLED','Process observer stopped');if(canonical(this.replica.scope(runtimeId))!==canonical(scope))throw new BusinessError('FORBIDDEN','Read authorization changed');
        return this.integration.read!(scope,kind,frozen,this.life.controller.signal, deadlineAt);
      },priority) : await this.integration.read(scope, kind, frozen, this.life.controller.signal, deadlineAt);
      if (canonical(this.replica.scope(runtimeId)) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Read authorization changed');
      if(kind==='presentation'&&process&&this.liveProcesses.get(scope,process.ref)===process){const raw=record(result),detail=record(raw.detail);if(typeof detail.conversationId==='string')process.recovered(messagePresentation(raw),detail.conversationId,processRevision);}
      const base=await this.replica.projection(runtimeId);
      const projection=this.domainProjection(runtimeId,base,req.conversationId,kind==='modelCatalog'?'models':'agents');
      if (canonical(this.replica.scope(runtimeId)) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Read authorization changed');
      return clone({ data: decode(result), projection });
    })(), c, this.life);
  }
  async getQuestionResponseReceipt(ctx: M.Context, req: M.QuestionResponseRef): Promise<M.Snapshot<M.CommandReceipt>> {
    ref(req, ['interactionId','ownerConversationId','turnId','expectedVersion','clientCommandId'], ['interactionId','ownerConversationId','turnId','expectedVersion','clientCommandId']);
    req = clone(req);
    const snapshot = await this.query(ctx, req, (_v,p) => p);
    const scope = this.replica.scope(req.runtimeId);
    const result = await wait(this.operations.lookup(scope, {runtimeId:req.runtimeId,conversationId:req.conversationId,mutationId:req.clientCommandId}, req), context(ctx), this.life);
    if (canonical(this.replica.scope(req.runtimeId)) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Question receipt authorization changed');
    return {data:result,projection:this.domainProjection(req.runtimeId,snapshot.projection,req.conversationId)};
  }
  async getCommandReceipt(ctx:M.Context, req:M.CommandReceiptRef):Promise<M.Snapshot<M.CommandReceipt>> {
    runtime(req,['clientCommandId','conversationId'],['clientCommandId']);req=clone(req);const snapshot=await this.catalogQuery(ctx,{runtimeId:req.runtimeId},(_v,p)=>p);
    const scope=this.replica.scope(req.runtimeId),result=await wait(this.operations.lookup(scope,{runtimeId:req.runtimeId,conversationId:req.conversationId,mutationId:req.clientCommandId}),context(ctx),this.life);
    if(canonical(this.replica.scope(req.runtimeId))!==canonical(scope))throw new BusinessError('FORBIDDEN','Receipt authorization changed');
    return {data:result,projection:this.domainProjection(req.runtimeId,snapshot.projection,req.conversationId,'agents')};
  }
  async subscribeCommandReceipt(ctx:M.Context, req:M.CommandReceiptRef, observer:M.SubscriptionListener<M.CommandReceipt>):Promise<M.Subscription> {
    if(typeof observer?.onSnapshot!=='function'||typeof observer?.onError!=='function')throw new BusinessError('INVALID_ARGUMENT','SubscriptionListener requires callbacks');
    req={...req};let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,delay=1000,signature='';
    const unsubscribe=()=>{stopped=true;clearTimeout(timer);ctx.signal?.removeEventListener('abort',unsubscribe);this.subscriptions.delete(unsubscribe);};
    const run=async()=>{if(stopped||this.life.closed)return;try{const value=await this.getCommandReceipt(ctx,req);if(stopped)return;const next=canonical(value);if(next!==signature){signature=next;try{observer.onSnapshot(value);}catch{}}if(['succeeded','failed'].includes(value.data.state)){unsubscribe();return;}}catch(e){if(!stopped)try{observer.onError(e as BusinessError);}catch{}unsubscribe();return;}timer=setTimeout(run,delay);delay=Math.min(30000,delay*2);};
    this.subscriptions.add(unsubscribe);ctx.signal?.addEventListener('abort',unsubscribe,{once:true});if(ctx.signal?.aborted)unsubscribe();else await run();return {unsubscribe};
  }
  async close() {
    if (this.life.closed) return;
    this.life.close(); for (const off of [...this.subscriptions]) off(); this.liveProcesses.close();this.operations.close(); this.summaries.close();this.summaryBus.clear();this.replica.close();
    await Promise.allSettled([this.integration.close(), this.replica.database.close()]);
  }
}
export function ref(req: unknown, extra: string[] = [], required: string[] = []) { return fields(req, ['runtimeId', 'conversationId', ...extra], ['runtimeId', 'conversationId', ...required]); }
export function runtime(req: unknown, extra: string[] = [], required: string[] = []) { return fields(req, ['runtimeId', ...extra], ['runtimeId', ...required]); }
export function limit(req: { limit?: number }): number { const n = req.limit ?? 50; if (!Number.isInteger(n) || n < 1 || n > 100) throw new BusinessError('INVALID_ARGUMENT', 'limit must be 1..100'); return n; }
export function config(value: unknown) {
  const r = fields(value, ['modelId', 'permissionPreset', 'thinkingLevel']);
  if (!Object.keys(r).length) throw new BusinessError('INVALID_ARGUMENT', 'Configuration patch is empty');
  if (r.modelId !== undefined) text(r.modelId, 'modelId');
  if (r.thinkingLevel !== undefined) text(r.thinkingLevel,'thinkingLevel');
  if (r.permissionPreset !== undefined && !['ask', 'approve-for-me', 'full-access'].includes(r.permissionPreset as string)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid permission preset');
}
export function reference(data: unknown): M.ConversationRef { const r = record(data); return { runtimeId: text(r.runtimeId, 'runtimeId'), conversationId: text(r.conversationId, 'conversationId') }; }
export function accepted(data: unknown): M.MessageAccepted { const r = record(data); return { ...reference(r), messageId: text(r.messageId, 'messageId'), turnId: text(r.turnId, 'turnId'), clientMessageId: text(r.clientMessageId, 'clientMessageId') }; }
export function memberResult(data: unknown): M.ConversationRef & { memberId: string } { return { ...reference(data), memberId: text(record(data).memberId, 'memberId') }; }
export function stateResult<T extends string>(data: unknown, states: readonly T[]): { state: T } { const r = record(data); if (!states.includes(r.state as T)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid business result'); return { state: r.state as T }; }
interface Cursor { bind: string; generation: string; after: string[]; upper?: string[] }
const cmp = (a: string[], b: string[]) => { for (let i = 0; i < a.length; i++) { const c = compare(a[i], b[i]); if (c) return c; } return 0; };
/** Cursor is local and opaque; authorization is independently checked on every query. */
export function page<T>(values: T[], req: { limit?: number; cursor?: string }, binding: unknown, generation: string, key: (v: T) => string[], newest = false): M.Page<T> {
  const n = limit(req); const bind = canonical(binding);
  let cursor: Cursor | undefined;
  if (req.cursor !== undefined) {
    try { cursor = JSON.parse(decodeURIComponent(req.cursor)); } catch { throw new BusinessError('INVALID_ARGUMENT', 'Invalid cursor'); }
    if (!cursor || cursor.bind !== bind) throw new BusinessError('INVALID_ARGUMENT', 'Cursor scope or filter mismatch');
    if (cursor.generation !== generation) throw new BusinessError('CURSOR_EXPIRED', 'Cursor generation expired');
    if (!Array.isArray(cursor.after) || !cursor.after.every(x => typeof x === 'string')) throw new BusinessError('INVALID_ARGUMENT', 'Invalid cursor boundary');
  }
  const sorted = [...values].sort((a, b) => (newest ? -1 : 1) * cmp(key(a), key(b)));
  const upper = cursor?.upper ?? (newest && sorted.length ? key(sorted[0]) : undefined);
  const eligible = sorted.filter(v => (!upper || cmp(key(v), upper) <= 0) && (!cursor || (newest ? cmp(key(v), cursor.after) < 0 : cmp(key(v), cursor.after) > 0)));
  const selected = eligible.slice(0, n);
  const nextCursor = eligible.length > n ? encodeURIComponent(JSON.stringify({ bind, generation, after: key(selected[selected.length - 1]), upper })) : null;
  return { items: newest ? selected.reverse() : selected, nextCursor };
}
export const messageKey = (m: M.Message) => [sortKey(m.position), m.messageId];
export const conversationKey = (c: M.Conversation) => [c.pinned ? '0' : '1', sortKey((18446744073709551615n - BigInt(c.lastActivityAt)).toString()), c.runtimeId, c.conversationId];

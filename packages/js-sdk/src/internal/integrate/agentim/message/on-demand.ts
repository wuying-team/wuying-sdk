import type { VisibleGroupRecord } from './store';
import {agMessageError} from './errors';

/** 与服务端群生命周期status分离；ready表示本轮历史及业务应用均已完成。 */
export interface GroupSyncState {
  groupId: string;
  conversationId: string;
  controllerUserId: string;
  groupName: string;
  membershipGeneration: number;
  state: 'deferred' | 'syncing' | 'ready' | 'failed' | 'revoked';
  targetSeq: string;
  receivedSeq: string;
  appliedSeq: string;
  hasUpdates: boolean;
  errorCode?: string;
}

export interface GroupChange {
  t: 'group_changed'; groupId: string; event: 'joined' | 'removed' | 'closed';
  membershipGeneration: number; memberRevision: number; joinedAtMs: number;
}

export interface OnDemandPorts {
  restorePending?(): void;
  progress?(): void;
  /** 首次持久化serverStart边界；缺失时退回本次连接welcome时间。 */
  serverStart?(): Promise<number>;
  recent(): Promise<VisibleGroupRecord[]>;
  /** v1 有界分页，仅用于热点为空时证明空账号或发现一个有效群。 */
  probe(cursor?: string): Promise<{ groups: VisibleGroupRecord[]; nextCursor: string | null; more: boolean }>;
  directory(): Promise<VisibleGroupRecord[]>;
  group(id: string): Promise<VisibleGroupRecord>;
  cache(groups: VisibleGroupRecord[]): Promise<void>;
  loadBaseline(): Promise<VisibleGroupRecord[] | null>;
  saveBaseline(groups: VisibleGroupRecord[]): Promise<void>;
  sync(id: string): Promise<{ targetSeq: string; receivedSeq: string; appliedSeq: string }>;
  revoke(id: string, generation?: number): Promise<void | boolean>;
  ready(): void;
  error(error: unknown): void;
}

type Waiter = { resolve(): void; reject(error: unknown): void };

/** 固定并发的按群调度器。一个群完整恢复后才ready，分页从不产生部分就绪。
 * 调度器只持有元数据；消息与游标仍由原有事务Store负责。 */
export class OnDemandSync {
  private generation = 0;
  private online = false;
  private serverStartMs = 0;
  private baseline: Map<string, VisibleGroupRecord> | null = null;
  private baselineLoaded = false;
  private directoryComplete = false;
  private directoryTask: Promise<void> | null = null;
  private readonly states = new Map<string, GroupSyncState>();
  private readonly active = new Set<string>();
  private readonly queued = new Set<string>();
  private readonly running = new Map<string, number>();
  private readonly urgent = new Set<string>();
  private readonly urgentRunning = new Set<string>();
  private readonly catchupTargets = new Map<string,bigint>();
  private readonly frozenTargets = new Map<string,string>();
  private readonly changes = new Map<string, GroupChange>();
  private changeTask: Promise<void> | null = null;
  private readonly waiters = new Map<string, Waiter[]>();
  private readonly coldSubscribers=new Set<(groupId:string)=>void>();
  subscribeColdUpdates(handler:(groupId:string)=>void):()=>void{this.coldSubscribers.add(handler);return()=>{this.coldSubscribers.delete(handler);};}
  private readonly subscribers = new Set<(state: GroupSyncState) => void>();
  private priority = new Set<string>();
  private readySent = false;
  private selected = false;
  private starting: number | null = null;
  /** 空账号/发现首群的有界探测已经完成；失败不置位，允许reconcile重试。 */
  private emptyProven = false;
  private probeTask: Promise<void> | null = null;
  private probeCursor: string | undefined;
  private readonly knownMemberships=new Map<string,number>();
  // 只记录本Client启动前持久存在的恢复来源；不把本进程新入群误归为旧任务。
  private recoveryLoaded=false;
  private readonly recoveryMemberships=new Map<string,number>();
  releaseRecoveryMetadata():void{this.recoveryMemberships.clear();}
  rememberRecovery(groups:readonly {groupId:string;membershipGeneration:number}[]):void{
    if(this.recoveryLoaded)return;this.recoveryLoaded=true;
    for(const g of groups)this.recoveryMemberships.set(g.groupId,Math.max(this.recoveryMemberships.get(g.groupId)??0,g.membershipGeneration));
  }
  constructor(private readonly ports: OnDemandPorts, private readonly concurrency = 2) {}

  isActive(id: string): boolean { return this.active.has(id); }
  list(): GroupSyncState[] { return [...this.states.values()].map(s=>({...s})); }
  progress() {
    const done = [...this.priority].filter(id=>this.states.get(id)?.state === 'ready').length;
    // 目录覆盖度不是Ready条件；空账号由有界探测单独证明。
    return { phase: done === this.priority.size && this.readySent ? 'complete' : 'priority',
      priorityTotal:this.priority.size,priorityCompleted:done,discoveredGroups:this.baseline?.size ?? this.states.size,
      syncedGroups:[...this.active].filter(id=>this.states.get(id)?.state==='ready').length, discoveryComplete:this.directoryComplete,
      failedGroups:[...this.active].filter(id=>this.states.get(id)?.state==='failed'),generation:this.generation };
  }
  get(id: string): GroupSyncState | null { const s = this.states.get(id); return s ? { ...s } : null; }
  /** 局部目录缺项不是入群证明；代际增加或首次发现边界后的加入才自动激活。 */
  shouldActivate(group: VisibleGroupRecord): boolean {
    if((this.knownMemberships.get(group.groupId)??0)>=group.membershipGeneration)return false;
    const old = this.baseline?.get(group.groupId) ?? this.states.get(group.groupId);
    return old && old.membershipGeneration > 0 ? group.membershipGeneration > old.membershipGeneration : (group.joinedAtMs ?? 0) >= this.serverStartMs;
  }
  rememberKnown(known:Record<string,number>):void{for(const [id,generation] of Object.entries(known))this.knownMemberships.set(id,Math.max(generation,this.knownMemberships.get(id)??0));}
  completedMemberships():Record<string,number>{const out:Record<string,number>={};for(const id of this.active){const state=this.states.get(id);if(state?.state==='ready'&&state.membershipGeneration>0)out[id]=state.membershipGeneration;}return out;}
  subscribe(handler: (state: GroupSyncState) => void): () => void {
    this.subscribers.add(handler);
    for (const s of this.states.values()) { try { handler({ ...s }); } catch { /* 观察者隔离 */ } }
    return () => this.subscribers.delete(handler);
  }
  private emit(id: string, update: Partial<GroupSyncState>, beforeNotify?:()=>void): void {
    const old = this.states.get(id) ?? { groupId: id, conversationId: '', controllerUserId:'',groupName:'',membershipGeneration: 0,
      state: 'deferred' as const, targetSeq: '0', receivedSeq: '0', appliedSeq: '0', hasUpdates: false };
    const next = { ...old, ...update };
    if (JSON.stringify(old) === JSON.stringify(next) && this.states.has(id)) return;
    this.states.set(id, next);
    if((next.state==='ready'||next.state==='revoked')&&(this.recoveryMemberships.get(id)??Infinity)<=next.membershipGeneration)this.recoveryMemberships.delete(id);
    beforeNotify?.();
    for (const h of this.subscribers) { try { h({ ...next }); } catch { /* 观察者不能影响同步 */ } }
  }
  private metadata(g: VisibleGroupRecord): void {
    if((this.states.get(g.groupId)?.membershipGeneration??0)>g.membershipGeneration)return;
    const changed=g.membershipGeneration>(this.states.get(g.groupId)?.membershipGeneration??0);
    if(changed){this.catchupTargets.delete(g.groupId);this.frozenTargets.delete(g.groupId);}
    this.emit(g.groupId, { conversationId: g.conversationId,controllerUserId:g.controllerUserId??'',groupName:g.groupName, membershipGeneration: g.membershipGeneration,
      ...(changed?{state:this.active.has(g.groupId)?'syncing' as const:'deferred' as const,targetSeq:'0',receivedSeq:g.joinedAfterSeq,appliedSeq:g.joinedAfterSeq}:{}) });
  }
  noteUpdate(id: string): void { if(!this.active.has(id))for(const handler of this.coldSubscribers){try{handler(id);}catch{/* Metadata observers cannot alter synchronization. */}}this.emit(id, { hasUpdates: true }); }
  /** 同一轮失败重试保留最初目标，忙碌群不能每次超时都追逐更高的水位。 */
  freezeTarget(id:string,proposed:string):string {
    const target=this.frozenTargets.get(id)??proposed;this.frozenTargets.set(id,target);this.emit(id,{targetSeq:target});return target;
  }
  recordCursors(id:string,receivedSeq:string,appliedSeq:string):void{this.emit(id,{receivedSeq,appliedSeq});}
  /** 初始快照不延长，但其间收到的更高seq缺口必须安排下一轮，不能丢给30秒轮询。 */
  needCatchup(id:string,seq:string):void {
    if(!this.active.has(id))return;
    const value=BigInt(seq);if(value>(this.catchupTargets.get(id)??0n))this.catchupTargets.set(id,value);
    this.noteUpdate(id);
    if(!this.running.has(id)){this.queued.add(id);this.pump();}
  }

  /** 短断线保留激活集合，旧连接结果一律失效；新Client不会继承该内存集合。 */
  disconnect(error: unknown = new Error('message connection interrupted')): void {
    this.online = false; this.generation++; this.queued.clear(); this.readySent = false;
    this.urgent.clear();this.changes.clear();this.changeTask=null;
    this.frozenTargets.clear();
    this.selected = false;
    this.emptyProven = false;
    this.probeTask = null;
    this.directoryComplete=false;
    this.directoryTask = null;
    for (const id of this.active) this.emit(id, { state: 'syncing' });
    for (const list of this.waiters.values()) for (const w of list) w.reject(error);
    this.waiters.clear();
  }

  async start(serverStartMs: number): Promise<void> {
    if (this.starting===this.generation&&this.online) return;
    this.disconnect(); this.online = true;
    const gen = this.generation;
    this.starting=gen;
    try {
    // serverStart是首次持久边界；连接welcome时间只作为没有持久状态时的兜底。
    const boundary = this.ports.serverStart ? await this.ports.serverStart() : serverStartMs;
    if (!this.valid(gen)) return;
    this.serverStartMs = Number.isSafeInteger(boundary) && boundary > 0 ? boundary : serverStartMs;
    if (!this.baselineLoaded) {
      const saved = await this.ports.loadBaseline();
      if (!this.valid(gen)) return;
      this.baseline = saved ? new Map(saved.map(g => [g.groupId, g])) : null;
      this.baselineLoaded = true;
    }
    await this.selectPriority(gen);
    if (!this.valid(gen)) return;
    this.ports.restorePending?.();
    // 默认启动不枚举完整目录；仅热点为空时有界证明空账号或发现一个有效群。
    if (this.priority.size === 0 && !this.emptyProven) await this.proveNonEmpty(gen);
    } finally { if(this.starting===gen)this.starting=null; }
  }

  private async selectPriority(gen:number):Promise<void> {
    const priority = await this.ports.recent();
    if (!this.valid(gen)) return;
    this.priority = new Set(priority.map(g => g.groupId));
    await this.ports.cache(priority);
    if (!this.valid(gen)) return;
    this.selected = true;
    for (const g of priority) { this.metadata(g); this.active.add(g.groupId); this.queued.add(g.groupId); }
    for (const id of this.active) this.queued.add(id);
    this.pump();
  }

  private valid(gen: number): boolean { return this.online && this.generation === gen; }

  /** 热点为空时的有界探测：扫描完成才允许空账号Ready，异常/预算耗尽不伪造Ready。 */
  private async proveNonEmpty(gen: number): Promise<void> {
    let cursor = this.probeCursor;
    const seen = new Set<string>();
    for (let page = 0; page < 20; page += 1) {
      const result = await this.ports.probe(cursor);
      if (!this.valid(gen)) return;
      if (result.groups.length > 0) {
        const group = result.groups[0];
        await this.ports.cache([group]);
        if (!this.valid(gen)) return;
        this.emptyProven = true;
        this.metadata(group);
        this.active.add(group.groupId);
        this.queued.add(group.groupId);
        this.urgent.add(group.groupId);
        this.pump();
        return;
      }
      if (!result.more) {
        this.emptyProven = true;
        if (this.active.size === 0) this.markReady();
        this.ports.progress?.();
        return;
      }
      if (!result.nextCursor || seen.has(result.nextCursor)) throw agMessageError('CONFLICT', 'empty-directory probe cursor did not advance');
      seen.add(result.nextCursor);
      cursor = result.nextCursor;
      this.probeCursor = cursor;
      await new Promise<void>(resolve => { const timer = setTimeout(resolve, 0); (timer as { unref?: () => void }).unref?.(); });
      if (!this.valid(gen)) return;
    }
    // 时间片结束保留游标，下一次reconcile续跑，不能每次从第一页重扫。
  }

  async refreshDirectory(): Promise<void> {
    if (!this.online) return;
    if (this.directoryTask) return this.directoryTask;
    const gen = this.generation;
    const task = (async () => {
      const groups = await this.ports.directory();
      if (!this.valid(gen)) return;
      const previous = this.baseline;
      const next = new Map(groups.map(g => [g.groupId, g]));
      for (const g of groups) {
        this.metadata(g);
        const old = previous?.get(g.groupId);
        const newMembership = previous !== null ? !old || g.membershipGeneration > old.membershipGeneration
          : (g.joinedAtMs ?? 0) >= this.serverStartMs;
        // 目录批量发现只用后台名额；已有手动/实时任务的优先级不降级。
        if (newMembership) { this.active.add(g.groupId); this.queued.add(g.groupId); }
      }
      // 列表翻页期间新入群可能落在已翻过的位置；缺项不能直接证明退群。
      for (const id of [...this.active]) if (!next.has(id)) {
        try {
          const current = await this.ports.group(id);
          if (!this.valid(gen)) return;
          if(current.status==='ready') { next.set(id,current); continue; }
          await this.revoke(id,gen);
        } catch(error) {
          const code=(error as {code?:string})?.code;
          if(code==='NOT_VIRTUAL_GROUP_MEMBER'||code==='VIRTUAL_GROUP_CLOSED'||code==='NOT_FOUND')await this.revoke(id,gen);
          else throw error;
        }
      }
      if (!this.valid(gen)) return;
      await this.ports.saveBaseline([...next.values()]);
      if (!this.valid(gen)) return;
      this.baseline = next;
      this.directoryComplete=true;
      this.ports.progress?.();
      if (groups.length === 0 && this.active.size === 0) this.markReady();
      this.pump();
    })();
    this.directoryTask = task;
    try { await task; } finally { if (this.directoryTask === task) this.directoryTask = null; }
  }

  /**
   * 增量变化批读确认后的合并。expected 为事件声明的成员代际：权威记录更旧时
   * 不降级元数据也不激活，交由下一轮复核；撤销只在批读明确不可见后进行。
   */
  async applyDirectory(groups: VisibleGroupRecord[], revoked: string[], expected?: Map<string, number>, activate?: Set<string>, priority:'foreground'|'background'='foreground'): Promise<void> {
    if (!this.online) return;
    const gen = this.generation;
    for (const g of groups) {
      if (!this.valid(gen)) return;
      const min = expected?.get(g.groupId);
      if (min !== undefined && g.membershipGeneration < min) continue;
      const fresh = this.shouldActivate(g);
      this.metadata(g);
      // force只恢复激活资格；跨重启恢复使用background，不继承旧进程的前台名额。
      if (fresh || activate?.has(g.groupId)) { this.active.add(g.groupId); this.queued.add(g.groupId); if(priority==='foreground')this.urgent.add(g.groupId); }
      // 增量只更新已知快照，不把局部页保存成完整基线。
      if (this.baseline) this.baseline.set(g.groupId, g);
    }
    for (const id of revoked) { if (!this.valid(gen)) return; await this.revoke(id, gen, expected?.get(id)); }
    this.pump();
  }

  /**
   * 完整权威扫描结束：只有此时替换完整基线。缺失项必须已由 batch 权威确认，
   * 否则调用方不会走到这里；部分扫描永不提交为完整目录。
   */
  async completeReconcile(groups: VisibleGroupRecord[], revoked: string[], expected?: Map<string,number>): Promise<void> {
    if (!this.online) return;
    const gen = this.generation;
    const previous = this.baseline;
    for (const g of groups) {
      if (!this.valid(gen)) return;
      const fresh = this.shouldActivate(g);
      this.metadata(g);
      // 完整后台对账不能把一批旧待办提升到前台专用名额。
      if (fresh) { this.active.add(g.groupId); this.queued.add(g.groupId); }
    }
    for (const id of revoked) { if (!this.valid(gen)) return; await this.revoke(id, gen, expected?.get(id)); }
    if (!this.valid(gen)) return;
    const next = new Map(groups.map(g => [g.groupId, g]));
    await this.ports.saveBaseline([...next.values()]);
    if (!this.valid(gen)) return;
    this.baseline = next;
    this.directoryComplete = true;
    this.ports.progress?.();
    if (groups.length === 0 && this.active.size === 0) this.markReady();
    this.pump();
  }

  /** 手动任务优先；重复调用只增加等待者，不启动重复补拉。 */
  syncGroup(id: string): Promise<void> {
    if (!this.online) return Promise.reject(new Error('message connection is not authenticated'));
    if(this.queued.size>=4096&&!this.queued.has(id)&&!this.running.has(id))return Promise.reject(agMessageError('OVERLOADED','group synchronization queue is full'));
    this.active.add(id);
    const result = new Promise<void>((resolve, reject) => {
      const list = this.waiters.get(id) ?? []; list.push({ resolve, reject }); this.waiters.set(id, list);
    });
    if (!this.running.has(id)) {
      this.urgent.add(id);
      const rest = [...this.queued]; this.queued.clear(); this.queued.add(id); rest.forEach(x => this.queued.add(x));
    }
    this.pump(); return result;
  }

  changed(event:GroupChange):Promise<void> {
    if(!this.online)return Promise.resolve();
    if(this.changes.size>=4096&&!this.changes.has(event.groupId)){this.ports.error(agMessageError('OVERLOADED','membership notification queue is full'));return Promise.resolve();}
    const old=this.changes.get(event.groupId);
    if(!old||event.membershipGeneration>old.membershipGeneration||event.membershipGeneration===old.membershipGeneration&&event.memberRevision>=old.memberRevision)this.changes.set(event.groupId,event);
    if(this.changeTask)return this.changeTask;
    const gen=this.generation;
    const task=(async()=>{while(this.valid(gen)&&this.changes.size){const [id,next]=this.changes.entries().next().value!;this.changes.delete(id);await this.applyChange(next);}})();
    this.changeTask=task;
    return task.finally(()=>{if(this.changeTask===task)this.changeTask=null;});
  }

  private async applyChange(event: GroupChange): Promise<void> {
    if (!this.online) return;
    const gen = this.generation;
    try {
      const g = await this.ports.group(event.groupId);
      if (!this.valid(gen)) return;
      if (g.status !== 'ready') { await this.revoke(event.groupId, gen); return; }
      // 先校验权威状态，旧remove通知不能清掉已经重新加入的新代际。
      if (g.membershipGeneration < event.membershipGeneration) return;
      const fresh = this.shouldActivate({...g,joinedAtMs:g.joinedAtMs??event.joinedAtMs});
      const previous=this.states.get(g.groupId);
      const queued=this.queued.has(g.groupId)&&!this.running.has(g.groupId)&&previous?.state!=='ready'&&previous?.membershipGeneration===g.membershipGeneration;
      this.metadata(g);
      if (fresh) { this.active.add(g.groupId); this.queued.add(g.groupId); }
      // 扫描先发现的新群仍可被实时joined提升；旧恢复同代际和陈旧提示不能借路提升。
      if((fresh||queued)&&event.event==='joined'&&event.membershipGeneration===g.membershipGeneration&&g.membershipGeneration>(this.recoveryMemberships.get(g.groupId)??0))this.urgent.add(g.groupId);
      if(fresh||queued)this.pump();
      // 去重依据随后持久化目录；本地先记录，重复通知不反复激活或下载。
      if (this.baseline) this.baseline.set(g.groupId, g);
    } catch (error) {
      if (!this.valid(gen)) return;
      const code = (error as { code?: string })?.code;
      if (code === 'NOT_VIRTUAL_GROUP_MEMBER' || code === 'VIRTUAL_GROUP_CLOSED' || code === 'NOT_FOUND') await this.revoke(event.groupId, gen);
      else this.ports.error(error);
    }
  }

  async reconcile(): Promise<void> {
    if(!this.online)return;
    if (!this.selected) {
      const gen=this.generation;
      if(this.starting===gen)return;
      this.starting=gen;
      try { await this.selectPriority(gen); } catch(error) {
        this.ports.error(error);
        // 重试选群不重置连接或手动任务；已有激活群仍可继续补拉。
        if(this.active.size===0)return;
      } finally { if(this.starting===gen)this.starting=null; }
    }
    // 空热点探测失败后继续重试；selected=true不能把账号永久卡在syncing。
    if (this.online && this.priority.size === 0 && !this.emptyProven && this.active.size === 0
      && this.starting !== this.generation && !this.probeTask) {
      const gen = this.generation;
      let task: Promise<void>;
      task = this.proveNonEmpty(gen)
        .catch(error => { if (this.valid(gen)) this.ports.error(error); })
        .finally(() => { if (this.probeTask === task) this.probeTask = null; });
      this.probeTask = task;
    }
    // 30秒 tick 只补拉已激活群；目录增量/低频对账由 Client 独立任务调度。
    if (!this.online) return;
    for (const id of this.active) if (!this.running.has(id)) this.queued.add(id);
    this.pump();
  }
  private async revoke(id: string, gen: number, expected?: number): Promise<void> {
    if (!this.valid(gen)) return;
    if(expected!==undefined){
      if((this.states.get(id)?.membershipGeneration??0)>expected)return;
      if(await this.ports.revoke(id,expected)===false || !this.valid(gen) || (this.states.get(id)?.membershipGeneration??0)>expected)return;
    }
    this.active.delete(id); this.queued.delete(id);
    this.priority.delete(id);
    this.catchupTargets.delete(id);
    this.frozenTargets.delete(id);
    this.urgent.delete(id);
    if(expected===undefined)await this.ports.revoke(id);
    if (!this.valid(gen)) return;
    this.emit(id, { state: 'revoked', errorCode: 'NOT_VIRTUAL_GROUP_MEMBER' });
    this.finishWaiters(id, new Error('group membership revoked'));
  }
  private markReady(): void {
    if (!this.online || this.readySent) return;
    this.readySent = true; this.ports.ready();
  }
  private finishWaiters(id: string, error?: unknown): void {
    const list = this.waiters.get(id) ?? []; this.waiters.delete(id);
    for (const w of list) { if (error) w.reject(error); else w.resolve(); }
  }
  private pump(): void {
    if (!this.online) return;
    for (const id of this.queued) {
      // 两个预加载槽位之外保留一个前台槽位，大历史不能饿死新入群/手动任务。
      if (this.running.size >= this.concurrency+1) break;
      if(!this.urgent.has(id)&&this.running.size-this.urgentRunning.size>=this.concurrency)continue;
      if (this.running.has(id)) continue;
      this.queued.delete(id);
      if(this.urgent.delete(id))this.urgentRunning.add(id);
      const gen = this.generation; this.running.set(id, gen);
      const previousReceived=BigInt(this.states.get(id)?.receivedSeq??'0');
      // 已可用群的周期追平不反复闪回初始化；断线时会统一标记syncing。
      if(this.states.get(id)?.state!=='ready')this.emit(id, { state: 'syncing', errorCode: undefined });
      void (async () => {
        let memberGeneration: number | undefined;
        let succeeded=false;
        try {
          const g = await this.ports.group(id);
          if (!this.valid(gen) || !this.active.has(id)) return;
          this.metadata(g);
          memberGeneration=g.membershipGeneration;
          const result = await this.ports.sync(id);
          if (!this.valid(gen) || !this.active.has(id) || this.states.get(id)?.membershipGeneration!==memberGeneration) return;
          if (BigInt(result.receivedSeq) < BigInt(result.targetSeq) || BigInt(result.appliedSeq) < BigInt(result.targetSeq)) throw new Error('group snapshot is not fully applied');
          this.frozenTargets.delete(id);
          this.emit(id, { ...result, state: 'ready', hasUpdates: (this.catchupTargets.get(id)??0n)>BigInt(result.receivedSeq) },()=>this.markReady());
          succeeded=true;
          this.finishWaiters(id);
        } catch (error) {
          if (this.valid(gen) && this.active.has(id) && (memberGeneration===undefined||this.states.get(id)?.membershipGeneration===memberGeneration)) {
            const code = (error as { code?: string })?.code ?? 'INTERNAL';
            if (code === 'NOT_VIRTUAL_GROUP_MEMBER' || code === 'VIRTUAL_GROUP_CLOSED' || code === 'NOT_FOUND') await this.revoke(id, gen);
            else { this.emit(id, { state: 'failed', errorCode: code }); this.finishWaiters(id, error); this.ports.error(error); }
          }
        } finally {
          if (this.running.get(id) === gen) {this.running.delete(id);this.urgentRunning.delete(id);}
          if(this.valid(gen)&&this.active.has(id)){
            const goal=this.catchupTargets.get(id);
            if(goal!==undefined){const received=BigInt(this.states.get(id)?.receivedSeq??'0');if(received>=goal)this.catchupTargets.delete(id);else if(succeeded&&received>previousReceived)this.queued.add(id);}
          }
          this.ports.progress?.();
          this.pump();
        }
      })();
    }
  }
}

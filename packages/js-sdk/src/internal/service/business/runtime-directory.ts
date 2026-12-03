import type { Runtime, Snapshot } from '../../../model/business';
import { Bus, BusinessError, clone, int64, uuid } from './common';
export interface RuntimeRoute { runtimeId: string; target?: string; name: string }
export interface DirectoryIdentity { principal: { tenantId: string; userId: string }; machines: RuntimeRoute[] }
/** Login-scoped normalized presence; production uses owner-authorized IM relay metadata. */
export interface PresenceFact { runtimeId: string; state: 'online' | 'offline' | 'unknown'; revision: string; expiresAt: number }
export interface RuntimePresencePort {
  // Adapter must reconcile snapshot + events into comparable per-device revisions, scoped to this login.
  start(signal: AbortSignal, receive: (facts: PresenceFact[]) => void): Promise<() => void>;
}
/** Login-scoped discovery cache; independent from AG installation-scoped business replicas. */
export class RuntimeDirectory {
  readonly bus = new Bus();
  private identity?: DirectoryIdentity;
  private facts = new Map<string, PresenceFact & {expiresMonotonicAt:number}>();
  private generation = uuid();
  private version = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private presenceStop?: () => void;
  private presenceLife = new AbortController();
  private presenceStarted = false;
  initialize(identity: DirectoryIdentity) {
    this.check(); clearTimeout(this.timer);this.timer=undefined;this.generation=uuid();this.identity = clone(identity); this.facts.clear(); this.version++; this.bus.emit();
  }
  private check() { if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Directory closed'); }
  /** 本地已授权路由的唯一反查，不访问AG、不把第一个匹配当作唯一结果。 */
  runtimeForController(controller: string): string | undefined {
    this.check();
    if(!controller)return undefined;
    const routes=this.identity?.machines.filter(route=>route.target===controller)??[];
    return routes.length===1?routes[0].runtimeId:undefined;
  }
  resolve(runtimeId: string) {
    this.check(); const route = this.identity?.machines.find(m => m.runtimeId === runtimeId);
    if (!route) throw new BusinessError('FORBIDDEN', 'Runtime is not in the authorized directory');
    return { ...clone(route), principal: clone(this.identity!.principal) };
  }
  snapshot(): Snapshot<Runtime[]> {
    this.check(); if (!this.identity) throw new BusinessError('SYNC_NOT_READY', 'Directory not loaded');
    const unknown = { supported: false, reasonCode: 'AG_CAPABILITIES_UNKNOWN' };
    return { data: this.identity.machines.map(m => {
      const fact = this.facts.get(m.runtimeId);
      return { runtimeId: m.runtimeId, name: m.name, state: fact && fact.expiresMonotonicAt > globalThis.performance.now() ? fact.state : 'unknown', capabilities: { agentQuery: unknown, conversationCreate: unknown } };
    }), projection: { phase: 'ready', coverage: 'complete', generation: this.generation, viewVersion: String(this.version), statusVersion: String(this.version) } };
  }
  async connectPresence(port: RuntimePresencePort) {
    this.check(); if (this.presenceStarted) throw new BusinessError('CONFLICT', 'Presence adapter already started');
    this.presenceStarted = true;
    try { const stop = await port.start(this.presenceLife.signal, facts => this.applyPresence(facts)); if (this.closed) stop(); else this.presenceStop = stop; }
    catch (error) { this.presenceStarted = false; throw error; }
  }
  private applyPresence(facts: PresenceFact[]) {
    if (this.closed) return;
    for (const f of facts) {
      this.resolve(f.runtimeId); int64(f.revision);
      if (!['online','offline','unknown'].includes(f.state) || !Number.isSafeInteger(f.expiresAt)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid presence fact');
    }
    let changed = false;
    for (const f of facts) {
      const old = this.facts.get(f.runtimeId);
      if (old && BigInt(old.revision) >= BigInt(f.revision)) continue;
      this.facts.set(f.runtimeId, {...clone(f),expiresMonotonicAt:globalThis.performance.now()+Math.max(0,f.expiresAt-Date.now())}); changed = true;
    }
    if (changed) { this.version++; this.bus.emit(); this.expiry(); }
  }
  private expiry() {
    clearTimeout(this.timer);
    const now=globalThis.performance.now();
    const future = [...this.facts.values()].map(f=>f.expiresMonotonicAt).filter(t=>t>now);
    if (!future.length || this.closed) return;
    this.timer = setTimeout(() => { if (this.closed) return; this.version++; this.bus.emit(); this.expiry(); }, Math.min(2_147_483_647, Math.max(1,Math.min(...future)-now)));
  }
  close() { if (this.closed) return; this.closed = true; clearTimeout(this.timer); this.presenceLife.abort(); this.presenceStop?.(); this.identity = undefined; this.facts.clear(); this.bus.clear(); }
}

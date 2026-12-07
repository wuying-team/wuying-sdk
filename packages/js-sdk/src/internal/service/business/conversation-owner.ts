import { BusinessError } from './common';

export interface OwnerGroup {
  groupId: string;
  conversationId: string;
  controllerUserId?: string;
  membershipGeneration: number;
  status?: string;
}
export interface OwnerPorts {
  known(): OwnerGroup[];
  page(query: { cursor?: string; limit: number }): Promise<{ groups: OwnerGroup[]; nextCursor: string | null; hasMore: boolean }>;
  batch(ids: string[]): Promise<{ groups: OwnerGroup[]; unavailable: { groupId: string; code: string }[] }>;
  valid(): boolean;
}
const PAGE_LIMIT = 200, PAGE_BUDGET = 64, SCAN_MS = 8000;
const GROUP_LIMIT = 10000, BYTE_LIMIT = 8 * 1024 * 1024, WAIT_LIMIT = 128;
const CACHE_MS = 30000, NEGATIVE_MS = 1000;
const retry = (message: string) => new BusinessError('SYNC_NOT_READY', message, 'not_started', true);

/** Web 按需查找 IM 群的真实控制者；只读目录元数据，不激活群、不拉历史。 */
export class ConversationOwnerResolver {
  private groups = new Map<string, OwnerGroup>();
  private bytes = 0;
  private cursor?: string;
  private completedAt?: number;
  private revision = 0;
  private stopped = false;
  private pending = new Map<string, Promise<OwnerGroup>>();
  private scanTask?: { revision: number; task: Promise<void> };
  // 即使本地等待超时，原 I/O 未结束前也不再叠加相同目录扫描。
  private pageBusy = false;
  private ioCount = 0;
  private life = new AbortController();

  constructor(private readonly ports: OwnerPorts) {}

  resolve(conversationId: string, preferredController?: string): Promise<OwnerGroup> {
    try {
      this.check();
      if (!this.validText(conversationId) || preferredController !== undefined && !this.validText(preferredController))
        throw new BusinessError('INVALID_ARGUMENT', 'Invalid conversation owner lookup');
      const revision = this.revision, key = JSON.stringify([revision, conversationId, preferredController]);
      const existing = this.pending.get(key);
      if (existing) return existing;
      if (this.pending.size >= WAIT_LIMIT) throw retry('Too many conversation owner lookups');
      const task = this.lookup(conversationId, preferredController, revision).finally(() => {
        if (this.pending.get(key) === task) this.pending.delete(key);
      });
      this.pending.set(key, task);
      return task;
    } catch (error) { return Promise.reject(error); }
  }

  /** 群增删或归属变化让整份唯一性证明失效；不把旧页拼进新一轮索引。 */
  invalidate(): void {
    if (this.stopped) return;
    this.revision++;
    this.life.abort();
    this.life = new AbortController();
    this.reset();
  }
  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.revision++;
    this.life.abort();
    this.reset();
  }
  private reset(): void { this.groups.clear(); this.bytes = 0; this.cursor = undefined; this.completedAt = undefined; }
  private validText(value: string): boolean { return typeof value === 'string' && !!value.trim() && new TextEncoder().encode(value).length <= 512; }
  private check(revision?: number): void {
    if (this.stopped) throw new BusinessError('CLIENT_CLOSED', 'Conversation owner lookup closed');
    if (!this.ports.valid() || revision !== undefined && revision !== this.revision)
      throw new BusinessError('FORBIDDEN', 'Conversation owner authorization changed');
  }
  private normalize(group: OwnerGroup): OwnerGroup {
    if (!group || !this.validText(group.groupId) || !this.validText(group.conversationId)
      || group.controllerUserId !== undefined && !this.validText(group.controllerUserId)
      || !Number.isSafeInteger(group.membershipGeneration) || group.membershipGeneration < 1
      || group.status !== undefined && !['ready', 'creating', 'closing', 'closed'].includes(group.status))
      throw new BusinessError('PROTOCOL_ERROR', 'Invalid conversation owner metadata');
    // 只复制白名单字段，避免把正文或任意扩展字段带进内存索引。
    return { groupId: group.groupId, conversationId: group.conversationId, controllerUserId: group.controllerUserId,
      membershipGeneration: group.membershipGeneration, status: group.status };
  }
  private active(group: OwnerGroup): boolean { return group.status === undefined || group.status === 'ready'; }
  private async lookup(cid: string, preferred: string | undefined, revision: number): Promise<OwnerGroup> {
    const age = this.completedAt === undefined ? undefined : Date.now() - this.completedAt;
    if (age !== undefined && (age >= CACHE_MS || age >= NEGATIVE_MS && ![...this.groups.values()].some(g => g.conversationId === cid))) this.reset();
    // known() 仅含局部群，不能证明“同 controller 没有另一个未缓存群”，不得直接快返。
    // 同轮另一 CID 可能因负缓存到期重建索引；不能把正在重建的局部目录当作完整。
    do { await this.complete(revision); this.check(revision); } while (this.completedAt === undefined);
    const matches = [...this.groups.values()].filter(group => group.conversationId === cid && this.active(group));
    if (!matches.length) throw new BusinessError('NOT_FOUND', 'Conversation group was not found');
    let candidates = matches;
    // CID 唯一时忽略展示层 hint；只有真实歧义才用已授权 controller 消歧。
    if (matches.length > 1 && preferred !== undefined) candidates = matches.filter(group => group.controllerUserId === preferred);
    if (candidates.length !== 1) throw new BusinessError('CONFLICT', 'Conversation has ambiguous group ownership');
    const expected = candidates[0];
    const result = await this.io(() => this.ports.batch([expected.groupId]), revision, SCAN_MS);
    this.check(revision);
    if (!Array.isArray(result.groups) || !Array.isArray(result.unavailable) || result.groups.length + result.unavailable.length !== 1)
      throw new BusinessError('PROTOCOL_ERROR', 'Invalid conversation owner batch');
    if (result.unavailable.length) {
      if (result.unavailable[0].groupId !== expected.groupId) throw new BusinessError('PROTOCOL_ERROR', 'Owner batch scope mismatch');
      this.invalidate();
      throw new BusinessError('FORBIDDEN', 'Conversation group access is unavailable');
    }
    const actual = this.normalize(result.groups[0]);
    if (actual.groupId !== expected.groupId || actual.conversationId !== cid || actual.controllerUserId !== expected.controllerUserId
      || actual.membershipGeneration !== expected.membershipGeneration || !this.active(actual)) {
      this.invalidate();
      throw new BusinessError('FORBIDDEN', 'Conversation ownership changed');
    }
    if (!actual.controllerUserId) throw new BusinessError('SYNC_NOT_READY', 'Conversation controller is unavailable');
    return { ...actual };
  }
  private async complete(revision: number): Promise<void> {
    this.check(revision);
    if (this.completedAt !== undefined) return;
    if (this.scanTask) {
      const running = this.scanTask;
      try { await running.task; } catch (error) { if (running.revision === revision) throw error; }
      this.check(revision);
      if (this.completedAt !== undefined) return;
    }
    this.check(revision);
    if (this.pageBusy) throw retry('Previous directory request is still running');
    const task = this.scan(revision);
    const entry = { revision, task }; this.scanTask = entry;
    try { await task; } finally { if (this.scanTask === entry) this.scanTask = undefined; }
  }
  private async scan(revision: number): Promise<void> {
    const deadline = Date.now() + SCAN_MS;
    for (let page = 0; page < PAGE_BUDGET; page++) {
      this.check(revision);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw retry('Conversation owner scan time budget exhausted');
      if (this.pageBusy) throw retry('Previous directory request is still running');
      if (this.groups.size >= GROUP_LIMIT) throw retry('Conversation owner metadata capacity exhausted');
      const reply = await this.io(() => {
        this.pageBusy = true;
        try { return this.ports.page({ cursor: this.cursor, limit: PAGE_LIMIT }).finally(() => { this.pageBusy = false; }); }
        catch (error) { this.pageBusy = false; throw error; }
      }, revision, remaining);
      this.check(revision);
      if (!Array.isArray(reply.groups) || reply.groups.length > PAGE_LIMIT || typeof reply.hasMore !== 'boolean'
        || reply.hasMore && (typeof reply.nextCursor !== 'string' || !reply.nextCursor || reply.nextCursor === this.cursor || reply.nextCursor.length > 32768))
        throw new BusinessError('PROTOCOL_ERROR', 'Conversation owner directory did not advance');
      const incoming = new Map<string, OwnerGroup>();
      for (const raw of reply.groups) {
        const group = this.normalize(raw), old = incoming.get(group.groupId) ?? this.groups.get(group.groupId);
        if (old && JSON.stringify(old) !== JSON.stringify(group)) throw new BusinessError('CONFLICT', 'Conversation owner metadata changed during scan');
        incoming.set(group.groupId, group);
      }
      let extraBytes = 0, extraCount = 0;
      for (const [id, group] of incoming) if (!this.groups.has(id)) { extraCount++; extraBytes += new TextEncoder().encode(JSON.stringify(group)).length * 4 + 256; }
      // UTF-8 正文按四倍加对象开销预留内存；先验预算再整页提交，超限不丢游标。
      if (this.groups.size + extraCount > GROUP_LIMIT || this.bytes + extraBytes > BYTE_LIMIT) throw retry('Conversation owner metadata capacity exhausted');
      for (const [id, group] of incoming) this.groups.set(id, group);
      this.bytes += extraBytes;
      if (!reply.hasMore) { this.completedAt = Date.now(); return; }
      this.cursor = reply.nextCursor!;
    }
    throw retry('Conversation owner scan page budget exhausted');
  }
  private async io<T>(run: () => Promise<T>, revision: number, timeout: number): Promise<T> {
    this.check(revision);
    if (this.ioCount >= WAIT_LIMIT) throw retry('Conversation owner I/O capacity exhausted');
    this.ioCount++;
    let task: Promise<T>;
    try { task = Promise.resolve(run()).finally(() => { this.ioCount--; }); }
    catch (error) { this.ioCount--; throw error; }
    const signal = this.life.signal;
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = (ok: boolean, value: unknown) => { if (done) return; done = true; clearTimeout(timer); signal.removeEventListener('abort', abort); ok ? resolve(value as T) : reject(value); };
      const abort = () => finish(false, this.stopped ? new BusinessError('CLIENT_CLOSED', 'Conversation owner lookup closed') : new BusinessError('FORBIDDEN', 'Conversation owner authorization changed'));
      const timer = setTimeout(() => finish(false, retry('Conversation owner I/O timed out')), Math.max(1, timeout));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      task.then(value => finish(true, value), error => finish(false, error));
    });
  }
}

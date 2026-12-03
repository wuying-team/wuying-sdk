import type * as M from '../../../model/business';
import { BusinessError, canonical, clone, Lifetime, uuid, wait } from './common';
import { Database, type OperationRecord } from '../../storage/business-database';
import { sha256Hex } from '../../integrate/agentim/message/canonical';
import { scopeKey, type CommandKind, type CommandPort, type CommandResult, type Scope } from './ports';
export interface LateError { runtimeId: string; conversationId?: string; error: BusinessError }
export class Operations {
  private notices = new Map<string, OperationRecord>();
  private listeners = new Set<(notice: LateError) => boolean>();
  private running = new Set<string>();
  private scans = new Set<string>();
  private grants = new Map<string, Lifetime>();
  constructor(private db: Database, private port: CommandPort, private life: Lifetime, private authorize: (scope: Scope) => void = () => {}) {
    life.controller.signal.addEventListener('abort', () => { for (const grant of this.grants.values()) grant.close(); }, { once: true });
  }
  private grant(scope: Scope): Lifetime {
    this.authorize(scope); this.life.check();
    const key = canonical(scope);
    let grant = this.grants.get(key);
    if (!grant) { grant = new Lifetime(); this.grants.set(key, grant); }
    if (grant.closed) throw new BusinessError('FORBIDDEN', 'Runtime authorization was revoked');
    return grant;
  }
  revoke(scope: Scope) { this.grants.get(canonical(scope))?.close(); for (const [key, rec] of this.notices) if (scopeKey(rec.scope) === scopeKey(scope)) this.notices.delete(key); }
  private check(scope: Scope, grant: Lifetime) {
    this.life.check(); this.authorize(scope);
    if (grant.closed) throw new BusinessError('FORBIDDEN', 'Runtime authorization was revoked');
  }
  subscribe(fn: (notice: LateError) => boolean) {
    this.listeners.add(fn);
    for (const rec of [...this.notices.values()]) this.notify(rec);
    return () => { this.listeners.delete(fn); };
  }
  private notify(rec: OperationRecord) {
    if (Date.now() - rec.createdAt >= 86_400_000 || rec.notified || this.life.closed) return;
    try { this.authorize(rec.scope); } catch { return; }
    const notice: LateError = { runtimeId: rec.scope.runtimeId, conversationId: rec.target, error: new BusinessError(rec.errorCode as M.ErrorCode, 'The requested business operation failed', rec.failureEffect === 'none' ? 'not_started' : 'confirmed', rec.retryable ?? false, rec.traceId) };
    for (const listener of this.listeners) {
      try {
        if (listener(notice)) {
          rec.notified = true; this.notices.delete(rec.id);
          // An interrupted acknowledgement may yield another notification after reopening, never silent loss.
          void this.db.saveOperation(rec).catch(() => {}); return;
        }
      } catch { /* SubscriptionListener isolation; unconsumed failure remains durable. */ }
    }
    this.notices.set(rec.id, rec); if (this.notices.size > 100) this.notices.delete(this.notices.keys().next().value!);
  }
  private async poll(scope: Scope, key: string, first: CommandResult, grant: Lifetime, until = Date.now() + 300_000, recovery?: { kind: string; params: Record<string, unknown> }): Promise<CommandResult> {
    let response = first, delay = 1000;
    while (response.state === 'accepted' || response.state === 'unknown') {
      this.check(scope, grant);
      if (Date.now() >= until) return { state: 'unknown' };
      await this.pause(Math.min(delay, until - Date.now()), grant); this.check(scope, grant);
      delay = Math.min(30_000, delay * 2);
      try { response = await wait(this.port.query(scope, key, this.life.controller.signal, recovery), { timeout: Math.min(30_000, Math.max(1, until - Date.now())) }, grant, true); }
      catch { this.check(scope, grant); response = { state: 'unknown' }; }
      this.check(scope, grant);
    }
    return response;
  }
  async run<T>(ctx: M.Context, scope: Scope, kind: CommandKind, params: Record<string, unknown>, decode: (r: unknown) => T, options?: M.MutationOptions, correlation?: Record<string, unknown> | (()=>Promise<Record<string,unknown>>)): Promise<T> {
    const deadline = Date.now() + (ctx.timeout ?? 30_000), grant = this.grant(scope);
    if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Call aborted before dispatch');
    const key = options ? this.mutationKey(scope, options.mutationId) : uuid(), traceId = ctx.traceId ?? uuid(), requestParams = clone(params);
    if (kind === 'conversation.create') { const h=sha256Hex(new TextEncoder().encode(key));requestParams.conversationId=options?`${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`:uuid(); }
    if (kind === 'member.add') { const h = sha256Hex(new TextEncoder().encode(key)); requestParams.memberId = options ? `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20,32)}` : uuid(); }
    if (kind === 'message.send') requestParams.clientMessageId = key;
    const hashInput: Record<string, unknown> = options ? { kind, ...params } : { ...requestParams };
    if (hashInput.file instanceof Blob) hashInput.file = { size: hashInput.file.size, type: hashInput.file.type };
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(hashInput)));
    this.check(scope, grant);
    const rec: OperationRecord = { id: key, scope, kind, traceId, paramsHash: Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join(''), state: 'pending', createdAt: Date.now(), target: typeof requestParams.conversationId === 'string' ? requestParams.conversationId : undefined };
    if (options) rec.correlation = { conversationId: rec.target, ...(kind==='conversation.create'?{mode:params.mode,members:Array.isArray(params.members)?params.members.map((m:any)=>({clientMemberKey:m.clientMemberKey})):undefined}:{}),...(kind==='message.send'?{clientMessageId:key,hasAttachments:Array.isArray(params.attachmentIds)&&params.attachmentIds.length>0||Array.isArray(params.inputParts)&&params.inputParts.some((part:any)=>part.kind==='attachment')}:{}),...(kind==='turn.steer'?{turnId:String(params.turnId)}:{}), ...(typeof requestParams.memberId === 'string' ? { memberId: requestParams.memberId } : {}) };
    if (kind === 'interaction.question' && options) {
      if (!correlation) throw new BusinessError('UNSUPPORTED', 'Question receipt identity unavailable');
      const prior=await this.db.operation(key);this.check(scope,grant);
      const original=(record:OperationRecord)=>{if(scopeKey(record.scope)!==scopeKey(scope)||record.paramsHash!==rec.paramsHash||record.kind!==kind)throw new BusinessError('CONFLICT','Original question identity differs');if(!record.correlation)throw new BusinessError('OUTCOME_UNKNOWN','Original question identity remains unknown','unknown');return clone(record.correlation);};
      if(prior)rec.correlation=original(prior);
      else if(typeof correlation==='function'){
        try{rec.correlation=clone(await correlation());this.check(scope,grant);}catch(error){const raced=await this.db.operation(key);this.check(scope,grant);if(raced)rec.correlation=original(raced);else throw error;}
      }else rec.correlation=clone(correlation);
    }
    if (options) {
      if (!rec.target || rec.target.length > 512 || traceId.length > 128) throw new BusinessError('INVALID_ARGUMENT', 'Mutation metadata exceeds limits');
      rec.mutationId = options.mutationId;
      const claim = await this.db.claimOperation(rec); this.check(scope, grant);
      if (!claim.created) {
        if (claim.record.state === 'succeeded' && claim.record.result !== undefined) return decode(claim.record.result);
        if (claim.record.state === 'failed') throw new BusinessError(claim.record.errorCode as M.ErrorCode, 'Original mutation failed', claim.record.failureEffect === 'none' ? 'not_started' : 'confirmed', claim.record.retryable ?? false, claim.record.traceId);
        const recovered = await this.lookup(scope, { runtimeId: scope.runtimeId, conversationId: String(rec.target), mutationId: options.mutationId });
        if (recovered.state === 'succeeded' && recovered.result !== undefined) return decode(recovered.result);
        if (recovered.state === 'failed') throw new BusinessError(recovered.errorCode ?? 'BUSINESS_REJECTED', 'Original mutation failed', recovered.failureEffect === 'none' ? 'not_started' : 'confirmed', recovered.retryable ?? false, recovered.traceId);
        throw new BusinessError('OUTCOME_UNKNOWN', 'Original mutation remains unresolved; query its receipt', 'unknown', false, claim.record.traceId);
      }
    } else { await this.db.saveOperation(rec); this.check(scope, grant); }
    if (ctx.signal?.aborted || Date.now() >= deadline) {
      rec.state = 'failed'; rec.errorCode = ctx.signal?.aborted ? 'CANCELLED' : 'TIMEOUT'; rec.notified = true; rec.failureEffect = 'none';
      await this.db.saveOperation(rec);
      throw new BusinessError(rec.errorCode as M.ErrorCode, 'Call ended before dispatch', 'not_started', false, traceId);
    }
    let waiterFinished = false;
    const work = (async () => {
      this.running.add(key);
      try {
        let first: CommandResult;
        try { first = await wait(this.port.execute({ key, traceId, scope, kind, params: requestParams, deadlineAt: deadline }, this.life.controller.signal), { timeout: Math.max(1, deadline - Date.now()), traceId }, grant, true); }
        catch { this.check(scope, grant); first = { state: 'unknown' }; }
        this.check(scope, grant);
        const response = await this.poll(scope, key, first, grant); this.check(scope, grant);
        if (response.state === 'failed') {
          rec.state = 'failed'; rec.errorCode = response.code; rec.failureEffect = response.failureEffect ?? 'unknown'; rec.retryable = response.retryable; rec.notified = false;
          await this.db.saveOperation(rec); this.check(scope, grant);
          if (waiterFinished) this.notify(rec);
          else { rec.notified = true; void this.db.saveOperation(rec).catch(() => {}); }
          throw new BusinessError(response.code, 'Business operation failed', rec.failureEffect === 'none' ? 'not_started' : 'confirmed', response.retryable ?? false, traceId);
        }
        if (response.state !== 'succeeded') throw new BusinessError('OUTCOME_UNKNOWN', 'Operation result is unresolved', 'unknown', false, traceId);
        const value = decode(response.result);
        if (value && typeof value === 'object') {
          const v = value as Record<string, unknown>;
          if ((v.runtimeId !== undefined && v.runtimeId !== scope.runtimeId) || (v.conversationId !== undefined && v.conversationId !== requestParams.conversationId)) throw new BusinessError('PROTOCOL_ERROR', 'Business result scope mismatch', 'unknown', false, traceId);
        }
        rec.state = 'succeeded'; if (options) rec.result = kind === 'interaction.question' ? this.mutationResult(rec, value) : value; await this.db.saveOperation(rec); this.check(scope, grant);
        return value;
      } finally { this.running.delete(key); }
    })();
    void work.catch(() => {});
    try { return await wait(work, { ...ctx, timeout: Math.max(1, deadline - Date.now()) }, grant, true); }
    catch (e) {
      try { this.check(scope, grant); }
      catch (ended) {
        // The command port has already been entered. Losing authorization or
        // the local lifetime cannot prove that its remote write never started.
        // Keep the durable record and let a later authorized owner query it.
        if (ended instanceof BusinessError) throw new BusinessError(ended.code, ended.message, 'unknown', false, traceId);
        throw new BusinessError('OUTCOME_UNKNOWN', 'Authorization could not be revalidated after dispatch', 'unknown', false, traceId);
      }
      throw e;
    }
    finally { waiterFinished = true; }
  }
  /** Reopening only queries recorded keys. Unknown results continue bounded backoff; bodies are never replayed. */
  async recover(scope: Scope) {
    const scan = scopeKey(scope); if (this.scans.has(scan)) return;
    this.scans.add(scan);
    try {
    const grant = this.grant(scope), records = await this.db.operations(scope); this.check(scope, grant);
    const until = Date.now() + 300_000;
    for (const rec of records) {
      if (Date.now() >= until) break;
      if (rec.state === 'failed' && !rec.notified) this.notify({ ...rec, scope });
      if (rec.state !== 'pending' || this.running.has(rec.id)) continue;
      this.running.add(rec.id);
      // Serial reconciliation bounds network concurrency. New calls are independent of this worker.
      try {
        let first: CommandResult;
        try { first = await wait(this.port.query(scope, rec.id, this.life.controller.signal, rec.correlation ? { kind: rec.kind, params: rec.correlation } : undefined), { timeout: 30_000 }, grant, true); }
        catch { this.check(scope, grant); first = { state: 'unknown' }; }
        this.check(scope, grant);
        const response = await this.poll(scope, rec.id, first, grant, until, rec.correlation ? { kind: rec.kind, params: rec.correlation } : undefined); this.check(scope, grant);
        if (response.state === 'succeeded' || response.state === 'failed') {
          rec.state = response.state; rec.scope = scope;
          if (rec.mutationId && response.state === 'succeeded') rec.result = this.mutationResult(rec, response.result);
          if (response.state === 'failed') { rec.errorCode = response.code; rec.failureEffect = response.failureEffect ?? 'unknown'; rec.retryable = response.retryable; }
          await this.db.saveOperation(rec); this.check(scope, grant);
          if (response.state === 'failed') this.notify(rec);
        }
      } finally { this.running.delete(rec.id); }
    }
    } finally { this.scans.delete(scan); }
  }
  private mutationKey(scope: Scope, mutationId: string): string {
    if (typeof mutationId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(mutationId)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid mutationId');
    return 'mutation:' + sha256Hex(new TextEncoder().encode(canonical([scope.tenantId, scope.userId, scope.runtimeId, mutationId])));
  }
  private mutationResult(rec: OperationRecord, value: unknown): unknown {
    if (!value || typeof value !== 'object') throw new BusinessError('PROTOCOL_ERROR', 'Invalid mutation receipt', 'unknown');
    const r = value as Record<string, unknown>;
    if (rec.kind === 'interaction.question') {
      if (r.interactionId !== rec.correlation?.interactionId || !['applied','pending'].includes(String(r.state))) throw new BusinessError('PROTOCOL_ERROR','Question receipt mismatch','unknown');
      return {interactionId:r.interactionId,state:r.state,...(typeof r.status==='string'?{status:r.status}:{}),...(typeof r.outcome==='string'?{outcome:r.outcome}:{})};
    }
    if (r.runtimeId !== rec.scope.runtimeId || r.conversationId !== rec.target || (rec.kind.startsWith('member.') && (typeof r.memberId !== 'string'||r.memberId!==rec.correlation?.memberId))) throw new BusinessError('PROTOCOL_ERROR', 'Mutation receipt scope mismatch', 'unknown');
    if(rec.kind==='message.send'){if(typeof r.messageId!=='string'||typeof r.turnId!=='string'||typeof r.clientMessageId!=='string')throw new BusinessError('PROTOCOL_ERROR','Missing message receipt','unknown');return {runtimeId:r.runtimeId,conversationId:r.conversationId,messageId:r.messageId,turnId:r.turnId,clientMessageId:r.clientMessageId};}
    if(rec.kind==='conversation.create')return {...r};
    if(rec.kind==='turn.steer'){if(r.turnId!==rec.correlation?.turnId||typeof r.messageId!=='string')throw new BusinessError('PROTOCOL_ERROR','Steer receipt mismatch');return {...r};}
    return { runtimeId: r.runtimeId, conversationId: r.conversationId, ...(rec.kind.startsWith('member.') ? { memberId: r.memberId } : {}) };
  }
  async lookup(scope: Scope, req: {runtimeId:string;conversationId?:string;mutationId:string}, question?: M.QuestionResponseRef): Promise<M.CommandReceipt> {
    const grant = this.grant(scope), key = this.mutationKey(scope, req.mutationId);
    let rec = await this.db.operation(key); this.check(scope, grant);
    if (!rec) return { runtimeId:req.runtimeId,clientCommandId:req.mutationId,...(req.conversationId?{conversationId:req.conversationId}:{}), state: 'unknown', failureEffect: 'unknown' };
    if (scopeKey(rec.scope) !== scopeKey(scope) || req.conversationId !== undefined && rec.target !== req.conversationId) throw new BusinessError('FORBIDDEN', 'Mutation scope mismatch');
    if (question && (rec.kind !== 'interaction.question' || ['interactionId','ownerConversationId','turnId','expectedVersion'].some(k => rec!.correlation?.[k as keyof NonNullable<OperationRecord['correlation']>] !== question[k as keyof M.QuestionResponseRef]))) throw new BusinessError('FORBIDDEN', 'Question receipt identity mismatch');
    if (rec.state === 'pending' && !this.running.has(key)) {
      try {
        const response = await wait(this.port.query(scope, key, this.life.controller.signal, { kind: rec.kind, params: rec.correlation ?? {} }), { timeout: 5000 }, grant, true);
        this.check(scope, grant);
        if (response.state === 'succeeded') { rec.result = this.mutationResult(rec, response.result); rec.state = 'succeeded'; }
        if (response.state === 'failed') { rec.state = 'failed'; rec.errorCode = response.code; rec.failureEffect = response.failureEffect ?? 'unknown'; rec.retryable = response.retryable; }
        if (rec.state !== 'pending') { rec.scope = scope; await this.db.saveOperation(rec); }
      } catch { this.check(scope, grant); }
    }
    this.check(scope, grant);
    return { runtimeId:req.runtimeId,conversationId:rec.target,clientCommandId:req.mutationId, state: rec.state === 'pending' ? (this.running.has(key) ? 'pending' : 'unknown') : rec.state,
      ...(rec.result !== undefined ? { result: clone(rec.result) } : {}), ...(rec.errorCode ? { errorCode: rec.errorCode as M.ErrorCode } : {}), ...(rec.state === 'failed' && rec.retryable !== undefined ? {retryable:rec.retryable} : {}),
      ...(rec.state !== 'succeeded' ? { failureEffect: rec.failureEffect ?? 'unknown' } : {}), traceId: rec.traceId };
  }
  private pause(ms: number, grant: Lifetime): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = () => grant.controller.signal.removeEventListener('abort', abort);
      const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
      const abort = () => { clearTimeout(timer); cleanup(); reject(new BusinessError('CLIENT_CLOSED', 'Recovery stopped')); };
      grant.controller.signal.addEventListener('abort', abort, { once: true }); if (grant.closed) abort();
    });
  }
  close() { this.listeners.clear(); this.notices.clear(); for (const grant of this.grants.values()) grant.close(); }
}

import type { ExecutionContext } from '../../../model/credential';
import type { CommandDesktopResult, RuntimeCommandReceipt, SubscribeCommandRequest, RunCommandRequest, RuntimeCommandEvent, RuntimeCommandListener, RuntimeCommandSubscription } from '../../../model/runtime-command';
import { BusinessError, Bus } from '../../service/business/common';

type RPC = (ctx: ExecutionContext, region: string, action: string, params: Record<string,string>) => Promise<Record<string,unknown>>;
const present = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const protocol = () => new BusinessError('PROTOCOL_ERROR', 'Invalid command result', 'unknown');
function invalid(): never { throw new BusinessError('INVALID_ARGUMENT', 'Invalid runtime command'); }
function scope(r: SubscribeCommandRequest | RunCommandRequest) {
  if (!r || !present(r.regionId) || r.regionId.length > 64 || !/^[a-z0-9-]+$/.test(r.regionId) || !Array.isArray(r.desktopIds) || !r.desktopIds.length
      || r.desktopIds.length > 50 || !r.desktopIds.every(id => present(id) && id.length <= 256) || new Set(r.desktopIds).size !== r.desktopIds.length) invalid();
  const interval = r.pollIntervalMs ?? 2000;
  if (!Number.isInteger(interval) || interval < 10 || interval > 60000) invalid();
  return { region: r.regionId, ids: [...r.desktopIds], interval };
}
export function commandParameters(r: RunCommandRequest) {
  const selected = scope(r);
  const allowed = ['regionId','desktopIds','type','commandContent','contentEncoding','timeoutSeconds','endUserId','commandRole','pollIntervalMs'];
  if (Object.keys(r).some(key => !allowed.includes(key)) || !present(r.type) || !present(r.commandContent)
      || r.type.length > 64 || r.contentEncoding !== undefined && !['PlainText','Base64'].includes(r.contentEncoding)
      || r.timeoutSeconds !== undefined && (!Number.isSafeInteger(r.timeoutSeconds) || r.timeoutSeconds <= 0)
      || r.endUserId !== undefined && (!present(r.endUserId) || r.endUserId.length > 256) || r.commandRole !== undefined && (!present(r.commandRole) || r.commandRole.length > 256)) invalid();
  const bytes = new TextEncoder().encode(r.commandContent).length;
  if (r.contentEncoding === 'Base64') {
    if (bytes > 16384 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(r.commandContent)) invalid();
    try { if (btoa(atob(r.commandContent)) !== r.commandContent) invalid(); } catch { invalid(); }
  } else if (4 * Math.ceil(bytes / 3) > 16384) invalid();
  const params: Record<string,string> = {RegionId:selected.region,Type:r.type,CommandContent:r.commandContent};
  selected.ids.forEach((id,i) => params[`DesktopId.${i+1}`] = id);
  if (r.contentEncoding !== undefined) params.ContentEncoding = r.contentEncoding;
  if (r.timeoutSeconds !== undefined) params.Timeout = String(r.timeoutSeconds);
  if (r.endUserId !== undefined) params.EndUserId = r.endUserId;
  if (r.commandRole !== undefined) params.CommandRole = r.commandRole;
  return { ...selected, params };
}
function clipped(value: unknown, maximum: number): { text: string; truncated: boolean } {
  if (value === undefined || value === null) return {text:'',truncated:false};
  if (typeof value !== 'string') throw protocol();
  const bytes = new TextEncoder().encode(value);
  let end = Math.min(maximum,bytes.length);
  while (end < bytes.length && end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return {text: bytes.length > maximum ? new TextDecoder().decode(bytes.subarray(0, end)) : value, truncated:bytes.length > maximum};
}
/** Parse the whole page before publishing any event. Foreign IDs never enter the center. */
export function commandRows(value: Record<string,unknown>, invokeId: string, ids: string[]): CommandDesktopResult[] {
  if (!Array.isArray(value.Invocations) || value.Invocations.length > 1) throw protocol();
  const seen = new Set<string>(), rows: CommandDesktopResult[] = [];
  for (const raw of value.Invocations) {
    if (!raw || typeof raw !== 'object' || raw.InvokeId !== invokeId || !Array.isArray(raw.InvokeDesktops)) throw protocol();
    for (const row of raw.InvokeDesktops) {
      if (!row || typeof row !== 'object' || !ids.includes(row.DesktopId) || seen.has(row.DesktopId) || !present(row.InvocationStatus)) throw protocol();
      seen.add(row.DesktopId);
      const status = row.InvocationStatus, lower = status.toLowerCase();
      const terminal = ['success','failed','aborted','timeout','cancelled','terminated','stopped','error','invalid'].includes(lower);
      let exitCode: string | undefined;
      if (row.ExitCode !== undefined && row.ExitCode !== null) {
        if (typeof row.ExitCode === 'number' && Number.isSafeInteger(row.ExitCode)) exitCode = String(row.ExitCode);
        else if (typeof row.ExitCode === 'string' && /^-?\d{1,19}$/.test(row.ExitCode)
          && BigInt(row.ExitCode) >= -(1n<<63n) && BigInt(row.ExitCode) < (1n<<63n)) exitCode = BigInt(row.ExitCode).toString();
        else throw protocol();
      }
      if (lower === 'success' && exitCode === undefined) throw protocol();
      const dropped = row.Dropped ?? 0;
      if (!Number.isSafeInteger(dropped) || dropped < 0) throw protocol();
      const output = clipped(row.Output,16384), info = clipped(row.ErrorInfo,8192), code = clipped(row.ErrorCode,512);
      rows.push(Object.freeze({desktopId:row.DesktopId,status,terminal,success:lower === 'success' && exitCode === '0',
        output:output.text,outputTruncated:output.truncated || dropped > 0,dropped,
        ...(exitCode !== undefined ? {exitCode} : {}),...(code.text ? {errorCode:code.text} : {}),
        ...(info.text ? {errorInfo:info.text,errorInfoTruncated:info.truncated} : {})}));
    }
  }
  return rows;
}
function deliver(observer: RuntimeCommandListener, event: RuntimeCommandEvent) {
  try { void Promise.resolve(observer.onEvent(event)).catch(() => {}); } catch { /* consumer isolation */ }
}
/** Client-owned transient center. Only validated DescribeInvocations responses publish. */
export class RuntimeCommands {
  private readonly events = new Bus<{region:string;invokeId:string;rows:CommandDesktopResult[]}>();
  private readonly stops = new Set<() => void>();
  private closed = false;
  constructor(private readonly rpc: RPC) {}
  private check(ctx: ExecutionContext, observer: RuntimeCommandListener) {
    if (this.closed) throw new BusinessError('CLIENT_CLOSED','Client closed');
    if (!ctx || ctx.timeout !== undefined && (!Number.isFinite(ctx.timeout) || ctx.timeout <= 0 || ctx.timeout > 3600000)
      || !observer || typeof observer.onEvent !== 'function' || typeof observer.onError !== 'function') invalid();
    if (ctx.signal?.aborted) throw new BusinessError('CANCELLED','Command observation cancelled');
    if (this.stops.size >= 32) throw new BusinessError('CONFLICT','Too many command observations');
  }
  async run(ctx: ExecutionContext, r: RunCommandRequest, observer: RuntimeCommandListener): Promise<RuntimeCommandSubscription> {
    this.check(ctx,observer);
    const call = commandParameters(r), started = Date.now();
    // Reserve an observation before the one-shot mutation; capacity errors never follow an accepted write.
    const release = () => {}; this.stops.add(release);
    try {
      const value = await this.rpc(ctx,call.region,'RunCommand',call.params);
      if (!present(value.InvokeId) || value.InvokeId.length > 256 || !present(value.RequestId) || value.RequestId.length > 256) throw protocol();
      const receipt = Object.freeze({regionId:call.region,desktopIds:Object.freeze(call.ids) as unknown as string[],invokeId:value.InvokeId,requestId:value.RequestId});
      const remaining = (ctx.timeout ?? 600000) - (Date.now()-started);
      this.stops.delete(release);
      const sub = this.watch({...ctx,timeout:remaining}, receipt, call.interval, observer);
      deliver(observer,{kind:'accepted',receipt});
      sub.start();
      return sub;
    } finally { this.stops.delete(release); }
  }
  async observe(ctx: ExecutionContext, r: SubscribeCommandRequest, observer: RuntimeCommandListener): Promise<RuntimeCommandSubscription> {
    this.check(ctx,observer); const call = scope(r);
    if (!present(r.invokeId) || r.invokeId.length > 256 || Object.keys(r).some(key => !['regionId','desktopIds','invokeId','pollIntervalMs'].includes(key))) invalid();
    const receipt = Object.freeze({regionId:call.region,desktopIds:Object.freeze(call.ids) as unknown as string[],invokeId:r.invokeId,requestId:''});
    const sub = this.watch(ctx,receipt,call.interval,observer); sub.start(); return sub;
  }
  private watch(ctx: ExecutionContext, receipt: RuntimeCommandReceipt, interval: number, observer: RuntimeCommandListener) {
    const control = new AbortController(), states = new Map<string,CommandDesktopResult>();
    const deadline = Date.now() + (ctx.timeout ?? 600000);
    let ended = false, sleep: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => { if (ended) return; ended=true; control.abort(); clearTimeout(timer); clearTimeout(sleep); off(); this.stops.delete(closed); ctx.signal?.removeEventListener('abort',cancelled); };
    const error = (value: BusinessError) => { if (ended) return; cleanup(); const observationError = new BusinessError(value.code,'Command observation stopped; remote execution is unresolved','unknown',false,value.traceId); try { void Promise.resolve(observer.onError(observationError)).catch(()=>{}); } catch {} };
    const closed = () => error(new BusinessError('CLIENT_CLOSED','Client closed','unknown'));
    const cancelled = () => error(new BusinessError('CANCELLED','Command observation cancelled','unknown'));
    const off = this.events.subscribe(batch => {
      if (ended || !batch || batch.region!==receipt.regionId || batch.invokeId!==receipt.invokeId) return;
      if (Date.now() >= deadline) { error(new BusinessError('TIMEOUT','Command observation timed out','unknown')); return; }
      for (const row of batch.rows) {
        if (!receipt.desktopIds.includes(row.desktopId)) continue;
        const previous = states.get(row.desktopId);
        if (previous?.terminal || JSON.stringify(previous)===JSON.stringify(row)) continue;
        states.set(row.desktopId,row); deliver(observer,{kind:'desktop',receipt,result:row});
        if (ended) return;
      }
      if (receipt.desktopIds.every(id=>states.get(id)?.terminal)) {
        const results = receipt.desktopIds.map(id=>states.get(id)!);
        cleanup(); deliver(observer,{kind:'completed',receipt,results,allSucceeded:results.every(r=>r.success)});
      }
    });
    const timer = setTimeout(()=>error(new BusinessError('TIMEOUT','Command observation timed out','unknown')),ctx.timeout??600000);
    this.stops.add(closed); ctx.signal?.addEventListener('abort',cancelled,{once:true});
    const start = () => { void (async()=>{
      if (this.closed) { closed(); return; } if (ctx.signal?.aborted) { cancelled(); return; }
      while (!ended) {
        if (Date.now() >= deadline) { error(new BusinessError('TIMEOUT','Command observation timed out','unknown')); return; }
        const rows: CommandDesktopResult[] = [], seen = new Set<string>(), tokens = new Set<string>(); let token = '';
        for (let page=0;;page++) {
          if (ended) return;
          if (page>=10) throw protocol();
          const params:Record<string,string> = {RegionId:receipt.regionId,InvokeId:receipt.invokeId,IncludeOutput:'true',IncludeInvokeDesktops:'true',ContentEncoding:'PlainText',MaxResults:'50'};
          receipt.desktopIds.forEach((id,i)=>params[`DesktopIds.${i+1}`]=id); if (token) params.NextToken=token;
          const value = await this.rpc({...ctx,signal:control.signal},receipt.regionId,'DescribeInvocations',params);
          for (const row of commandRows(value,receipt.invokeId,receipt.desktopIds)) { if (seen.has(row.desktopId)) throw protocol(); seen.add(row.desktopId); rows.push(row); }
          if (value.NextToken === undefined || value.NextToken === null || value.NextToken === '') break;
          if (!present(value.NextToken) || tokens.has(value.NextToken)) throw protocol(); token=value.NextToken; tokens.add(token);
        }
        if (ended) return;
        if (Date.now() >= deadline) { error(new BusinessError('TIMEOUT','Command observation timed out','unknown')); return; }
        this.events.emit({region:receipt.regionId,invokeId:receipt.invokeId,rows});
        if (ended) return;
        await new Promise<void>(resolve=>{const wake=()=>{control.signal.removeEventListener('abort',wake);resolve();}; sleep=setTimeout(wake,interval); control.signal.addEventListener('abort',wake,{once:true});if(control.signal.aborted)wake();});
      }
    })().catch(value=>{ if (!ended) error(value instanceof BusinessError ? value : new BusinessError('OUTCOME_UNKNOWN','Command observation failed','unknown')); }); };
    return {receipt,unsubscribe:cleanup,start};
  }
  close() { if (this.closed) return; this.closed=true; for(const stop of [...this.stops])stop(); this.stops.clear(); this.events.clear(); }
}

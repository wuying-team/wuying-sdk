import type { Config } from '../../../config/config';
import type { ExecutionContext } from '../../../model/credential';
import type { CreateDesktopsRequest, CreateDesktopsResponse, DesktopCreateOptions, WaitDesktopsRequest, WaitDesktopsResponse } from '../../../model/administration';
import { BusinessError, Bus } from '../../service/business/common';
import { CloudClient } from './client';
import { APIError } from '../../../model/errors';
import type { DesktopOperationRequest } from '../../../model/desktop-operations';
import { desktopOperation, desktopOperationResult, desktopEndpoint, type DesktopOperation } from './desktop-operations';
import { getAuthCode, type GetAuthCodeParams, type GetAuthCodeResponse } from './auth-api';
import { RuntimeCommands } from './runtime-commands';
import type { AdministrativeCredentials, AdministrativeCredentialProvider } from '../../../model/administrative-credential';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const present = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
function invalid(): never { throw new BusinessError('INVALID_ARGUMENT', 'Invalid administrative request'); }
function endpoint(value: string): string {
    let url: URL;
    try { url = new URL(value); } catch { return invalid(); }
    if (url.username || url.password || url.search || url.hash
        || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) invalid();
    return url.href;
}

/** Owns signed POP calls only, never user login, IM connections or a business replica. */
export class Administration {
    private commands?: RuntimeCommands;
    runtimeCommands() {
        if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
        return this.commands ??= new RuntimeCommands((ctx,region,action,params) => this.run(ctx, () =>
            this.client(desktopEndpoint(this.config.salesEndpoint(),region)).doRPC(ctx,action,'2020-09-30',params)));
    }
    async operate(ctx: ExecutionContext, operation: DesktopOperation, request: DesktopOperationRequest) {
        if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
        const call = desktopOperation(operation, request, true);
        return this.run(ctx, async () => desktopOperationResult(await this.client(desktopEndpoint(this.config.salesEndpoint(), call.regionId)).doRPC(ctx, call.action, call.version, call.params), operation, call.ids));
    }
    // Client-scoped event center. The source adapter currently verifies signed DescribeDesktops.
    // No legacy OpenIM connection, global event registry or second resource-state store.
    private readonly events = new Bus<{regionId: string; desktops: {desktopId:string;status:string}[]}>();
    private readonly life = new AbortController();
    private waiters = 0;
    private readonly clients = new Map<string, CloudClient>();
    private closed = false;
    constructor(private readonly credentials: Partial<AdministrativeCredentials> & {credentialProvider?: AdministrativeCredentialProvider}, private readonly config: Config) {
        if (typeof window !== 'undefined') throw new BusinessError('UNSUPPORTED', 'AK/SK Client requires a trusted server');
        endpoint(config.salesEndpoint()); endpoint(config.appStreamEndpoint());
    }
    private client(value: string): CloudClient {
        if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
        const url = endpoint(value);
        let client = this.clients.get(url);
        if (!client) {
            if(this.clients.size>=128)throw new BusinessError('CONFLICT','Too many administrative endpoints');
            client = new CloudClient({ ...this.credentials, administrative:true, endpoint: url, timeout: this.config.timeout(), logger: quiet });
            this.clients.set(url, client);
        }
        return client;
    }
    private async run<T>(ctx: ExecutionContext, operation: () => Promise<T>): Promise<T> {
        if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
        if (!ctx || (ctx.timeout !== undefined && (!Number.isFinite(ctx.timeout) || ctx.timeout <= 0))) invalid();
        if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Request cancelled');
        try { return await operation(); }
        catch (error) {
            if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed', 'unknown');
            if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Request cancelled', 'unknown');
            if (error instanceof BusinessError) throw error;
            if (error instanceof APIError && error.statusCode !== 408) throw new BusinessError('BUSINESS_REJECTED', 'Administrative request rejected', 'confirmed');
            throw new BusinessError('OUTCOME_UNKNOWN', 'Administrative request failed; reconcile before retrying', 'unknown');
        }
    }
    private desktopEndpoint(regionId: string) {
        return this.config.salesEndpoint().replace(/^(https:\/\/ecd\.)[^./]+(\.aliyuncs\.com)/, `$1${regionId}$2`);
    }
    async create(ctx: ExecutionContext, request: CreateDesktopsRequest, options: DesktopCreateOptions = {}): Promise<CreateDesktopsResponse> {
        if (!options || typeof options !== 'object' || options.wait !== undefined && typeof options.wait !== 'boolean') invalid();
        const interval = options.pollIntervalMs ?? 2000;
        if (!Number.isInteger(interval) || interval < 10 || interval > 60000) invalid();
        if (!ctx || ctx.timeout !== undefined && (!Number.isFinite(ctx.timeout) || ctx.timeout <= 0)) invalid();
        const started = Date.now();
        const budget = ctx.timeout ?? (options.wait ? 600000 : this.config.timeout());
        const current = (): ExecutionContext => {
            const remaining = budget - (Date.now() - started);
            if (remaining <= 0) throw new BusinessError('TIMEOUT','Desktop creation preparation timed out','not_started');
            return { ...ctx, timeout:remaining };
        };
        const resolved = await this.resolveCreateRequest(current(), request);
        const regionId = resolved.regionId!;
        const result = await this.createDesktops(current(), resolved);
        if (!options.wait) return result;
        if (!result.desktopIds.length) throw new BusinessError('BUSINESS_REJECTED', 'Creation returned an order without desktops; complete payment before waiting', 'confirmed');
        const remaining = (ctx.timeout ?? 600000) - (Date.now() - started);
        if (remaining <= 0) throw new BusinessError('TIMEOUT', 'Desktop creation wait timed out', 'unknown');
        await this.wait({...ctx, timeout: remaining}, { regionId, desktopIds: result.desktopIds, pollIntervalMs: interval });
        return {...result, ready:true};
    }
    async wait(ctx: ExecutionContext, request: WaitDesktopsRequest): Promise<WaitDesktopsResponse> {
        if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
        if (!request || !/^[a-z0-9-]+$/.test(request.regionId) || !Array.isArray(request.desktopIds)
            || !request.desktopIds.length || request.desktopIds.length > 300 || !request.desktopIds.every(present)) invalid();
        const ids = [...new Set(request.desktopIds)], regionId=request.regionId, interval=request.pollIntervalMs??2000;
        const budget = ctx?.timeout??600000;
        if (!ctx || !Number.isFinite(budget) || budget<=0 || !Number.isInteger(interval) || interval<10 || interval>60000) invalid();
        if (this.waiters >= 128) throw new BusinessError('CONFLICT', 'Too many resource waits');
        const controller=new AbortController(), abort=()=>controller.abort();
        const timer=setTimeout(abort,budget);
        ctx.signal?.addEventListener('abort',abort,{once:true}); this.life.signal.addEventListener('abort',abort,{once:true});
        if (ctx.signal?.aborted || this.life.signal.aborted) abort();
        const states = new Map<string,string>();
        let resolveTerminal!: (value: WaitDesktopsResponse) => void, rejectTerminal!: (error: BusinessError) => void;
        let failed = false;
        const terminal = new Promise<WaitDesktopsResponse>((resolve,reject)=>{resolveTerminal=resolve;rejectTerminal=reject;});
        const off=this.events.subscribe(e=>{
            if(!e || e.regionId!==regionId)return;
            // One verified response is one event batch: apply failures before deciding readiness.
            for(const d of e.desktops) {
                if(!ids.includes(d.desktopId))continue;
                if(['Error','Deleted','Expired'].includes(d.status))failed=true;
                if(!['Running','Stopped'].includes(states.get(d.desktopId)??''))states.set(d.desktopId,d.status);
            }
            if(failed)rejectTerminal(new BusinessError('BUSINESS_REJECTED','Desktop creation failed','confirmed'));
            else if(ids.every(id=>['Running','Stopped'].includes(states.get(id)??'')))resolveTerminal({desktopIds:ids,ready:true});
        });
        const check=()=>{if(controller.signal.aborted)throw new BusinessError(this.closed?'CLIENT_CLOSED':ctx.signal?.aborted?'CANCELLED':'TIMEOUT','Desktop creation wait stopped','unknown');};
        this.waiters++;
        const source = async (): Promise<never> => {
            for (;;) {
                check();
                for(let from=0;from<ids.length;from+=100) {
                    const batch=ids.slice(from,from+100),p:Record<string,string>={RegionId:regionId,MaxResults:'100'};
                    batch.forEach((id,i)=>p[`DesktopId.${i+1}`]=id);
                    const value=await this.run({...ctx,signal:controller.signal},()=>this.client(this.desktopEndpoint(regionId)).doRPC({...ctx,signal:controller.signal},'DescribeDesktops','2020-09-30',p));
                    if(!Array.isArray(value.Desktops))throw new BusinessError('PROTOCOL_ERROR','Invalid desktop status response','unknown');
                    const seen=new Set<string>();
                    const rows: {desktopId:string;status:string}[]=[];
                    for(const row of value.Desktops) {
                        if(!row||typeof row!=='object')throw new BusinessError('PROTOCOL_ERROR','Invalid desktop status','unknown');
                        const d=row as Record<string,unknown>;
                        if(!present(d.DesktopId)||!present(d.DesktopStatus)||!batch.includes(d.DesktopId)||seen.has(d.DesktopId))throw new BusinessError('PROTOCOL_ERROR','Invalid desktop identity','unknown');
                        seen.add(d.DesktopId);rows.push({desktopId:d.DesktopId,status:d.DesktopStatus});
                    }
                    this.events.emit({regionId,desktops:rows});
                }
                check();
                await new Promise<void>(resolve=>{const finish=()=>{clearTimeout(t);controller.signal.removeEventListener('abort',finish);resolve();};const t=setTimeout(finish,interval);controller.signal.addEventListener('abort',finish,{once:true});if(controller.signal.aborted)finish();});
            }
        };
        try {
            const result=await Promise.race([terminal,source()]);check();if(failed)throw new BusinessError('BUSINESS_REJECTED','Desktop creation failed','confirmed');return result;
        } catch(error) { check(); throw error; }
        finally { controller.abort();this.waiters--;off();clearTimeout(timer);ctx.signal?.removeEventListener('abort',abort);this.life.signal.removeEventListener('abort',abort); }
    }
    private async resolveCreateRequest(ctx: ExecutionContext, request: CreateDesktopsRequest): Promise<CreateDesktopsRequest> {
        if (!request || typeof request !== 'object' || Array.isArray(request)) invalid();
        const r = { ...request, regionId: request.regionId ?? 'cn-shanghai', officeSiteId: request.officeSiteId ?? 'default',
            ...(Array.isArray(request.endUserIds) ? {endUserIds:[...request.endUserIds]} : {}) };
        if (!present(r.regionId) || !/^[a-z0-9-]+$/.test(r.regionId) || !present(r.officeSiteId)
            || request.bundleId !== undefined && !present(request.bundleId)) invalid();
        if (request.bundleId !== undefined) return r;
        const matches: { id: string; chinese: boolean }[] = [];
        const seen = new Set<string>();
        let token = '';
        const deadline = Date.now() + (ctx.timeout ?? this.config.timeout());
        for (let page = 0; page < 100; page++) {
            const params: Record<string,string> = { RegionId:r.regionId, BundleType:'SYSTEM', CpuCount:'4', MemorySize:'8', OsType:'Windows', ProtocolType:'ASP', CheckStock:'true', MaxResults:'100' };
            if (token) params.NextToken = token;
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw new BusinessError('TIMEOUT','Default desktop lookup timed out','not_started');
            const query = {...ctx, timeout:remaining};
            const value = await this.run(query, () => this.client(this.desktopEndpoint(r.regionId)).doRPC(query, 'DescribeBundles', '2020-09-30', params));
            if (!Array.isArray(value.Bundles) || value.NextToken != null && typeof value.NextToken !== 'string')
                throw new BusinessError('PROTOCOL_ERROR','Invalid default desktop catalog','not_started');
            for (const item of value.Bundles) {
                if (!item || typeof item !== 'object') throw new BusinessError('PROTOCOL_ERROR','Invalid default desktop catalog row','not_started');
                const row = item as Record<string,unknown>;
                const attr = row.DesktopTypeAttribute as Record<string,unknown> | undefined;
                const platform = typeof row.Platform === 'string' && row.Platform.trim() ? row.Platform : row.ImageName;
                if (row.BundleType !== 'SYSTEM' || row.OsType !== 'Windows' || row.ProtocolType !== 'ASP'
                    || row.ImageStatus !== 'Available' || row.StockState !== 'Sufficient'
                    || attr?.CpuCount !== 4 || attr?.MemorySize !== 8192 || attr?.GpuCount != null && attr.GpuCount !== 0
                    || typeof platform !== 'string' || !/windows\s*server\s*2025/i.test(platform)) continue;
                if (!present(row.BundleId)) throw new BusinessError('PROTOCOL_ERROR','Invalid default desktop template','not_started');
                matches.push({id:row.BundleId, chinese:row.Language === 'zh-CN'});
            }
            const next = value.NextToken ?? '';
            if (!next) {
                matches.sort((a,b) => Number(b.chinese)-Number(a.chinese) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
                if (!matches.length) throw new BusinessError('UNSUPPORTED','No available 4c8g Windows Server 2025 system template in the target region','not_started');
                return { ...r, bundleId:matches[0].id, amount:r.amount ?? 1, policyGroupId:r.policyGroupId ?? 'system-all-enabled-policy' };
            }
            if (seen.has(next)) throw new BusinessError('PROTOCOL_ERROR','Default desktop catalog cursor repeated','not_started');
            seen.add(next); token = next;
        }
        throw new BusinessError('CONFLICT','Default desktop catalog exceeds the query budget','not_started');
    }
    async createDesktops(ctx: ExecutionContext, r: CreateDesktopsRequest): Promise<CreateDesktopsResponse> {
        if (!r || ![r.regionId, r.officeSiteId, r.bundleId].every(present) || !/^[a-z0-9-]+$/.test(r.regionId!)) invalid();
        if (r.amount !== undefined && (!Number.isInteger(r.amount) || r.amount < 1 || r.amount > 300)) invalid();
        if (r.endUserIds !== undefined && (!Array.isArray(r.endUserIds) || r.endUserIds.length > 100 || !r.endUserIds.every(present))) invalid();
        const params: Record<string, string> = { RegionId: r.regionId!, OfficeSiteId: r.officeSiteId!, BundleId: r.bundleId! };
        for (const [key, value] of Object.entries(r)) {
            if (['regionId', 'officeSiteId', 'bundleId', 'endUserIds'].includes(key) || value === undefined) continue;
            if (!['policyGroupId','desktopName','amount','userAssignMode','chargeType','period','periodUnit','autoPay','autoRenew'].includes(key)) invalid();
            if (['autoPay','autoRenew'].includes(key) ? typeof value !== 'boolean' : ['amount','period'].includes(key) ? !Number.isInteger(value) : !present(value)) invalid();
            params[key[0].toUpperCase() + key.slice(1)] = String(value);
        }
        if (r.chargeType && !['PostPaid','PrePaid'].includes(r.chargeType)
            || r.userAssignMode && !['ALL','PER_USER'].includes(r.userAssignMode)
            || r.periodUnit && !['Month','Year'].includes(r.periodUnit)
            || r.period !== undefined && r.period < 1
            || r.chargeType === 'PrePaid' && r.period === undefined) invalid();
        r.endUserIds?.forEach((v, i) => params[`EndUserId.${i + 1}`] = v);
        const url = this.desktopEndpoint(r.regionId!);
        return this.run(ctx, async () => {
            const value = await this.client(url).doRPC(ctx, 'CreateDesktops', '2020-09-30', params);
            const ids=value.DesktopId===undefined&&present(value.OrderId)?[]:value.DesktopId;
            if (!Array.isArray(ids) || !ids.every(present) || !ids.length&&!present(value.OrderId)
                || value.OrderId !== undefined && typeof value.OrderId !== 'string')
                throw new BusinessError('PROTOCOL_ERROR', 'Invalid creation response', 'unknown');
            return { desktopIds: ids as string[], orderId: value.OrderId as string ?? '', requestId: typeof value.RequestId === 'string' ? value.RequestId : '' };
        });
    }
    async getAuthCode(ctx: ExecutionContext, r: GetAuthCodeParams): Promise<GetAuthCodeResponse> {
        if (!r || !present(r.endUserId) && !present(r.externalUserId)) invalid();
        for(const [key,value] of Object.entries(r)) {
            if(value===undefined)continue;
            if(key==='autoCreateUser' ? typeof value!=='boolean' : !['endUserId','externalUserId','policy','tokenType'].includes(key)||!present(value))invalid();
        }
        return this.run(ctx, () => getAuthCode(this.client(this.config.appStreamEndpoint()), ctx, { ...r, tokenType: r.tokenType ?? 'LoginToken' }));
    }
    close() { this.closed = true; this.commands?.close(); this.life.abort(); this.events.clear(); for (const client of this.clients.values()) client.close(); this.clients.clear(); }
}

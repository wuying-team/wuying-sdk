import type { Credential, ExecutionContext } from '../../../model/credential';
import { AuthError, BusinessError, NetworkError, TimeoutError } from '../../../model/errors';
import { checkContext, requireText, invalidParameter } from '../../service/input-validation';
import { decodeRuntimeData, type RuntimeDataRequest, type RuntimeDataTransport } from './runtime-data';
import { randomUUID } from './crypto-compat';

export interface RuntimeHttpOptions {
  /** 完整URL；POP模式传服务入口，不传后端/get_runtime_data路径。 */
  getUrl: string;
  listUrl?: string;
  /** direct仅保留内部联调兼容；已发布Get使用pop及form。 */
  protocol?: 'direct' | 'pop';
  encoding: 'json' | 'form';
  timeoutMs?: number;
}
export type GetRuntimeDataParams = {
  runtimeId: string;
  dataType?: RuntimeDataRequest['DataType'];
};
/** 内部联调参数，尚不是正式listRuntime的请求DTO。复杂字段需协议确认后扩展。 */
export type ListRuntimeDataParams = Readonly<Record<string, string | number | boolean | undefined>>;

/** 只保留格式受限的诊断字段，不携带原始正文、Message或凭据。 */
export class RuntimeServiceError extends BusinessError {
  constructor(public readonly statusCode: number, public readonly requestId?: string, public readonly serviceCode?: string) {
    super(`Runtime request failed (status ${statusCode})`, 'RUNTIME_SERVICE_ERROR');
  }
}
function serviceError(status: number, raw: Record<string, unknown>) {
  const diagnostic = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(value) ? value : undefined;
  return new RuntimeServiceError(status, diagnostic(raw.RequestId), diagnostic(raw.Code));
}

function validateUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return invalidParameter('Runtime endpoint must be an absolute URL'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.hash || url.search) {
    invalidParameter('Runtime endpoint requires HTTPS (HTTP only for loopback), without credentials, query or fragment');
  }
  return url.toString();
}

/** JSON大整数字面量在首次解析前转为字符串，不修改Payload字符串内部内容。 */
export function parseRuntimeJson(text: string): Record<string, unknown> {
  const safe = text.replace(/"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token => {
    if (!/^-?\d+$/.test(token)) return token;
    const integer = BigInt(token);
    return integer > BigInt(Number.MAX_SAFE_INTEGER) || integer < BigInt(Number.MIN_SAFE_INTEGER)
      ? JSON.stringify(token) : token;
  });
  const value: unknown = JSON.parse(safe);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected response object');
  return value as Record<string, unknown>;
}

/** 直接HTTP的匿名登录态客户端；匿名不等于无鉴权，不需要AK/SK。 */
export class RuntimeHttpClient implements RuntimeDataTransport {
  private readonly getUrl: string;
  private readonly listUrl?: string;
  private readonly encoding: RuntimeHttpOptions['encoding'];
  private readonly timeoutMs: number;
  private readonly protocol: 'direct' | 'pop';
  constructor(private readonly credential: Credential, options: RuntimeHttpOptions) {
    this.getUrl = validateUrl(options.getUrl);
    this.listUrl = options.listUrl === undefined ? undefined : validateUrl(options.listUrl);
    if (!['json', 'form'].includes(options.encoding)) invalidParameter('Runtime request encoding must be json or form');
    this.encoding = options.encoding;
    this.protocol = options.protocol ?? 'direct';
    if (!['direct', 'pop'].includes(this.protocol) || (this.protocol === 'pop' && options.encoding !== 'form')) invalidParameter('POP Runtime requests require form encoding');
    this.timeoutMs = options.timeoutMs ?? 30000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) invalidParameter('Runtime timeout must be positive');
  }

  async getRuntimeData(ctx: ExecutionContext, params: GetRuntimeDataParams) {
    requireText(params?.runtimeId, 'runtimeId');
    const dataType = params.dataType ?? 'agent.list';
    if (params.runtimeId.length > 64) invalidParameter('runtimeId exceeds 64 characters');
    if (!['agent.list', 'agent.models'].includes(dataType)) invalidParameter('Unsupported Runtime DataType');
    const raw = await this.post(ctx, this.getUrl, {
      RuntimeId: params.runtimeId, DataType: dataType, MaxSchemaVersion: 1,
    });
    return decodeRuntimeData(raw, params.runtimeId, dataType);
  }

  /** 返回服务端原始结构，不推断列表字段、分页或Runtime DTO。 */
  async listRuntimeData(ctx: ExecutionContext, params: ListRuntimeDataParams = {}): Promise<Record<string, unknown>> {
    if (this.protocol === 'pop') throw new BusinessError('ListRuntimeData POP contract is not configured', 'RUNTIME_LIST_NOT_CONFIGURED');
    if (!this.listUrl) throw new BusinessError('ListRuntimeData URL is not configured', 'RUNTIME_LIST_NOT_CONFIGURED');
    if (!params || typeof params !== 'object' || Array.isArray(params)) invalidParameter('ListRuntimeData params must be an object');
    const fields: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(params)) {
      if (['logintoken', 'sessionid', 'sessiontoken', 'loginregionid', 'authcode', 'accesskeyid', 'accesskeysecret', '__proto__', 'constructor', 'prototype'].includes(key.toLowerCase())) {
        invalidParameter('ListRuntimeData authentication fields are managed by the SDK');
      }
      if (value === undefined) continue;
      if (!['string', 'number', 'boolean'].includes(typeof value) ||
          (typeof value === 'number' && (!Number.isSafeInteger(value)))) invalidParameter('ListRuntimeData params require strings, safe integers or booleans');
      fields[key] = value;
    }
    return this.post(ctx, this.listUrl, fields);
  }

  /** 兼容既有RuntimeDataReader端口；始终重新读取当前凭据，避免使用过期快照。 */
  async read(ctx: ExecutionContext, request: RuntimeDataRequest): Promise<Record<string, unknown>> {
    requireText(request.RuntimeId, 'RuntimeId');
    if (request.RuntimeId.length > 64 || !['agent.list', 'agent.models'].includes(request.DataType) || request.MaxSchemaVersion !== 1) invalidParameter('Unsupported Runtime query schema or type');
    return this.post(ctx, this.getUrl, {
      RuntimeId: request.RuntimeId, DataType: request.DataType, MaxSchemaVersion: request.MaxSchemaVersion,
    });
  }

  private async post(ctx: ExecutionContext, url: string, fields: Record<string, string | number | boolean>): Promise<Record<string, unknown>> {
    checkContext(ctx);
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, ctx.timeout ?? this.timeoutMs);
    ctx.signal?.addEventListener('abort', abort, { once: true });
    if (ctx.signal?.aborted) abort();
    try {
      const inner = { ...ctx, signal: controller.signal };
      await this.credential.waitForReady?.(inner);
      checkContext(inner);
      const LoginToken = this.credential.getLoginToken?.();
      const SessionId = this.credential.getSessionId?.();
      if (!LoginToken || !SessionId) throw new AuthError('Runtime query requires LoginToken and SessionId');
      const LoginRegionId = this.credential.getLoginRegionId?.();
      const body = { ...(this.protocol === 'direct' ? fields : {}), LoginToken, SessionId, ...(LoginRegionId ? { LoginRegionId } : {}) };
      if (this.protocol === 'pop') {
        const target = new URL(url);
        target.search = new URLSearchParams(Object.entries({
          Action: 'GetRuntimeData', Version: '2021-09-03', Format: 'JSON',
          Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
          SignatureNonce: await randomUUID(), ...fields,
        }).map(([key, value]) => [key, String(value)])).toString();
        url = target.toString();
      }
      let response: Response;
      try {
        response = await fetch(url, {
          method: 'POST', redirect: 'error',
          headers: { Accept: 'application/json', 'Content-Type': this.encoding === 'json' ? 'application/json' : 'application/x-www-form-urlencoded' },
          body: this.encoding === 'json' ? JSON.stringify(body) : new URLSearchParams(Object.entries(body).map(([key, value]) => [key, String(value)])).toString(),
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) throw new TimeoutError(timedOut ? 'Runtime request timed out' : 'Runtime request aborted');
        throw new NetworkError('Runtime HTTP request failed');
      }
      if (!response.ok) {
        let errorBody: Record<string, unknown> = {};
        try { errorBody = parseRuntimeJson(await response.text()); } catch { /* 不回显正文 */ }
        throw serviceError(response.status, errorBody);
      }
      let raw: Record<string, unknown>;
      try { raw = parseRuntimeJson(await response.text()); }
      catch {
        if (controller.signal.aborted) throw new TimeoutError(timedOut ? 'Runtime request timed out' : 'Runtime request aborted');
        throw new BusinessError('Invalid Runtime JSON response', 'RUNTIME_DATA_PROTOCOL_ERROR');
      }
      if ((raw.Code !== undefined && raw.Code !== 'Success' && raw.Code !== '200' && raw.Code !== 200) || raw.Success === false) {
        throw serviceError(response.status, raw);
      }
      return raw;
    } finally {
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', abort);
    }
  }
}

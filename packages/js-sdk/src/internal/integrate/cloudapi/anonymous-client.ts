/**
 * 匿名 CloudAPI 客户端 (无 AK/SK 签名)
 * 对应 Go 版本: internal/integrate/cloudapi/anonymous_client.go
 */

import { APIError, ServerError, NetworkError, TimeoutError } from '../../../model/errors';
import { generateId, fromContext } from '../../trace/trace';
import { ExecutionContext } from '../../../model/credential';
import { Logger } from '../../../config/config';
import { randomUUID } from './crypto-compat';
import { BusinessError as ResourceError } from '../../service/business/common';

/** Opaque service receipt: preserve Unicode bytes, reject credentials and controls. */
export function resourceRequestId(value:unknown, secrets:readonly string[]=[]):string|undefined {
  return typeof value==='string' && value.trim().length>0 && new TextEncoder().encode(value).byteLength<=512
    && !/\p{Cc}/u.test(value) && !secrets.some(secret=>secret.length>0 && value.includes(secret)) ? value : undefined;
}
const explicitResourceRejections=new Set(['InvalidParameter','MissingParameter','Forbidden','Unauthorized','NOT_LOGIN']);

export interface AnonymousClientOptions {
  /** Never expose remote text/transport errors for password authentication. */
  sensitiveAuthentication?: boolean;
  /** @internal Harden one-shot resource operations without changing legacy requests. */
  resourceOperations?: boolean;
  endpoint: string;
  version: string;
  timeout: number;
  logger: Logger;
}

export class AnonymousClient {
  private readonly sensitiveAuthentication: boolean;
  private readonly resourceOperations: boolean;
  private closed = false;
  private readonly requests = new Set<AbortController>();
  close() { this.closed = true; for (const c of this.requests) c.abort(); this.requests.clear(); }
  private endpoint: string;
  private version: string;
  private timeout: number;
  private logger: Logger;

  constructor(options: AnonymousClientOptions) {
    this.sensitiveAuthentication = options.sensitiveAuthentication === true;
    this.resourceOperations = options.resourceOperations === true || this.sensitiveAuthentication;
    if (this.sensitiveAuthentication) {
      const url = new URL(options.endpoint);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
        throw new Error('Password login requires an HTTPS endpoint without credentials or query');
    }
    this.endpoint = options.endpoint;
    this.version = options.version;
    this.timeout = options.timeout;
    this.logger = options.logger;
  }

  async doAnonymousRPC(
    context: ExecutionContext,
    action: string,
    version: string,
    businessParams: Record<string, string> = {},
    options: { resourceOperation?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    // Opt in one write, without changing the cached sales client's legacy read policy.
    const oneShotResource = options.resourceOperation === true;
    const resourceOperations = this.resourceOperations || oneShotResource;
    if (oneShotResource && this.closed) throw new ResourceError('CLIENT_CLOSED', 'Client closed');
    if (oneShotResource && context.signal?.aborted) throw new ResourceError('CANCELLED', 'Request cancelled');
    if (this.closed || resourceOperations && context.signal?.aborted) throw new Error('Request cancelled');
    const traceId = fromContext(context) || generateId();
    const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const signatureNonce = await randomUUID();

    const params: Record<string, string> = {
      Action: action,
      Version: version,
      SignatureMethod: 'HMAC-SHA1',
      Timestamp: timestamp,
      SignatureVersion: '1.0',
      SignatureNonce: signatureNonce,
      Format: 'JSON',
      ...businessParams,
    };

    // 支持相对路径（如 /api），在浏览器环境中转换为完整 URL
    let endpoint = this.endpoint;
    if (endpoint.startsWith('/')) {
      // 在浏览器环境中，使用前缀构造完整 URL
      const baseUrl = (typeof globalThis !== 'undefined' && (globalThis as any).location) 
        ? (globalThis as any).location.origin 
        : 'http://localhost';
      endpoint = baseUrl + endpoint;
    }
    const url = new URL(endpoint);

    // 按照 Go 版本的 EncodeParams 方式编码参数（字母序排序 + URL 编码）
    const sortedKeys = Object.keys(params).sort();
    const pairs = sortedKeys.map(key => 
      encodeURIComponent(key) + '=' + encodeURIComponent(params[key])
    );
    const body = pairs.join('&');

    const controller = new AbortController();
    this.requests.add(controller);
    if (resourceOperations && this.closed) { this.requests.delete(controller); if (oneShotResource) throw new ResourceError('CLIENT_CLOSED', 'Client closed'); throw new Error('Client closed'); }
    if (oneShotResource && context.signal?.aborted) { this.requests.delete(controller); throw new ResourceError('CANCELLED', 'Request cancelled'); }
    const abort = () => controller.abort();
    context.signal?.addEventListener('abort', abort, { once: true });
    if (context.signal?.aborted) abort();
    const timeoutId = setTimeout(abort, resourceOperations ? Math.min(context.timeout ?? this.timeout, this.timeout) : context.timeout ?? this.timeout);
    try {
      const isBrowser = typeof window !== 'undefined';
      const headers: Record<string, string> = {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
      };
      // 浏览器环境下不发送自定义 header，避免触发 CORS 预检失败
      if (!isBrowser) {
        headers['User-Agent'] = 'wuying-sdk-nodejs/1.0.0';
        headers['X-Trace-Id'] = traceId;
      }

      const response = await fetch(url.toString(), {
        method: 'POST',
        headers,
        body: body,
        signal: controller.signal,
        redirect: resourceOperations ? 'error' : 'follow',
      });

      let responseBody: string;
      if (!resourceOperations) responseBody = await response.text();
      else {
        const reader = response.body?.getReader(); const chunks: Uint8Array[] = []; let size = 0;
        if (reader) try {
          for (;;) { const {done,value} = await reader.read(); if (done) break; size += value.byteLength;
            if (size > 1024*1024) { await reader.cancel(); throw new Error('Resource response too large'); } chunks.push(value); }
        } finally { reader.releaseLock(); }
        const bytes = new Uint8Array(size); let offset = 0;
        for (const part of chunks) { bytes.set(part,offset); offset += part.byteLength; }
        responseBody = new TextDecoder('utf-8',{fatal:oneShotResource}).decode(bytes);
      }

      if (!response.ok) {
        if (response.status >= 500) {
          throw new ServerError(`HTTP ${response.status}: ${responseBody}`);
        }
        let requestId:string|undefined;
        if (oneShotResource) try {requestId=resourceRequestId(JSON.parse(responseBody)?.RequestId,[businessParams.LoginToken??'',businessParams.SessionId??'']);}catch{/* uncertain response remains unknown */}
        throw new APIError(`HTTP ${response.status}: ${responseBody}`, response.status, responseBody,requestId);
      }

      const json = JSON.parse(responseBody);
      const requestId = json.RequestId || json.requestId;

      if ((resourceOperations ? json.Success === false || json.Code && !['Success','200'].includes(json.Code) : json.Code)
        || oneShotResource && (json.Code!==undefined && typeof json.Code!=='string' || json.Success!==undefined && typeof json.Success!=='boolean')) {
        throw new APIError(
          `${json.Code}: ${json.Message}`,
          response.status,
          responseBody,
          requestId
        );
      }

      return json;
    } catch (error) {
      if (oneShotResource) {
        // All failures here follow the fetch boundary. No remote text or transport
        // detail may turn an uncertain write into an apparently safe retry.
        if (this.closed) throw new ResourceError('CLIENT_CLOSED', 'Client closed', 'unknown');
        if (context.signal?.aborted) throw new ResourceError('CANCELLED', 'Request cancelled', 'unknown');
        if (error instanceof APIError && error.statusCode>=400 && error.statusCode<500 && ![408,429].includes(error.statusCode)
          && resourceRequestId(error.requestId,[businessParams.LoginToken??'',businessParams.SessionId??''])) {
          let code:unknown;try{code=JSON.parse(error.rawBody)?.Code;}catch{/* no complete original rejection */}
          if (code === 'Service.NotSupport' && ['GenerateSceneUrl', 'GenerateSceneKey'].includes(action))
            throw new ResourceError('UNSUPPORTED', 'Scene is not supported for this resource or policy', 'confirmed');
          if(typeof code==='string' && explicitResourceRejections.has(code))
            throw new ResourceError('BUSINESS_REJECTED', 'Resource request rejected', 'confirmed');
        }
        if (error instanceof Error && error.name === 'AbortError')
          throw new ResourceError('TIMEOUT', 'Resource request timed out; reconcile before retrying', 'unknown');
        throw new ResourceError('OUTCOME_UNKNOWN', 'Resource request failed; reconcile before retrying', 'unknown');
      }
      if (this.sensitiveAuthentication) throw new Error('Password login request failed');
      if (error instanceof Error && error.name === 'AbortError') {
        throw new TimeoutError(`RPC ${action} timed out`);
      }
      if (error instanceof Error && error.message.includes('fetch')) {
        throw new NetworkError(`Network error: ${error.message}`, error);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
      context.signal?.removeEventListener('abort', abort);
      this.requests.delete(controller);
    }
  }
}

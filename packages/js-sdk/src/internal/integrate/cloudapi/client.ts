/**
 * 阿里云 CloudAPI Client（AK/SK 签名）
 * 对应 Go 版本: internal/integrate/cloudapi/client.go
 */

import { APIError, ServerError, NetworkError, TimeoutError } from '../../../model/errors';
import { generateId, fromContext } from '../../trace/trace';
import { ExecutionContext } from '../../../model/credential';
import { Logger } from '../../../config/config';
import type { AdministrativeCredentialProvider, AdministrativeCredentials } from '../../../model/administrative-credential';
import { BusinessError } from '../../service/business/common';
import {
  popCommonParams,
  signRPC,
  encodeParams,
} from './pop-signer';

export interface CloudClientOptions {
  /** @internal Bound and harden new unified administrative calls without changing legacy helpers. */
  administrative?: boolean;
  endpoint: string;
  accessKeyID?: string;
  accessKeySecret?: string;
  securityToken?: string;
  credentialProvider?: AdministrativeCredentialProvider;
  timeout: number;
  logger: Logger;
  /** 浏览器环境下的代理路径前缀（可选），例如 '/api' */
  browserProxyPath?: string;
}

export class CloudClient {
  private administrative: boolean;
  private closed = false;
  private readonly requests = new Set<AbortController>();
  close(): void { this.closed = true; for (const c of this.requests) c.abort(); this.requests.clear(); }
  private endpoint: string;
  private accessKeyID?: string;
  private accessKeySecret?: string;
  private securityToken?: string;
  private credentialProvider?: AdministrativeCredentialProvider;
  private timeout: number;
  private logger: Logger;
  private browserProxyPath?: string;
  /** 是否在浏览器环境中 */
  private isBrowser: boolean;

  constructor(options: CloudClientOptions) {
    this.administrative = options.administrative === true;
    this.endpoint = options.endpoint;
    this.accessKeyID = options.accessKeyID;
    this.accessKeySecret = options.accessKeySecret;
    this.securityToken = options.securityToken;
    this.credentialProvider = options.credentialProvider;
    this.timeout = options.timeout;
    this.logger = options.logger;
    this.browserProxyPath = options.browserProxyPath;
    this.isBrowser = typeof window !== 'undefined';
  }

  /**
   * 获取实际使用的 URL
   * 支持两种模式：
   * 1. 相对路径（如 '/api'）：在浏览器环境中自动补全为完整 URL
   * 2. 完整 URL（如 'https://xxx'）+ browserProxyPath：提取路径部分并拼接代理路径
   */
  private getEffectiveUrl(): string {
    this.logger.debug('getEffectiveUrl called', { endpoint: this.endpoint, isBrowser: this.isBrowser });
    
    // 如果 endpoint 本身就是相对路径（以 / 开头）
    if (this.endpoint.startsWith('/')) {
      if (typeof window !== 'undefined' && window.location) {
        // 浏览器环境：补全为完整 URL
        const url = `${window.location.origin}${this.endpoint}`;
        this.logger.debug('Using relative path with browser origin', { url });
        return url;
      }
      // Node.js 环境：使用默认 localhost
      const url = `http://localhost${this.endpoint}`;
      this.logger.debug('Using relative path with localhost', { url });
      return url;
    }

    // 如果 endpoint 是完整 URL，且配置了 browserProxyPath
    if (this.isBrowser && this.browserProxyPath) {
      try {
        const url = new URL(this.endpoint);
        // 提取路径部分，拼接代理路径
        const proxyUrl = `${this.browserProxyPath}${url.pathname}${url.search}`;
        this.logger.debug('Using proxy path with full URL', { original: this.endpoint, proxyUrl });
        return proxyUrl;
      } catch {
        // 如果解析失败，直接使用 browserProxyPath
        this.logger.debug('Failed to parse URL, using browserProxyPath', { browserProxyPath: this.browserProxyPath });
        return this.browserProxyPath;
      }
    }

    // 默认：直接使用 endpoint
    this.logger.debug('Using direct endpoint', { endpoint: this.endpoint });
    return this.endpoint;
  }

  /**
   * 执行 POP RPC API 调用（使用 AK/SK 签名）
   */
  async doRPC(
    context: ExecutionContext,
    action: string,
    version: string,
    businessParams: Record<string, string> = {}
  ): Promise<Record<string, unknown>> {
    if (this.closed) throw new Error('CloudClient is closed');
    if (context.signal?.aborted) throw new Error('Request cancelled');
    const budget = Math.min(this.timeout, context.timeout ?? this.timeout);
    if (!Number.isFinite(budget) || budget <= 0) throw new Error('Timeout must be positive');
    const traceId = fromContext(context) || generateId();

    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeoutId = setTimeout(abort, budget);
    context.signal?.addEventListener('abort', abort, { once: true });
    this.requests.add(controller);
    if (this.closed || context.signal?.aborted) controller.abort();
    try {
      let credentials: AdministrativeCredentials = {accessKeyID: this.accessKeyID!, accessKeySecret: this.accessKeySecret!, securityToken: this.securityToken};
      if (this.credentialProvider) {
        // A provider may not implement cancellation. Bound local waiting and never
        // dispatch a delayed mutation after cancellation, deadline or Client.close.
        credentials = await new Promise<AdministrativeCredentials>((resolve, reject) => {
          const stopped = () => {
            controller.signal.removeEventListener('abort', stopped);
            reject(new BusinessError(this.closed ? 'CLIENT_CLOSED' : context.signal?.aborted ? 'CANCELLED' : 'TIMEOUT', 'Credential acquisition stopped', 'confirmed'));
          };
          controller.signal.addEventListener('abort', stopped, {once:true});
          if (controller.signal.aborted) stopped();
          else Promise.resolve().then(() => this.credentialProvider!({...context, signal:controller.signal, timeout:budget}))
            .then(resolve, () => reject(new BusinessError('UNAUTHENTICATED', 'Administrative credential acquisition failed', 'confirmed')))
            .finally(() => controller.signal.removeEventListener('abort', stopped));
        });
        if (!credentials || ![credentials.accessKeyID,credentials.accessKeySecret].every(v => typeof v === 'string' && !!v.trim())
          || credentials.securityToken !== undefined && (typeof credentials.securityToken !== 'string' || !credentials.securityToken.trim()))
          throw new BusinessError('UNAUTHENTICATED', 'Invalid administrative credentials', 'confirmed');
      }
      if (controller.signal.aborted) throw new BusinessError('CANCELLED', 'Request stopped before dispatch', 'confirmed');
      const allParams = await popCommonParams(credentials.accessKeyID, action, version);
      Object.assign(allParams, businessParams);
      if (credentials.securityToken) allParams.SecurityToken = credentials.securityToken;
      allParams.Signature = await signRPC('POST', allParams, credentials.accessKeySecret);
      const formData = encodeParams(allParams);
      if (controller.signal.aborted) throw new BusinessError('CANCELLED', 'Request stopped before dispatch', 'confirmed');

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

      const response = await fetch(this.getEffectiveUrl(), {
        method: 'POST',
        headers,
        body: formData,
        signal: controller.signal,
        redirect: this.administrative ? 'error' : 'follow',
      });

      let body: string;
      if (!this.administrative) {
        body = await response.text();
      } else {
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (reader) {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 1024 * 1024) { await reader.cancel(); throw new Error('POP response too large'); }
            chunks.push(value);
          }
        } finally { reader.releaseLock(); }
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      body = new TextDecoder().decode(bytes);
      }

      if (!response.ok) {
        if (response.status >= 500) {
          throw new ServerError(`HTTP ${response.status}: ${body}`);
        }
        throw new APIError(`HTTP ${response.status}: ${body}`, response.status, body);
      }

      const json = JSON.parse(body);
      const requestId = json.RequestId || json.requestId;

      // 检查业务错误
      if (json.Success === false || json.Code && json.Code !== 'Success' && json.Code !== '200') {
        throw new APIError(
          `${json.Code}: ${json.Message}`,
          response.status,
          body,
          requestId
        );
      }

      this.logger.info('API call success', { action, version, status: response.status, requestId });

      return json;
    } catch (error) {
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

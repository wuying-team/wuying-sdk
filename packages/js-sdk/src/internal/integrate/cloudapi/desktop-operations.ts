import type { Config } from '../../../config/config';
import type { AuthCodeCredential } from '../../auth/auth-code';
import type { ExecutionContext } from '../../../model/credential';
import { AuthType } from '../../../model/credential';
import type { DesktopOperationRequest, DesktopOperationResponse } from '../../../model/desktop-operations';
import { BusinessError } from '../../service/business/common';
import { AnonymousClient } from './anonymous-client';
import { APIError } from '../../../model/errors';
import { randomUUID } from './crypto-compat';

export type DesktopOperation = 'start' | 'stop' | 'reboot' | 'reset' | 'delete';
const definitions = {
  start: { action: 'StartDesktops', user: true },
  stop: { action: 'StopDesktops', user: true },
  reboot: { action: 'RebootDesktops', user: true },
  reset: { action: 'RebuildDesktops', user: true },
  delete: { action: 'DeleteDesktops', user: false },
} as const;
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const present = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
function invalid(): never { throw new BusinessError('INVALID_ARGUMENT', 'Invalid desktop operation'); }

/** One operation table owns method/version/field permission differences. */
export function desktopOperation(operation: DesktopOperation, r: DesktopOperationRequest, admin: boolean) {
  const definition = definitions[operation];
  if (!admin && !definition.user) throw new BusinessError('UNSUPPORTED', 'Desktop deletion requires AK/SK');
  const max = admin && operation !== 'reset' ? 100 : 20;
  if (!r || typeof r !== 'object' || !present(r.regionId) || !/^[a-z0-9-]+$/.test(r.regionId)
      || !Array.isArray(r.desktopIds) || r.desktopIds.length < 1 || r.desktopIds.length > max
      || !r.desktopIds.every(present) || new Set(r.desktopIds).size !== r.desktopIds.length) invalid();
  const allowed = ['regionId', 'desktopIds', ...(!admin ? ['clientToken'] : []),
    ...(operation === 'stop' && admin ? ['stoppedMode'] : []),
    ...(['stop', 'reboot'].includes(operation) ? ['osUpdate'] : []),
    ...(operation === 'reset' ? ['imageId', 'operateType'] : [])];
  if (Object.keys(r).some(k => r[k as keyof DesktopOperationRequest] !== undefined && !allowed.includes(k))) invalid();
  for (const key of ['clientToken','stoppedMode','osUpdate','imageId','operateType'] as const)
    if (r[key] !== undefined && !allowed.includes(key)) invalid();
  if (r.clientToken !== undefined && (!present(r.clientToken) || !/^[\x20-\x7e]{1,64}$/.test(r.clientToken))) invalid();
  if (r.stoppedMode !== undefined && !['StopCharging', 'KeepCharging'].includes(r.stoppedMode)) invalid();
  if (r.osUpdate !== undefined && typeof r.osUpdate !== 'boolean') invalid();
  if (r.imageId !== undefined && !present(r.imageId) || operation === 'reset' && !admin && !present(r.imageId)) invalid();
  if (r.operateType !== undefined && r.operateType !== 'replace') invalid();
  const params: Record<string, string> = { RegionId: r.regionId };
  const ids = [...r.desktopIds];
  ids.forEach((id, i) => params[`DesktopId.${i + 1}`] = id);
  for (const key of ['clientToken', 'stoppedMode', 'osUpdate', 'imageId', 'operateType'] as const)
    if (r[key] !== undefined) params[key[0].toUpperCase() + key.slice(1)] = String(r[key]);
  if (!admin && params.ClientToken === undefined) params.ClientToken = randomUUID();
  return { action: definition.action, version: admin ? '2020-09-30' : '2020-10-02', params, ids, regionId: r.regionId };
}
export function desktopOperationResult(value: Record<string, unknown>, operation: DesktopOperation, ids: string[]): DesktopOperationResponse {
  if (!present(value.RequestId)) throw new BusinessError('PROTOCOL_ERROR', 'Missing desktop request ID', 'unknown');
  const result: DesktopOperationResponse = { requestId: value.RequestId };
  if (operation === 'reset') {
    if (!Array.isArray(value.RebuildResults) || value.RebuildResults.length !== ids.length)
      throw new BusinessError('PROTOCOL_ERROR', 'Incomplete reset receipt', 'unknown');
    const seen = new Set<string>();
    result.results = value.RebuildResults.map(row => {
      if (!row || typeof row !== 'object' || !present(row.DesktopId) || !ids.includes(row.DesktopId)
          || seen.has(row.DesktopId) || !present(row.Code))
        throw new BusinessError('PROTOCOL_ERROR', 'Invalid reset receipt', 'unknown');
      seen.add(row.DesktopId);
      // ECD RebuildDesktops uses both Success and success on deployed endpoints.
      // Preserve the wire code while recognizing the same acceptance meaning.
      return { desktopId: row.DesktopId, code: row.Code, accepted: row.Code.toLowerCase() === 'success' };
    });
  }
  return result;
}
export function desktopEndpoint(value: string, region: string): string {
  let url: URL;
  try { url = new URL(value, typeof location === 'undefined' ? undefined : location.origin); } catch { return invalid(); }
  if (url.username || url.password || url.search || url.hash || url.protocol !== 'https:'
      && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) invalid();
  if (/^ecd\.[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname)) url.hostname = `ecd.${region}.aliyuncs.com`;
  return url.href;
}

/** Consumes the existing credential owner. No alternate login or resource state. */
export class UserDesktopOperations {
  private readonly clients = new Map<string, AnonymousClient>();
  private closed = false;
  constructor(private readonly config: Config, private readonly credential: AuthCodeCredential) {}
  async operate(ctx: ExecutionContext, operation: DesktopOperation, request: DesktopOperationRequest): Promise<DesktopOperationResponse> {
    if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
    const call = desktopOperation(operation, request, false);
    if (!ctx || ctx.timeout !== undefined && (!Number.isFinite(ctx.timeout) || ctx.timeout <= 0)) invalid();
    if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Request cancelled');
    const started = Date.now(), budget = ctx.timeout ?? this.config.timeout();
    // Authentication errors precede the one-shot mutation and do not cause it to be retried.
    try {
      await this.credential.waitForReady(ctx);
      // Imported login has no expiry claim; do not reinterpret unknown as expired.
      if (this.credential.type() === AuthType.AuthCode && this.credential.isExpired()) await this.credential.refresh(ctx);
    } catch (error) {
      if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
      if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Request cancelled');
      if (error instanceof BusinessError && error.code === 'LOGIN_CHALLENGE_REQUIRED') throw error;
      throw new BusinessError('UNAUTHENTICATED', 'User credentials unavailable');
    }
    if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
    const remaining = budget - (Date.now() - started);
    if (remaining <= 0) throw new BusinessError('TIMEOUT', 'Desktop request timed out before submission');
    const loginToken = this.credential.getLoginToken(), sessionId = this.credential.getSessionId();
    if (!present(loginToken) || !present(sessionId)) throw new BusinessError('UNAUTHENTICATED', 'User credentials unavailable');
    const endpoint = desktopEndpoint(this.config.salesEndpoint(), call.regionId);
    let client = this.clients.get(endpoint);
    if (!client) {
      if (this.clients.size >= 128) throw new BusinessError('CONFLICT', 'Too many desktop endpoints');
      client = new AnonymousClient({ endpoint, version: call.version, timeout: this.config.timeout(), logger: quiet, resourceOperations: true });
      this.clients.set(endpoint, client);
    }
    try {
      const value = await client.doAnonymousRPC({...ctx, timeout: remaining}, call.action, call.version, { ...call.params, ClientId: this.config.clientId(), SessionId: sessionId, LoginToken: loginToken });
      return desktopOperationResult(value, operation, call.ids);
    } catch (error) {
      if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed', 'unknown');
      if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Request cancelled', 'unknown');
      if (error instanceof BusinessError) throw error;
      if (error instanceof APIError && error.statusCode !== 408) throw new BusinessError('BUSINESS_REJECTED', 'Desktop request rejected', 'confirmed');
      throw new BusinessError('OUTCOME_UNKNOWN', 'Desktop request failed; reconcile before retrying', 'unknown');
    }
  }
  close() { this.closed = true; for (const c of this.clients.values()) c.close(); this.clients.clear(); }
}

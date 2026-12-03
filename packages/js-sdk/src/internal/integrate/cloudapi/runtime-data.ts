import type { Credential, ExecutionContext } from '../../../model/credential';
import { BusinessError, AuthError } from '../../../model/errors';
import { checkContext, requireText } from '../../service/input-validation';

/** GetRuntimeData POP 2021-09-03；模型类型按发布配置，实际支持值仍受服务动态配置限制。 */
export interface RuntimeDataRequest {
  RuntimeId: string;
  DataType: 'agent.list' | 'agent.models';
  MaxSchemaVersion: 1;
  LoginToken: string;
  SessionId: string;
  LoginRegionId?: string;
}
export interface RuntimeDataTransport {
  read(ctx: ExecutionContext, request: RuntimeDataRequest): Promise<unknown>;
}
export interface RuntimeDataEnvelope {
  runtimeId: string;
  schemaVersion: string;
  dataVersion: string;
  requestId?: string;
  payload: unknown;
}
function protocolError(): never {
  throw new BusinessError('Invalid GetRuntimeData response', 'RUNTIME_DATA_PROTOCOL_ERROR');
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) protocolError();
  return value as Record<string, unknown>;
}
function version(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) protocolError();
    return String(value);
  }
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || BigInt(value) > 9223372036854775807n) protocolError();
  return value;
}
export function decodeRuntimeData(raw: unknown, runtimeId: string, dataType: RuntimeDataRequest['DataType']): RuntimeDataEnvelope {
  const response = object(raw);
  const data = object(response.Data);
  if (data.RuntimeId !== runtimeId || data.DataType !== dataType || (data.SchemaVersion !== 1 && data.SchemaVersion !== '1') ||
      typeof data.Payload !== 'string' ||
      (response.RequestId !== undefined && typeof response.RequestId !== 'string')) protocolError();
  const dataVersion = version(data.DataVersion);
  let payload: unknown;
  try { payload = JSON.parse(data.Payload); } catch { protocolError(); }
  return {
    runtimeId, schemaVersion: '1', dataVersion, payload,
    ...(response.RequestId !== undefined ? { requestId: response.RequestId as string } : {}),
  };
}

/** 只消费统一登录态，不依赖 IM。POP transport 已实现，真实 Payload decoder 待确认。 */
export class RuntimeDataReader {
  constructor(private readonly credential: Credential, private readonly transport: RuntimeDataTransport) {}
  async read(ctx: ExecutionContext, runtimeId: string, dataType: RuntimeDataRequest['DataType']): Promise<RuntimeDataEnvelope> {
    checkContext(ctx);
    requireText(runtimeId, 'runtimeId');
    await this.credential.waitForReady?.(ctx);
    checkContext(ctx);
    const LoginToken = this.credential.getLoginToken?.();
    const SessionId = this.credential.getSessionId?.();
    if (!LoginToken || !SessionId) throw new AuthError('Runtime query requires a ready login credential');
    const LoginRegionId = this.credential.getLoginRegionId?.();
    const request: RuntimeDataRequest = {
      RuntimeId: runtimeId, DataType: dataType, MaxSchemaVersion: 1, LoginToken, SessionId,
      ...(LoginRegionId ? { LoginRegionId } : {}),
    };
    return decodeRuntimeData(await this.transport.read(ctx, request), runtimeId, dataType);
  }
}

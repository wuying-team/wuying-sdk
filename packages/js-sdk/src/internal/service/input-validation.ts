import { SDKError, ErrorCode } from '../../model/errors';
import type { ExecutionContext } from '../../model/credential';

export function invalidParameter(message: string): never {
  throw new SDKError(message, ErrorCode.ErrCodeInvalidParameter);
}
export function requireText(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) invalidParameter(`${field} is required`);
}
export function requireFields<T>(value: T, fields: readonly string[], label: string): asserts value is T & Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidParameter(`${label} must be an object`);
  if (Object.keys(value).some(key => !fields.includes(key))) invalidParameter(`${label} contains unsupported fields`);
}
/** 下游部分方法不接收 signal；这里只校验调用前状态，不声称撤销远端写入。 */
export function checkContext(ctx: ExecutionContext): void {
  if (!ctx || typeof ctx !== 'object') invalidParameter('ExecutionContext is required');
  if (ctx.timeout !== undefined && (!Number.isFinite(ctx.timeout) || ctx.timeout <= 0)) invalidParameter('timeout must be positive');
  if (ctx.signal?.aborted) throw new SDKError('Operation aborted before dispatch', ErrorCode.Timeout);
}

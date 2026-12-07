/**
 * Trace ID 机制
 * 对应 Go 版本: internal/trace/trace.go
 */

import { randomBytes } from '../integrate/cloudapi/crypto-compat';
import { ExecutionContext } from '../../model/credential';

export function generateId(): string {
  return Array.from(randomBytes(4)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export function fromContext(context: ExecutionContext): string | undefined {
  return context.traceId;
}

export function withId(context: ExecutionContext, id: string): ExecutionContext {
  return {
    ...context,
    traceId: id,
  };
}

export function operationId(context: ExecutionContext, method: string): string {
  const traceId = fromContext(context) || generateId();
  return `${method}_${traceId}`;
}

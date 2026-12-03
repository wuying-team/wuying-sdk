import type { ExecutionContext } from '../../model/credential';
import { SDKError, ErrorCode, BusinessError } from '../../model/errors';
import { checkContext } from './input-validation';

/** 仅停止等待；已发往 V2 的操作仍可能完成。子 signal 同时阻止后续尚未派发的步骤。 */
export function waitForOperation<T>(
  ctx: ExecutionContext,
  operation: (ctx: ExecutionContext) => Promise<T>,
  mutation = false,
  clientRequestId?: string,
): Promise<T> {
  checkContext(ctx);
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => { clearTimeout(timer); ctx.signal?.removeEventListener('abort', abort); };
    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      controller.abort();
      const error = new SDKError(mutation
        ? `${reason}; remote result may be unknown, do not retry with a new request ID`
        : reason, ErrorCode.Timeout);
      // 非敏感诊断信息；创建失败时保留生成的幂等键，避免无法确认原请求。
      reject(Object.assign(error, { clientRequestId, outcome: mutation ? 'unknown' : undefined }));
    };
    const abort = () => fail('Operation wait aborted');
    ctx.signal?.addEventListener('abort', abort, { once: true });
    if (ctx.signal?.aborted) { abort(); return; }
    if (ctx.timeout !== undefined) timer = setTimeout(() => fail('Operation wait timed out'), ctx.timeout);
    let pending: Promise<T>;
    try { pending = operation({ ...ctx, signal: controller.signal }); }
    catch (error) { pending = Promise.reject(error); }
    pending.then(value => {
      if (settled) return;
      settled = true; cleanup(); resolve(value);
    }, error => {
      if (settled) return;
      settled = true; cleanup();
      if (clientRequestId && error instanceof Error) {
        // 保留原始错误分类与 cause，附加本次创建请求的确认键。
        const wrapped = error instanceof BusinessError
          ? new BusinessError(error.message, error.businessCode, error)
          : new SDKError(error.message, error instanceof SDKError ? error.code : ErrorCode.BusinessError, error);
        reject(Object.assign(wrapped, { clientRequestId }));
      } else reject(error);
    });
  });
}

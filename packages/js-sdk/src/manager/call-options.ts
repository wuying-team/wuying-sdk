/**
 * Call Options - 调用选项配置
 * 对应 Go 版本: manager/call_options.go
 *
 * 实现 Functional Options 模式，支持异步调用等可配置行为。
 */

/**
 * 异步回调函数类型
 */
export type AsyncCallback = (result: unknown, err: Error | null) => void;

/**
 * 内部调用选项结构体（不对外导出）
 */
interface CallOptions {
  asyncCallback: AsyncCallback | null;
}

/**
 * CallOption 函数类型，Functional Options 模式的核心
 */
export type CallOption = (options: CallOptions) => void;

/**
 * 启用异步模式
 *
 * @param callback 异步回调函数。操作完成后在异步上下文中调用
 * @returns 配置了异步回调的选项函数
 *
 * @example
 * ```typescript
 * await manager.sendTextMessage(context, req, {
 *   async: (result, err) => {
 *     if (err) {
 *       console.error('发送失败:', err);
 *       return;
 *     }
 *     const msg = result as Message;
 *     console.log('发送成功，消息ID:', msg.id);
 *   }
 * });
 * ```
 */
export function WithAsync(callback: AsyncCallback): CallOption {
  return (options: CallOptions) => {
    options.asyncCallback = callback;
  };
}

/**
 * 从 CallOption 列表中提取异步回调函数
 *
 * @param opts 调用选项列表
 * @returns 提取出的异步回调函数；如果没有配置异步选项，返回 null
 *
 * 内部使用：在 Manager 方法内部从 opts 中提取 asyncCallback
 */
export function CallOptionsFrom(opts: CallOption[]): AsyncCallback | null {
  const options: CallOptions = { asyncCallback: null };
  for (const opt of opts) {
    opt(options);
  }
  return options.asyncCallback;
}

/**
 * 执行异步或同步调用
 *
 * @param callback 异步回调（如果为 null 则同步执行）
 * @param fn 实际执行的函数
 *
 * @example
 * ```typescript
 * // 在方法内部使用
 * const callback = CallOptionsFrom(opts);
 *
 * return executeWithCallback(callback, async () => {
 *   // 实际工作
 *   return await this.agentService.someMethod();
 * });
 * ```
 */
export async function executeWithCallback<T>(
  callback: AsyncCallback | null,
  fn: () => Promise<T>
): Promise<T | null> {
  if (callback != null) {
    // 异步模式：在微任务中执行
    Promise.resolve().then(async () => {
      try {
        const result = await fn();
        callback(result, null);
      } catch (err) {
        callback(null, err as Error);
      }
    });
    return null as T;
  }

  // 同步模式：直接执行
  return fn();
}

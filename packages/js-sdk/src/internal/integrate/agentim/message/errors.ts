/**
 * Internal Agent IM message transport error model.
 *
 * The code set is exactly the closed agmsg/v1 set of CONTRACT.md §4. Local
 * failures are classified into the same set; the SDK never invents a wire
 * code. An error never carries the IM token.
 */

import type { AgMessageErrorCode, JSONValue, PublishRetryHandle } from './types';

export interface AgMessageErrorInit {
  code: AgMessageErrorCode;
  message?: string;
  clientMessageId?: string | null;
  groupId?: string | null;
  conversationId?: string | null;
  /** Server retryable hint, when one was supplied. Never inferred. */
  retryable?: boolean;
  /** Frozen safe-retry handle for an unknown publish outcome. */
  retry?: PublishRetryHandle | null;
  /**
   * True when the failure came from local durable storage (IndexedDB
   * unavailable, quota exceeded, aborted transaction). The client marks the
   * affected group `store_blocked` and never advances its cursors.
   */
  storage?: boolean;
  /** Sanitized local cause; never a credential. */
  cause?: unknown;
}

export class AgMessageError extends Error {
  readonly code: AgMessageErrorCode;
  readonly clientMessageId: string | null;
  readonly groupId: string | null;
  readonly conversationId: string | null;
  readonly retryable: boolean;
  readonly retry: PublishRetryHandle | null;
  readonly storage: boolean;
  override readonly cause: unknown;

  constructor(init: AgMessageErrorInit) {
    super(init.message ?? init.code);
    this.name = 'AgMessageError';
    this.code = init.code;
    this.clientMessageId = init.clientMessageId ?? null;
    this.groupId = init.groupId ?? null;
    this.conversationId = init.conversationId ?? null;
    this.retryable = init.retryable === true;
    this.retry = init.retry ?? null;
    this.storage = init.storage === true;
    this.cause = init.cause;
    Object.setPrototypeOf(this, AgMessageError.prototype);
  }

  /** Diagnostic shape; never contains a token. */
  toJSON(): Record<string, JSONValue> {
    return {
      name: 'AgMessageError',
      code: this.code,
      message: this.message,
      clientMessageId: this.clientMessageId,
      groupId: this.groupId,
      conversationId: this.conversationId,
      retryable: this.retryable,
      retry: this.retry
        ? {
          clientMessageId: this.retry.clientMessageId,
          groupId: this.retry.groupId,
          conversationId: this.retry.conversationId,
          deliveryClass: this.retry.deliveryClass,
          dataHash: this.retry.dataHash,
        }
        : null,
    };
  }
}

export function isAgMessageError(value: unknown): value is AgMessageError {
  return value instanceof AgMessageError;
}

export function agMessageError(
  code: AgMessageErrorCode,
  message?: string,
  init: Omit<AgMessageErrorInit, 'code' | 'message'> = {},
): AgMessageError {
  return new AgMessageError({ code, message, ...init });
}

/** Convert an arbitrary thrown value without leaking a token or a stack. */
export function toAgMessageError(
  cause: unknown,
  fallbackCode: AgMessageErrorCode,
  init: Omit<AgMessageErrorInit, 'code'> = {},
): AgMessageError {
  if (cause instanceof AgMessageError) {
    if (Object.keys(init).length === 0) return cause;
    return new AgMessageError({
      code: cause.code,
      message: init.message ?? cause.message,
      clientMessageId: init.clientMessageId ?? cause.clientMessageId,
      groupId: init.groupId ?? cause.groupId,
      conversationId: init.conversationId ?? cause.conversationId,
      retryable: init.retryable ?? cause.retryable,
      retry: init.retry ?? cause.retry,
      storage: init.storage ?? cause.storage,
      cause: cause.cause,
    });
  }
  const message = cause instanceof Error && cause.message ? cause.message : fallbackCode;
  return new AgMessageError({ code: fallbackCode, message, ...init, cause });
}

/**
 * True when a local durable-storage failure (IndexedDB unavailable, quota
 * exceeded, transaction aborted) caused the error. Only then may the client
 * mark a group `store_blocked`.
 */
export function isStorageError(error: unknown): boolean {
  if (error instanceof AgMessageError) return error.storage;
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'QuotaExceededError'
      || error.name === 'UnknownError'
      || error.name === 'InvalidStateError'
      || error.name === 'AbortError';
  }
  const name = error instanceof Error ? error.name : '';
  return name === 'QuotaExceededError' || name === 'UnknownError' || name === 'InvalidStateError';
}

export function clientClosedError(init: Omit<AgMessageErrorInit, 'code'> = {}): AgMessageError {
  return new AgMessageError({
    code: 'INTERNAL',
    message: 'ag-message client is closed; create a new instance to continue',
    ...init,
  });
}

export function linkOfflineError(init: Omit<AgMessageErrorInit, 'code'> = {}): AgMessageError {
  return new AgMessageError({
    code: 'INTERNAL',
    message: 'the group message link is not connected; nothing was sent',
    ...init,
  });
}

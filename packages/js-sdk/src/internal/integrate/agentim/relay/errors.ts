/**
 * Relay error model.
 *
 * Every failure keeps the same nine fields so an integrator never has to guess
 * whether a failure was local, an admission problem or a business failure:
 * code / message / remoteCode / requestId / groupId / data / acceptance /
 * execution / retryEnvelope.
 *
 * Rules encoded here (doc 05 §4.1):
 *  - a successful transport write, a missing response_ack, a timeout and an
 *    offline connection never prove business success or non-execution;
 *  - `unknown` facts stay `unknown` and are never silently turned into
 *    `not_accepted` or `not_started`.
 */

import type {
  Acceptance, Execution, JSONValue, RelayErrorCode, RelayErrorData, RetryEnvelope,
} from './types';
import { RELAY_ERROR_CODES } from './types';

export interface RelayErrorInit {
  code: RelayErrorCode;
  message?: string;
  remoteCode?: string | null;
  requestId?: string | null;
  groupId?: string | null;
  data?: JSONValue;
  acceptance?: Acceptance;
  execution?: Execution;
  retryEnvelope?: RetryEnvelope | null;
  /** Optional structured detail kept out of the wire `data` (never contains credentials). */
  details?: Record<string, JSONValue>;
}

export class RelayError extends Error {
  readonly code: RelayErrorCode;
  readonly remoteCode: string | null;
  readonly requestId: string | null;
  readonly groupId: string | null;
  readonly data: JSONValue;
  readonly acceptance: Acceptance;
  readonly execution: Execution;
  readonly retryEnvelope: RetryEnvelope | null;
  readonly details: Record<string, JSONValue> | null;

  constructor(init: RelayErrorInit) {
    super(init.message ?? init.code);
    this.name = 'RelayError';
    this.code = init.code;
    this.remoteCode = init.remoteCode ?? null;
    this.requestId = init.requestId ?? null;
    this.groupId = init.groupId ?? null;
    this.data = init.data ?? null;
    this.acceptance = init.acceptance ?? 'unknown';
    this.execution = init.execution ?? 'unknown';
    this.retryEnvelope = init.retryEnvelope ?? null;
    this.details = init.details ?? null;
    // Keep `instanceof` working across transpile targets.
    Object.setPrototypeOf(this, RelayError.prototype);
  }

  /** Wire-shaped error object (without the correlation fields). */
  toErrorData(): RelayErrorData {
    return {
      code: this.code,
      message: this.message,
      remoteCode: this.remoteCode,
      acceptance: this.acceptance,
      execution: this.execution,
      data: this.data,
    };
  }

  /** Diagnostic shape; never contains a token. */
  toJSON(): Record<string, JSONValue> {
    return {
      name: 'RelayError',
      code: this.code,
      message: this.message,
      remoteCode: this.remoteCode,
      requestId: this.requestId,
      groupId: this.groupId,
      data: this.data,
      acceptance: this.acceptance,
      execution: this.execution,
      retryEnvelope: this.retryEnvelope as unknown as JSONValue,
      details: this.details,
    };
  }
}

const ERROR_CODES = new Set<string>(RELAY_ERROR_CODES);

export function isRelayErrorCode(value: unknown): value is RelayErrorCode {
  return typeof value === 'string' && ERROR_CODES.has(value);
}

export function isRelayError(value: unknown): value is RelayError {
  return value instanceof RelayError;
}

/** Normalize a wire error object. Missing facts stay `unknown`; nothing is inferred from absence. */
export function normalizeErrorData(value: unknown): RelayErrorData {
  const record = (value ?? {}) as Record<string, unknown>;
  const code = isRelayErrorCode(record.code) ? record.code : 'PROTOCOL_ERROR';
  const acceptance = record.acceptance === 'not_accepted' || record.acceptance === 'accepted'
    ? record.acceptance as Acceptance
    : 'unknown';
  const execution = record.execution === 'not_started' || record.execution === 'succeeded'
    || record.execution === 'failed' || record.execution === 'cancelled'
    ? record.execution as Execution
    : 'unknown';
  return {
    code,
    message: typeof record.message === 'string' ? record.message : null,
    remoteCode: typeof record.remoteCode === 'string' ? record.remoteCode : null,
    acceptance,
    execution,
    data: (record.data ?? null) as JSONValue,
  };
}

export function relayErrorFrom(
  init: Omit<RelayErrorInit, 'code'> & { code?: RelayErrorCode },
): RelayError {
  return new RelayError({ code: 'INTERNAL_ERROR', ...init });
}

/** Convert an arbitrary thrown value into a RelayError without leaking credentials or stacks. */
export function toRelayError(
  cause: unknown,
  fallbackCode: RelayErrorCode,
  extra: Omit<RelayErrorInit, 'code'> = {},
): RelayError {
  if (cause instanceof RelayError) {
    if (Object.keys(extra).length === 0) return cause;
    return new RelayError({
      code: cause.code,
      message: extra.message ?? cause.message,
      remoteCode: cause.remoteCode,
      requestId: extra.requestId ?? cause.requestId,
      groupId: extra.groupId ?? cause.groupId,
      data: cause.data,
      acceptance: cause.acceptance,
      execution: cause.execution,
      retryEnvelope: extra.retryEnvelope ?? cause.retryEnvelope,
    });
  }
  const message = cause instanceof Error && typeof cause.message === 'string' && cause.message
    ? cause.message
    : fallbackCode;
  return new RelayError({ code: fallbackCode, message, ...extra });
}

/** Standard local errors used by the client and the transport. */
export function clientClosedError(extra: Omit<RelayErrorInit, 'code'> = {}): RelayError {
  return new RelayError({
    code: 'CLIENT_CLOSED', message: 'relay client is closed; create a new instance to continue', ...extra,
  });
}

export function localOfflineError(extra: Omit<RelayErrorInit, 'code'> = {}): RelayError {
  return new RelayError({
    code: 'LOCAL_OFFLINE', message: 'relay client is not connected; the payload was not sent', ...extra,
  });
}

/**
 * A handler that wants to declare "I stopped because of the cancel signal" must
 * end by throwing this error (or an `AbortError` / the signal reason).
 * Only then may the SDK send `cancel_result=cancelled`; side effects already
 * performed are never rolled back.
 */
export class RelayCancelledError extends Error {
  constructor(message = 'handler stopped after the cancel signal') {
    super(message);
    this.name = 'RelayCancelledError';
    Object.setPrototypeOf(this, RelayCancelledError.prototype);
  }
}

/** True when a handler ending counts as an explicit cancellation. */
export function isCancellationEnding(cause: unknown, signalReason?: unknown): boolean {
  if (cause instanceof RelayCancelledError) return true;
  if (signalReason instanceof RelayCancelledError || signalReason === cause) return true;
  const name = cause instanceof Error ? cause.name : '';
  return name === 'AbortError' || name === 'RelayCancelledError';
}

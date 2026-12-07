const codes: Record<string, [string, string]> = {
  INVALID_ARGUMENT: ['conversation.invalid_request', 'The SDK request is invalid.'],
  UNAUTHENTICATED: ['auth.required', 'Sign in to use this operation.'],
  FORBIDDEN: ['auth.invalid_context', 'The SDK authorization does not allow this operation.'],
  UNSUPPORTED: ['capability.unsupported', 'This operation has no supported browser SDK adapter.'],
  SYNC_NOT_READY: ['runtime.initializing', 'The selected conversation is not synchronized yet.'],
  STORAGE_UNAVAILABLE: ['storage.unavailable', 'SDK storage is unavailable.'],
  CURSOR_EXPIRED: ['conversation.invalid_request', 'Reload this conversation page before continuing.'],
  CONFLICT: ['configuration.failed', 'The SDK rejected a conflicting operation.'],
  NOT_FOUND: ['conversation.not_found', 'The requested SDK resource was not found.'],
  RUNTIME_OFFLINE: ['runtime.unavailable', 'The selected Runtime is unavailable.'],
  BUSINESS_REJECTED: ['turn.failed', 'The Runtime rejected the SDK operation.'],
  OUTCOME_UNKNOWN: ['runtime.unavailable', 'The SDK operation outcome is unknown. Check its existing result before retrying.'],
  CANCELLED: ['runtime.unavailable', 'The SDK operation was cancelled.'],
  TIMEOUT: ['runtime.unavailable', 'The SDK operation timed out. Its outcome may still be unknown.'],
  PROTOCOL_ERROR: ['runtime.protocol_mismatch', 'The SDK response did not match the expected contract.'],
  CLIENT_CLOSED: ['auth.stale_epoch', 'The previous SDK session has closed.'],
};
const nativeCodes = new Set(Object.values(codes).map(([code]) => code));
// SDK lifecycle fences can run after a remote write. Their default outcome is
// not evidence of pre-dispatch rejection, even when a caller is now signed out.
const lifecycleCodes = new Set(['UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED']);
const adapterPreflight = Symbol('browser adapter pre-dispatch proof');
const messageAdmission = Symbol('current browser message admission boundary');
const lifecycleNativeCodes = new Set(['auth.required', 'auth.invalid_context', 'auth.stale_epoch']);

/** The original interaction form stringifies non-Error failures while other
 * consumers require the structured native object. Preserve both contracts. */
export function nativeInteractionFailure(error: unknown) {
  const failure = nativeRuntimeFailure(error);
  return Object.defineProperty({ ...failure }, 'toString', {
    value: () => failure.message, enumerable: false,
  });
}

function messageAdmissionFailure(error: unknown, phase: 'not_submitted' | 'attempted') {
  const source = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  // This wrapper attests only to the current message call. A preceding config
  // mutation keeps its actual outcome and original error; it is not confirmed.
  return Object.assign(new Error('Browser message admission failed', { cause: error }), {
    code: source.code, outcome: source.outcome, retryable: source.retryable, [messageAdmission]: phase,
  });
}
/** Call only when this handler has not invoked the SDK message factory. */
export const messageAdmissionNotStarted = (error: unknown) => messageAdmissionFailure(error, 'not_submitted');
/** The factory can start sending synchronously. Retire any error's older proof. */
export const messageAdmissionAttempted = (error: unknown) => messageAdmissionFailure(error, 'attempted');

/** Only local checks before an SDK mutation may attach this evidence. SDK Error
 * constructors can default to not_started even during receipt decoding. */
export function adapterRuntimeError(code: string, message: string, outcome: 'not_started' | 'confirmed' | 'unknown') {
  return Object.assign(new Error(message), { code, outcome, retryable: false,
    ...(outcome === 'not_started' ? { [adapterPreflight]: true } : {}) });
}

/** Tauri rejects serialized native failures. Original Shell intentionally ignores
 * Error.code, so adapt SDK Error instances at the Host boundary, without provider
 * prose or inventing evidence that an unknown write was never submitted. */
export function nativeRuntimeFailure(error: unknown) {
  const tagged = error && typeof error === 'object' ? error as { [messageAdmission]?: string; cause?: unknown } : {};
  if (tagged[messageAdmission]) {
    // An outer boundary owns this command's admission evidence. Nested wrappers
    // and a reused local preflight Error cannot attest to the new invocation.
    let original = tagged.cause;
    for (let depth = 0; depth < 16 && original && typeof original === 'object' && messageAdmission in original; depth++) original = (original as {cause?: unknown}).cause;
    const failure = mapRuntimeFailure(original, false);
    if (tagged[messageAdmission] === 'not_submitted' && !lifecycleNativeCodes.has(failure.code)) return {
      ...failure, detail: { ...failure.detail, admissionPhase: 'notSubmitted' as const },
    };
    return failure;
  }
  return mapRuntimeFailure(error, true);
}

function mapRuntimeFailure(error: unknown, allowPreflight: boolean): {code: string; message: string; retryable?: boolean; detail?: Record<string, unknown>} {
  const source = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  if (!(error instanceof Error) && typeof source.code === 'string' && nativeCodes.has(source.code)) {
    if (allowPreflight) return error as ReturnType<typeof mapRuntimeFailure>;
    const detail = source.detail && typeof source.detail === 'object' ? source.detail as Record<string, unknown> : {};
    const { admissionPhase: _retired, ...rest } = detail;
    return { ...source, ...(source.detail ? { detail: rest } : {}) } as ReturnType<typeof mapRuntimeFailure>;
  }
  const sdkCode = typeof source.code === 'string' && Object.hasOwn(codes, source.code) ? source.code : 'UNKNOWN';
  const [code, message] = codes[sdkCode] ?? ['runtime.unavailable', 'The browser SDK operation failed.'];
  return { code, message, retryable: sdkCode !== 'UNKNOWN' && source.retryable === true,
    ...(allowPreflight && sdkCode !== 'UNKNOWN' && !lifecycleCodes.has(sdkCode) && source.outcome === 'not_started'
      && (error as { [adapterPreflight]?: boolean })?.[adapterPreflight] === true
      ? { detail: { admissionPhase: 'notSubmitted' as const } } : {}) };
}

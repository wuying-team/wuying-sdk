/**
 * Credential provider plumbing.
 *
 * The relay SDK never owns a signing secret and never signs or refreshes a
 * token: the integrator supplies an existing IM credential through a provider,
 * and the SDK reads a fresh snapshot on every connect/reconnect.
 *
 * Token handling rules enforced here:
 *  - the snapshot goes into the `hello.auth` frame and nowhere else;
 *  - it is never stored on the client beyond the current handshake, never put in
 *    a URL, a log line, an error, the request hash or the retry envelope;
 *  - a provider failure fails the connection: there is no anonymous or
 *    fallback-credential path.
 */

import { RelayError, toRelayError } from './errors';
import type { CredentialsProvider, IMCredential } from './types';

const MAX_USER_ID = 128;
const MAX_TOKEN = 4096;

/** Validate one provider snapshot. Errors never echo the token. */
export function validateCredential(value: unknown): IMCredential {
  if (value === null || typeof value !== 'object') {
    throw new RelayError({ code: 'UNAUTHORIZED', message: 'credential provider must resolve to an object' });
  }
  const credential = value as Partial<IMCredential>;
  // Optional declarations are retained for old callers. Their values are
  // checked by IM against the verified token, never treated as identity input.
  if (credential.userId !== undefined
    && (typeof credential.userId !== 'string' || credential.userId.length === 0 || credential.userId.length > MAX_USER_ID)) {
    throw new RelayError({ code: 'UNAUTHORIZED', message: 'credential.userId must be a non-empty string of at most 128 characters when supplied' });
  }
  if (credential.platformId !== undefined
    && (!Number.isInteger(credential.platformId) || credential.platformId < 0 || credential.platformId > 2147483647)) {
    throw new RelayError({ code: 'UNAUTHORIZED', message: 'credential.platformId must be a non-negative 32-bit integer when supplied' });
  }
  if (typeof credential.token !== 'string' || credential.token.length === 0 || credential.token.length > MAX_TOKEN) {
    throw new RelayError({ code: 'UNAUTHORIZED', message: 'credential.token must be a non-empty string' });
  }
  return {
    token: credential.token,
    ...(credential.userId !== undefined ? { userId: credential.userId } : {}),
    ...(credential.platformId !== undefined ? { platformId: credential.platformId } : {}),
  };
}

/**
 * Read one snapshot from the provider. The signal lets an integrator cancel a
 * slow refresh (for example when the client is closing).
 */
export async function resolveCredential(
  provider: CredentialsProvider,
  signal: AbortSignal,
): Promise<IMCredential> {
  if (typeof provider !== 'function') {
    throw new RelayError({ code: 'UNAUTHORIZED', message: 'options.credentials must be a function' });
  }
  let value: unknown;
  try {
    value = await provider(signal);
  } catch (cause) {
    if (signal.aborted) {
      throw new RelayError({ code: 'UNAUTHORIZED', message: 'credential provider was aborted' });
    }
    throw toRelayError(cause, 'UNAUTHORIZED', {
      message: 'credential provider failed; relay never connects anonymously',
    });
  }
  return validateCredential(value);
}

/** `true` when the provider returned the same identity as the previous snapshot. */
export function sameCredentialOwner(a: IMCredential | null, b: IMCredential | null): boolean {
  if (!a || !b) return false;
  if (a.userId === undefined || b.userId === undefined || a.platformId === undefined || b.platformId === undefined) {
    return false; // The owner of a token-only snapshot is known only after IM verification.
  }
  return a.userId === b.userId && a.platformId === b.platformId;
}

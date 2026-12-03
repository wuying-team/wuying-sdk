/**
 * Canonical JSON (RFC 8785 JCS subset with ECMAScript number formatting).
 *
 * The IM service is authoritative for the request hash. The SDK uses the same
 * algorithm for diagnostics and for local inbound comparison, so the two ends
 * cannot disagree through object key order or number formatting.
 */

import type { JSONValue } from './types';

/** UTF-8 byte length without depending on Buffer/TextEncoder availability assumptions. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** ES6 `Number::toString`-compatible formatting used by JCS. */
export function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError('canonical JSON cannot represent non-finite numbers');
  if (Object.is(value, -0) || value === 0) return '0';
  const abs = Math.abs(value);
  if (Number.isInteger(value) && abs < 1e21) return value.toFixed(0);
  if (abs >= 1e21 || abs < 1e-6) {
    const [mantissa, exponent] = value.toExponential().split('e');
    const sign = exponent.startsWith('-') ? '-' : '+';
    return `${mantissa}e${sign}${Math.abs(Number(exponent))}`;
  }
  return String(value);
}

/** String escaping: only what the spec requires (quote, backslash, C0 controls). */
export function canonicalString(value: string): string {
  let out = '"';
  for (const ch of value) {
    switch (ch) {
      case '"': out += '\\"'; break;
      case '\\': out += '\\\\'; break;
      case '\b': out += '\\b'; break;
      case '\f': out += '\\f'; break;
      case '\n': out += '\\n'; break;
      case '\r': out += '\\r'; break;
      case '\t': out += '\\t'; break;
      default: {
        const code = ch.codePointAt(0) ?? 0;
        if (code < 0x20) out += `\\u${code.toString(16).padStart(4, '0')}`;
        else out += ch;
      }
    }
  }
  return `${out}"`;
}

function utf16Compare(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i += 1) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

/** Canonicalize a JSON value. Throws for values JSON cannot carry (undefined, NaN, functions, ...). */
export function canonicalize(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean': return value ? 'true' : 'false';
    case 'number': return canonicalNumber(value);
    case 'string': return canonicalString(value);
    case 'object': break;
    default: throw new TypeError(`canonical JSON cannot represent ${typeof value}`);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalize(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(utf16Compare);
  return `{${keys.map((key) => `${canonicalString(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

/** Canonical JSON UTF-8 byte size, the accounting unit for `data` limits. */
export function canonicalByteLength(value: JSONValue): number {
  return utf8ByteLength(canonicalize(value));
}

/** Deep structural equality on JSON values (used only for local, non-authoritative comparisons). */
export function jsonDeepEqual(a: JSONValue, b: JSONValue): boolean {
  return canonicalize(a) === canonicalize(b);
}

/** Fields of the immutable request content used for the server-side request hash (see golden vectors). */
export interface RequestFingerprintInput {
  requestId: string;
  targetUserId: string;
  mode: string;
  timeoutMs?: number | null;
  timeoutPolicy?: string | null;
  persist: boolean;
  allowHistoryPull: boolean;
  issuedAt: number;
  dedupEpoch: string;
  data: JSONValue;
  /** Authenticated sender; the server also includes the deployment namespace, which a client does not know. */
  senderUserId?: string | null;
  namespace?: string | null;
}

/**
 * Local fingerprint of the immutable request content.
 *
 * This is NOT the authoritative request hash: the server computes that one and a
 * client-supplied hash is never trusted. The fingerprint must not contain the
 * token, frameId, session, node or connection ids.
 */
export function requestFingerprint(input: RequestFingerprintInput): string {
  const content: Record<string, JSONValue> = {};
  if (input.namespace != null) content.namespace = input.namespace;
  if (input.senderUserId != null) content.senderUserId = input.senderUserId;
  content.requestId = input.requestId;
  content.targetUserId = input.targetUserId;
  content.mode = input.mode;
  if (input.mode === 'sync') {
    content.timeoutMs = input.timeoutMs ?? null;
    content.timeoutPolicy = input.timeoutPolicy ?? null;
  }
  content.persist = input.persist;
  content.allowHistoryPull = input.allowHistoryPull;
  content.issuedAt = input.issuedAt;
  content.dedupEpoch = input.dedupEpoch;
  content.data = input.data;
  return canonicalize(content);
}

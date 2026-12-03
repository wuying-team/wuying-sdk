/**
 * Canonical JSON (RFC 8785 JCS subset with ECMAScript number formatting) and
 * the canonical payload hash for agmsg/v1.
 *
 * The IM service is authoritative for the payload hash. The SDK uses the same
 * algorithm so a duplicate `seq` carrying different canonical bytes can be
 * detected locally, and so the golden vectors under the Go/Java/Python SDKs
 * agree byte for byte. This module is self-contained: it must not import the
 * relay entry, the legacy client or any node builtin.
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

/** Canonical JSON UTF-8 byte size, the accounting unit for the 32768 byte `data` limit. */
export function canonicalByteLength(value: JSONValue): number {
  return utf8ByteLength(canonicalize(value));
}

/* -------------------------------------------------------------------------- */
/* SHA-256                                                                     */
/* -------------------------------------------------------------------------- */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(value: number, shift: number): number {
  return ((value >>> shift) | (value << (32 - shift))) >>> 0;
}

/** Pure-TypeScript SHA-256 so hashing stays synchronous in browsers and Node. */
export function sha256Hex(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8;
  const withPadding = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  withPadding.set(bytes);
  withPadding[bytes.length] = 0x80;
  const view = new DataView(withPadding.buffer);
  view.setUint32(withPadding.length - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(withPadding.length - 4, bitLength >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < withPadding.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0; let b = h1; let c = h2; let d = h3;
    let e = h4; let f = h5; let g = h6; let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const sigma1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temp1 = (h + sigma1 + choice + SHA256_K[i] + w[i]) >>> 0;
      const sigma0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sigma0 + majority) >>> 0;
      h = g; g = f; f = e;
      e = (d + temp1) >>> 0;
      d = c; c = b; b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  let hex = '';
  for (const part of [h0, h1, h2, h3, h4, h5, h6, h7]) {
    hex += part.toString(16).padStart(8, '0');
  }
  return hex;
}

const encoder = new TextEncoder();

/**
 * The wire payload hash of a JSON value: `sha256:` plus the lowercase hex of
 * the SHA-256 over the canonical JSON UTF-8 bytes (CONTRACT.md §0).
 */
export function canonicalHash(value: unknown): string {
  return `sha256:${sha256Hex(encoder.encode(canonicalize(value)))}`;
}

/** Hash of an already canonical JSON text; the caller must have canonicalized it. */
export function canonicalTextHash(canonicalText: string): string {
  return `sha256:${sha256Hex(encoder.encode(canonicalText))}`;
}

/** Deep structural equality on JSON values (used only for local, non-authoritative comparisons). */
export function jsonDeepEqual(a: JSONValue, b: JSONValue): boolean {
  return canonicalize(a) === canonicalize(b);
}

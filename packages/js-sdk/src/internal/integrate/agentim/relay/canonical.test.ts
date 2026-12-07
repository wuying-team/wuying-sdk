/**
 * Canonical JSON (JCS subset) conformance and local fingerprint rules.
 *
 * The IM service stays authoritative for the request hash; the SDK uses the
 * same algorithm for local comparison only. These tests prove the byte-level
 * agreement with `golden/canonical-json.json` and that no credential can ever
 * enter a fingerprint.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  canonicalByteLength, canonicalNumber, canonicalString, canonicalize, jsonDeepEqual, requestFingerprint,
  utf8ByteLength,
} from './canonical';
import { strictParseJson } from './protocol';

interface CanonicalVector {
  id: string;
  raw: string;
  canonical: string;
}

const vectors = JSON.parse(readFileSync(
  fileURLToPath(new URL('./testdata/protocol/golden/canonical-json.json', import.meta.url)),
  'utf8',
)) as { vectors: CanonicalVector[]; requestHashInput: { fields: string[]; excluded: string[] } };

describe('canonical JSON golden vectors', () => {
  it('has vectors to run', () => {
    expect(vectors.vectors.length).toBeGreaterThan(0);
  });

  for (const vector of vectors.vectors) {
    it(`${vector.id}`, () => {
      const parsed = strictParseJson(vector.raw);
      expect(canonicalize(parsed)).toBe(vector.canonical);
    });
  }

  it('matches the request hash input field list and exclusions', () => {
    const fingerprint = requestFingerprint({
      namespace: 'default',
      senderUserId: 'human-1',
      requestId: 'req-1',
      targetUserId: 'agi-1',
      mode: 'sync',
      timeoutMs: 30000,
      timeoutPolicy: 'cancel',
      persist: true,
      allowHistoryPull: true,
      issuedAt: 1_790_000_000_000,
      dedupEpoch: 'epoch-1',
      data: null,
    });
    for (const field of vectors.requestHashInput.fields) {
      expect(fingerprint, `field ${field}`).toContain(`"${field}"`);
    }
    for (const excluded of ['frameId', 'deliveryId', 'sessionId', 'nodeId', 'token', 'networkTimeout']) {
      expect(fingerprint).not.toContain(`"${excluded}"`);
    }
  });
});

describe('canonical primitives', () => {
  it('formats ECMAScript numbers the way JCS requires', () => {
    expect(canonicalNumber(1.0)).toBe('1');
    expect(canonicalNumber(-0)).toBe('0');
    expect(canonicalNumber(1e20)).toBe('100000000000000000000');
    expect(canonicalNumber(1e21)).toBe('1e+21');
    expect(canonicalNumber(1e-6)).toBe('0.000001');
    expect(canonicalNumber(1e-7)).toBe('1e-7');
    expect(canonicalNumber(-1.5e-8)).toBe('-1.5e-8');
    expect(canonicalNumber(9007199254740991)).toBe('9007199254740991');
    expect(() => canonicalNumber(Number.POSITIVE_INFINITY)).toThrow(TypeError);
  });

  it('escapes only what the spec requires', () => {
    expect(canonicalString('é')).toBe('"é"');
    expect(canonicalString('😀')).toBe('"😀"');
    expect(canonicalString('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(canonicalString('\u0007\b\t\n\f\r\u001f')).toBe('"\\u0007\\b\\t\\n\\f\\r\\u001f"');
  });

  it('sorts object keys by UTF-16 code units while keeping array order', () => {
    expect(canonicalize({ b: 1, a: 2, B: 1, A: 2 })).toBe('{"A":2,"B":1,"a":2,"b":1}');
    expect(canonicalize({ é: 1, e: 2 })).toBe('{"e":2,"é":1}');
    expect(canonicalize([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalize({ o: {}, a: [] })).toBe('{"a":[],"o":{}}');
  });

  it('never conflates falsy values with missing ones', () => {
    expect(canonicalize({ b: false, s: '', n: null, z: 0 })).toBe('{"b":false,"n":null,"s":"","z":0}');
    expect(jsonDeepEqual({ a: 0 }, { a: false })).toBe(false);
    expect(jsonDeepEqual({ a: null }, {})).toBe(false);
  });

  it('rejects values JSON cannot carry and refuses non-finite numbers', () => {
    expect(() => canonicalize({ a: undefined })).toThrow(TypeError);
    expect(() => canonicalize([() => 1])).toThrow(TypeError);
    expect(() => canonicalize(Number.NaN)).toThrow(TypeError);
  });

  it('counts bytes in UTF-8, not characters', () => {
    expect(canonicalByteLength('é')).toBe(4); // two quotes + two 2-byte chars
    expect(utf8ByteLength('😀')).toBe(4);
    expect(utf8ByteLength('a😀é')).toBe(7);
  });

  it('is stable across key order for the same content', () => {
    const first = requestFingerprint({
      requestId: 'r', targetUserId: 't', mode: 'async', persist: false, allowHistoryPull: false,
      issuedAt: 1, dedupEpoch: 'e', data: { b: 1, a: [1, { z: 2, y: 3 }] },
    });
    const second = requestFingerprint({
      dedupEpoch: 'e', issuedAt: 1, data: { a: [1, { y: 3, z: 2 }], b: 1 }, allowHistoryPull: false,
      persist: false, mode: 'async', targetUserId: 't', requestId: 'r',
    });
    expect(first).toBe(second);
    expect(first).not.toContain('token');
  });
});

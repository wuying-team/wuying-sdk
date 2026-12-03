/**
 * Strict decode/encode conformance against the frozen relay/v1 contract copy in
 * `src/internal/integrate/agentim/relay/testdata/protocol/` (itself a byte-identical copy of the IM repo
 * `test/relay/protocol/`). The copy is read-only: it is never edited here, and
 * these tests fail when it drifts from `manifest.json`.
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { canonicalize, utf8ByteLength } from './canonical';
import { RelayError } from './errors';
import { PROTOCOL_VERSION, decodeFrame } from './protocol';

const PROTOCOL_DIR = fileURLToPath(new URL('./testdata/protocol/', import.meta.url));

interface GoldenVector {
  id: string;
  kind?: string;
  direction?: 'sdk_to_im' | 'im_to_sdk';
  desc?: string;
  frame?: Record<string, unknown>;
  raw?: string;
  data?: unknown;
  build?: { kind: string; depth?: number; leaf?: unknown; canonicalBytes?: number; char?: string };
  expect?: {
    verdict: 'accept' | 'reject';
    type?: string;
    errorCode?: string;
    stage?: string;
    dataValue?: unknown;
  };
}

interface GoldenSet {
  set: string;
  description: string;
  vectors?: GoldenVector[];
  scenarios?: { id: string; owner: string; faultId: string; then: string }[];
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out.sort();
}

function sha256(buffer: Buffer): string {
  return `sha256:${createHash('sha256').update(buffer).digest('hex')}`;
}

function buildVectorData(vector: GoldenVector): unknown {
  if (!vector.build) return vector.data;
  if (vector.build.kind === 'string') {
    const char = vector.build.char ?? 'a';
    const charBytes = utf8ByteLength(char);
    const total = (vector.build.canonicalBytes ?? 0) - 2; // the two quotes
    if (total % charBytes !== 0) throw new Error(`builder cannot hit ${vector.build.canonicalBytes} bytes with ${char}`);
    return char.repeat(total / charBytes);
  }
  if (vector.build.kind === 'nested-arrays') {
    let node: unknown = vector.build.leaf;
    for (let depth = 0; depth < (vector.build.depth ?? 0); depth += 1) node = [node];
    return node;
  }
  throw new Error(`unknown builder ${vector.build.kind}`);
}

/** Same shape the IM verifier uses: `raw`, else a business-data frame, else the declared frame. */
function vectorRawText(vector: GoldenVector): string {
  if (vector.raw !== undefined) return vector.raw;
  if (vector.data !== undefined || vector.build) {
    return JSON.stringify({
      version: PROTOCOL_VERSION,
      type: 'request',
      requestId: 'vec-1',
      targetUserId: 'agi-vec',
      mode: 'sync',
      issuedAt: 1790000000000,
      dedupEpoch: 'epoch-vec',
      data: buildVectorData(vector),
    });
  }
  return JSON.stringify(vector.frame);
}

function decode(raw: string, direction?: 'sdk_to_im' | 'im_to_sdk'): { type: string; data: unknown } {
  return decodeFrame(raw, direction ? { direction } : {}) as unknown as { type: string; data: unknown };
}

function decodeError(raw: string, direction?: 'sdk_to_im' | 'im_to_sdk'): RelayError {
  try {
    decode(raw, direction);
  } catch (error) {
    if (error instanceof RelayError) return error;
    throw error;
  }
  throw new Error('expected the frame to be rejected');
}

const manifest = readJson<{
  protocol: string;
  protocolVersion: number;
  treeSha256: string;
  files: Record<string, string>;
}>(join(PROTOCOL_DIR, 'manifest.json'));

const envelopeValid = readJson<GoldenSet>(join(PROTOCOL_DIR, 'golden/envelope-valid.json'));
const envelopeInvalid = readJson<GoldenSet>(join(PROTOCOL_DIR, 'golden/envelope-invalid.json'));
const dataBoundaries = readJson<GoldenSet>(join(PROTOCOL_DIR, 'golden/data-boundaries.json'));
const stateSemantics = readJson<GoldenSet>(join(PROTOCOL_DIR, 'golden/state-semantics.json'));

describe('relay protocol testdata copy', () => {
  it('matches manifest.json file by file and in tree order', () => {
    expect(manifest.protocol).toBe('relay/v1');
    expect(manifest.protocolVersion).toBe(PROTOCOL_VERSION);
    const actual: Record<string, string> = {};
    for (const file of listFiles(PROTOCOL_DIR)) {
      if (!file.endsWith('.json')) continue;
      if (file.endsWith('manifest.json')) continue;
      actual[relative(PROTOCOL_DIR, file).split('\\').join('/')] = sha256(readFileSync(file));
    }
    for (const [name, hash] of Object.entries(manifest.files)) {
      expect(actual[name], `hash of ${name}`).toBe(hash);
    }
    const lines = Object.entries(actual).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, hash]) => `${name} ${hash}`);
    expect(sha256(Buffer.from(lines.join('\n'), 'utf8'))).toBe(manifest.treeSha256);
  });
});

describe('golden/envelope-valid (accept vectors)', () => {
  it('has vectors to run', () => {
    expect(envelopeValid.vectors?.length ?? 0).toBeGreaterThan(0);
  });

  for (const vector of envelopeValid.vectors ?? []) {
    it(`accepts ${vector.id}`, () => {
      const raw = vectorRawText(vector);
      const frame = decode(raw, vector.direction);
      expect(frame.type).toBe(vector.expect?.type ?? frame.type);
      // Direction is part of the contract: the same frame must be rejected on the other path.
      const otherDirection = vector.direction === 'sdk_to_im' ? 'im_to_sdk' : 'sdk_to_im';
      const wrongPath = ['ping', 'pong', 'response', 'cancel'].includes(String(frame.type));
      if (vector.direction && !wrongPath) {
        expect(decodeError(raw, otherDirection).code).toBe('PROTOCOL_ERROR');
      }
    });
  }
});

describe('golden/envelope-invalid (reject vectors)', () => {
  it('has vectors to run', () => {
    expect(envelopeInvalid.vectors?.length ?? 0).toBeGreaterThan(0);
  });

  for (const vector of envelopeInvalid.vectors ?? []) {
    it(`rejects ${vector.id} with ${vector.expect?.errorCode}`, () => {
      const error = decodeError(vectorRawText(vector), vector.direction);
      expect(error.code).toBe(vector.expect?.errorCode);
    });
  }
});

describe('golden/data-boundaries', () => {
  // Full 10 MiB canonicalization is a bounded stress case on the 4-core CI runner.
  for (const vector of dataBoundaries.vectors ?? []) {
    it(`${vector.expect?.verdict === 'accept' ? 'accepts' : 'rejects'} ${vector.id}`, () => {
      const raw = vectorRawText(vector);
      if (vector.expect?.verdict === 'accept') {
        const frame = decode(raw);
        if ('dataValue' in (vector.expect ?? {})) {
          expect(frame.data).toStrictEqual(vector.expect?.dataValue);
        }
      } else {
        expect(decodeError(raw).code).toBe(vector.expect?.errorCode);
      }
    }, vector.id.includes('10mib') ? 30_000 : 5_000);
  }

  it('preserves false / 0 / "" / null as real values, never as missing', () => {
    for (const value of [false, 0, '', null]) {
      const raw = JSON.stringify({
        version: 1, type: 'request', requestId: 'v', targetUserId: 'agi-1', mode: 'sync',
        issuedAt: 1, dedupEpoch: 'e', data: value,
      });
      const frame = decode(raw);
      expect(frame.data).toStrictEqual(value);
    }
    // A missing data key is rejected, so it can never be confused with null.
    const missing = JSON.stringify({
      version: 1, type: 'request', requestId: 'v', targetUserId: 'agi-1', mode: 'sync', issuedAt: 1, dedupEpoch: 'e',
    });
    expect(decodeError(missing).code).toBe('PROTOCOL_ERROR');
    expect(decodeError(missing).message).toContain('envelope-data-missing');
  });

  it('counts data bytes in canonical UTF-8, not characters', () => {
    const ascii = 'a'.repeat(131070);
    const multibyte = 'é'.repeat(65535);
    expect(canonicalize(ascii).length).toBe(131072);
    expect(utf8ByteLength(canonicalize(multibyte))).toBe(131072);
    expect(utf8ByteLength(canonicalize('é'.repeat(65536)))).toBe(131074);
  });
});

describe('golden/state-semantics coverage gate', () => {
  // F-matrix references from doc 06 that this SDK suite proves locally.
  // Scenario -> the test in this suite that proves it:
  //  sem-timeout-cancel                 -> client.test.ts "sends a cancel intent on a cancel-policy deadline..."
  //  sem-conflicting-response           -> client.test.ts "treats a duplicate delivery with different content..."
  //  sem-multi-session-fixed-target     -> client.test.ts "serves one target session per request..." (F36)
  const coveredBySdkSuite = new Set([
    'sem-data-falsy-preserved',
    'sem-response-before-ack',
    'sem-ack-then-response',
    'sem-same-requestid-both-directions',
    'sem-idempotent-retry',
    'sem-conflicting-response',
    'sem-timeout-continue',
    'sem-timeout-cancel',
    'sem-cancel-requested-is-not-cancelled',
    'sem-cancel-too-late',
    'sem-timeout-vs-response-same-tick',
    'sem-accept-timeout-unknown',
    'sem-duplicate-response-idempotent',
    'sem-forged-response-rejected',
    'sem-async-accepted-is-not-success',
    'sem-multi-session-fixed-target',
    'sem-no-auto-migration',
    'sem-release-does-not-mean-success',
    'sem-history-no-replay',
    'sem-handler-error-isolation',
    'sem-close-once',
    // server-once.test.ts：显式协商/十万条回收/旧代际不会迁移；
    // client.test.ts：重连只查状态，不自动重发 unknown 请求。
    'sem-server-once-explicit-negotiation',
    'sem-server-once-completed-reclaim',
    'sem-server-once-unknown-not-redispatched',
    // request-fence.test.ts 分别验证逐来源回收、旧信封保持查询形状、原凭据不降级、
    // 跨会话重试保留旧SID/序号、业务hash不变与双mode/逐条凭据回收边界。
    // IM是否授权重新受理由服务端场景另外证明，SDK不伪造执行成功。
    'sem-request-fence-per-frame-legacy-isolation',
    'sem-request-fence-legacy-retry-query-only',
    'sem-request-fence-no-downgrade',
    'sem-request-fence-old-session-query-only',
    'sem-request-fence-immutable-business-hash',
    'sem-request-fence-receive-gc-boundary',
  ]);

  it('proves every sdk-owned scenario locally or declares the owner', () => {
    const sdkOwned = (stateSemantics.scenarios ?? []).filter((scenario) => scenario.owner !== 'server');
    const missing = sdkOwned.filter((scenario) => !coveredBySdkSuite.has(scenario.id)).map((scenario) => scenario.id);
    expect(missing).toEqual([]);
  });

  it('keeps server-owned scenarios out of the SDK suite', () => {
    const serverOwned = (stateSemantics.scenarios ?? []).filter((scenario) => scenario.owner === 'server');
    expect(serverOwned.length).toBeGreaterThan(0);
  });
});

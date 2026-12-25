/**
 * Strict codec tests: canonical JSON/hash vectors shared with the Go SDK,
 * duplicate-key/unknown-field/identity rejection, seq joints and size limits.
 */

import { describe, expect, it } from 'vitest';
import { canonicalHash, canonicalize } from './canonical';
import { AgMessageError } from './errors';
import {
  decodeFrame, encodeClientFrame, isSeq, nextSeq, validateBusinessData,
} from './protocol';
import type { AgMessageFrame, PublishFrame } from './protocol';

function reject(text: string, direction: 'sdk_to_im' | 'im_to_sdk' = 'sdk_to_im'): AgMessageError {
  try {
    decodeFrame(text, { direction });
  } catch (error) {
    if (error instanceof AgMessageError) return error;
    throw error;
  }
  throw new Error('expected decodeFrame to reject');
}

describe('canonical JSON and payload hash', () => {
  it('matches the frozen Go/Java golden vectors', () => {
    expect(canonicalize({ b: 1, a: 'x' })).toBe('{"a":"x","b":1}');
    expect(canonicalHash({ b: 1, a: 'x' }))
      .toBe('sha256:cdab067e9f3beb32d1252cfd63e492592fecbf591b0d08cadb24bb17f3864246');
    const nested = { type: 'entity_upsert', data_msg: { z: [1, 2, 3], a: null } };
    expect(canonicalize(nested)).toBe('{"data_msg":{"a":null,"z":[1,2,3]},"type":"entity_upsert"}');
    expect(canonicalHash(nested))
      .toBe('sha256:4c910d533fdf25bbfb32ada17dab792ea3f2a7ebb72d42915f35f3f472b5a86b');
  });

  it('formats numbers with ECMAScript/JCS rules', () => {
    expect(canonicalize({ x: 2e-3 })).toBe('{"x":0.002}');
    expect(canonicalize({ x: 1e30 })).toBe('{"x":1e+30}');
    expect(canonicalize({ x: -0 })).toBe('{"x":0}');
    expect(canonicalize({ s: '\u20ac' })).toBe('{"s":"€"}');
  });

  it('rejects values JSON cannot carry', () => {
    expect(() => canonicalize({ x: Number.NaN })).toThrow();
    expect(() => canonicalize({ x: Number.POSITIVE_INFINITY })).toThrow();
  });
});

describe('strict frame decode', () => {
  it('accepts the frozen agmsg vectors', () => {
    const vectors: Array<[string, string, 'sdk_to_im' | 'im_to_sdk']> = [
      ['hello', '{"t":"hello","v":1,"clientInstanceId":"inst-1","capability":"virtual_group_v1","runForm":"agent_gateway","auth":{"token":"token-redacted-value"}}', 'sdk_to_im'],
      ['publish', '{"t":"publish","frameId":"f-1","groupId":"agv_abc","conversationId":"agc_def","clientMessageId":"c-1","deliveryClass":"durable","data":{"type":"entity_upsert","data_msg":{}}}', 'sdk_to_im'],
      ['delivery', '{"t":"delivery","groupId":"agv_abc","messageId":"sm-1","clientMessageId":"c-1","senderUserId":"u-1","deliveryClass":"durable","seq":"7","data":{"type":"entity_upsert"}}', 'im_to_sdk'],
      ['delivery', '{"t":"delivery","groupId":"agv_abc","messageId":"sm-1","clientMessageId":"c-1","senderUserId":"u-1","deliveryClass":"transient","seq":null,"data":{"type":"entity_upsert"}}', 'im_to_sdk'],
      ['publish_result', '{"t":"publish_result","frameId":"f-1","groupId":"agv_abc","conversationId":"agc_def","clientMessageId":"c-1","serverMessageId":"sm-2","deliveryClass":"transient","seq":null,"persisted":false,"state":"accepted"}', 'im_to_sdk'],
      ['history_page', '{"t":"history_page","frameId":"f-2","groupId":"agv_abc","snapshotMaxSeq":"7","nextAfterSeq":"7","more":false,"records":[{"seq":"7","messageId":"sm-1","clientMessageId":"c-1","senderUserId":"u-1","data":{"type":"entity_upsert"}}]}', 'im_to_sdk'],
      ['error', '{"t":"error","frameId":"f-1","code":"NOT_VIRTUAL_GROUP_MEMBER","message":"not a member","retryable":false,"clientMessageId":"c-1"}', 'im_to_sdk'],
    ];
    for (const [type, raw, direction] of vectors) {
      expect(decodeFrame(raw, { direction }).t).toBe(type);
    }
  });

  it('validates optional role/receive negotiation without changing legacy frames', () => {
    const legacy = { t: 'hello', v: 1, clientInstanceId: 'install', capability: 'virtual_group_v1', runForm: 'web', auth: { token: 'test' } };
    expect(decodeFrame(JSON.stringify(legacy), { direction: 'sdk_to_im' }).t).toBe('hello');
    expect(decodeFrame(JSON.stringify({ ...legacy, identityKind: 'human', receiveGroupMessages: true }), { direction: 'sdk_to_im' }).t).toBe('hello');
    for (const options of [
      { identityKind: 'human' }, { receiveGroupMessages: false },
      { identityKind: 'machine', receiveGroupMessages: false },
      { identityKind: 'desktop', receiveGroupMessages: null },
    ]) {
      expect(reject(JSON.stringify({ ...legacy, ...options })).code).toBe('INVALID_ARGUMENT');
    }
  });

  it('rejects duplicate keys, trailing content and deep nesting', () => {
    expect(reject('{"t":"publish","t":"ping","tsMs":1}').code).toBe('INVALID_ARGUMENT');
    expect(reject('{"t":"ping","tsMs":1} trailing').code).toBe('INVALID_ARGUMENT');
    let deep = '{"type":"x"}';
    for (let i = 0; i < 70; i += 1) deep = `{"a":${deep}}`;
    expect(reject(deep).code).toBe('INVALID_ARGUMENT');
  });

  it('rejects unknown top-level fields and client-supplied identity fields', () => {
    expect(reject('{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","surprise":1,"data":{"type":"t"}}').code)
      .toBe('INVALID_ARGUMENT');
    const identity = reject('{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","senderUserId":"u-evil","data":{"type":"t"}}');
    expect(identity.code).toBe('INVALID_ARGUMENT');
    expect(identity.message).toContain('senderUserId');
    expect(reject('{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","role":"owner","data":{"type":"t"}}').code)
      .toBe('INVALID_ARGUMENT');
  });

  it('enforces the publish id/data/class joints', () => {
    expect(reject('{"t":"publish","frameId":"f","clientMessageId":"c","deliveryClass":"durable","data":{"type":"t"}}').code)
      .toBe('INVALID_ARGUMENT');
    expect(reject('{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"payload":1}}').code)
      .toBe('INVALID_ARGUMENT');
    expect(reject('{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"other","data":{"type":"t"}}').code)
      .toBe('INVALID_ARGUMENT');
    expect(reject('{"t":"publish","frameId":"f","groupId":"bad","clientMessageId":"c","deliveryClass":"durable","data":{"type":"t"}}').code)
      .toBe('INVALID_ARGUMENT');
  });

  it('enforces the transient/durable seq joints', () => {
    expect(reject('{"t":"delivery","groupId":"agv_a","messageId":"m","clientMessageId":"c","senderUserId":"u","deliveryClass":"transient","seq":"7","data":{"type":"t"}}').code)
      .toBe('INVALID_ARGUMENT');
    expect(reject('{"t":"delivery","groupId":"agv_a","messageId":"m","clientMessageId":"c","senderUserId":"u","deliveryClass":"durable","seq":null,"data":{"type":"t"}}').code)
      .toBe('INVALID_ARGUMENT');
    expect(reject('{"t":"publish_result","frameId":"f","groupId":"agv_a","clientMessageId":"c","serverMessageId":"s","deliveryClass":"durable","seq":null,"persisted":false,"state":"persisted"}').code)
      .toBe('INVALID_ARGUMENT');
    expect(reject('{"t":"publish_result","frameId":"f","groupId":"agv_a","clientMessageId":"c","serverMessageId":"s","deliveryClass":"transient","seq":null,"persisted":true,"state":"accepted"}').code)
      .toBe('INVALID_ARGUMENT');
  });

  it('rejects unsupported versions and unknown closed-set error codes', () => {
    const version = reject('{"t":"hello","v":2,"clientInstanceId":"i","capability":"virtual_group_v1","runForm":"web","auth":{"token":"t"}}');
    expect(version.code).toBe('UNSUPPORTED_VERSION');
    expect(reject('{"t":"error","code":"MADE_UP","retryable":false}', 'im_to_sdk').code).toBe('INVALID_ARGUMENT');
  });

  it('enforces the frame and data byte limits', () => {
    const frame = `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"type":"t","pad":"${'x'.repeat(262200)}"}}`;
    expect(reject(frame).code).toBe('DATA_TOO_LARGE');
    expect(() => validateBusinessData({ type: 't', pad: 'x'.repeat(262144) })).toThrow(/DATA_TOO_LARGE|262144/);
    expect(() => validateBusinessData({ type: 't', pad: 'x'.repeat(100) })).not.toThrow();
  });

  it('enforces frame direction', () => {
    expect(reject('{"t":"welcome","v":1,"sessionId":"s","userId":"u","platformId":1,"serverTimeMs":1,"capability":"virtual_group_v1"}', 'sdk_to_im').code)
      .toBe('INVALID_ARGUMENT');
    expect(reject('{"t":"hello","v":1,"clientInstanceId":"i","capability":"virtual_group_v1","runForm":"web","auth":{"token":"t"}}', 'im_to_sdk').code)
      .toBe('INVALID_ARGUMENT');
  });

  it('re-validates frames on encode', () => {
    const frame: PublishFrame = {
      t: 'publish', frameId: 'f', groupId: 'agv_a', clientMessageId: 'c', deliveryClass: 'durable', data: { type: 't' },
    };
    expect(JSON.parse(encodeClientFrame(frame)).t).toBe('publish');
    const forged = { ...frame, senderUserId: 'u' } as unknown as PublishFrame;
    expect(() => encodeClientFrame(forged)).toThrow(AgMessageError);
    expect(isSeq('0')).toBe(true);
    expect(isSeq('9007199254740993')).toBe(true);
    expect(isSeq('x')).toBe(false);
    expect(nextSeq('9')).toBe('10');
  });

  it('never loses precision on large decimal seqs', () => {
    const parsed = decodeFrame(
      '{"t":"delivery","groupId":"agv_a","messageId":"m","clientMessageId":"c","senderUserId":"u","deliveryClass":"durable","seq":"18446744073709551615","data":{"type":"t"}}',
      { direction: 'im_to_sdk' },
    ) as AgMessageFrame;
    expect(parsed.t).toBe('delivery');
    expect(nextSeq('18446744073709551614')).toBe('18446744073709551615');
  });
});

describe('stream replay_v1 wire codec', () => {
  const streamMeta = { id: 's-1', phase: 'delta', seq: '2', issuedAtMs: 1_790_000_000_000 };

  it('accepts streamMode negotiation on hello/welcome and stream metadata on transient frames', () => {
    const hello = {
      t: 'hello', v: 1, clientInstanceId: 'install', capability: 'virtual_group_v1', runForm: 'web',
      auth: { token: 'test' }, streamMode: 'replay_v1',
    };
    expect(decodeFrame(JSON.stringify(hello), { direction: 'sdk_to_im' }).t).toBe('hello');

    const publish = {
      t: 'publish', frameId: 'f-1', groupId: 'agv_a', clientMessageId: 'c-1',
      deliveryClass: 'transient', data: { type: 't' }, stream: streamMeta,
    };
    expect(decodeFrame(JSON.stringify(publish), { direction: 'sdk_to_im' }).t).toBe('publish');

    const delivery = {
      t: 'delivery', groupId: 'agv_a', messageId: 'm-1', clientMessageId: 'c-1', senderUserId: 'u-1',
      deliveryClass: 'transient', seq: null, data: { type: 't' }, stream: { ...streamMeta, phase: 'start', seq: '1' },
    };
    expect(decodeFrame(JSON.stringify(delivery), { direction: 'im_to_sdk' }).t).toBe('delivery');

    const result = {
      t: 'publish_result', frameId: 'f-1', groupId: 'agv_a', clientMessageId: 'c-1', serverMessageId: 'sm-1',
      deliveryClass: 'transient', seq: null, persisted: false, state: 'accepted', stream: streamMeta,
    };
    expect(decodeFrame(JSON.stringify(result), { direction: 'im_to_sdk' }).t).toBe('publish_result');

    // Legacy frames without any stream fields stay byte-identical.
    const legacy: PublishFrame = {
      t: 'publish', frameId: 'f-1', groupId: 'agv_a', clientMessageId: 'c-1',
      deliveryClass: 'transient', data: { type: 't' },
    };
    expect(encodeClientFrame(legacy)).toBe(JSON.stringify(legacy));
  });

  it('rejects a wrong streamMode value and stream metadata on durable class', () => {
    const hello = {
      t: 'hello', v: 1, clientInstanceId: 'install', capability: 'virtual_group_v1', runForm: 'web',
      auth: { token: 'test' }, streamMode: 'replay_v2',
    };
    expect(reject(JSON.stringify(hello)).code).toBe('INVALID_ARGUMENT');

    const durable = {
      t: 'publish', frameId: 'f-1', groupId: 'agv_a', clientMessageId: 'c-1',
      deliveryClass: 'durable', data: { type: 't' }, stream: streamMeta,
    };
    expect(reject(JSON.stringify(durable)).code).toBe('INVALID_ARGUMENT');
  });

  it('enforces stream id, phase/seq invariant and the seq ceiling', () => {
    const base = {
      t: 'publish', frameId: 'f-1', groupId: 'agv_a', clientMessageId: 'c-1',
      deliveryClass: 'transient', data: { type: 't' },
    };
    const bads = [
      { ...streamMeta, id: 'bad id' },
      { ...streamMeta, id: '' },
      { ...streamMeta, id: 'a'.repeat(129) },
      { ...streamMeta, phase: 'middle' },
      { ...streamMeta, phase: 'start', seq: '2' },
      { ...streamMeta, phase: 'delta', seq: '1' },
      { ...streamMeta, phase: 'delta', seq: '0' },
      { ...streamMeta, phase: 'delta', seq: '9007199254740992' },
      { ...streamMeta, phase: 'delta', seq: '2.5' },
      { ...streamMeta, issuedAtMs: 0 },
      { ...streamMeta, issuedAtMs: 1.5 },
      { ...streamMeta, extra: true },
    ];
    for (const stream of bads) {
      expect(reject(JSON.stringify({ ...base, stream })).code).toBe('INVALID_ARGUMENT');
    }
    const ok = { ...streamMeta, phase: 'start', seq: '1' };
    expect(decodeFrame(JSON.stringify({ ...base, stream: ok }), { direction: 'sdk_to_im' }).t).toBe('publish');
  });
});

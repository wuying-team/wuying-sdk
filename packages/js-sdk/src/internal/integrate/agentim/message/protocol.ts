/**
 * Strict agmsg/v1 frame codec.
 *
 * This module is the single enforcement point of the frozen wire contract
 * `test/agmsg/protocol/CONTRACT.md`:
 *
 *  - every frame is one UTF-8 JSON object carrying `t`;
 *  - duplicate JSON keys, unknown top-level fields, nesting deeper than 64,
 *    non-finite numbers, unsafe integer literals and lone surrogates are
 *    rejected instead of normalized;
 *  - `seq` is always a decimal string; transient frames carry exactly `null`;
 *  - a client frame carrying `senderUserId`/`originSessionId`/`platformId`/`role`
 *    is rejected: identity is derived from the verified token only;
 *  - `data` must be a JSON object with a non-empty string `type` and at most
 *    32768 canonical-JSON UTF-8 bytes; a full frame is at most 204800 bytes
 *    (200 KiB).
 *
 * The decoder is the receiver's view: when a direction is given it enforces
 * the frame direction so a peer can never feed a client-originated frame back
 * as a server frame (or the other way round).
 */

import { canonicalByteLength, canonicalize, utf8ByteLength } from './canonical';
import { validateClientInfo, type ClientInfo } from '../client-info';
import { AgMessageError, agMessageError } from './errors';
import type {
  AgMessageErrorCode, DeliveryClass, JSONValue, StreamPhase,
} from './types';
import { AGMSG_ERROR_CODES } from './types';

/** Frozen protocol constants, byte-for-byte mirrors of `pkg/common/agmsgconst`. */
export const PROTOCOL_VERSION = 1;
export const CAPABILITY_VIRTUAL_GROUP = 'virtual_group_v1';
export const WS_PATH = '/agmsg/v1/ws';
export const CONTROL_RELAY_WS_PATH = '/relay/v1/ws';
export const RUN_FORM_WEB = 'web';
export const RUN_FORM_AGENT_GATEWAY = 'agent_gateway';
export const RUN_FORM_MIND_CENTER = 'mindcenter';

export const GROUP_ID_PREFIX = 'agv_';
export const CONVERSATION_ID_PREFIX = 'agc_';
export const GROUP_TYPE = 1002;
export const CONVERSATION_TYPE = 1002;

export const AGMSG_DEFAULTS = {
  dataBytes: 262144,
  frameBytes: 524288,
  maxDepth: 64,
  requestIdMaxBytes: 128,
  clientMessageIdMaxBytes: 128,
  helloWaitMs: 5000,
  heartbeatMs: 15000,
  presenceLeaseMs: 45000,
  writeTimeoutMs: 5000,
  outboundQueueFrames: 128,
  outboundQueueBytes: 4 * 1024 * 1024,
  maxOutstandingPerConn: 64,
  historyPageDefaultLimit: 20,
  historyPageMaxLimit: 500,
  memberListDefaultLimit: 50,
  memberListMaxLimit: 200,
  reconnectInitialBackoffMs: 500,
  reconnectMaxBackoffMs: 30000,
} as const;

export const DEFAULT_PUBLISH_DATA_BYTES = 32768;
export const DRAIN_MODE_V1 = 'v1';
export const STREAM_BATCH_MODE_ORDERED_V1 = 'ordered_v1';
export const STREAM_BATCH_OPERATION = 'stream_batch_publish_v1';
export const DATA_LIMIT_MODE_256K_V1 = '256k_v1';
export const STREAM_BATCH_MAX_ITEMS = 32;
export const STREAM_BATCH_LEGACY_CUTOFF_BYTES = 160 * 1024;
export const STREAM_BATCH_EXPANDED_CUTOFF_BYTES = 448 * 1024;

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const SEQ_PATTERN = /^[0-9]{1,20}$/;

/* -------------------------------------------------------------------------- */
/* Stream replay mode (Wire v1, additive; absent = exact legacy behavior)      */
/* -------------------------------------------------------------------------- */

export const STREAM_MODE_REPLAY_V1 = 'replay_v1';

/* -------------------------------------------------------------------------- */
/* Durable ordered batch mode (additive; absent = exact legacy behavior)      */
/* -------------------------------------------------------------------------- */

/** 机器durable有序批量协商值；只有已验证 identityKind='desktop' 可协商。 */
export const DURABLE_BATCH_MODE_ORDERED_V1 = 'ordered_v1';
/** 批量发送复用现有 call 帧的闭集operation；人端不会自动使用。 */
export const DURABLE_BATCH_OPERATION = 'durable_batch_publish_v1';
export const STREAM_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const STREAM_SEQ_PATTERN = /^[1-9][0-9]{0,15}$/;
/** Largest stream seq: 2^53-1, the frozen wire bound. */
export const STREAM_SEQ_MAX = 9007199254740991;
export const STREAM_PHASES: readonly StreamPhase[] = ['start', 'delta', 'end'];

/** Frozen stream bounds from the contract; the Gateway stays authoritative. */
export const STREAM_DEFAULTS = {
  /** Server retention window, NOT a client send cap: long streams keep sending; old seqs fall out of replay. */
  packetsPerStream: 2000,
  /** Server retention window in bytes, NOT a client send cap. */
  streamDataBytes: 8 * 1024 * 1024,
  idleTtlMs: 3600000,
  futureToleranceMs: 30000,
  packetValidityMs: 3600000,
  historyDefaultLimit: 20,
  historyMaxRecords: 100,
} as const;

export const FRAME_TYPES = [
	'group_changed',
  'hello', 'welcome', 'ping', 'pong', 'publish', 'publish_result', 'delivery',
  'history_get', 'history_page', 'publish_state_get', 'call', 'call_result', 'error', 'drain',
] as const;
export type FrameType = typeof FRAME_TYPES[number];

export type FrameDirection = 'sdk_to_im' | 'im_to_sdk';

export const FRAME_DIRECTIONS: Record<FrameType, readonly FrameDirection[]> = {
  group_changed: ['im_to_sdk'],
  hello: ['sdk_to_im'],
  welcome: ['im_to_sdk'],
  ping: ['sdk_to_im', 'im_to_sdk'],
  pong: ['sdk_to_im', 'im_to_sdk'],
  publish: ['sdk_to_im'],
  publish_result: ['im_to_sdk'],
  delivery: ['im_to_sdk'],
  history_get: ['sdk_to_im'],
  history_page: ['im_to_sdk'],
  publish_state_get: ['sdk_to_im'],
  call: ['sdk_to_im'],
  call_result: ['im_to_sdk'],
  error: ['im_to_sdk'],
  drain: ['im_to_sdk'],
};

export const DELIVERY_CLASSES: readonly DeliveryClass[] = ['durable', 'transient'];

export const CALL_OPERATIONS = [
  // 最近群为新增只读操作，旧ID游标列群保留；仍拒绝闭集之外的任意operation。
  'create_virtual_group', 'get_virtual_group', 'list_virtual_groups', 'list_recent_virtual_groups', 'add_members',
  'remove_members', 'list_members', 'update_profile', 'close',
  // 群目录按需分页/批读/增量变化；均为只读，不改变旧call语义。
  'list_virtual_groups_v1', 'get_virtual_groups_v1', 'list_group_changes_v1', 'resolve_virtual_group_v1',
  // 流式补拉为只读操作；只读集合，不进入CALL_WRITE_OPERATIONS，无proof。
  'stream_list', 'stream_state', 'stream_history',
  // 流式有序批量发布与机器durable有序批量；复用call传输。
  STREAM_BATCH_OPERATION,
  DURABLE_BATCH_OPERATION,
] as const;
export type CallOperation = typeof CALL_OPERATIONS[number];

/** Management write operations; proof is mandatory for these (CONTRACT.md §2.6). */
export const CALL_WRITE_OPERATIONS: readonly CallOperation[] = [
  'create_virtual_group', 'add_members', 'remove_members', 'update_profile', 'close',
];

/** Group status values (`ag_state`). */
export const GROUP_STATUS = {
  preparing: 'preparing',
  ready: 'ready',
  closing: 'closing',
  closed: 'closed',
} as const;

export const ERROR_CODES: ReadonlySet<string> = new Set(AGMSG_ERROR_CODES);

/* -------------------------------------------------------------------------- */
/* Frame shapes                                                                */
/* -------------------------------------------------------------------------- */

export interface HelloFrame {
	groupSyncMode?: 'on_demand';
	clientInfo?: ClientInfo;
  identityKind?: 'human' | 'desktop';
  receiveGroupMessages?: boolean;
  /** Stream replay negotiation; only sent by explicitly stream-enabled SDKs. */
  streamMode?: 'replay_v1';
  /** 机器durable有序批量协商；只随 identityKind='desktop' 发送。 */
  durableBatchMode?: 'ordered_v1';
  drainMode?: 'v1';
  streamBatchMode?: 'ordered_v1';
  dataLimitMode?: '256k_v1';
  t: 'hello';
  v: 1;
  clientInstanceId: string;
  capability: 'virtual_group_v1';
  runForm: 'web' | 'agent_gateway' | 'mindcenter';
  auth: { token: string; userId?: string; platformId?: number };
}

export interface WelcomeFrame {
	/** 仅ordered_v1由服务端验签身份对应ex.wyId回显，不由调用方声明。 */
	durableBatchOwnerUserId?: string;
	groupSyncMode?: 'on_demand';
  identityKind?: 'human' | 'desktop';
  receiveGroupMessages?: boolean;
  /** Echo of the negotiated stream mode; absent means streaming is not available. */
  streamMode?: 'replay_v1';
  /** 服务端对有序批量协商的明确回显；缺失表示该连接不支持批量。 */
  durableBatchMode?: 'ordered_v1';
  drainMode?: 'v1';
  streamBatchMode?: 'ordered_v1';
  dataLimitMode?: '256k_v1';
  maxPublishDataBytes?: number;
  t: 'welcome';
  v: 1;
  sessionId: string;
  userId: string;
  platformId: number;
  clientType?: string;
  serverTimeMs: number;
  capability: 'virtual_group_v1';
  runForm?: string;
}

export interface PingFrame { t: 'ping'; tsMs: number }
export interface PongFrame { t: 'pong'; tsMs: number }
export interface PingLikeFrame { t: 'ping' | 'pong'; tsMs: number }

/** Stream replay metadata; only valid on transient publish/publish_result/delivery. */
export interface StreamMetadataWire {
  id: string;
  phase: StreamPhase;
  /** Decimal string from 1, contiguous per stream. */
  seq: string;
  issuedAtMs: number;
}

export interface PublishFrame {
  t: 'publish';
  frameId: string;
  groupId?: string;
  conversationId?: string;
  clientMessageId: string;
  deliveryClass: DeliveryClass;
  data: JSONValue;
  stream?: StreamMetadataWire;
}

export interface PublishResultFrame {
  t: 'publish_result';
  frameId: string;
  groupId?: string;
  conversationId?: string;
  clientMessageId: string;
  serverMessageId: string;
  deliveryClass: DeliveryClass;
  seq: string | null;
  persisted: boolean;
  state: 'persisted' | 'accepted' | 'internal' | 'unknown';
  stream?: StreamMetadataWire;
}

export interface DeliveryFrame {
  t: 'delivery';
  groupId: string;
  messageId: string;
  clientMessageId: string;
  senderUserId: string;
  deliveryClass: DeliveryClass;
  seq: string | null;
  data: JSONValue;
  /** Stream replay metadata; top-level `seq` stays null, `stream.seq` is a pull ordinal. */
  stream?: StreamMetadataWire;
}

export interface HistoryGetFrame {
  t: 'history_get';
  frameId: string;
  groupId: string;
  afterSeq: string;
  maxRecords?: number;
}

export interface HistoryRecordWire {
  seq: string;
  messageId: string;
  clientMessageId?: string;
  senderUserId: string;
  data: JSONValue;
}

export interface HistoryPageFrame {
  t: 'history_page';
  frameId: string;
  groupId: string;
  snapshotMaxSeq: string;
  nextAfterSeq: string;
  more: boolean;
  records: HistoryRecordWire[];
}

export interface PublishStateGetFrame {
  t: 'publish_state_get';
  frameId: string;
  groupId?: string;
  clientMessageId: string;
}

export interface ControllerProofWire {
  controller: string;
  issuedAtMs: number;
  nonce: string;
  signature: string;
}

export interface CallFrame {
  t: 'call';
  frameId: string;
  operation: CallOperation;
  request: { [key: string]: JSONValue };
  proof?: ControllerProofWire;
}

export interface CallResultFrame {
  t: 'call_result';
  frameId: string;
  operation: CallOperation;
  result: { [key: string]: JSONValue };
}

export interface ErrorFrame {
  t: 'error';
  frameId?: string;
  code: AgMessageErrorCode | string;
  message?: string;
  retryable: boolean;
  clientMessageId?: string;
}

export interface DrainFrame {
  t: 'drain';
  reason: string;
  jitterMinMs?: number;
  jitterMaxMs?: number;
}

export type AgMessageClientFrame = HelloFrame | PingFrame | PongFrame | PublishFrame | HistoryGetFrame
  | PublishStateGetFrame | CallFrame;
export type AgMessageServerFrame = WelcomeFrame | PingFrame | PongFrame | PublishResultFrame | DeliveryFrame
  | import('./on-demand').GroupChange
  | HistoryPageFrame | CallResultFrame | ErrorFrame | DrainFrame;

export type AgMessageFrame = AgMessageClientFrame | AgMessageServerFrame;

/* -------------------------------------------------------------------------- */
/* Scalar helpers                                                              */
/* -------------------------------------------------------------------------- */

function isKnownFrameType(value: string): value is FrameType {
  return (FRAME_TYPES as readonly string[]).includes(value);
}

export function isVirtualGroupId(id: string): boolean {
  return id.length > GROUP_ID_PREFIX.length && id.startsWith(GROUP_ID_PREFIX);
}

export function isVirtualConversationId(id: string): boolean {
  return id.length > CONVERSATION_ID_PREFIX.length && id.startsWith(CONVERSATION_ID_PREFIX);
}

export function isSeq(value: unknown): value is string {
  return typeof value === 'string' && SEQ_PATTERN.test(value);
}

export function compareSeq(a: string, b: string): number {
  if (a === b) return 0;
  return BigInt(a) < BigInt(b) ? -1 : 1;
}

export function nextSeq(seq: string): string {
  return (BigInt(seq) + 1n).toString();
}

/* -------------------------------------------------------------------------- */
/* Strict JSON parsing                                                         */
/* -------------------------------------------------------------------------- */

function fail(code: AgMessageErrorCode, message: string): never {
  throw agMessageError(code, `agmsg frame rejected: ${message}`);
}

/**
 * Strict JSON parse used before any frame interpretation.
 *
 * Rejections: duplicate keys / invalid syntax / trailing content / depth > 64
 * and any non-finite number or unsafe integer literal.
 */
export function strictParseJson(text: string): JSONValue {
  let i = 0;

  const ws = (): void => {
    while (i < text.length) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i += 1;
      else break;
    }
  };

  const expectChar = (c: string): void => {
    if (text[i] !== c) fail('INVALID_ARGUMENT', `expected ${c} at ${i}`);
    i += 1;
  };

  function parseString(): string {
    expectChar('"');
    let out = '';
    for (;;) {
      if (i >= text.length) fail('INVALID_ARGUMENT', 'unterminated string');
      const c = text[i];
      if (c === '"') {
        i += 1;
        return out;
      }
      if (c === '\\') {
        i += 1;
        const esc = text[i];
        i += 1;
        switch (esc) {
          case '"': out += '"'; break;
          case '\\': out += '\\'; break;
          case '/': out += '/'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'u': {
            const hex = text.slice(i, i + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('INVALID_ARGUMENT', `bad \\u escape at ${i}`);
            i += 4;
            const code = parseInt(hex, 16);
            if (code >= 0xd800 && code <= 0xdbff) {
              if (text[i] !== '\\' || text[i + 1] !== 'u') fail('INVALID_ARGUMENT', 'lone high surrogate');
              const hex2 = text.slice(i + 2, i + 6);
              if (!/^[0-9a-fA-F]{4}$/.test(hex2)) fail('INVALID_ARGUMENT', 'bad surrogate escape');
              const low = parseInt(hex2, 16);
              if (low < 0xdc00 || low > 0xdfff) fail('INVALID_ARGUMENT', 'unpaired surrogate');
              i += 6;
              out += String.fromCodePoint(((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000);
            } else if (code >= 0xdc00 && code <= 0xdfff) {
              fail('INVALID_ARGUMENT', 'lone low surrogate');
            } else {
              out += String.fromCharCode(code);
            }
            break;
          }
          default:
            fail('INVALID_ARGUMENT', `bad escape \\${esc}`);
        }
        continue;
      }
      if (c.charCodeAt(0) < 0x20) fail('INVALID_ARGUMENT', 'raw control character in string');
      out += c;
      i += 1;
    }
  }

  function parseNumber(): number {
    const start = i;
    if (text[i] === '-') i += 1;
    if (text[i] === '0') {
      i += 1;
    } else if (text[i] >= '1' && text[i] <= '9') {
      while (text[i] >= '0' && text[i] <= '9') i += 1;
    } else {
      fail('INVALID_ARGUMENT', `bad number at ${start}`);
    }
    let integerLiteral = true;
    if (text[i] === '.') {
      integerLiteral = false;
      i += 1;
      if (!(text[i] >= '0' && text[i] <= '9')) fail('INVALID_ARGUMENT', 'missing fraction digits');
      while (text[i] >= '0' && text[i] <= '9') i += 1;
    }
    if (text[i] === 'e' || text[i] === 'E') {
      integerLiteral = false;
      i += 1;
      if (text[i] === '+' || text[i] === '-') i += 1;
      if (!(text[i] >= '0' && text[i] <= '9')) fail('INVALID_ARGUMENT', 'missing exponent digits');
      while (text[i] >= '0' && text[i] <= '9') i += 1;
    }
    const token = text.slice(start, i);
    const value = Number(token);
    if (!Number.isFinite(value)) fail('INVALID_ARGUMENT', `non-finite number ${token}`);
    if (integerLiteral && !Number.isSafeInteger(value)) {
      fail('INVALID_ARGUMENT', `integer literal ${token} is outside the safe range; use a decimal string`);
    }
    return value;
  }

  function parseObject(level: number): { [key: string]: JSONValue } {
    if (level > AGMSG_DEFAULTS.maxDepth) fail('INVALID_ARGUMENT', `JSON nesting exceeds ${AGMSG_DEFAULTS.maxDepth}`);
    expectChar('{');
    const out: { [key: string]: JSONValue } = {};
    const seen = new Set<string>();
    ws();
    if (text[i] === '}') {
      i += 1;
      return out;
    }
    for (;;) {
      ws();
      const key = parseString();
      if (seen.has(key)) fail('INVALID_ARGUMENT', `duplicate JSON key ${key}`);
      seen.add(key);
      ws();
      expectChar(':');
      out[key] = parseValue(level + 1);
      ws();
      if (text[i] === ',') {
        i += 1;
        continue;
      }
      if (text[i] === '}') {
        i += 1;
        return out;
      }
      fail('INVALID_ARGUMENT', `expected , or } at ${i}`);
    }
  }

  function parseArray(level: number): JSONValue[] {
    if (level > AGMSG_DEFAULTS.maxDepth) fail('INVALID_ARGUMENT', `JSON nesting exceeds ${AGMSG_DEFAULTS.maxDepth}`);
    expectChar('[');
    const out: JSONValue[] = [];
    ws();
    if (text[i] === ']') {
      i += 1;
      return out;
    }
    for (;;) {
      out.push(parseValue(level + 1));
      ws();
      if (text[i] === ',') {
        i += 1;
        continue;
      }
      if (text[i] === ']') {
        i += 1;
        return out;
      }
      fail('INVALID_ARGUMENT', `expected , or ] at ${i}`);
    }
  }

  function parseValue(level: number): JSONValue {
    ws();
    const c = text[i];
    if (c === '{') return parseObject(level);
    if (c === '[') return parseArray(level);
    if (c === '"') return parseString();
    if (c === 't') {
      if (text.slice(i, i + 4) !== 'true') fail('INVALID_ARGUMENT', 'invalid literal');
      i += 4;
      return true;
    }
    if (c === 'f') {
      if (text.slice(i, i + 5) !== 'false') fail('INVALID_ARGUMENT', 'invalid literal');
      i += 5;
      return false;
    }
    if (c === 'n') {
      if (text.slice(i, i + 4) !== 'null') fail('INVALID_ARGUMENT', 'invalid literal');
      i += 4;
      return null;
    }
    return parseNumber();
  }

  const value = parseValue(1);
  ws();
  if (i !== text.length) fail('INVALID_ARGUMENT', `${text.length - i} code units of trailing content`);
  return value;
}

/* -------------------------------------------------------------------------- */
/* Field rules                                                                 */
/* -------------------------------------------------------------------------- */

type JsonTypeName = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';

interface FieldRule {
  key: string;
  required?: boolean;
  types?: readonly JsonTypeName[];
  enum?: readonly (string | boolean | null)[];
}

const str = (key: string, required = false): FieldRule => ({ key, required, types: ['string'] });
const uint = (key: string, required = false): FieldRule => ({ key, required, types: ['integer'] });
const bool = (key: string, required = false): FieldRule => ({ key, required, types: ['boolean'] });
const obj = (key: string, required = false): FieldRule => ({ key, required, types: ['object'] });
const anyValue = (key: string, required = false): FieldRule => ({ key, required, types: ['object', 'array', 'string', 'number', 'boolean', 'null'] });

const IDENTITY_FIELDS = new Set(['senderUserId', 'originSessionId', 'platformId', 'role']);

const FRAME_FIELDS: Record<FrameType, readonly FieldRule[]> = {
  group_changed: [str('groupId', true), str('event', true), uint('membershipGeneration', true), uint('memberRevision', true), uint('joinedAtMs', true)],
  hello: [
    uint('v', true), str('clientInstanceId', true), str('capability', true), str('runForm', true), obj('auth', true),
    str('identityKind'), bool('receiveGroupMessages'), obj('clientInfo'), str('groupSyncMode'), str('streamMode'),
    str('durableBatchMode'), str('drainMode'), str('streamBatchMode'), str('dataLimitMode'),
  ],
  welcome: [
    uint('v', true), str('sessionId', true), str('userId', true), uint('platformId', true),
    str('clientType'), uint('serverTimeMs', true), str('capability', true), str('runForm'),
    str('identityKind'), bool('receiveGroupMessages'), str('groupSyncMode'), str('streamMode'),
    str('durableBatchMode'), str('durableBatchOwnerUserId'), str('drainMode'), str('streamBatchMode'),
    str('dataLimitMode'), uint('maxPublishDataBytes'),
  ],
  ping: [uint('tsMs', true)],
  pong: [uint('tsMs', true)],
  publish: [
    str('frameId', true), str('groupId'), str('conversationId'), str('clientMessageId', true),
    str('deliveryClass', true), anyValue('data', true), obj('stream'),
  ],
  publish_result: [
    str('frameId', true), str('groupId'), str('conversationId'), str('clientMessageId', true),
    str('serverMessageId', true), str('deliveryClass', true), anyValue('seq', true), bool('persisted', true),
    str('state', true), obj('stream'),
  ],
  delivery: [
    str('groupId', true), str('messageId', true), str('clientMessageId', true), str('senderUserId', true),
    str('deliveryClass', true), anyValue('seq', true), anyValue('data', true), obj('stream'),
  ],
  history_get: [str('frameId', true), str('groupId', true), str('afterSeq', true), anyValue('maxRecords')],
  history_page: [
    str('frameId', true), str('groupId', true), str('snapshotMaxSeq', true), str('nextAfterSeq', true),
    bool('more', true), { key: 'records', required: true, types: ['array'] },
  ],
  publish_state_get: [str('frameId', true), str('groupId'), str('clientMessageId', true)],
  call: [str('frameId', true), str('operation', true), obj('request', true), obj('proof')],
  call_result: [str('frameId', true), str('operation', true), obj('result', true)],
  error: [str('frameId'), str('code', true), str('message'), bool('retryable', true), str('clientMessageId')],
  drain: [str('reason', true), uint('jitterMinMs'), uint('jitterMaxMs')],
};

function typeOf(value: JSONValue): JsonTypeName {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return t as JsonTypeName;
}

function typeMatches(allowed: readonly JsonTypeName[], value: JSONValue): boolean {
  const actual = typeOf(value);
  return allowed.some((t) => t === actual || (t === 'number' && actual === 'integer'));
}

export interface DecodeOptions {
  /** When set, the frame must be legal for this direction (receiver-side enforcement). */
  direction?: FrameDirection;
}

/** Decode and validate one agmsg text frame. Throws `AgMessageError` on any violation. */
export function decodeFrame(text: string, options: DecodeOptions = {}): AgMessageFrame {
  if (typeof text !== 'string') fail('INVALID_ARGUMENT', 'frame must be a text frame');
  if (utf8ByteLength(text) > AGMSG_DEFAULTS.frameBytes) {
    fail('DATA_TOO_LARGE', `frame exceeds ${AGMSG_DEFAULTS.frameBytes} bytes`);
  }
  const value = strictParseJson(text);
  return validateFrame(value, options);
}

/** Validate an already parsed value as an agmsg frame. */
export function validateFrame(value: JSONValue, options: DecodeOptions = {}): AgMessageFrame {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('INVALID_ARGUMENT', 'frame must be a JSON object');
  }
  const frame = value as { [key: string]: JSONValue };
  const typeValue = frame.t;
  if (typeof typeValue !== 'string' || typeValue === '') {
    fail('INVALID_ARGUMENT', 'frame type must be a non-empty string');
  }
  if (!isKnownFrameType(typeValue)) fail('INVALID_ARGUMENT', `unknown frame type ${typeValue}`);
  const type = typeValue;
  if (options.direction && !FRAME_DIRECTIONS[type].includes(options.direction)) {
    fail('INVALID_ARGUMENT', `frame ${type} is not allowed in direction ${options.direction}`);
  }
  validateFrameFields(frame, type);
  validateFrameType(frame, type);
  return frame as unknown as AgMessageFrame;
}

function validateFrameFields(frame: { [key: string]: JSONValue }, type: FrameType): void {
  const rules = FRAME_FIELDS[type];
  const known = new Set(rules.map((rule) => rule.key));
  known.add('t');
  for (const key of Object.keys(frame)) {
    if (known.has(key)) continue;
    if (IDENTITY_FIELDS.has(key)) {
      fail('INVALID_ARGUMENT', `frame ${type} must not carry ${key}; it is filled from the verified token`);
    }
    fail('INVALID_ARGUMENT', `frame ${type} has unknown field ${key}`);
  }
  for (const rule of rules) {
    if (!Object.prototype.hasOwnProperty.call(frame, rule.key)) {
      if (rule.required) fail('INVALID_ARGUMENT', `frame ${type} is missing required field ${rule.key}`);
      continue;
    }
    const value = frame[rule.key];
    if (rule.types && !typeMatches(rule.types, value)) {
      fail('INVALID_ARGUMENT', `frame ${type} field ${rule.key} must be ${rule.types.join('|')}`);
    }
    if (rule.enum && !rule.enum.some((candidate) => candidate === value)) {
      fail('INVALID_ARGUMENT', `frame ${type} field ${rule.key} has an invalid value`);
    }
  }
}

function textField(frame: { [key: string]: JSONValue }, key: string, minLength = 1, maxLength = 128): string {
  const value = frame[key];
  if (typeof value !== 'string' || value.length < minLength || value.length > maxLength) {
    fail('INVALID_ARGUMENT', `field ${key} must be a string of ${minLength}..${maxLength} characters`);
  }
  return value;
}

function optionalTextField(frame: { [key: string]: JSONValue }, key: string, maxLength = 128): string | null {
  const value = frame[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length < 1 || value.length > maxLength) {
    fail('INVALID_ARGUMENT', `field ${key} must be a string of 1..${maxLength} characters`);
  }
  return value;
}

function integerField(frame: { [key: string]: JSONValue }, key: string): number {
  const value = frame[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    fail('INVALID_ARGUMENT', `field ${key} must be an integer`);
  }
  return value;
}

function booleanField(frame: { [key: string]: JSONValue }, key: string): boolean {
  const value = frame[key];
  if (typeof value !== 'boolean') fail('INVALID_ARGUMENT', `field ${key} must be a boolean`);
  return value;
}

/**
 * `data` must be a JSON object with a non-empty string `type` and fit the
 * 32768 byte canonical-JSON budget. Returns the canonical text so callers hash
 * the exact accounted bytes.
 */
export function validateBusinessData(data: JSONValue): string {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    fail('INVALID_ARGUMENT', 'data must be a JSON object');
  }
  const type = (data as { type?: JSONValue }).type;
  if (typeof type !== 'string' || type.length === 0) {
    fail('INVALID_ARGUMENT', 'data must contain a non-empty string type');
  }
  let canonical: string;
  try {
    canonical = canonicalize(data);
  } catch (cause) {
    fail('INVALID_ARGUMENT', `data is not canonicalizable: ${cause instanceof Error ? cause.message : 'unknown'}`);
  }
  if (utf8ByteLength(canonical) > AGMSG_DEFAULTS.dataBytes) {
    fail('DATA_TOO_LARGE', `data exceeds the ${AGMSG_DEFAULTS.dataBytes} byte canonical JSON limit`);
  }
  return canonical;
}

function validateSeqForClass(
  frame: { [key: string]: JSONValue },
  type: FrameType,
  deliveryClass: string,
): void {
  const seq = frame.seq;
  if (seq === undefined) fail('INVALID_ARGUMENT', `frame ${type} is missing seq`);
  if (deliveryClass === 'transient') {
    if (seq !== null) fail('INVALID_ARGUMENT', 'transient seq must be null');
    if (frame.persisted === true) fail('INVALID_ARGUMENT', 'transient publish_result must not be persisted');
    return;
  }
  if (seq === null) {
    if (type === 'delivery') fail('INVALID_ARGUMENT', 'durable delivery seq must be a decimal string');
    if (frame.state === 'persisted') fail('INVALID_ARGUMENT', 'persisted publish_result requires a seq');
    return;
  }
  if (!isSeq(seq)) fail('INVALID_ARGUMENT', 'durable seq must be a decimal string of at most 20 digits');
}

/**
 * Strict `stream` metadata for publish/publish_result/delivery: closed field
 * set, id charset, phase enum, contiguous-from-1 seq with `1` = `start`, and a
 * positive safe-integer `issuedAtMs`. Bounds beyond shape (per-stream packet
 * and byte budgets, idle TTL) are enforced by the sender and the Gateway.
 */
function validateStreamMetadata(value: JSONValue, type: FrameType): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail('INVALID_ARGUMENT', `frame ${type} stream metadata must be an object`);
  }
  const meta = value as { [key: string]: JSONValue };
  const known = new Set(['id', 'phase', 'seq', 'issuedAtMs']);
  for (const key of Object.keys(meta)) {
    if (!known.has(key)) fail('INVALID_ARGUMENT', `frame ${type} stream metadata has unknown field ${key}`);
  }
  const id = meta.id;
  if (typeof id !== 'string' || !STREAM_ID_PATTERN.test(id)) {
    fail('INVALID_ARGUMENT', 'stream id must match [A-Za-z0-9._:-]{1,128}');
  }
  const phase = meta.phase;
  if (phase !== 'start' && phase !== 'delta' && phase !== 'end') {
    fail('INVALID_ARGUMENT', 'stream phase must be start, delta or end');
  }
  const seq = meta.seq;
  if (typeof seq !== 'string' || !STREAM_SEQ_PATTERN.test(seq) || BigInt(seq) > BigInt(STREAM_SEQ_MAX)) {
    fail('INVALID_ARGUMENT', `stream seq must be a decimal string within [1,${STREAM_SEQ_MAX}]`);
  }
  if ((seq === '1') !== (phase === 'start')) {
    fail('INVALID_ARGUMENT', 'stream seq 1 must be phase start and phase start must be seq 1');
  }
  const issuedAtMs = meta.issuedAtMs;
  if (typeof issuedAtMs !== 'number' || !Number.isSafeInteger(issuedAtMs) || issuedAtMs <= 0) {
    fail('INVALID_ARGUMENT', 'stream issuedAtMs must be a positive safe integer');
  }
}

function checkAtLeastOneId(frame: { [key: string]: JSONValue }, type: FrameType): void {
  const groupId = optionalTextField(frame, 'groupId', 128);
  const conversationId = optionalTextField(frame, 'conversationId', 128);
  if (groupId === null && conversationId === null) {
    fail('INVALID_ARGUMENT', `frame ${type} requires groupId or conversationId`);
  }
  if (groupId !== null && !isVirtualGroupId(groupId)) {
    fail('INVALID_ARGUMENT', `groupId must have the ${GROUP_ID_PREFIX} prefix`);
  }
  if (conversationId !== null && !isVirtualConversationId(conversationId)) {
    fail('INVALID_ARGUMENT', `conversationId must have the ${CONVERSATION_ID_PREFIX} prefix`);
  }
}

function validateScalarStringFields(
  frame: { [key: string]: JSONValue },
  fields: readonly string[],
  maxLength = 128,
): void {
  for (const name of fields) {
    const value = frame[name];
    if (typeof value !== 'string' || value.length < 1 || value.length > maxLength) {
      fail('INVALID_ARGUMENT', `field ${name} must be a string of 1..${maxLength} characters`);
    }
  }
}

function validateFrameType(frame: { [key: string]: JSONValue }, type: FrameType): void {
  if (type === 'hello' || type === 'welcome') {
    if (frame.groupSyncMode !== undefined && frame.groupSyncMode !== 'on_demand') fail('INVALID_ARGUMENT', 'invalid groupSyncMode');
    if (frame.groupSyncMode !== undefined && frame.receiveGroupMessages === false) fail('INVALID_ARGUMENT', 'publish-only cannot request group synchronization');
    if ((frame.identityKind !== undefined) !== (frame.receiveGroupMessages !== undefined)) {
      fail('INVALID_ARGUMENT', 'identityKind and receiveGroupMessages must be paired');
    }
    if (frame.identityKind !== undefined && frame.identityKind !== 'human' && frame.identityKind !== 'desktop') {
      fail('INVALID_ARGUMENT', 'invalid identityKind');
    }
    if (frame.streamMode !== undefined && frame.streamMode !== STREAM_MODE_REPLAY_V1) {
      fail('INVALID_ARGUMENT', `streamMode must be ${STREAM_MODE_REPLAY_V1}`);
    }
    if (frame.durableBatchMode !== undefined) {
      if (frame.durableBatchMode !== DURABLE_BATCH_MODE_ORDERED_V1) {
        fail('INVALID_ARGUMENT', `durableBatchMode must be ${DURABLE_BATCH_MODE_ORDERED_V1}`);
      }
      // 批量只对已验证机器身份协商；human缺省路径不能携带该字段。
      if (frame.identityKind !== 'desktop') {
        fail('INVALID_ARGUMENT', 'durableBatchMode requires identityKind=desktop');
      }
    }
  }
  switch (type) {
    case 'group_changed': {
      if (!isVirtualGroupId(textField(frame, 'groupId')) || !['joined','removed','closed'].includes(String(frame.event))
        || integerField(frame,'membershipGeneration') < 1 || integerField(frame,'memberRevision') < 1 || integerField(frame,'joinedAtMs') < 0) fail('INVALID_ARGUMENT','invalid group membership notification');
      return;
    }
    case 'hello': {
      if (frame.clientInfo !== undefined) {
        try { validateClientInfo(frame.clientInfo); } catch { fail('INVALID_ARGUMENT', 'invalid clientInfo'); }
      }
      if (integerField(frame, 'v') !== PROTOCOL_VERSION) {
        throw agMessageError('UNSUPPORTED_VERSION', `unsupported agmsg version ${String(frame.v)}`);
      }
      textField(frame, 'clientInstanceId');
      if (frame.capability !== CAPABILITY_VIRTUAL_GROUP) {
        fail('INVALID_ARGUMENT', `capability must be ${CAPABILITY_VIRTUAL_GROUP}`);
      }
      if (frame.runForm !== RUN_FORM_WEB && frame.runForm !== RUN_FORM_AGENT_GATEWAY
        && frame.runForm !== RUN_FORM_MIND_CENTER) {
        fail('INVALID_ARGUMENT', 'runForm is invalid');
      }
      const auth = frame.auth as { [key: string]: JSONValue };
      const authKnown = new Set(['token', 'userId', 'platformId']);
      for (const key of Object.keys(auth)) {
        if (!authKnown.has(key)) fail('INVALID_ARGUMENT', `hello auth has unknown field ${key}`);
      }
      textField(auth, 'token', 1, 4096);
      if (auth.userId !== undefined) textField(auth, 'userId');
      if (auth.platformId !== undefined && integerField(auth, 'platformId') < 0) {
        fail('INVALID_ARGUMENT', 'platformId must be non-negative');
      }
      return;
    }
    case 'welcome': {
      if (integerField(frame, 'v') !== PROTOCOL_VERSION) {
        throw agMessageError('UNSUPPORTED_VERSION', `unsupported agmsg version ${String(frame.v)}`);
      }
      validateScalarStringFields(frame, ['sessionId', 'userId']);
      integerField(frame, 'platformId');
      integerField(frame, 'serverTimeMs');
      if (frame.capability !== CAPABILITY_VIRTUAL_GROUP) {
        fail('INVALID_ARGUMENT', `capability must be ${CAPABILITY_VIRTUAL_GROUP}`);
      }
      if (frame.clientType !== undefined) textField(frame, 'clientType');
      if (frame.runForm !== undefined) textField(frame, 'runForm');
      if (frame.drainMode !== undefined && frame.drainMode !== DRAIN_MODE_V1) {
        fail('INVALID_ARGUMENT', 'invalid drainMode');
      }
      if (frame.streamBatchMode !== undefined && frame.streamBatchMode !== STREAM_BATCH_MODE_ORDERED_V1) {
        fail('INVALID_ARGUMENT', 'invalid streamBatchMode');
      }
      if (frame.dataLimitMode !== undefined && frame.dataLimitMode !== DATA_LIMIT_MODE_256K_V1) {
        fail('INVALID_ARGUMENT', 'invalid dataLimitMode');
      }
      if (frame.maxPublishDataBytes !== undefined) {
        const cap = integerField(frame, 'maxPublishDataBytes');
        if (cap < 1024 || cap > AGMSG_DEFAULTS.dataBytes) {
          fail('INVALID_ARGUMENT', 'invalid maxPublishDataBytes');
        }
      }
      return;
    }
    case 'drain': {
      textField(frame, 'reason', 1, 128);
      if (frame.jitterMinMs !== undefined && integerField(frame, 'jitterMinMs') < 0) {
        fail('INVALID_ARGUMENT', 'jitterMinMs must be non-negative');
      }
      if (frame.jitterMaxMs !== undefined && integerField(frame, 'jitterMaxMs') < 0) {
        fail('INVALID_ARGUMENT', 'jitterMaxMs must be non-negative');
      }
      return;
    }
    case 'ping':
    case 'pong':
      integerField(frame, 'tsMs');
      return;
    case 'publish': {
      textField(frame, 'frameId');
      checkAtLeastOneId(frame, type);
      textField(frame, 'clientMessageId');
      if (frame.deliveryClass !== 'durable' && frame.deliveryClass !== 'transient') {
        fail('INVALID_ARGUMENT', 'deliveryClass must be durable or transient');
      }
      validateBusinessData(frame.data);
      if (frame.stream !== undefined) {
        validateStreamMetadata(frame.stream, type);
        if (frame.deliveryClass !== 'transient') {
          fail('INVALID_ARGUMENT', 'publish stream metadata is only valid on transient delivery');
        }
      }
      return;
    }
    case 'publish_result': {
      textField(frame, 'frameId');
      checkAtLeastOneId(frame, type);
      textField(frame, 'clientMessageId');
      textField(frame, 'serverMessageId');
      const deliveryClass = frame.deliveryClass;
      if (deliveryClass !== 'durable' && deliveryClass !== 'transient') {
        fail('INVALID_ARGUMENT', 'publish_result deliveryClass is invalid');
      }
      booleanField(frame, 'persisted');
      const state = frame.state;
      if (state !== 'persisted' && state !== 'accepted' && state !== 'internal' && state !== 'unknown') {
        fail('INVALID_ARGUMENT', `publish_result state ${String(state)} is invalid`);
      }
      validateSeqForClass(frame, type, deliveryClass);
      if (frame.stream !== undefined) {
        validateStreamMetadata(frame.stream, type);
        if (deliveryClass !== 'transient') {
          fail('INVALID_ARGUMENT', 'publish_result stream metadata is only valid on transient delivery');
        }
      }
      return;
    }
    case 'delivery': {
      const groupId = textField(frame, 'groupId');
      if (!isVirtualGroupId(groupId)) {
        fail('INVALID_ARGUMENT', `delivery groupId must have the ${GROUP_ID_PREFIX} prefix`);
      }
      validateScalarStringFields(frame, ['messageId', 'clientMessageId', 'senderUserId']);
      const deliveryClass = frame.deliveryClass;
      if (deliveryClass !== 'durable' && deliveryClass !== 'transient') {
        fail('INVALID_ARGUMENT', 'delivery deliveryClass is invalid');
      }
      validateSeqForClass(frame, type, deliveryClass);
      validateBusinessData(frame.data);
      if (frame.stream !== undefined) {
        validateStreamMetadata(frame.stream, type);
        if (deliveryClass !== 'transient') {
          fail('INVALID_ARGUMENT', 'delivery stream metadata is only valid on transient delivery');
        }
      }
      return;
    }
    case 'history_get': {
      textField(frame, 'frameId');
      const groupId = textField(frame, 'groupId');
      if (!isVirtualGroupId(groupId)) {
        fail('INVALID_ARGUMENT', `history_get groupId must have the ${GROUP_ID_PREFIX} prefix`);
      }
      const afterSeq = frame.afterSeq;
      if (!isSeq(afterSeq)) fail('INVALID_ARGUMENT', 'history_get afterSeq must be a decimal string');
      const maxRecords = frame.maxRecords;
      if (maxRecords !== undefined && maxRecords !== null) {
        if (!Number.isInteger(maxRecords) || (maxRecords as number) < 1
          || (maxRecords as number) > AGMSG_DEFAULTS.historyPageMaxLimit) {
          fail('INVALID_ARGUMENT', `history_get maxRecords must be within [1,${AGMSG_DEFAULTS.historyPageMaxLimit}]`);
        }
      }
      return;
    }
    case 'history_page': {
      textField(frame, 'frameId');
      const groupId = textField(frame, 'groupId');
      if (!isVirtualGroupId(groupId)) {
        fail('INVALID_ARGUMENT', `history_page groupId must have the ${GROUP_ID_PREFIX} prefix`);
      }
      if (!isSeq(frame.snapshotMaxSeq)) fail('INVALID_ARGUMENT', 'snapshotMaxSeq must be a decimal string');
      if (!isSeq(frame.nextAfterSeq)) fail('INVALID_ARGUMENT', 'nextAfterSeq must be a decimal string');
      booleanField(frame, 'more');
      const records = frame.records as JSONValue[];
      if (records.length > AGMSG_DEFAULTS.historyPageMaxLimit) {
        fail('INVALID_ARGUMENT', `history_page has more than ${AGMSG_DEFAULTS.historyPageMaxLimit} records`);
      }
      const recordKnown = new Set(['seq', 'messageId', 'clientMessageId', 'senderUserId', 'data']);
      records.forEach((record, index) => {
        if (typeof record !== 'object' || record === null || Array.isArray(record)) {
          fail('INVALID_ARGUMENT', `history record ${index} must be an object`);
        }
        const rec = record as { [key: string]: JSONValue };
        for (const key of Object.keys(rec)) {
          if (!recordKnown.has(key)) fail('INVALID_ARGUMENT', `history record has unknown field ${key}`);
        }
        if (!isSeq(rec.seq)) fail('INVALID_ARGUMENT', 'history record seq must be a decimal string');
        validateScalarStringFields(rec, ['messageId', 'senderUserId']);
        if (rec.clientMessageId !== undefined) {
          textField(rec, 'clientMessageId', 1, AGMSG_DEFAULTS.clientMessageIdMaxBytes);
        }
        if (rec.data === undefined) fail('INVALID_ARGUMENT', 'history record is missing data');
        validateBusinessData(rec.data);
      });
      return;
    }
    case 'publish_state_get': {
      textField(frame, 'frameId');
      optionalTextField(frame, 'groupId', 128);
      textField(frame, 'clientMessageId');
      return;
    }
    case 'call': {
      textField(frame, 'frameId');
      const operation = frame.operation;
      if (typeof operation !== 'string' || !(CALL_OPERATIONS as readonly string[]).includes(operation)) {
        fail('INVALID_ARGUMENT', `call operation ${String(operation)} is unknown`);
      }
      if (typeof frame.request !== 'object' || frame.request === null || Array.isArray(frame.request)) {
        fail('INVALID_ARGUMENT', 'call request must be an object');
      }
      const proof = frame.proof;
      if (proof !== undefined) {
        if (typeof proof !== 'object' || proof === null || Array.isArray(proof)) {
          fail('INVALID_ARGUMENT', 'call proof must be an object');
        }
        for (const name of ['controller', 'issuedAtMs', 'nonce', 'signature']) {
          if (!Object.prototype.hasOwnProperty.call(proof, name)) {
            fail('INVALID_ARGUMENT', `call proof is missing ${name}`);
          }
        }
      }
      return;
    }
    case 'call_result': {
      textField(frame, 'frameId');
      const operation = frame.operation;
      if (typeof operation !== 'string' || !(CALL_OPERATIONS as readonly string[]).includes(operation)) {
        fail('INVALID_ARGUMENT', `call_result operation ${String(operation)} is unknown`);
      }
      if (typeof frame.result !== 'object' || frame.result === null || Array.isArray(frame.result)) {
        fail('INVALID_ARGUMENT', 'call_result result must be an object');
      }
      return;
    }
    case 'error': {
      optionalTextField(frame, 'frameId');
      const code = frame.code;
      if (typeof code !== 'string' || !ERROR_CODES.has(code)) {
        fail('INVALID_ARGUMENT', `error frame code ${String(code)} is not in the closed set`);
      }
      optionalTextField(frame, 'message', 512);
      booleanField(frame, 'retryable');
      if (frame.clientMessageId !== undefined) {
        textField(frame, 'clientMessageId', 1, AGMSG_DEFAULTS.clientMessageIdMaxBytes);
      }
      return;
    }
    default:
      return;
  }
}

/* -------------------------------------------------------------------------- */
/* Encoding                                                                    */
/* -------------------------------------------------------------------------- */

/** Encode a client frame after validating it against the SDK->IM direction. */
export function encodeClientFrame(frame: AgMessageClientFrame): string {
  validateFrame(frame as unknown as JSONValue, { direction: 'sdk_to_im' });
  const text = JSON.stringify(frame);
  if (utf8ByteLength(text) > AGMSG_DEFAULTS.frameBytes) {
    fail('DATA_TOO_LARGE', `encoded frame exceeds ${AGMSG_DEFAULTS.frameBytes} bytes`);
  }
  return text;
}

/** Encode a server frame; exposed for fake servers and diagnostics. */
export function encodeServerFrame(frame: AgMessageServerFrame): string {
  validateFrame(frame as unknown as JSONValue, { direction: 'im_to_sdk' });
  return JSON.stringify(frame);
}

/** Token-free diagnostic form of a frame. */
export function canonicalFrame(frame: AgMessageFrame): string {
  return canonicalize(frame as unknown as JSONValue);
}

/* -------------------------------------------------------------------------- */
/* Builders                                                                    */
/* -------------------------------------------------------------------------- */

export function helloFrame(
  clientInstanceId: string,
  runForm: 'web' | 'agent_gateway' | 'mindcenter',
  token: string,
  declaration: { userId?: string; platformId?: number } = {},
  clientInfo?: ClientInfo,
): HelloFrame {
  const frame: HelloFrame = {
    t: 'hello',
    v: PROTOCOL_VERSION,
    clientInstanceId,
    capability: CAPABILITY_VIRTUAL_GROUP,
    runForm,
    auth: { token },
    ...(clientInfo ? { clientInfo } : {}),
  };
  if (declaration.userId !== undefined) frame.auth.userId = declaration.userId;
  if (declaration.platformId !== undefined) frame.auth.platformId = declaration.platformId;
  return frame;
}

export function pingFrame(tsMs: number): PingFrame {
  return { t: 'ping', tsMs };
}

export function pongFrame(tsMs: number): PongFrame {
  return { t: 'pong', tsMs };
}

export function publishFrame(input: {
  frameId: string;
  groupId?: string;
  conversationId?: string;
  clientMessageId: string;
  deliveryClass: DeliveryClass;
  data: JSONValue;
  stream?: StreamMetadataWire;
}): PublishFrame {
  const frame: PublishFrame = {
    t: 'publish',
    frameId: input.frameId,
    clientMessageId: input.clientMessageId,
    deliveryClass: input.deliveryClass,
    data: input.data,
  };
  if (input.groupId) frame.groupId = input.groupId;
  if (input.conversationId) frame.conversationId = input.conversationId;
  if (input.stream) frame.stream = input.stream;
  return frame;
}

export function historyGetFrame(
  frameId: string,
  groupId: string,
  afterSeq: string,
  maxRecords?: number,
): HistoryGetFrame {
  const frame: HistoryGetFrame = { t: 'history_get', frameId, groupId, afterSeq };
  if (maxRecords !== undefined) frame.maxRecords = maxRecords;
  return frame;
}

export function publishStateGetFrame(frameId: string, clientMessageId: string, groupId?: string): PublishStateGetFrame {
  const frame: PublishStateGetFrame = { t: 'publish_state_get', frameId, clientMessageId };
  if (groupId) frame.groupId = groupId;
  return frame;
}

export function callFrame(input: {
  frameId: string;
  operation: CallOperation;
  request?: { [key: string]: JSONValue };
  proof?: ControllerProofWire;
}): CallFrame {
  const frame: CallFrame = {
    t: 'call',
    frameId: input.frameId,
    operation: input.operation,
    request: input.request ?? {},
  };
  if (input.proof) frame.proof = input.proof;
  return frame;
}

/* -------------------------------------------------------------------------- */
/* Typed parsing helpers                                                       */
/* -------------------------------------------------------------------------- */

export function parseWelcomeFrame(frame: AgMessageFrame): WelcomeFrame {
  if (frame.t !== 'welcome') fail('INVALID_ARGUMENT', `expected welcome, got ${frame.t}`);
  return frame;
}

export function parsePublishResultFrame(frame: AgMessageFrame): PublishResultFrame {
  if (frame.t !== 'publish_result') fail('INVALID_ARGUMENT', `expected publish_result, got ${frame.t}`);
  return frame;
}

export function parseDeliveryFrame(frame: AgMessageFrame): DeliveryFrame {
  if (frame.t !== 'delivery') fail('INVALID_ARGUMENT', `expected delivery, got ${frame.t}`);
  return frame;
}

export function parseHistoryPageFrame(frame: AgMessageFrame): HistoryPageFrame {
  if (frame.t !== 'history_page') fail('INVALID_ARGUMENT', `expected history_page, got ${frame.t}`);
  return frame;
}

export function parseCallResultFrame(frame: AgMessageFrame): CallResultFrame {
  if (frame.t !== 'call_result') fail('INVALID_ARGUMENT', `expected call_result, got ${frame.t}`);
  return frame;
}

export function parseErrorFrame(frame: AgMessageFrame): ErrorFrame {
  if (frame.t !== 'error') fail('INVALID_ARGUMENT', `expected error, got ${frame.t}`);
  return frame;
}

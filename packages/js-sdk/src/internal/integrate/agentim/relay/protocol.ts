/**
 * Strict relay/v1 frame decode and encode.
 *
 * This module is the single place where the wire contract of
 * `testdata/protocol/schema/*.json` is enforced:
 *
 *  - every frame carries `version`, `type` and `data`;
 *  - duplicate JSON keys, unknown top-level fields, nesting deeper than 64,
 *    non-finite numbers, unsafe integer literals and lone surrogates are
 *    rejected instead of being silently normalized;
 *  - control frames must carry `data: null`;
 *  - rejection classes map to the protocol error codes of
 *    `schema/violation-mapping.json` (SDKs must not invent codes).
 *
 * The decoder is the receiver's view: when a direction is supplied it also
 * enforces the frame direction, so a peer can never make a client accept a
 * client-originated frame as a server frame (or the other way round).
 */

import { canonicalByteLength, canonicalize, utf8ByteLength } from './canonical';
import { validateClientInfo, type ClientInfo } from '../client-info';
import { RelayError } from './errors';
import type {
  CancelAckState, CancelResultState, CancelState, JSONValue, PeerKind, RelayErrorCode, RelayErrorData, RelayRequestFence,
  RelayLimits, RelayMode, TimeoutPolicy,
} from './types';
import { RELAY_ERROR_CODES } from './types';

export const PROTOCOL_VERSION = 1;

/** Values frozen by `schema/relay-defaults.json`; a change there requires a contract change. */
export const RELAY_DEFAULTS = {
  dataBytes: 10 * 1024 * 1024,
  persistDataBytes: 1024 * 1024,
  frameBytes: 2 * 10 * 1024 * 1024 + 256 * 1024,
  maxDepth: 64,
  minSyncTimeoutMs: 1000,
  defaultSyncTimeoutMs: 30000,
  maxSyncTimeoutMs: 120000,
  defaultAcceptTimeoutMs: 10000,
  requestIdMaxBytes: 128,
  helloWaitMs: 5000,
  heartbeatMs: 15000,
  presenceLeaseMs: 45000,
  writeTimeoutMs: 5000,
  outboundQueueFrames: 128,
  outboundQueueBytes: 2 * (2 * 10 * 1024 * 1024 + 256 * 1024),
  inboundHandlerConcurrencyDefault: 8,
  inboundHandlerConcurrencyMax: 64,
  inboundCapacityDefault: 64,
  historyPageDefaultLimit: 20,
  historyPageMaxLimit: 100,
  historyCursorTtlMs: 900000,
  requestStateTtlMs: 86400000,
  dedupTtlMs: 86400000,
  reconnectInitialBackoffMs: 500,
  reconnectMaxBackoffMs: 30000,
} as const;

/** `requestId`: 1..128 bytes of ASCII `[A-Za-z0-9._:-]`; no paths, control characters or raw credentials. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
/** `history_get.cursor` / `history_page.nextCursor` bound. */
export const HISTORY_CURSOR_MAX_LENGTH = 2048;

export type FrameDirection = 'sdk_to_im' | 'im_to_sdk';

export const FRAME_TYPES = [
  'hello', 'welcome', 'ping', 'pong', 'request', 'queued', 'ack', 'delivery', 'response', 'response_ack',
  'delivery_release', 'cancel', 'cancel_ack', 'cancel_result', 'request_get', 'request_state',
  'history_get', 'history_page', 'error',
  'presence_get', 'presence_state',
] as const;
export type FrameType = typeof FRAME_TYPES[number];

/** `schema/directions.json`. */
export const FRAME_DIRECTIONS: Record<FrameType, readonly FrameDirection[]> = {
  hello: ['sdk_to_im'],
  welcome: ['im_to_sdk'],
  ping: ['sdk_to_im', 'im_to_sdk'],
  pong: ['sdk_to_im', 'im_to_sdk'],
  request: ['sdk_to_im'],
  queued: ['im_to_sdk'],
  ack: ['im_to_sdk'],
  delivery: ['im_to_sdk'],
  response: ['sdk_to_im', 'im_to_sdk'],
  response_ack: ['im_to_sdk'],
  delivery_release: ['sdk_to_im'],
  cancel: ['sdk_to_im', 'im_to_sdk'],
  cancel_ack: ['im_to_sdk'],
  cancel_result: ['sdk_to_im'],
  request_get: ['sdk_to_im'],
  request_state: ['im_to_sdk'],
  history_get: ['sdk_to_im'],
  history_page: ['im_to_sdk'],
  presence_get: ['sdk_to_im'],
  presence_state: ['im_to_sdk'],
  error: ['im_to_sdk'],
};

/* -------------------------------------------------------------------------- */
/* Frame shapes                                                                */
/* -------------------------------------------------------------------------- */

export const MEMORY_DELIVERY_MODE = 'memory_wait_v1' as const;

export const SERVER_ONCE_DEDUP_MODE = 'server_once_v1' as const;
export const SESSION_SEQUENCE_FENCE_MODE = 'session_seq_v1' as const;

export interface HelloFrame {
  /** 内部模式与恢复凭据；不进入业务错误或重试信封。 */
  deliveryMode?: typeof MEMORY_DELIVERY_MODE;
  resumeToken?: string;
  /** 内部能力协商，业务接入参数保持不变。 */
  deliveryDedupMode?: typeof SERVER_ONCE_DEDUP_MODE;
  requestFenceMode?: typeof SESSION_SEQUENCE_FENCE_MODE;
	/** 扩容能力声明，缺失时服务端维持旧版 welcome 尺寸。 */
	maxDataBytes?: number;
	clientInfo?: ClientInfo;
  version: 1;
  type: 'hello';
  frameId: string;
  auth: { userId?: string; platformId?: number; token: string };
  peerKind: PeerKind;
  clientInstanceId?: string;
  handlerCapacity?: number;
  inboundCapacity?: number;
  acceptSyncRequests?: boolean;
  data: null;
}

export interface WelcomeFrame {
  deliveryMode?: typeof MEMORY_DELIVERY_MODE;
  returnEndpointId?: string;
  returnEndpointExpiresAt?: number;
  resumeToken?: string;
  deliveryDedupMode?: typeof SERVER_ONCE_DEDUP_MODE;
  requestFenceMode?: typeof SESSION_SEQUENCE_FENCE_MODE;
  acceptSyncRequests?: boolean;
  version: 1;
  type: 'welcome';
  frameId: string;
  sessionId: string;
  userId: string;
  serverTime: number;
  dedupEpoch: string;
  limits: RelayLimits;
  data: null;
}

export interface PingFrame { version: 1; type: 'ping'; frameId: string; data: null }
export interface PongFrame { version: 1; type: 'pong'; frameId: string; data: null }

export interface RequestFrame {
  requestFence?: RelayRequestFence;
  version: 1;
  type: 'request';
  requestId: string;
  targetUserId: string;
  mode: RelayMode;
  issuedAt: number;
  dedupEpoch: string;
  timeoutMs?: number;
  timeoutPolicy?: TimeoutPolicy;
  persist?: boolean;
  allowHistoryPull?: boolean;
  data: JSONValue;
}

/** IM 接管排队的确认，不等于目标受理或业务完成。 */
export interface QueuedFrame {
  version: 1; type: 'queued'; requestId: string;
  requestExpiresAt: number; replyExpiresAt: number; dedupExpiresAt: number; data: null;
}

export interface AckFrame {
  version: 1;
  type: 'ack';
  requestId: string;
  groupId: string;
  status: 'accepted';
  acceptedAt: number;
  dedupExpiresAt: number;
  persisted: boolean;
  data: null;
  error?: null;
}

export interface DeliveryFrame {
  requestFence?: RelayRequestFence;
  version: 1;
  type: 'delivery';
  requestId: string;
  senderUserId: string;
  targetUserId: string;
  groupId: string;
  deliveryId: string;
  acceptedAt: number;
  mode: RelayMode;
  issuedAt: number;
  dedupEpoch: string;
  deadlineAt?: number;
  timeoutMs?: number;
  timeoutPolicy?: TimeoutPolicy;
  persist?: boolean;
  allowHistoryPull?: boolean;
  data: JSONValue;
}

export interface ResponseFrame {
  version: 1;
  type: 'response';
  requestId: string;
  deliveryId: string;
  groupId: string;
  senderUserId: string;
  status: 'completed' | 'failed';
  persisted: boolean;
  data: JSONValue;
  acceptedAt?: number;
  error?: RelayErrorData | null;
}

export interface ResponseAckFrame {
  version: 1;
  type: 'response_ack';
  deliveryId: string;
  requestId?: string;
  status: 'recorded';
  data: null;
}

export interface DeliveryReleaseFrame {
  version: 1;
  type: 'delivery_release';
  deliveryId: string;
  data: null;
}

export interface CancelFrame {
  version: 1;
  type: 'cancel';
  frameId: string;
  requestId: string;
  reason: 'caller' | 'timeout';
  deliveryId?: string;
  data: null;
}

export interface CancelAckFrame {
  version: 1;
  type: 'cancel_ack';
  frameId: string;
  requestId: string;
  cancelState: CancelAckState;
  data: null;
}

export interface CancelResultFrame {
  version: 1;
  type: 'cancel_result';
  deliveryId: string;
  requestId?: string;
  cancelState: CancelResultState;
  data: null;
}

export interface RequestGetFrame {
  version: 1;
  type: 'request_get';
  frameId: string;
  requestId: string;
  data: null;
}

export interface RequestStateDataWire {
  lookup: 'found' | 'unknown_or_expired';
  acceptance: 'not_accepted' | 'accepted' | 'unknown';
  execution: 'not_started' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  waiterState: 'waiting' | 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'disconnected';
  cancelState: CancelState;
  dedupExpiresAt: number | null;
  /** The recorded business response in full, or null when nothing was recorded. */
  result: RelayStateResult | null;
}

/** A recorded business response as returned by a state query. */
export interface RelayStateResult {
  requestId: string;
  deliveryId: string;
  groupId: string;
  senderUserId: string;
  status: 'completed' | 'failed';
  persisted: boolean;
  acceptedAt?: number;
  data: JSONValue;
  error: RelayErrorData | null;
}

export interface RequestStateFrame {
  version: 1;
  type: 'request_state';
  frameId: string;
  requestId: string;
  groupId?: string | null;
  data: RequestStateDataWire;
  error?: null;
}

export interface HistoryRecordWire {
  seq: string;
  direction: 'outgoing' | 'incoming';
  recordType: 'request' | 'response';
  requestId: string;
  senderUserId?: string | null;
  createdAt: number;
  expiresAt?: number | null;
  allowHistoryPull: boolean;
  persisted?: boolean;
  status?: 'completed' | 'failed' | null;
  error?: RelayErrorData | null;
  data: JSONValue;
}

export interface HistoryGetFrame {
  version: 1;
  type: 'history_get';
  frameId: string;
  groupId: string;
  cursor?: string | null;
  limit?: number;
  data: null;
}

export interface HistoryPageFrame {
  version: 1;
  type: 'history_page';
  frameId: string;
  groupId: string;
  data: { records: HistoryRecordWire[]; nextCursor: string | null; snapshotMaxSeq: string };
  error?: null;
}

export interface PresenceGetFrame {
  version: 1;
  type: 'presence_get';
  frameId: string;
  targetUserIds: string[];
  data: null;
}

export type RelayPresenceState = 'online' | 'offline' | 'unknown';
export interface PresenceStateFrame {
  version: 1;
  type: 'presence_state';
  frameId: string;
  checkedAtMs: number;
  states: { userId: string; state: RelayPresenceState }[];
  data: null;
}

export interface ErrorFrame {
  version: 1;
  type: 'error';
  frameId?: string;
  requestId?: string;
  groupId?: string | null;
  error: RelayErrorData;
  data: JSONValue;
}

export type RelayFrame =
  | HelloFrame | WelcomeFrame | PingFrame | PongFrame | RequestFrame | AckFrame | DeliveryFrame
  | ResponseFrame | ResponseAckFrame | DeliveryReleaseFrame | CancelFrame | CancelAckFrame
  | CancelResultFrame | RequestGetFrame | RequestStateFrame | HistoryGetFrame | HistoryPageFrame
  | PresenceGetFrame | PresenceStateFrame
  | QueuedFrame | ErrorFrame;

/** Frames an authenticated relay client may send. */
export type RelayClientFrame =
  | HelloFrame | PingFrame | PongFrame | RequestFrame | ResponseFrame | DeliveryReleaseFrame
  | CancelFrame | CancelResultFrame | RequestGetFrame | HistoryGetFrame | PresenceGetFrame;

/** Frames an authenticated relay client may receive. */
export type RelayServerFrame =
  | WelcomeFrame | PingFrame | PongFrame | AckFrame | DeliveryFrame | ResponseFrame | ResponseAckFrame
  | CancelFrame | CancelAckFrame | RequestStateFrame | HistoryPageFrame | PresenceStateFrame | QueuedFrame | ErrorFrame;

/* -------------------------------------------------------------------------- */
/* Violation -> error code                                                     */
/* -------------------------------------------------------------------------- */

/** `schema/violation-mapping.json`; the mapping is part of the contract. */
export const VIOLATION_CODES: Record<string, RelayErrorCode> = {
  'json-syntax': 'PROTOCOL_ERROR',
  'json-trailing-content': 'PROTOCOL_ERROR',
  'json-duplicate-key': 'PROTOCOL_ERROR',
  'json-depth': 'PROTOCOL_ERROR',
  'json-number-non-finite': 'INVALID_ARGUMENT',
  'json-number-unsafe-integer': 'INVALID_ARGUMENT',
  'json-string-unicode': 'INVALID_ARGUMENT',
  'json-frame-too-large': 'DATA_TOO_LARGE',
  'envelope-not-object': 'PROTOCOL_ERROR',
  'envelope-version-missing': 'PROTOCOL_ERROR',
  'envelope-version-mismatch': 'UNSUPPORTED_VERSION',
  'envelope-type-missing': 'PROTOCOL_ERROR',
  'envelope-type-unknown': 'PROTOCOL_ERROR',
  'envelope-data-missing': 'PROTOCOL_ERROR',
  'envelope-unknown-field': 'PROTOCOL_ERROR',
  'envelope-forbidden-identity-field': 'FORBIDDEN',
  'frame-required-field-missing': 'PROTOCOL_ERROR',
  'frame-field-type': 'PROTOCOL_ERROR',
  'frame-field-enum': 'PROTOCOL_ERROR',
  'frame-data-non-null': 'PROTOCOL_ERROR',
  'frame-direction': 'PROTOCOL_ERROR',
  'argument-format': 'INVALID_ARGUMENT',
  'argument-range': 'INVALID_ARGUMENT',
  'argument-combination': 'INVALID_ARGUMENT',
  'data-too-large': 'DATA_TOO_LARGE',
};

const IDENTITY_FIELDS = new Set(['senderUserId', 'requesterUserId', 'opUserId', 'platformId', 'token']);

function fail(violation: string, detail: string): never {
  const code = VIOLATION_CODES[violation] ?? 'PROTOCOL_ERROR';
  throw new RelayError({ code, message: `relay frame rejected: ${violation} (${detail})` });
}

/* -------------------------------------------------------------------------- */
/* Strict JSON parsing                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Strict JSON parse used before any frame interpretation.
 *
 * Rejections (with their contract codes):
 *  - duplicate keys anywhere, invalid syntax, trailing content, depth > 64 -> PROTOCOL_ERROR
 *  - non-finite numbers, unsafe integer literals, lone surrogates, bad escapes -> INVALID_ARGUMENT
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
    if (text[i] !== c) fail('json-syntax', `expected ${c} at ${i}`);
    i += 1;
  };

  function parseString(): string {
    expectChar('"');
    let out = '';
    for (;;) {
      if (i >= text.length) fail('json-syntax', 'unterminated string');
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
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('json-string-unicode', `bad \\u escape at ${i}`);
            i += 4;
            const code = parseInt(hex, 16);
            if (code >= 0xd800 && code <= 0xdbff) {
              if (text[i] !== '\\' || text[i + 1] !== 'u') fail('json-string-unicode', 'lone high surrogate');
              const hex2 = text.slice(i + 2, i + 6);
              if (!/^[0-9a-fA-F]{4}$/.test(hex2)) fail('json-string-unicode', 'bad surrogate escape');
              const low = parseInt(hex2, 16);
              if (low < 0xdc00 || low > 0xdfff) fail('json-string-unicode', 'unpaired surrogate');
              i += 6;
              out += String.fromCodePoint(((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000);
            } else if (code >= 0xdc00 && code <= 0xdfff) {
              fail('json-string-unicode', 'lone low surrogate');
            } else {
              out += String.fromCharCode(code);
            }
            break;
          }
          default:
            fail('json-syntax', `bad escape \\${esc}`);
        }
        continue;
      }
      if (c.charCodeAt(0) < 0x20) fail('json-syntax', 'raw control character in string');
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
      fail('json-syntax', `bad number at ${start}`);
    }
    let integerLiteral = true;
    if (text[i] === '.') {
      integerLiteral = false;
      i += 1;
      if (!(text[i] >= '0' && text[i] <= '9')) fail('json-syntax', 'missing fraction digits');
      while (text[i] >= '0' && text[i] <= '9') i += 1;
    }
    if (text[i] === 'e' || text[i] === 'E') {
      integerLiteral = false;
      i += 1;
      if (text[i] === '+' || text[i] === '-') i += 1;
      if (!(text[i] >= '0' && text[i] <= '9')) fail('json-syntax', 'missing exponent digits');
      while (text[i] >= '0' && text[i] <= '9') i += 1;
    }
    const token = text.slice(start, i);
    const value = Number(token);
    if (!Number.isFinite(value)) fail('json-number-non-finite', token);
    if (integerLiteral && !Number.isSafeInteger(value)) fail('json-number-unsafe-integer', token);
    return value;
  }

  function parseObject(level: number): { [key: string]: JSONValue } {
    if (level > RELAY_DEFAULTS.maxDepth) fail('json-depth', `container level ${level}`);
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
      if (seen.has(key)) fail('json-duplicate-key', key);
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
      fail('json-syntax', `expected , or } at ${i}`);
    }
  }

  function parseArray(level: number): JSONValue[] {
    if (level > RELAY_DEFAULTS.maxDepth) fail('json-depth', `container level ${level}`);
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
      fail('json-syntax', `expected , or ] at ${i}`);
    }
  }

  function parseValue(level: number): JSONValue {
    ws();
    const c = text[i];
    if (c === '{') return parseObject(level);
    if (c === '[') return parseArray(level);
    if (c === '"') return parseString();
    if (c === 't') { i += 4; return true; }
    if (c === 'f') { i += 5; return false; }
    if (c === 'n') { i += 4; return null; }
    return parseNumber();
  }

  const value = parseValue(1);
  ws();
  if (i !== text.length) fail('json-trailing-content', `${text.length - i} code units left`);
  return value;
}

/* -------------------------------------------------------------------------- */
/* Field rule engine                                                           */
/* -------------------------------------------------------------------------- */

type JsonTypeName = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';

interface FieldRule {
  key: string;
  required?: boolean;
  types?: readonly JsonTypeName[];
  enum?: readonly (string | number | boolean | null)[];
  const?: string | number | boolean | null;
  minLength?: number;
  maxLength?: number;
  pattern?: RegExp;
  minimum?: number;
  maximum?: number;
  /** Nested object rule; its properties are whitelisted and validated recursively. */
  object?: readonly FieldRule[];
  /** Array item rule: every item is an object validated by `items`. */
  items?: readonly FieldRule[];
  maxItems?: number;
}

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

function requiredViolation(path: string, key: string): string {
  if (path === '') {
    if (key === 'data') return 'envelope-data-missing';
    if (key === 'version') return 'envelope-version-missing';
    if (key === 'type') return 'envelope-type-missing';
  }
  return 'frame-required-field-missing';
}

function validateFields(
  value: { [key: string]: JSONValue },
  rules: readonly FieldRule[],
  path: string,
): void {
  const known = new Set(rules.map((rule) => rule.key));
  for (const key of Object.keys(value)) {
    if (!known.has(key)) {
      fail(IDENTITY_FIELDS.has(key) ? 'envelope-forbidden-identity-field' : 'envelope-unknown-field', `${path}${key}`);
    }
  }
  for (const rule of rules) {
    if (!Object.prototype.hasOwnProperty.call(value, rule.key)) {
      if (rule.required) fail(requiredViolation(path, rule.key), `${path}${rule.key}`);
      continue;
    }
    validateField(value[rule.key], rule, `${path}${rule.key}`);
  }
}

function validateField(value: JSONValue, rule: FieldRule, path: string): void {
  if (rule.types && !typeMatches(rule.types, value)) fail('frame-field-type', `${path}=${typeOf(value)}`);
  if (rule.const !== undefined && value !== rule.const) {
    fail('frame-field-enum', `${path} must be ${String(rule.const)}`);
  }
  if (rule.enum && !rule.enum.some((candidate) => candidate === value)) {
    fail('frame-field-enum', `${path}=${JSON.stringify(value)}`);
  }
  if (typeof value === 'string') {
    if (rule.minLength !== undefined && value.length < rule.minLength) fail('argument-format', `${path} too short`);
    if (rule.maxLength !== undefined && value.length > rule.maxLength) fail('argument-format', `${path} too long`);
    if (rule.pattern && !rule.pattern.test(value)) fail('argument-format', `${path} format`);
  }
  if (typeof value === 'number') {
    if (rule.minimum !== undefined && value < rule.minimum) fail('argument-range', `${path} below minimum`);
    if (rule.maximum !== undefined && value > rule.maximum) fail('argument-range', `${path} above maximum`);
  }
  if (rule.object && typeof value === 'object' && value !== null && !Array.isArray(value)) {
    validateFields(value as { [key: string]: JSONValue }, rule.object, `${path}.`);
  }
  if (rule.items && Array.isArray(value)) {
    if (rule.maxItems !== undefined && value.length > rule.maxItems) fail('argument-range', `${path} too many items`);
    value.forEach((item, index) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        fail('frame-field-type', `${path}[${index}]`);
      }
      validateFields(item as { [key: string]: JSONValue }, rule.items!, `${path}[${index}].`);
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Frame rule tables                                                           */
/* -------------------------------------------------------------------------- */

const str = (key: string, extra: Partial<FieldRule> = {}): FieldRule => ({ key, types: ['string'], ...extra });
const uint = (key: string, extra: Partial<FieldRule> = {}): FieldRule => ({
  key, types: ['integer'], minimum: 0, ...extra,
});
const bool = (key: string): FieldRule => ({ key, types: ['boolean'] });

const FRAME_ID = str('frameId', { required: true, minLength: 1, maxLength: 128 });
const REQUEST_ID = str('requestId', { required: true, pattern: REQUEST_ID_PATTERN });
const GROUP_ID = str('groupId', { required: true, minLength: 1, maxLength: 128 });
const DELIVERY_ID = str('deliveryId', { required: true, minLength: 1, maxLength: 128 });
const EPOCH = str('dedupEpoch', { required: true, minLength: 1, maxLength: 128 });
// 内部凭据采用闭集结构；空session、非安全整数、null和额外字段均不得降级忽略。
const REQUEST_FENCE: FieldRule = {
  key: 'requestFence', types: ['object'], object: [
    str('sessionId', { required: true, minLength: 1, maxLength: 128 }),
    { key: 'sequence', required: true, types: ['integer'], minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  ],
};
const DATA_NULL: FieldRule = { key: 'data', required: true, types: ['null'] };
const DATA_VALUE: FieldRule = {
  key: 'data', required: true, types: ['object', 'array', 'string', 'number', 'boolean', 'null'],
};

const ERROR_RULES: readonly FieldRule[] = [
  { key: 'code', required: true, types: ['string'], enum: [...RELAY_ERROR_CODES] },
  str('message', { types: ['string', 'null'], maxLength: 512 }),
  str('remoteCode', { types: ['string', 'null'], maxLength: 128 }),
  { key: 'acceptance', types: ['string'], enum: ['not_accepted', 'accepted', 'unknown'] },
  {
    key: 'execution',
    types: ['string'],
    enum: ['not_started', 'succeeded', 'failed', 'cancelled', 'unknown'],
  },
  { key: 'data', types: ['object', 'array', 'string', 'number', 'boolean', 'null'] },
];

const OPTIONAL_ERROR: FieldRule = {
  key: 'error', types: ['object', 'null'], object: ERROR_RULES,
};
const REQUIRED_ERROR: FieldRule = { key: 'error', required: true, types: ['object'], object: ERROR_RULES };

const SYNC_TIMEOUT_RULES: readonly FieldRule[] = [
  {
    key: 'timeoutMs',
    types: ['integer'],
    minimum: RELAY_DEFAULTS.minSyncTimeoutMs,
    maximum: RELAY_DEFAULTS.maxSyncTimeoutMs,
  },
  { key: 'timeoutPolicy', types: ['string'], enum: ['continue', 'cancel'] },
];

const AGENT_USER_ID = (key: string): FieldRule => str(key, { required: true, minLength: 1, maxLength: 128 });

interface FrameSpec {
  rules: readonly FieldRule[];
  /** Cross-field rules; each may throw through `fail`. */
  check?: (frame: { [key: string]: JSONValue }) => void;
}

/**
 * Field rules of a business response payload. A recorded result inside a state
 * answer uses the same set, because it is the same payload: a caller must be able
 * to read status, data and error identically.
 */
const RESPONSE_PAYLOAD_RULES: readonly FieldRule[] = [
  REQUEST_ID,
  DELIVERY_ID,
  GROUP_ID,
  AGENT_USER_ID('senderUserId'),
  { key: 'status', required: true, types: ['string'], enum: ['completed', 'failed'] },
  bool('persisted'),
  uint('acceptedAt'),
  DATA_VALUE,
  OPTIONAL_ERROR,
];

function checkFailedResponseHasError(frame: Record<string, unknown>): void {
  if (frame.status === 'failed' && (frame.error === undefined || frame.error === null)) {
    fail('frame-required-field-missing', 'failed response requires a structured error');
  }
}

function checkMemoryWelcome(frame: Record<string, JSONValue>): void {
  const fields = ['returnEndpointId', 'returnEndpointExpiresAt', 'resumeToken'];
  if (frame.deliveryMode === MEMORY_DELIVERY_MODE) {
    if (frame.requestFenceMode !== SESSION_SEQUENCE_FENCE_MODE || fields.some(key => frame[key] === undefined)) {
      fail('argument-combination', 'memory welcome requires endpoint, recovery and fence fields');
    }
    if ((frame.returnEndpointExpiresAt as number) <= (frame.serverTime as number)) {
      fail('argument-range', 'return endpoint has expired');
    }
  } else if (fields.some(key => frame[key] !== undefined)) {
    fail('argument-combination', 'recovery fields require memory mode');
  }
}

const FRAME_SPECS: Record<FrameType, FrameSpec> = {
  hello: {
    rules: [
      { key: 'deliveryMode', types: ['string'], const: MEMORY_DELIVERY_MODE },
      str('resumeToken', { minLength: 1, maxLength: 4096 }),
      FRAME_ID,
      {
        key: 'auth',
        required: true,
        types: ['object'],
        object: [
          str('userId', { minLength: 1, maxLength: 128 }),
          { key: 'platformId', types: ['integer'], minimum: 0, maximum: 2147483647 },
          str('token', { required: true, minLength: 1, maxLength: 4096 }),
        ],
      },
      { key: 'peerKind', required: true, types: ['string'], enum: ['human', 'desktop'] },
      str('clientInstanceId', { minLength: 1, maxLength: 128 }),
      { key: 'handlerCapacity', types: ['integer'], minimum: 1, maximum: 64 },
      { key: 'inboundCapacity', types: ['integer'], minimum: 1, maximum: 256 },
      { key: 'maxDataBytes', types: ['integer'], minimum: 1, maximum: RELAY_DEFAULTS.dataBytes },
      { key: 'acceptSyncRequests', types: ['boolean'] },
      { key: 'deliveryDedupMode', types: ['string'], const: SERVER_ONCE_DEDUP_MODE },
      { key: 'requestFenceMode', types: ['string'], const: SESSION_SEQUENCE_FENCE_MODE },
      { key: 'clientInfo' }, // 扩展字段由下面的统一语义校验负责，不改变旧 JSON 错误分类。
      DATA_NULL,
    ],
    check(frame) {
      if (frame.resumeToken !== undefined && frame.deliveryMode !== MEMORY_DELIVERY_MODE) fail('argument-combination', 'resume requires memory mode');
      if (frame.deliveryMode === MEMORY_DELIVERY_MODE && (!frame.clientInstanceId || frame.requestFenceMode !== SESSION_SEQUENCE_FENCE_MODE)) fail('argument-combination', 'memory hello requires instance and fence');
      if (frame.clientInfo !== undefined) {
        try { validateClientInfo(frame.clientInfo); } catch { fail('argument-format', 'clientInfo'); }
      }
    },
  },
  welcome: {
    check: checkMemoryWelcome,
    rules: [
      { key: 'deliveryMode', types: ['string'], const: MEMORY_DELIVERY_MODE },
      str('returnEndpointId', { minLength: 1, maxLength: 128 }),
      uint('returnEndpointExpiresAt'),
      str('resumeToken', { minLength: 1, maxLength: 4096 }),
      { key: 'acceptSyncRequests', types: ['boolean'] },
      { key: 'deliveryDedupMode', types: ['string'], const: SERVER_ONCE_DEDUP_MODE },
      { key: 'requestFenceMode', types: ['string'], const: SESSION_SEQUENCE_FENCE_MODE },
      FRAME_ID,
      str('sessionId', { required: true, minLength: 1, maxLength: 128 }),
      AGENT_USER_ID('userId'),
      uint('serverTime', { required: true }),
      EPOCH,
      {
        key: 'limits',
        required: true,
        types: ['object'],
        object: [
          { key: 'dataBytes', required: true, types: ['integer'], minimum: 1, maximum: RELAY_DEFAULTS.dataBytes },
          { key: 'frameBytes', required: true, types: ['integer'], minimum: 1, maximum: RELAY_DEFAULTS.frameBytes },
          { key: 'maxSyncTimeoutMs', required: true, types: ['integer'], const: RELAY_DEFAULTS.maxSyncTimeoutMs },
        ],
      },
      DATA_NULL,
    ],
  },
  ping: { rules: [FRAME_ID, DATA_NULL] },
  pong: { rules: [FRAME_ID, DATA_NULL] },
  request: {
    rules: [
      REQUEST_FENCE,
      REQUEST_ID,
      AGENT_USER_ID('targetUserId'),
      { key: 'mode', required: true, types: ['string'], enum: ['sync', 'async'] },
      ...SYNC_TIMEOUT_RULES,
      bool('persist'),
      bool('allowHistoryPull'),
      uint('issuedAt', { required: true }),
      EPOCH,
      DATA_VALUE,
    ],
    check: (frame) => {
      if (frame.mode === 'async' && (frame.timeoutMs !== undefined || frame.timeoutPolicy !== undefined)) {
        fail('argument-combination', 'async request must not carry timeoutMs/timeoutPolicy');
      }
      if (frame.allowHistoryPull === true && frame.persist !== true) {
        fail('argument-combination', 'allowHistoryPull requires persist=true');
      }
    },
  },
  queued: {
    rules: [REQUEST_ID, uint('requestExpiresAt', { required: true }), uint('replyExpiresAt', { required: true }),
      uint('dedupExpiresAt', { required: true }), DATA_NULL],
    check: frame => {
      if ((frame.requestExpiresAt as number) > (frame.replyExpiresAt as number)
        || (frame.replyExpiresAt as number) > (frame.dedupExpiresAt as number)) fail('argument-combination', 'queued deadline order');
    },
  },
  ack: {
    rules: [
      REQUEST_ID,
      GROUP_ID,
      { key: 'status', required: true, types: ['string'], const: 'accepted' },
      uint('acceptedAt', { required: true }),
      uint('dedupExpiresAt', { required: true }),
      bool('persisted'),
      DATA_NULL,
      { key: 'error', types: ['null'] },
    ],
  },
  delivery: {
    rules: [
      REQUEST_FENCE,
      REQUEST_ID,
      AGENT_USER_ID('senderUserId'),
      AGENT_USER_ID('targetUserId'),
      GROUP_ID,
      DELIVERY_ID,
      uint('acceptedAt', { required: true }),
      uint('deadlineAt'),
      { key: 'mode', required: true, types: ['string'], enum: ['sync', 'async'] },
      ...SYNC_TIMEOUT_RULES,
      bool('persist'),
      bool('allowHistoryPull'),
      uint('issuedAt', { required: true }),
      EPOCH,
      DATA_VALUE,
    ],
    check: (frame) => {
      if (frame.mode === 'sync' && frame.deadlineAt === undefined) {
        fail('frame-required-field-missing', 'sync delivery requires deadlineAt');
      }
      if (frame.mode === 'async'
        && (frame.deadlineAt !== undefined || frame.timeoutMs !== undefined || frame.timeoutPolicy !== undefined)) {
        fail('argument-combination', 'async delivery must not carry deadline/timeout fields');
      }
    },
  },
  response: {
    rules: RESPONSE_PAYLOAD_RULES,
    check: checkFailedResponseHasError,
  },
  response_ack: {
    rules: [
      DELIVERY_ID,
      str('requestId', { pattern: REQUEST_ID_PATTERN }),
      { key: 'status', required: true, types: ['string'], const: 'recorded' },
      DATA_NULL,
    ],
  },
  delivery_release: { rules: [DELIVERY_ID, DATA_NULL] },
  cancel: {
    rules: [
      FRAME_ID,
      REQUEST_ID,
      str('deliveryId', { minLength: 1, maxLength: 128 }),
      { key: 'reason', required: true, types: ['string'], enum: ['caller', 'timeout'] },
      DATA_NULL,
    ],
  },
  cancel_ack: {
    rules: [
      FRAME_ID,
      REQUEST_ID,
      {
        key: 'cancelState',
        required: true,
        types: ['string'],
        enum: ['requested', 'not_started', 'already_finished', 'unknown'],
      },
      DATA_NULL,
    ],
  },
  cancel_result: {
    rules: [
      DELIVERY_ID,
      str('requestId', { pattern: REQUEST_ID_PATTERN }),
      { key: 'cancelState', required: true, types: ['string'], enum: ['cancelled', 'too_late', 'unknown'] },
      DATA_NULL,
    ],
  },
  request_get: { rules: [FRAME_ID, REQUEST_ID, DATA_NULL] },
  request_state: {
    rules: [
      FRAME_ID,
      REQUEST_ID,
      str('groupId', { types: ['string', 'null'], maxLength: 128 }),
      {
        key: 'data',
        required: true,
        types: ['object'],
        object: [
          { key: 'lookup', required: true, types: ['string'], enum: ['found', 'unknown_or_expired'] },
          { key: 'acceptance', required: true, types: ['string'], enum: ['not_accepted', 'accepted', 'unknown'] },
          {
            key: 'execution',
            required: true,
            types: ['string'],
            enum: ['not_started', 'succeeded', 'failed', 'cancelled', 'unknown'],
          },
          {
            key: 'waiterState',
            required: true,
            types: ['string'],
            enum: ['waiting', 'completed', 'failed', 'timed_out', 'cancelled', 'disconnected'],
          },
          {
            key: 'cancelState',
            required: true,
            types: ['string'],
            enum: ['none', 'requested', 'confirmed', 'too_late', 'unknown'],
          },
          { key: 'dedupExpiresAt', required: true, types: ['integer', 'null'], minimum: 0 },
          {
            key: 'result',
            required: true,
            types: ['object', 'null'],
            object: RESPONSE_PAYLOAD_RULES,
          },
        ],
      },
      { key: 'error', types: ['null'] },
    ],
    check: (frame) => {
      const data = (frame as { data?: { result?: Record<string, unknown> | null } }).data;
      if (data?.result) checkFailedResponseHasError(data.result);
    },
  },
  history_get: {
    rules: [
      FRAME_ID,
      GROUP_ID,
      str('cursor', { types: ['string', 'null'], maxLength: HISTORY_CURSOR_MAX_LENGTH }),
      {
        key: 'limit',
        types: ['integer'],
        minimum: 1,
        maximum: RELAY_DEFAULTS.historyPageMaxLimit,
      },
      DATA_NULL,
    ],
  },
  history_page: {
    rules: [
      FRAME_ID,
      GROUP_ID,
      {
        key: 'data',
        required: true,
        types: ['object'],
        object: [
          {
            key: 'records',
            required: true,
            types: ['array'],
            maxItems: RELAY_DEFAULTS.historyPageMaxLimit,
            items: [
              { key: 'seq', required: true, types: ['string'], pattern: /^[0-9]{1,20}$/ },
              { key: 'direction', required: true, types: ['string'], enum: ['outgoing', 'incoming'] },
              { key: 'recordType', required: true, types: ['string'], enum: ['request', 'response'] },
              { key: 'requestId', required: true, types: ['string'], pattern: REQUEST_ID_PATTERN },
              str('senderUserId', { types: ['string', 'null'], maxLength: 128 }),
              uint('createdAt', { required: true }),
              { key: 'expiresAt', types: ['integer', 'null'], minimum: 0 },
              { key: 'allowHistoryPull', required: true, types: ['boolean'] },
              bool('persisted'),
              { key: 'status', types: ['string', 'null'], enum: ['completed', 'failed', null] },
              OPTIONAL_ERROR,
              { key: 'data', required: true, types: ['object', 'array', 'string', 'number', 'boolean', 'null'] },
            ],
          },
          str('nextCursor', { required: true, types: ['string', 'null'], maxLength: HISTORY_CURSOR_MAX_LENGTH }),
          { key: 'snapshotMaxSeq', required: true, types: ['string'], pattern: /^[0-9]{1,20}$/ },
        ],
      },
      { key: 'error', types: ['null'] },
    ],
  },
  presence_get: {
    rules: [FRAME_ID, { key: 'targetUserIds', required: true, types: ['array'] }, DATA_NULL],
    check: (frame) => {
      const ids = frame.targetUserIds;
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
          ids.some(id => typeof id !== 'string' || !id || id.length > 128) ||
          new Set(ids).size !== ids.length) fail('argument-combination', 'targetUserIds must be 1..100 distinct IM user IDs');
    },
  },
  presence_state: {
    rules: [FRAME_ID, uint('checkedAtMs', { required: true }), {
      key: 'states', required: true, types: ['array'], maxItems: 100,
      items: [str('userId', { required: true, minLength: 1, maxLength: 128 }),
        { key: 'state', required: true, types: ['string'], enum: ['online', 'offline', 'unknown'] }],
    }, DATA_NULL],
    check: (frame) => {
      const states = frame.states as { userId: string }[];
      if (states.length < 1 || new Set(states.map(item => item.userId)).size !== states.length) {
        fail('argument-combination', 'presence states must be nonempty and distinct');
      }
    },
  },
  error: {
    rules: [
      str('frameId', { minLength: 1, maxLength: 128 }),
      str('requestId', { pattern: REQUEST_ID_PATTERN }),
      str('groupId', { types: ['string', 'null'], maxLength: 128 }),
      REQUIRED_ERROR,
      DATA_VALUE,
    ],
  },
};

/** Per-type top-level rules, including the envelope fields every frame must carry. */
const TOP_RULES = Object.fromEntries(
  (Object.keys(FRAME_SPECS) as FrameType[]).map((type) => [
    type,
    [
      { key: 'version', required: true, types: ['integer'], const: PROTOCOL_VERSION },
      { key: 'type', required: true, types: ['string'], const: type },
      ...FRAME_SPECS[type].rules,
    ] as readonly FieldRule[],
  ]),
) as unknown as Record<FrameType, readonly FieldRule[]>;

/** 业务帧的非空 data 不能超过 10 MiB；落库及客户端较小限制在发送/应用层继续校验。 */
const DATA_BUDGET_TYPES = new Set<FrameType>(['request', 'delivery', 'response']);

/* -------------------------------------------------------------------------- */
/* Decode / encode                                                             */
/* -------------------------------------------------------------------------- */

export interface DecodeOptions {
  /** When set, the frame must be legal for this direction (receiver-side enforcement). */
  direction?: FrameDirection;
}

/** Decode and validate one WebSocket text frame. Throws `RelayError` on any violation. */
export function decodeFrame(text: string, options: DecodeOptions = {}): RelayFrame {
  if (typeof text !== 'string') fail('envelope-not-object', 'frame must be a text frame');
  if (utf8ByteLength(text) > RELAY_DEFAULTS.frameBytes) fail('json-frame-too-large', 'frame exceeds encoded byte limit');
  return validateFrame(strictParseJson(text), options);
}

/** Validate an already parsed value as a frame. */
export function validateFrame(value: JSONValue, options: DecodeOptions = {}): RelayFrame {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('envelope-not-object', 'top level');
  const frame = value as { [key: string]: JSONValue };

  if (frame.type === undefined) fail('envelope-type-missing', 'type');
  if (typeof frame.type !== 'string' || !(FRAME_TYPES as readonly string[]).includes(frame.type)) {
    fail('envelope-type-unknown', `type=${JSON.stringify(frame.type)}`);
  }
  const frameType = frame.type as FrameType;
  if (!Object.prototype.hasOwnProperty.call(frame, 'version')) fail('envelope-version-missing', 'version');
  if (frame.version !== PROTOCOL_VERSION) fail('envelope-version-mismatch', `version=${String(frame.version)}`);
  if (!Object.prototype.hasOwnProperty.call(frame, 'data')) fail('envelope-data-missing', 'data');
  if (options.direction && !FRAME_DIRECTIONS[frameType].includes(options.direction)) {
    fail('frame-direction', `${frameType} on ${options.direction}`);
  }

  const spec = FRAME_SPECS[frameType];
  validateFields(frame, TOP_RULES[frameType], '');
  spec.check?.(frame);

  const data = frame.data;
  const nullOnly = spec.rules.some((rule) => rule.key === 'data' && rule.types?.length === 1 && rule.types[0] === 'null');
  if (nullOnly && data !== null) fail('frame-data-non-null', frameType);
  if (DATA_BUDGET_TYPES.has(frameType) && data !== null && canonicalByteLength(data as JSONValue) > RELAY_DEFAULTS.dataBytes) {
    fail('data-too-large', `${frameType}.data`);
  }
  // 嵌套业务数据不能借 request_state/history_page 的大包装绕过单值上限。
  const checkValue = (value: JSONValue | undefined, path: string): void => {
    if (value !== undefined && value !== null && canonicalByteLength(value) > RELAY_DEFAULTS.dataBytes)
      fail('data-too-large', path);
  };
  const checkError = (value: JSONValue | undefined, path: string): void => {
    if (value && typeof value === 'object' && !Array.isArray(value)) checkValue(value.data, `${path}.data`);
  };
  checkError(frame.error, 'error');
  if (frameType === 'request_state' && data && typeof data === 'object' && !Array.isArray(data)) {
    const result = data.result;
    if (result && typeof result === 'object' && !Array.isArray(result)) {
      checkValue(result.data, 'result.data'); checkError(result.error, 'result.error');
    }
  }
  if (frameType === 'history_page' && data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.records)) {
    for (const record of data.records) if (record && typeof record === 'object' && !Array.isArray(record)) {
      checkValue(record.data, 'records[].data'); checkError(record.error, 'records[].error');
    }
  }
  return frame as unknown as RelayFrame;
}

/** Encode one frame for writing. Applies the same whitelist and size limits as the decoder. */
export function encodeFrame(frame: RelayClientFrame | RelayServerFrame): string {
  const validated = validateFrame(frame as unknown as JSONValue);
  const text = JSON.stringify(validated);
  if (utf8ByteLength(text) > RELAY_DEFAULTS.frameBytes) fail('json-frame-too-large', 'encoded frame');
  return text;
}

/** Encode a client frame after validating it against the SDK->IM direction. */
export function encodeClientFrame(frame: RelayClientFrame): string {
  validateFrame(frame as unknown as JSONValue, { direction: 'sdk_to_im' });
  // 对外错误对象仍保持原归一化类型；线上的可选字符串无值时省略。
  // 不修改缓存的响应对象，所有同字节重传继续经过相同的确定性编码。
  const wire = frame.type === 'response' && frame.error
    ? { ...frame, error: Object.fromEntries(Object.entries(frame.error)
      .filter(([key, value]) => value !== null || (key !== 'message' && key !== 'remoteCode'))) }
    : frame;
  const text = JSON.stringify(wire);
  if (utf8ByteLength(text) > RELAY_DEFAULTS.frameBytes) fail('json-frame-too-large', 'encoded client frame');
  return text;
}

/** Canonical form of a frame, used by tests and diagnostics only (never for hashing authority). */
export function canonicalFrame(frame: RelayFrame): string {
  return canonicalize(frame as unknown as JSONValue);
}

/* -------------------------------------------------------------------------- */
/* Small builders used by the client                                           */
/* -------------------------------------------------------------------------- */

export function pingFrame(frameId: string): PingFrame {
  return { version: PROTOCOL_VERSION, type: 'ping', frameId, data: null };
}

export function pongFrame(frameId: string): PongFrame {
  return { version: PROTOCOL_VERSION, type: 'pong', frameId, data: null };
}

export function requestGetFrame(frameId: string, requestId: string): RequestGetFrame {
  return { version: PROTOCOL_VERSION, type: 'request_get', frameId, requestId, data: null };
}

export function presenceGetFrame(frameId: string, targetUserIds: string[]): PresenceGetFrame {
  return { version: PROTOCOL_VERSION, type: 'presence_get', frameId, targetUserIds, data: null };
}

export function historyGetFrame(
  frameId: string,
  groupId: string,
  cursor: string | null,
  limit: number,
): HistoryGetFrame {
  return { version: PROTOCOL_VERSION, type: 'history_get', frameId, groupId, cursor, limit, data: null };
}

export function cancelFrame(frameId: string, requestId: string, reason: 'caller' | 'timeout'): CancelFrame {
  return { version: PROTOCOL_VERSION, type: 'cancel', frameId, requestId, reason, data: null };
}

export function deliveryReleaseFrame(deliveryId: string): DeliveryReleaseFrame {
  return { version: PROTOCOL_VERSION, type: 'delivery_release', deliveryId, data: null };
}

export function cancelResultFrame(
  deliveryId: string,
  requestId: string | null,
  cancelState: CancelResultState,
): CancelResultFrame {
  const frame: CancelResultFrame = {
    version: PROTOCOL_VERSION, type: 'cancel_result', deliveryId, cancelState, data: null,
  };
  if (requestId) frame.requestId = requestId;
  return frame;
}

export function responseFrame(input: {
  requestId: string;
  deliveryId: string;
  groupId: string;
  senderUserId: string;
  status: 'completed' | 'failed';
  persisted: boolean;
  data: JSONValue;
  error?: RelayErrorData | null;
}): ResponseFrame {
  const frame: ResponseFrame = {
    version: PROTOCOL_VERSION,
    type: 'response',
    requestId: input.requestId,
    deliveryId: input.deliveryId,
    groupId: input.groupId,
    senderUserId: input.senderUserId,
    status: input.status,
    persisted: input.persisted,
    data: input.data,
  };
  if (input.status === 'failed') {
    frame.error = input.error ?? {
      code: 'REMOTE_ERROR', message: null, remoteCode: null, acceptance: 'accepted', execution: 'failed', data: null,
    };
  }
  return frame;
}

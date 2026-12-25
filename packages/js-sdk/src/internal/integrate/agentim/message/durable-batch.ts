/**
 * Durable ordered batch contract (machine publish path).
 *
 * The wire request reuses the existing `call` frame. This module owns the
 * frozen JCS hash, the strict receipt check and the normalized local limits;
 * it never touches the human publish path.
 */

import { canonicalByteLength, canonicalHash, canonicalize } from './canonical';
import { agMessageError } from './errors';
import {
  AGMSG_DEFAULTS, DURABLE_BATCH_MODE_ORDERED_V1, DURABLE_BATCH_OPERATION, REQUEST_ID_PATTERN,
  isVirtualGroupId,
} from './protocol';
import type { DurableBatchOptions, JSONValue, NormalizedDurableBatchOptions } from './types';
import type { OutboundEnvelope } from './store';

export { DURABLE_BATCH_MODE_ORDERED_V1, DURABLE_BATCH_OPERATION };

export const DURABLE_BATCH_VERSION = 1 as const;
export const DURABLE_BATCH_MAX_ITEMS = 32;
export const DURABLE_BATCH_LEGACY_MAX_REQUEST_BYTES = 192 * 1024;
export const DURABLE_BATCH_MAX_REQUEST_BYTES = 480 * 1024;
export const DURABLE_BATCH_MAX_QUEUED_ITEMS = 1024;
export const DURABLE_BATCH_MAX_QUEUED_BYTES = 32 * 1024 * 1024;
export const DURABLE_BATCH_MAX_GROUPS = 128;
export const DURABLE_BATCH_MAX_RETRIES_PER_CONNECTION = 5;
export const DURABLE_BATCH_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;
export const DURABLE_BATCH_GROUP_PATTERN = /^agv_[0-9a-f]{64}$/;
/** 完整WS帧上限沿用 agmsg/v1；批次request自身预算再留出外层空间。 */
export const DURABLE_BATCH_MAX_FRAME_BYTES = AGMSG_DEFAULTS.frameBytes;

export const DEFAULT_DURABLE_BATCH_OPTIONS: NormalizedDurableBatchOptions = {
  waitMs: 2,
  maxItems: DURABLE_BATCH_MAX_ITEMS,
  maxRequestBytes: DURABLE_BATCH_LEGACY_MAX_REQUEST_BYTES,
  maxQueuedItems: DURABLE_BATCH_MAX_QUEUED_ITEMS,
  maxQueuedBytes: DURABLE_BATCH_MAX_QUEUED_BYTES,
  maxGroups: DURABLE_BATCH_MAX_GROUPS,
  maxInFlightGroups: 4,
  maxRetriesPerConnection: DURABLE_BATCH_MAX_RETRIES_PER_CONNECTION,
  retryInitialBackoffMs: 100,
  retryMaxBackoffMs: 2_000,
  claimLeaseMs: 10_000,
};

/* -------------------------------------------------------------------------- */
/* Wire shapes                                                                 */
/* -------------------------------------------------------------------------- */

export interface DurableBatchItem {
  clientMessageId: string;
  data: JSONValue;
}

/** 请求中的冻结成员；batchHash 不包含自身与 frameId。 */
export interface DurableBatchRequest {
  version: 1;
  batchId: string;
  groupId: string;
  items: DurableBatchItem[];
  batchHash: string;
}

export interface DurableBatchResultItem {
  clientMessageId: string;
  serverMessageId: string;
}

/** 完整批次accepted回执；单条结果不虚构seq。 */
export interface DurableBatchResult {
  version: 1;
  batchId: string;
  groupId: string;
  batchHash: string;
  state: 'accepted';
  items: DurableBatchResultItem[];
}

/** 哈希输入：version、batchId、groupId、完整有序items。 */
export type DurableBatchHashInput = Omit<DurableBatchRequest, 'batchHash'>;

/* -------------------------------------------------------------------------- */
/* Persisted rows (IndexedDB, one message per row)                             */
/* -------------------------------------------------------------------------- */

/** 待发索引行；key = `${groupId}\0${本地序号20位}`。 */
export interface DurableBatchQueueRow {
  key: string;
  groupId: string;
  clientMessageId: string;
  /** 单调本地序号，十进制字符串；只用于同群顺序。 */
  seq: string;
  /** data的规范JSON字节数，用于有界容量统计。 */
  bytes: number;
  createdAtMs: number;
}

/** 已封批记录；只在未决期间存在，确认后原子删除。 */
export interface DurableBatchRecord {
  groupId: string;
  batchId: string;
  batchHash: string;
  /** 冻结的完整有序成员；重试必须逐字节复用。 */
  items: DurableBatchItem[];
  /** 对应待发索引键，确认时与批次同事务删除。 */
  queueKeys: string[];
  createdAtMs: number;
}

/** 单群队列状态；paused只阻止放行，不丢数据也不阻止继续入队。 */
export interface DurableBatchGroupRecord {
  groupId: string;
  count: number;
  bytes: number;
  paused: boolean;
  pauseReason: string;
  updatedAtMs: number;
}

/** 全局有界容量与单调本地序号。 */
export interface DurableBatchMetaRecord {
  nextSeq: string;
  count: number;
  bytes: number;
  groups: number;
}

/** 本地单写claim；释放保留generation单调递增，避免旧代际复用。 */
export interface DurableBatchLeaseRecord {
  owner: string;
  userId: string;
  generation: number;
  untilMs: number;
}

export interface DurableBatchEnqueueInput {
  groupId: string;
  conversationId: string;
  clientMessageId: string;
  data: JSONValue;
  dataHash: string;
  /** data规范JSON字节数。 */
  dataBytes: number;
  createdAtMs: number;
}

export interface DurableBatchEnqueueResult {
  enqueued: boolean;
  envelope: OutboundEnvelope;
  /** 该群当前待发条数；用于积压时跳过第二次等待。 */
  groupCount: number;
}

/* -------------------------------------------------------------------------- */
/* Hash and request builders                                                   */
/* -------------------------------------------------------------------------- */

export function durableBatchHash(input: DurableBatchHashInput): string {
  return canonicalHash({
    version: input.version,
    batchId: input.batchId,
    groupId: input.groupId,
    items: input.items as unknown as JSONValue,
  });
}

/** 用冻结成员生成请求；hash由同一组字段计算，不包含frameId。 */
export function buildDurableBatchRequest(input: {
  batchId: string;
  groupId: string;
  items: DurableBatchItem[];
}): DurableBatchRequest {
  const base: DurableBatchHashInput = {
    version: DURABLE_BATCH_VERSION,
    batchId: input.batchId,
    groupId: input.groupId,
    items: input.items,
  };
  return { ...base, batchHash: durableBatchHash(base) };
}

/** 批次request的JCS字节数；用于封批的192KiB预算。 */
export function durableBatchRequestBytes(request: DurableBatchRequest): number {
  return canonicalByteLength(request as unknown as JSONValue);
}

/** 恢复时校验冻结记录仍然自洽；损坏必须报告并暂停，不能重拆/清零。 */
export function validateDurableBatchRecord(record: DurableBatchRecord): void {
  if (!DURABLE_BATCH_GROUP_PATTERN.test(record.groupId)) {
    throw agMessageError('INTERNAL', 'durable batch record has an invalid groupId', { groupId: record.groupId });
  }
  if (!REQUEST_ID_PATTERN.test(record.batchId)) {
    throw agMessageError('INTERNAL', 'durable batch record has an invalid batchId', { groupId: record.groupId });
  }
  if (record.items.length < 1 || record.items.length > DURABLE_BATCH_MAX_ITEMS) {
    throw agMessageError('INTERNAL', 'durable batch record has an invalid item count', { groupId: record.groupId });
  }
  if (record.queueKeys.length !== record.items.length) {
    throw agMessageError('INTERNAL', 'durable batch record queue index is inconsistent', { groupId: record.groupId });
  }
  const seen = new Set<string>();
  for (const item of record.items) {
    if (!REQUEST_ID_PATTERN.test(item.clientMessageId) || seen.has(item.clientMessageId)) {
      throw agMessageError('INTERNAL', 'durable batch record contains an invalid or duplicate clientMessageId', {
        groupId: record.groupId,
      });
    }
    seen.add(item.clientMessageId);
  }
  const expected = durableBatchHash({
    version: DURABLE_BATCH_VERSION,
    batchId: record.batchId,
    groupId: record.groupId,
    items: record.items,
  });
  if (expected !== record.batchHash || !DURABLE_BATCH_HASH_PATTERN.test(record.batchHash)) {
    throw agMessageError('INTERNAL', 'durable batch record hash does not match its frozen items', {
      groupId: record.groupId,
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Strict receipt                                                              */
/* -------------------------------------------------------------------------- */

function exactKeys(value: { [key: string]: JSONValue }, expected: readonly string[], label: string): void {
  const keys = Object.keys(value);
  if (keys.length !== expected.length || expected.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
    throw agMessageError('INVALID_ARGUMENT', `${label} has an unexpected field set`);
  }
}

function resultText(value: JSONValue | undefined, label: string, maxLength = 128): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > maxLength) {
    throw agMessageError('INVALID_ARGUMENT', `${label} must be a string of 1..${maxLength} characters`);
  }
  return value;
}

/**
 * 严格校验完整批次回执：同batch/群/摘要、同长度、同顺序、无重复成员。
 * 任何部分、乱序、重复或摘要不符都不是成功，调用方保留原批次恢复。
 */
export function parseDurableBatchResult(
  result: { [key: string]: JSONValue },
  expected: Pick<DurableBatchRecord, 'batchId' | 'groupId' | 'batchHash' | 'items'>,
): DurableBatchResult {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    throw agMessageError('INVALID_ARGUMENT', 'durable batch result must be an object');
  }
  exactKeys(result, ['version', 'batchId', 'groupId', 'batchHash', 'state', 'items'], 'durable batch result');
  if (result.version !== DURABLE_BATCH_VERSION) {
    throw agMessageError('INVALID_ARGUMENT', 'durable batch result version mismatch');
  }
  if (result.batchId !== expected.batchId) {
    throw agMessageError('INVALID_ARGUMENT', 'durable batch result batchId mismatch');
  }
  if (result.groupId !== expected.groupId) {
    throw agMessageError('INVALID_ARGUMENT', 'durable batch result groupId mismatch');
  }
  if (result.batchHash !== expected.batchHash || !DURABLE_BATCH_HASH_PATTERN.test(String(result.batchHash))) {
    throw agMessageError('INVALID_ARGUMENT', 'durable batch result batchHash mismatch');
  }
  if (result.state !== 'accepted') {
    throw agMessageError('INVALID_ARGUMENT', 'durable batch result is not accepted');
  }
  const items = result.items;
  if (!Array.isArray(items)) {
    throw agMessageError('INVALID_ARGUMENT', 'durable batch result items must be an array');
  }
  if (items.length !== expected.items.length) {
    throw agMessageError('INVALID_ARGUMENT', 'durable batch result item count mismatch');
  }
  const seen = new Set<string>();
  const parsed: DurableBatchResultItem[] = [];
  const serverIds = new Set<string>();
  for (let index = 0; index < items.length; index += 1) {
    const raw = items[index];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw agMessageError('INVALID_ARGUMENT', 'durable batch result item must be an object');
    }
    const item = raw as { [key: string]: JSONValue };
    exactKeys(item, ['clientMessageId', 'serverMessageId'], 'durable batch result item');
    const clientMessageId = resultText(item.clientMessageId, 'durable batch result clientMessageId');
    const serverMessageId = resultText(item.serverMessageId, 'durable batch result serverMessageId');
    if (!REQUEST_ID_PATTERN.test(serverMessageId) || serverIds.has(serverMessageId)) {
      throw agMessageError('INVALID_ARGUMENT', 'invalid or duplicate batch serverMessageId');
    }
    serverIds.add(serverMessageId);
    if (clientMessageId !== expected.items[index]!.clientMessageId) {
      throw agMessageError('INVALID_ARGUMENT', 'durable batch result item order mismatch');
    }
    if (seen.has(clientMessageId)) {
      throw agMessageError('INVALID_ARGUMENT', 'durable batch result contains a duplicate clientMessageId');
    }
    seen.add(clientMessageId);
    parsed.push({ clientMessageId, serverMessageId });
  }
  return {
    version: DURABLE_BATCH_VERSION,
    batchId: expected.batchId,
    groupId: expected.groupId,
    batchHash: expected.batchHash,
    state: 'accepted',
    items: parsed,
  };
}

/* -------------------------------------------------------------------------- */
/* Configuration                                                               */
/* -------------------------------------------------------------------------- */

function integerOption(value: unknown, label: string, min: number, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw agMessageError('INVALID_ARGUMENT', `${label} must be an integer within [${min},${max}]`);
  }
  return value;
}

const DURABLE_BATCH_OPTION_KEYS = new Set([
  'waitMs', 'maxItems', 'maxRequestBytes', 'maxQueuedItems', 'maxQueuedBytes', 'maxGroups',
  'maxInFlightGroups', 'maxRetriesPerConnection', 'retryInitialBackoffMs', 'retryMaxBackoffMs', 'claimLeaseMs',
]);

/**
 * 显式 machine 身份缺省开启，false 明确关闭；true 使用默认值，对象可收紧硬边界。
 * human 角色缺省保持关闭，且不能显式启用。
 */
export function normalizeDurableBatchOptions(
  value: boolean | DurableBatchOptions | undefined,
  identityRole: 'human' | 'machine',
): NormalizedDurableBatchOptions | null {
  // 仅显式机器身份缺省开启；人的默认路径不变，false始终表示明确关闭。
  if (value === false || (value === undefined && identityRole !== 'machine')) return null;
  if (identityRole !== 'machine') {
    throw agMessageError('INVALID_ARGUMENT', "durableBatch requires identityRole='machine'");
  }
  if (value === undefined || value === true) return { ...DEFAULT_DURABLE_BATCH_OPTIONS };
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw agMessageError('INVALID_ARGUMENT', 'durableBatch must be a boolean or an options object');
  }
  for (const key of Object.keys(value)) {
    if (!DURABLE_BATCH_OPTION_KEYS.has(key)) {
      throw agMessageError('INVALID_ARGUMENT', `durableBatch has an unknown option ${key}`);
    }
  }
  const defaults = DEFAULT_DURABLE_BATCH_OPTIONS;
  const maxItems = integerOption(value.maxItems, 'durableBatch.maxItems', 1, DURABLE_BATCH_MAX_ITEMS, defaults.maxItems);
  const maxRequestBytes = integerOption(
    value.maxRequestBytes, 'durableBatch.maxRequestBytes', 1, DURABLE_BATCH_MAX_REQUEST_BYTES, defaults.maxRequestBytes,
  );
  const maxGroups = integerOption(value.maxGroups, 'durableBatch.maxGroups', 1, DURABLE_BATCH_MAX_GROUPS, defaults.maxGroups);
  const retryInitialBackoffMs = integerOption(
    value.retryInitialBackoffMs, 'durableBatch.retryInitialBackoffMs', 1, 60_000, defaults.retryInitialBackoffMs,
  );
  const retryMaxBackoffMs = integerOption(
    value.retryMaxBackoffMs, 'durableBatch.retryMaxBackoffMs', retryInitialBackoffMs, 600_000, defaults.retryMaxBackoffMs,
  );
  return {
    waitMs: integerOption(value.waitMs, 'durableBatch.waitMs', 0, 5, defaults.waitMs),
    maxItems,
    maxRequestBytes,
    maxQueuedItems: integerOption(
      value.maxQueuedItems, 'durableBatch.maxQueuedItems', 1, DURABLE_BATCH_MAX_QUEUED_ITEMS, defaults.maxQueuedItems,
    ),
    maxQueuedBytes: integerOption(
      value.maxQueuedBytes, 'durableBatch.maxQueuedBytes', 1, DURABLE_BATCH_MAX_QUEUED_BYTES, defaults.maxQueuedBytes,
    ),
    maxGroups,
    maxInFlightGroups: integerOption(
      value.maxInFlightGroups, 'durableBatch.maxInFlightGroups', 1, maxGroups, defaults.maxInFlightGroups,
    ),
    maxRetriesPerConnection: integerOption(
      value.maxRetriesPerConnection,
      'durableBatch.maxRetriesPerConnection',
      0,
      DURABLE_BATCH_MAX_RETRIES_PER_CONNECTION,
      defaults.maxRetriesPerConnection,
    ),
    retryInitialBackoffMs,
    retryMaxBackoffMs,
    claimLeaseMs: integerOption(value.claimLeaseMs, 'durableBatch.claimLeaseMs', 100, 600_000, defaults.claimLeaseMs),
  };
}

/** 统一生成批次ID/消息ID可用的严格校验。 */
export function assertDurableClientMessageId(clientMessageId: string): void {
  if (!REQUEST_ID_PATTERN.test(clientMessageId)) {
    throw agMessageError('INVALID_ARGUMENT', 'clientMessageId must be 1..128 bytes of [A-Za-z0-9._:-]');
  }
}

/** 只有完整有序批次可以进入发送；空批次永远不是成功。 */
export function assertSendableBatch(record: DurableBatchRecord): void {
  validateDurableBatchRecord(record);
  const request = buildDurableBatchRequest({ batchId: record.batchId, groupId: record.groupId, items: record.items });
  if (durableBatchRequestBytes(request) > DURABLE_BATCH_MAX_REQUEST_BYTES) {
    throw agMessageError('DATA_TOO_LARGE', 'durable batch request exceeds 480KiB', { groupId: record.groupId });
  }
  if (utf8RequestEnvelopeBytes(request) > DURABLE_BATCH_MAX_FRAME_BYTES) {
    throw agMessageError('DATA_TOO_LARGE', 'durable batch frame exceeds 512KiB', { groupId: record.groupId });
  }
}

/** 仅用于本地预算检查；最终仍由encodeClientFrame校验真实帧。 */
function utf8RequestEnvelopeBytes(request: DurableBatchRequest): number {
  return canonicalByteLength({
    t: 'call',
    frameId: 'x'.repeat(128),
    operation: DURABLE_BATCH_OPERATION,
    request: request as unknown as JSONValue,
  });
}

/** 便于本地测试/诊断的只读规范化文本。 */
export function canonicalDurableBatchRequest(request: DurableBatchRequest): string {
  return canonicalize(request as unknown as JSONValue);
}

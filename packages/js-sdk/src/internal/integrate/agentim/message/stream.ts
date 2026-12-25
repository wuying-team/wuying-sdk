/**
 * Stream replay (replay_v1) local receive pipeline.
 *
 * Stream packets arrive as transient deliveries carrying `stream` metadata and
 * are kept completely separate from the durable inbox/cursors. This module
 * owns:
 *
 *  - per-(groupId, senderUserId, streamId) in-memory cursors; the contract says
 *    a same-client reconnect keeps stream cursors while a new client does not
 *    claim recovery, so cursors are intentionally NOT persisted;
 *  - per-seq dedupe with a bounded hash window; the same seq with a different
 *    payload OR different stream/message identity is reported as
 *    MESSAGE_CONFLICT and never delivered twice;
 *  - bounded gap replay through `stream_history`: a gap schedules a replay from
 *    the cursor, live packets are buffered under hard count/byte budgets, and a
 *    page whose requested range fell below `minSeq-1` surfaces `truncated`
 *    explicitly before continuing from `minSeq` — rows are never silently
 *    skipped;
 *  - explicit lifecycle notification (`closed` / `truncated` / `not_found`)
 *    through the stream outlet and the existing error subscription; a stalled
 *    recovery is reported once instead of pretending the stream completed;
 *  - runtime fences: replay pages are only emitted while the originating
 *    connection epoch and the observed membership generation still match, so a
 *    page from a superseded connection or a revoked group can never surface;
 *  - same-client reconnect catch-up: a new welcome re-derives every receiving,
 *    non-ended cursor from the server without waiting for another push; a
 *    temporary disconnect keeps cursors, while a real close or a group
 *    revocation drops the affected cursors.
 *
 * Everything here is bounded: at most MAX_CURSORS tracked streams,
 * MAX_STREAM_BUFFER packets / MAX_BUFFER_BYTES buffered bytes per stream,
 * MAX_CONCURRENT_REPLAYS in-flight `stream_history` calls with a bounded
 * pending queue, a bounded page/attempt recovery budget per gap, and a bounded
 * per-seq hash window. Payloads stay opaque: this module never inspects `data`.
 */

import { canonicalByteLength, canonicalHash } from './canonical';
import { agMessageError, toAgMessageError, type AgMessageError } from './errors';
import { STREAM_DEFAULTS, STREAM_ID_PATTERN, validateFrame, type DeliveryFrame } from './protocol';
import type {
  JSONValue, StreamDeliveryPacket, StreamHistoryPage, StreamLifecycleStatus,
  StreamPhase, StreamState, StreamEvent,
} from './types';
import { ZERO_SEQ } from './store';

const MAX_REPLAY_PAGES = 64;
const MAX_REPLAY_ATTEMPTS = 5;
const MAX_HASH_WINDOW = 4096;
const MAX_STREAM_BUFFER = 256;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;
const TAIL_SILENCE_DELAYS_MS = [8_000, 16_000, 32_000] as const;
const TAIL_SILENCE_TICK_MS = 2_000;
const MAX_CURSORS = 64;
const MAX_CONCURRENT_REPLAYS = 2;
const MAX_QUEUED_REPLAYS = MAX_CURSORS;
const STREAM_SEQ_LOCAL_PATTERN = /^[0-9]{1,16}$/;
const STREAM_SEQ_LIMIT = 9007199254740991n;

export interface StreamListQuery {
  groupId: string;
  limit?: number;
  cursor?: string;
}

export interface StreamStateQuery {
  groupId: string;
  senderUserId: string;
  streamId: string;
}

export interface StreamHistoryQuery {
  groupId: string;
  senderUserId: string;
  streamId: string;
  /** Decimal string; exclusive lower bound. Defaults to 0 (the stream head). */
  afterSeq?: string;
  /** 1..100, default 20. */
  maxRecords?: number;
}

/** Runtime fence captured when a replay starts and re-checked before emitting. */
export interface StreamFence {
  /** Connection epoch: bumps on welcome, socket loss and close. */
  epoch: number;
  /** Observed membership generation for the group; 0 means "not yet observed". */
  generation: number;
}

export interface StreamReceivePorts {
  /** Deliver one in-order packet: low-level onDelivery plus the stream outlet. */
  packet(packet: StreamDeliveryPacket): void;
  /** Explicit lifecycle notification (already de-duplicated per cursor). */
  lifecycle(event: Extract<StreamEvent, { type: 'lifecycle' }>): void;
  /** Sanitized error report; the message must never contain payload bytes. */
  error(error: AgMessageError): void;
  /** Read-only `stream_history` call; replayed from the bounded window only. */
  history(query: { groupId: string; senderUserId: string; streamId: string; afterSeq: string; maxRecords: number }): Promise<StreamHistoryPage>;
  /** Fence source; replay emissions stop once it moves (new connection/epoch/membership). */
  fence(groupId: string): StreamFence;
}

interface BufferedPacket {
  packet: StreamDeliveryPacket;
  bytes: number;
}

interface ReceiveCursor {
  key: string;
  groupId: string;
  senderUserId: string;
  streamId: string;
  /** True once any packet for this stream was received (catch-up only follows these). */
  receiving: boolean;
  /** Highest contiguous delivered seq. */
  lastSeq: bigint;
  /** 已知服务端水位；即使末包没有 Push、乱序缓冲为空，也必须补到这里。 */
  targetSeq: bigint;
  /** 服务端结束水位，与本地接收完成分开；undefined 表示尚未观察到结束。 */
  closedSeq?: bigint;
  /** 重连发生时旧补拉仍在途，待旧请求退出后按新连接代际重试。 */
  catchUpRequested: boolean;
  /** seq -> packet hash within the retained window (conflict detection). */
  hashes: Map<string, string>;
  window: string[];
  /** Out-of-order packets waiting for the gap to close (bounded count/bytes). */
  buffer: Map<string, BufferedPacket>;
  bufferBytes: number;
  replayAttempts: number;
  /** One explicit stall report per recovery episode; never a silent complete. */
  stalledReported: boolean;
  lastActivityMs: number;
  silenceProbeCount: number;
  lastProbeAtMs: number;
  readonly notified: Set<StreamLifecycleStatus>;
}

function cursorKey(groupId: string, senderUserId: string, streamId: string): string {
  return `${groupId}\u0000${senderUserId}\u0000${streamId}`;
}

/**
 * Dedupe/conflict hash: an identical seq must match on stream metadata,
 * message identity AND payload. `replayed` is excluded so a live packet and
 * its history copy hash equal.
 */
function packetHash(packet: StreamDeliveryPacket): string {
  try {
    return canonicalHash({
      groupId: packet.groupId,
      senderUserId: packet.senderUserId,
      streamId: packet.streamId,
      seq: packet.seq,
      phase: packet.phase ?? null,
      issuedAtMs: packet.issuedAtMs ?? null,
      messageId: packet.messageId,
      clientMessageId: packet.clientMessageId,
      data: packet.data,
    });
  } catch {
    return '';
  }
}

function packetBytes(packet: StreamDeliveryPacket): number {
  try {
    return canonicalByteLength(packet.data);
  } catch {
    return 0;
  }
}

/* -------------------------------------------------------------------------- */
/* Strict result parsing (stream_list / stream_state / stream_history)         */
/* -------------------------------------------------------------------------- */

function requireText(source: { [key: string]: JSONValue }, key: string, maxLength = 128): string {
  const value = source[key];
  if (typeof value !== 'string' || value.length < 1 || value.length > maxLength) {
    throw agMessageError('INVALID_ARGUMENT', `stream result field ${key} must be a string`);
  }
  return value;
}

function requireCount(source: { [key: string]: JSONValue }, key: string): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw agMessageError('INVALID_ARGUMENT', `stream result field ${key} must be a non-negative safe integer`);
  }
  return value;
}

function requireSeq(source: { [key: string]: JSONValue }, key: string): string {
  const value = source[key];
  if (typeof value !== 'string' || !STREAM_SEQ_LOCAL_PATTERN.test(value) || BigInt(value) > STREAM_SEQ_LIMIT) {
    throw agMessageError('INVALID_ARGUMENT', `stream result field ${key} must be a decimal string within [0,${STREAM_SEQ_LIMIT}]`);
  }
  return value;
}

const STREAM_STATUSES = new Set(['active', 'closing', 'closed', 'truncated', 'not_found']);

export function parseStreamState(raw: JSONValue, expected: { groupId: string; senderUserId?: string; streamId?: string }): StreamState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw agMessageError('INVALID_ARGUMENT', 'stream state must be an object');
  }
  const source = raw as { [key: string]: JSONValue };
  const groupId = requireText(source, 'groupId');
  const senderUserId = requireText(source, 'senderUserId');
  const streamId = requireText(source, 'streamId');
  const status = requireText(source, 'status', 16);
  if (!STREAM_STATUSES.has(status)) {
    throw agMessageError('INVALID_ARGUMENT', `stream status ${status} is unknown`);
  }
  if (groupId !== expected.groupId
    || (expected.senderUserId !== undefined && senderUserId !== expected.senderUserId)
    || (expected.streamId !== undefined && streamId !== expected.streamId)) {
    throw agMessageError('CONFLICT', 'stream state does not match the requested stream', { groupId });
  }
  const state: StreamState = {
    groupId,
    senderUserId,
    streamId,
    status: status as StreamState['status'],
    minSeq: requireSeq(source, 'minSeq'),
    maxSeq: requireSeq(source, 'maxSeq'),
    updatedAtMs: requireCount(source, 'updatedAtMs'),
    expiresAtMs: requireCount(source, 'expiresAtMs'),
  };
  if (BigInt(state.minSeq) > BigInt(state.maxSeq) && BigInt(state.maxSeq) !== 0n) {
    throw agMessageError('INVALID_ARGUMENT', 'stream state minSeq exceeds maxSeq', { groupId });
  }
  return state;
}

export function parseStreamListResult(raw: JSONValue, expected: { groupId: string }): { streams: StreamState[]; nextCursor: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw agMessageError('INVALID_ARGUMENT', 'stream_list result must be an object');
  }
  const source = raw as { [key: string]: JSONValue };
  if (!Array.isArray(source.streams)) {
    throw agMessageError('INVALID_ARGUMENT', 'stream_list result must carry a streams array');
  }
  const streams = source.streams.map((entry) => parseStreamState(entry, { groupId: expected.groupId }));
  const cursor = source.nextCursor;
  if (typeof cursor !== 'string' || cursor.length > 1024) {
    throw agMessageError('INVALID_ARGUMENT', 'stream_list nextCursor must be a string');
  }
  return { streams, nextCursor: cursor };
}

function parseHistoryRecord(
  raw: JSONValue,
  query: { groupId: string; senderUserId: string; streamId: string },
): StreamDeliveryPacket {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw agMessageError('INVALID_ARGUMENT', 'stream history record must be an object');
  }
  const record = raw as { [key: string]: JSONValue };
  // 新协议没有兼容旧的扁平seq格式；每条历史必须是完整且范围一致的delivery。
  validateFrame(record, { direction: 'im_to_sdk' });
  const bound = record.stream as { [key: string]: JSONValue } | undefined;
  if (record.t !== 'delivery' || record.deliveryClass !== 'transient' || record.groupId !== query.groupId ||
      !bound || bound.id !== query.streamId || record.seq !== null) {
    throw agMessageError('CONFLICT', 'stream history record scope mismatch', { groupId: query.groupId });
  }
  // A record mirrors a delivery frame: the ordinal lives in `stream.seq`, but a
  // trimmed row carrying a top-level decimal `seq` is accepted as well.
  const streamMeta = record.stream;
  let seq: string | null = null;
  let phase: StreamPhase | undefined;
  let issuedAtMs: number | undefined;
  if (typeof streamMeta === 'object' && streamMeta !== null && !Array.isArray(streamMeta)) {
    const meta = streamMeta as { [key: string]: JSONValue };
    if (typeof meta.seq === 'string' && STREAM_SEQ_LOCAL_PATTERN.test(meta.seq) && BigInt(meta.seq) >= 1n) seq = meta.seq;
    if (meta.phase === 'start' || meta.phase === 'delta' || meta.phase === 'end') phase = meta.phase;
    if (typeof meta.issuedAtMs === 'number' && Number.isSafeInteger(meta.issuedAtMs) && meta.issuedAtMs > 0) issuedAtMs = meta.issuedAtMs;
  }
  if (seq === null && typeof record.seq === 'string' && STREAM_SEQ_LOCAL_PATTERN.test(record.seq) && BigInt(record.seq) >= 1n) {
    seq = record.seq;
  }
  if (seq === null) {
    throw agMessageError('INVALID_ARGUMENT', 'stream history record is missing its ordinal seq');
  }
  const senderUserId = requireText(record, 'senderUserId');
  if (senderUserId !== query.senderUserId) {
    throw agMessageError('CONFLICT', 'stream history record sender does not match the bound sender', { groupId: query.groupId });
  }
  if (record.data === undefined) {
    throw agMessageError('INVALID_ARGUMENT', 'stream history record is missing data');
  }
  return {
    groupId: query.groupId,
    senderUserId,
    streamId: query.streamId,
    seq,
    phase,
    issuedAtMs,
    messageId: requireText(record, 'messageId'),
    clientMessageId: typeof record.clientMessageId === 'string' ? record.clientMessageId : '',
    data: record.data,
    replayed: true,
  };
}

export function parseStreamHistoryResult(
  raw: JSONValue,
  query: { groupId: string; senderUserId: string; streamId: string },
): StreamHistoryPage {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw agMessageError('INVALID_ARGUMENT', 'stream_history result must be an object');
  }
  const source = raw as { [key: string]: JSONValue };
  const state = parseStreamState(source, query);
  const recordsRaw = source.records;
  if (recordsRaw !== undefined && !Array.isArray(recordsRaw)) {
    throw agMessageError('INVALID_ARGUMENT', 'stream_history records must be an array');
  }
  const records = (recordsRaw ?? []).map((entry) => parseHistoryRecord(entry, query));
  let previous = 0n;
  for (const record of records) {
    if (BigInt(record.seq) <= previous) {
      throw agMessageError('INVALID_ARGUMENT', 'stream_history records must be strictly ascending');
    }
    previous = BigInt(record.seq);
  }
  const nextAfterSeq = typeof source.nextAfterSeq === 'string' && STREAM_SEQ_LOCAL_PATTERN.test(source.nextAfterSeq)
    ? source.nextAfterSeq
    : ZERO_SEQ;
  return { state, records, nextAfterSeq, more: source.more === true };
}

/* -------------------------------------------------------------------------- */
/* Receive pipeline                                                            */
/* -------------------------------------------------------------------------- */

export class StreamReceive {
  private readonly cursors = new Map<string, ReceiveCursor>();
  private readonly activeReplays = new Set<ReceiveCursor>();
  private readonly queuedReplays = new Set<ReceiveCursor>();
  private readonly replayQueue: ReceiveCursor[] = [];
  private closed = false;
  private silenceTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly ports: StreamReceivePorts) {}

  /** Handle one live stream delivery; ordering/dedupe/gap replay is internal. */
  receive(frame: DeliveryFrame): void {
    if (this.closed) return;
    const meta = frame.stream;
    if (!meta) return;
    const packet: StreamDeliveryPacket = {
      groupId: frame.groupId,
      senderUserId: frame.senderUserId,
      streamId: meta.id,
      seq: meta.seq,
      phase: meta.phase,
      issuedAtMs: meta.issuedAtMs,
      messageId: frame.messageId,
      clientMessageId: frame.clientMessageId,
      data: frame.data,
      replayed: false,
    };
    const cursor = this.cursorFor(frame.groupId, frame.senderUserId, meta.id);
    cursor.receiving = true;
    this.ensureSilenceTimer();
    this.accept(cursor, packet, packetHash(packet));
  }

  /** 查询只更新服务端水位；closed 不代表本地已经收到全部包。 */
  observe(state: StreamState): void {
    if (this.closed) return;
    const cursor = this.cursorFor(state.groupId, state.senderUserId, state.streamId);
    this.rememberState(cursor, state);
    this.finishIfCaughtUp(cursor);
    // 仅查询过、尚未接收过的流不自动下载；已有接收流需要继续补齐已知缺口。
    if (this.needsReplay(cursor)) this.scheduleReplay(cursor);
  }

  /** 目录只更新已有接收游标，不能因列出大量陌生历史流而挤掉正在收流的LRU。 */
  observeKnown(state: StreamState): void {
    if (this.closed || !this.cursors.has(cursorKey(state.groupId, state.senderUserId, state.streamId))) return;
    // 主动streamState/streamHistory仍使用observe；目录不创建跟踪，也不触发陌生流下载。
    this.observe(state);
  }

  /**
   * Same-client reconnect: without waiting for a new push, re-derive every
   * receiving, non-ended cursor that may have missed packets while the link
   * was down. Observed-only or ended (`closed` / `not_found`) cursors stay put.
   */
  catchUp(): void {
    if (this.closed) return;
    for (const cursor of [...this.cursors.values()]) {
      if (!cursor.receiving || this.isTerminal(cursor)) continue;
      cursor.lastActivityMs = Date.now();
      cursor.silenceProbeCount = 0;
      cursor.lastProbeAtMs = 0;
      cursor.replayAttempts = 0;
      cursor.stalledReported = false;
      if (this.activeReplays.has(cursor)) cursor.catchUpRequested = true;
      this.scheduleReplay(cursor);
    }
  }

  /** Group membership revoked: its stream tracks cannot continue to emit. */
  revokeGroup(groupId: string): void {
    for (const cursor of [...this.cursors.values()]) {
      if (cursor.groupId === groupId) this.dropCursor(cursor);
    }
  }

  /** Client close: every stream track is gone; in-flight replays fence out. */
  close(): void {
    this.closed = true;
    if (this.silenceTimer !== null) {
      clearInterval(this.silenceTimer);
      this.silenceTimer = null;
    }
    this.cursors.clear();
    this.replayQueue.length = 0;
    this.queuedReplays.clear();
  }

  private ensureSilenceTimer(): void {
    if (this.closed || this.silenceTimer !== null) return;
    this.silenceTimer = setInterval(() => this.probeSilentTails(), TAIL_SILENCE_TICK_MS);
    (this.silenceTimer as { unref?: () => void }).unref?.();
  }

  /**
   * 配套网关 slow_session 跳帧：若活跃未闭合流长时间无任何新帧到达且连接在线，
   * 按 8s -> 16s -> 32s 指数退避触发 stream_history 探测，避免仅跳过 end 尾帧时 UI 长期卡在“生成中”。
   */
  private probeSilentTails(): void {
    if (this.closed) return;
    const now = Date.now();
    for (const cursor of this.cursors.values()) {
      if (!cursor.receiving || this.isTerminal(cursor)) continue;
      if (this.activeReplays.has(cursor) || this.queuedReplays.has(cursor)) continue;
      if (cursor.silenceProbeCount >= TAIL_SILENCE_DELAYS_MS.length) continue;
      const delayMs = TAIL_SILENCE_DELAYS_MS[cursor.silenceProbeCount]!;
      const refMs = cursor.silenceProbeCount > 0
        ? Math.max(cursor.lastActivityMs, cursor.lastProbeAtMs)
        : cursor.lastActivityMs;
      if (now - refMs < delayMs) continue;
      cursor.silenceProbeCount += 1;
      cursor.lastProbeAtMs = now;
      this.scheduleReplay(cursor);
    }
  }

  private cursorFor(groupId: string, senderUserId: string, streamId: string): ReceiveCursor {
    const key = cursorKey(groupId, senderUserId, streamId);
    let cursor = this.cursors.get(key);
    if (!cursor) {
      if (this.cursors.size >= MAX_CURSORS) this.evictForNewCursor();
      cursor = {
        key,
        groupId,
        senderUserId,
        streamId,
        receiving: false,
        lastSeq: 0n,
        targetSeq: 0n,
        catchUpRequested: false,
        hashes: new Map(),
        window: [],
        buffer: new Map(),
        bufferBytes: 0,
        replayAttempts: 0,
        stalledReported: false,
        lastActivityMs: Date.now(),
        silenceProbeCount: 0,
        lastProbeAtMs: 0,
        notified: new Set(),
      };
      this.cursors.set(key, cursor);
    }
    return cursor;
  }

  private evictForNewCursor(): void {
    let candidate: ReceiveCursor | null = null;
    for (const cursor of this.cursors.values()) {
      if (this.activeReplays.has(cursor) || this.queuedReplays.has(cursor)) continue;
      if (!candidate || cursor.lastActivityMs < candidate.lastActivityMs) candidate = cursor;
    }
    if (!candidate) {
      // Every track is mid-recovery: the hard bound still wins, and the fenced
      // replay of the evicted cursor stops emitting on its next liveness check.
      for (const cursor of this.cursors.values()) {
        if (!candidate || cursor.lastActivityMs < candidate.lastActivityMs) candidate = cursor;
      }
    }
    if (candidate) this.dropCursor(candidate);
  }

  private dropCursor(cursor: ReceiveCursor): void {
    if (this.cursors.get(cursor.key) !== cursor) return;
    this.cursors.delete(cursor.key);
    const queued = this.replayQueue.indexOf(cursor);
    if (queued >= 0) this.replayQueue.splice(queued, 1);
    this.queuedReplays.delete(cursor);
  }

  private accept(cursor: ReceiveCursor, packet: StreamDeliveryPacket, hash: string): void {
    const seq = BigInt(packet.seq);
    const known = cursor.hashes.get(packet.seq);
    if (known !== undefined) {
      if (known !== hash) {
        this.ports.error(agMessageError('MESSAGE_CONFLICT',
          `stream seq ${packet.seq} was already delivered with different content`, { groupId: cursor.groupId }));
      }
      return;
    }
    if (seq <= cursor.lastSeq) return;
    const buffered = cursor.buffer.get(packet.seq);
    if (buffered && packetHash(buffered.packet) !== hash) {
      this.ports.error(agMessageError('MESSAGE_CONFLICT',
        `stream seq ${packet.seq} was already buffered with different content`, { groupId: cursor.groupId }));
      return;
    }
    // 仅在真正接纳新包时复位静默探测退避计数，避免重复包或空回放打断退避。
    cursor.lastActivityMs = Date.now();
    cursor.silenceProbeCount = 0;
    cursor.lastProbeAtMs = 0;
    // 先验证重复包一致性，冲突包不能伪造 end 并提前封住补拉。
    if (seq > cursor.targetSeq) cursor.targetSeq = seq;
    if (packet.phase === 'end' && (cursor.closedSeq === undefined || seq > cursor.closedSeq)) cursor.closedSeq = seq;
    if (seq === cursor.lastSeq + 1n) {
      this.deliver(cursor, packet, hash);
      this.flush(cursor);
      this.finishIfCaughtUp(cursor);
      if (this.needsReplay(cursor)) this.scheduleReplay(cursor);
      return;
    }
    this.bufferPacket(cursor, packet);
    // A fresh delivery is evidence the stream is alive even if bounded recovery
    // stalled earlier: grant one more history attempt, never a silent stop.
    if (cursor.replayAttempts >= MAX_REPLAY_ATTEMPTS) cursor.replayAttempts = MAX_REPLAY_ATTEMPTS - 1;
    this.scheduleReplay(cursor);
  }

  private deliver(cursor: ReceiveCursor, packet: StreamDeliveryPacket, hash: string): void {
    cursor.lastSeq = BigInt(packet.seq);
    if (cursor.lastSeq > cursor.targetSeq) cursor.targetSeq = cursor.lastSeq;
    if (packet.phase === 'end' && (cursor.closedSeq === undefined || cursor.lastSeq > cursor.closedSeq)) cursor.closedSeq = cursor.lastSeq;
    cursor.lastActivityMs = Date.now();
    cursor.hashes.set(packet.seq, hash);
    cursor.window.push(packet.seq);
    if (cursor.window.length > MAX_HASH_WINDOW) {
      const oldest = cursor.window.shift();
      if (oldest !== undefined) cursor.hashes.delete(oldest);
    }
    cursor.replayAttempts = 0;
    cursor.stalledReported = false;
    // A buffered copy of the same seq (delivered by a replay page) must not
    // survive: dedupe state, not inbox, is kept for stream packets.
    const pending = cursor.buffer.get(packet.seq);
    if (pending) {
      cursor.buffer.delete(packet.seq);
      cursor.bufferBytes = Math.max(0, cursor.bufferBytes - pending.bytes);
    }
    this.ports.packet(packet);
  }

  private bufferPacket(cursor: ReceiveCursor, packet: StreamDeliveryPacket): void {
    if (cursor.buffer.has(packet.seq) || cursor.buffer.size >= MAX_STREAM_BUFFER) return;
    const bytes = packetBytes(packet);
    if (cursor.bufferBytes + bytes > MAX_BUFFER_BYTES) return;
    cursor.buffer.set(packet.seq, { packet, bytes });
    cursor.bufferBytes += bytes;
  }

  private flush(cursor: ReceiveCursor): void {
    for (;;) {
      const next = (cursor.lastSeq + 1n).toString();
      const entry = cursor.buffer.get(next);
      if (!entry) break;
      cursor.buffer.delete(next);
      cursor.bufferBytes = Math.max(0, cursor.bufferBytes - entry.bytes);
      this.deliver(cursor, entry.packet, packetHash(entry.packet));
    }
  }

  private notify(cursor: ReceiveCursor, status: StreamLifecycleStatus): void {
    if (this.closed) return;
    if (cursor.notified.has(status)) return;
    cursor.notified.add(status);
    this.ports.lifecycle({
      type: 'lifecycle',
      groupId: cursor.groupId,
      senderUserId: cursor.senderUserId,
      streamId: cursor.streamId,
      status,
    });
  }

  private isTerminal(cursor: ReceiveCursor): boolean {
    return cursor.notified.has('not_found') || this.isCaughtUpAndClosed(cursor);
  }

  /** maxSeq 单调保留，避免较早发出的状态查询晚到后把补拉目标退回。 */
  private rememberState(cursor: ReceiveCursor, state: StreamState): void {
    const maxSeq = BigInt(state.maxSeq);
    if (maxSeq > cursor.targetSeq) cursor.targetSeq = maxSeq;
    if (state.status === 'closed') {
      if (cursor.closedSeq === undefined || maxSeq > cursor.closedSeq) cursor.closedSeq = maxSeq;
    } else if (state.status === 'truncated' || state.status === 'not_found') {
      this.notify(cursor, state.status);
    }
  }

  private isCaughtUpAndClosed(cursor: ReceiveCursor): boolean {
    return cursor.closedSeq !== undefined && cursor.lastSeq >= cursor.closedSeq
      && cursor.lastSeq >= cursor.targetSeq && cursor.buffer.size === 0;
  }

  /** 结束通知在连续交付之后发出，不能用“通知过 closed”反向决定停止补拉。 */
  private finishIfCaughtUp(cursor: ReceiveCursor): void {
    if (!cursor.notified.has('not_found') && this.isCaughtUpAndClosed(cursor)) this.notify(cursor, 'closed');
  }

  private needsReplay(cursor: ReceiveCursor): boolean {
    return cursor.receiving && !this.isTerminal(cursor)
      && (cursor.buffer.size > 0 || cursor.lastSeq < cursor.targetSeq);
  }

  /** The cursor is still registered and its captured fence still matches. */
  private isLive(cursor: ReceiveCursor, fence: StreamFence): boolean {
    if (this.closed) return false;
    if (this.cursors.get(cursor.key) !== cursor) return false;
    const current = this.ports.fence(cursor.groupId);
    return current.epoch === fence.epoch
      && (fence.generation === 0 || current.generation === fence.generation);
  }

  private reportStalled(cursor: ReceiveCursor): void {
    if (cursor.stalledReported) return;
    cursor.stalledReported = true;
    this.ports.error(agMessageError('INTERNAL',
      `stream replay for ${cursor.streamId} stopped at its bounded recovery budget with the gap still open; recovery resumes on the next delivery or reconnect`,
      { groupId: cursor.groupId }));
  }

  private scheduleReplay(cursor: ReceiveCursor): void {
    if (this.closed) return;
    if (this.cursors.get(cursor.key) !== cursor) return;
    if (this.isTerminal(cursor)) return;
    if (this.activeReplays.has(cursor) || this.queuedReplays.has(cursor)) return;
    if (cursor.replayAttempts >= MAX_REPLAY_ATTEMPTS) {
      this.reportStalled(cursor);
      return;
    }
    if (this.activeReplays.size < MAX_CONCURRENT_REPLAYS) {
      this.startReplay(cursor);
      return;
    }
    if (this.replayQueue.length < MAX_QUEUED_REPLAYS) {
      this.replayQueue.push(cursor);
      this.queuedReplays.add(cursor);
    }
    // Queue full: the next live packet, a drained slot or a reconnect
    // reschedules this cursor; the gap is never reported as completed.
  }

  private startReplay(cursor: ReceiveCursor): void {
    cursor.replayAttempts += 1;
    this.activeReplays.add(cursor);
    void this.runReplay(cursor)
      .catch((cause) => {
        if (this.closed || this.cursors.get(cursor.key) !== cursor) return;
        this.ports.error(toAgMessageError(cause, 'INTERNAL', {
          message: `stream replay for ${cursor.streamId} failed`,
          groupId: cursor.groupId,
        }));
      })
      .finally(() => {
        this.activeReplays.delete(cursor);
        if (!this.closed) {
          if (cursor.catchUpRequested) {
            cursor.catchUpRequested = false;
            this.scheduleReplay(cursor);
          }
          this.drainReplayQueue();
          this.rescheduleBufferedReplays();
        }
      });
  }

  private drainReplayQueue(): void {
    while (!this.closed && this.activeReplays.size < MAX_CONCURRENT_REPLAYS && this.replayQueue.length > 0) {
      const cursor = this.replayQueue.shift() as ReceiveCursor;
      this.queuedReplays.delete(cursor);
      this.scheduleReplay(cursor);
    }
  }

  /** 缺尾包时 buffer 也可能为空，必须同时检查服务端已知水位。重试仍受次数上限约束。 */
  private rescheduleBufferedReplays(): void {
    for (const cursor of [...this.cursors.values()]) {
      if (this.needsReplay(cursor)) this.scheduleReplay(cursor);
    }
  }

  /**
   * Bounded replay from the cursor. A truncated page is surfaced explicitly
   * (never silent): the cursor jumps to `minSeq-1` and the readable tail is
   * fetched in one more page, so rows below the window are reported as lost
   * instead of skipped. Every emission is fenced: once the connection epoch or
   * the observed membership generation moves, the run stops without emitting.
   */
  private async runReplay(cursor: ReceiveCursor): Promise<void> {
    const fence = this.ports.fence(cursor.groupId);
    let afterSeq = cursor.lastSeq;
    for (let page = 0; page < MAX_REPLAY_PAGES; page += 1) {
      let result: StreamHistoryPage;
      try {
        result = await this.ports.history({
          groupId: cursor.groupId,
          senderUserId: cursor.senderUserId,
          streamId: cursor.streamId,
          afterSeq: afterSeq.toString(),
          maxRecords: STREAM_DEFAULTS.historyMaxRecords,
        });
      } catch (cause) {
        // A failure on a moved fence belongs to a superseded connection: the
        // catch-up or the next delivery reschedules instead.
        if (!this.isLive(cursor, fence)) return;
        throw cause;
      }
      if (!this.isLive(cursor, fence)) return;
      this.rememberState(cursor, result.state);
      if (result.state.status === 'not_found') {
        return;
      }
      if (result.state.status === 'truncated') {
        this.notify(cursor, 'truncated');
        const readableStart = BigInt(result.state.minSeq);
        const jumpTo = readableStart > 0n ? readableStart - 1n : 0n;
        if (jumpTo > afterSeq) {
          afterSeq = jumpTo;
          cursor.lastSeq = jumpTo;
          // 已明确上报截断，过期窗口内的乱序副本不能再阻挡剩余尾部完成。
          for (const [seq, entry] of cursor.buffer) {
            if (BigInt(seq) <= jumpTo) {
              cursor.buffer.delete(seq);
              cursor.bufferBytes -= entry.bytes;
            }
          }
          cursor.replayAttempts = 0;
          continue;
        }
      }
      for (const record of result.records) {
        if (!this.isLive(cursor, fence)) return;
        const seq = BigInt(record.seq);
        if (seq <= cursor.lastSeq) continue;
        if (seq === cursor.lastSeq + 1n) {
          this.deliver(cursor, record, packetHash(record));
        } else {
          this.bufferPacket(cursor, record);
        }
      }
      this.flush(cursor);
      this.finishIfCaughtUp(cursor);
      if (this.isTerminal(cursor)) return;
      if (!result.more) {
        // more=false 仅表示本次翻页结束；水位尚未补齐时由 finally 有界重试。
        return;
      }
      const next = BigInt(result.nextAfterSeq);
      // 不允许页尾游标越过尚未连续交付的缺口；无进展则退出本轮，避免空转翻页。
      if (next <= afterSeq || cursor.lastSeq <= afterSeq) return;
      afterSeq = next < cursor.lastSeq ? next : cursor.lastSeq;
    }
    if (this.needsReplay(cursor)) this.reportStalled(cursor);
  }
}

/** Reject a stream id that is not a valid wire identifier (also used by sends). */
export function assertStreamId(streamId: string): void {
  if (typeof streamId !== 'string' || !STREAM_ID_PATTERN.test(streamId)) {
    throw agMessageError('INVALID_ARGUMENT', 'streamId must match [A-Za-z0-9._:-]{1,128}');
  }
}

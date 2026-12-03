/**
 * Read-only history paging.
 *
 * Receiving a `history_page` only completes a query: it never enters the
 * inbound business path and never mutates local dedup state, so an old request
 * can never be re-executed by a history pull (doc 05 §6.3, §7.4).
 *
 * Paging rule the caller must apply: `nextCursor === null` ends the scan; an
 * empty `records` array with a non-null cursor means the server hit its scan or
 * byte budget and the caller must keep paging.
 */

import { RelayError } from './errors';
import { RELAY_DEFAULTS, type HistoryPageFrame, type HistoryRecordWire } from './protocol';
import type { CallOptions, HistoryPage, HistoryQuery, HistoryRecord, RelayErrorData } from './types';

/** Frame-level caller owned by the client (requestId/frameId correlation lives there). */
export type HistoryFrameCaller = (
  query: NormalizedHistoryQuery,
  options: CallOptions,
) => Promise<HistoryPageFrame>;

export interface NormalizedHistoryQuery {
  groupId: string;
  cursor: string | null;
  limit: number;
}

export interface HistoryReaderOptions {
  defaultLimit?: number;
}

export class HistoryReader {
  private readonly defaultLimit: number;

  constructor(private readonly callFrame: HistoryFrameCaller, options: HistoryReaderOptions = {}) {
    this.defaultLimit = options.defaultLimit ?? RELAY_DEFAULTS.historyPageDefaultLimit;
  }

  /** Fetch exactly one page. The caller decides whether to continue. */
  async getPage(query: HistoryQuery, options: CallOptions = {}): Promise<HistoryPage> {
    const frame = normalizeHistoryQuery(query, this.defaultLimit);
    const page = await this.callFrame(frame, options);
    return {
      groupId: page.groupId,
      records: page.data.records.map(normalizeHistoryRecord),
      nextCursor: page.data.nextCursor,
      snapshotMaxSeq: page.data.snapshotMaxSeq,
    };
  }
}

/** `true` when the cursor says the scan is exhausted. */
export function isHistoryEnd(page: Pick<HistoryPage, 'nextCursor'>): boolean {
  return page.nextCursor === null;
}

/**
 * `true` when the page carried no records but the caller must keep going.
 * A page budget exhaustion must never be mistaken for the end of history.
 */
export function shouldContinueHistory(page: Pick<HistoryPage, 'records' | 'nextCursor'>): boolean {
  return page.records.length === 0 && page.nextCursor !== null;
}

export function normalizeHistoryQuery(
  query: HistoryQuery,
  defaultLimit: number = RELAY_DEFAULTS.historyPageDefaultLimit,
): NormalizedHistoryQuery {
  if (typeof query?.groupId !== 'string' || query.groupId.length === 0 || query.groupId.length > 128) {
    throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'history query needs a groupId of 1..128 characters' });
  }
  const cursor = query.cursor ?? null;
  if (cursor !== null && (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 2048)) {
    throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'history cursor must be a non-empty string of at most 2048 characters' });
  }
  const limit = query.limit ?? defaultLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > RELAY_DEFAULTS.historyPageMaxLimit) {
    throw new RelayError({
      code: 'INVALID_ARGUMENT',
      message: `history limit must be an integer between 1 and ${RELAY_DEFAULTS.historyPageMaxLimit}`,
    });
  }
  return { groupId: query.groupId, cursor, limit };
}

function normalizeHistoryRecord(record: HistoryRecordWire): HistoryRecord {
  return {
    seq: record.seq,
    direction: record.direction,
    recordType: record.recordType,
    requestId: record.requestId,
    senderUserId: record.senderUserId ?? null,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt ?? null,
    allowHistoryPull: record.allowHistoryPull,
    persisted: record.persisted ?? null,
    status: record.status ?? null,
    error: (record.error ?? null) as RelayErrorData | null,
    data: record.data,
  };
}

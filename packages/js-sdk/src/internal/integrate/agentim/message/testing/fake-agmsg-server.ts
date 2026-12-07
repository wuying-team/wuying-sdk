/**
 * In-process fake AG message service used by the ag-message SDK tests.
 *
 * The fake speaks the frozen agmsg/v1 text frames over an injectable
 * transport (the same `webSocketFactory` seam the real client uses) and a
 * minimal relay/v1 handshake for the control relay link, so both links are
 * exercised through the real client code paths offline: no sockets, no
 * credentials, no timers beyond the ones a test controls.
 *
 * This file is test support, not shipped code (it is not part of any entry).
 */

import type { WebSocketFactory, WebSocketLike } from '../transport/websocket';

type Json = Record<string, unknown>;

const WS_OPEN = 1;
const WS_CLOSED = 3;

export type FakeDialect = 'agmsg' | 'relay';

/** One end of an in-memory WebSocket pair. */
class FakeEndpoint implements WebSocketLike {
  readyState = 0;
  peer: FakeEndpoint | null = null;
  closedByTest = false;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  send(data: string): void {
    if (this.readyState !== WS_OPEN) throw new Error('fake socket is not open');
    const peer = this.peer;
    if (!peer) return;
    queueMicrotask(() => peer.dispatchMessage(data));
  }

  close(): void {
    if (this.readyState === WS_CLOSED) return;
    this.readyState = WS_CLOSED;
    const peer = this.peer;
    queueMicrotask(() => {
      this.dispatch('close', {});
      if (peer && peer.readyState === WS_OPEN) {
        peer.readyState = WS_CLOSED;
        peer.dispatch('close', {});
      }
    });
  }

  /** Abrupt transport drop: no close handshake reaches the client. */
  abort(): void {
    this.readyState = WS_CLOSED;
    const peer = this.peer;
    queueMicrotask(() => {
      this.dispatch('close', {});
      if (peer) {
        peer.readyState = WS_CLOSED;
        peer.dispatch('close', {});
      }
    });
  }

  open(): void {
    if (this.readyState !== 0) return;
    this.readyState = WS_OPEN;
    queueMicrotask(() => this.dispatch('open', {}));
  }

  dispatchMessage(data: string): void {
    this.dispatch('message', { data });
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  private dispatch(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

export interface FakeAgmsgOptions {
  changesErrorCode?: string;
  directoryPageSize?: number;
  /** 只延迟目录回复，供验证消息与历史请求不等待目录查询。 */
  directoryReplyDelayMs?: number;
  serverTimeMs?: number;
  platformId?: number;
  /** Visible group projections returned by list_virtual_groups. */
  groups?: Json[];
  recentResult?: Json;
  /** 仅本地测试模拟明确关闭或真实错误，不改变生产协议。 */
  recentErrorCode?: string;
  suppressRecentResult?: boolean;
  suppressHistoryGroups?: string[];
  /** Durable history records per group, ascending by seq. */
  history?: Record<string, Json[]>;
  suppressGroupWelcome?: boolean;
  suppressPublishResult?: boolean;
  /** Suppress every list_virtual_groups reply (persistent list event loss). */
  suppressListResult?: boolean;
  /** Suppress the next list_virtual_groups reply only. */
  suppressNextListResult?: boolean;
  suppressHistoryPage?: boolean;
  /** Backend-approved membership start per group: history below it is unreadable. */
  groupReadFloor?: Record<string, string>;
  /** Reply to the next list_virtual_groups pages with per-page record caps, in order. */
  historyPageSizes?: number[];
  /** Delay every history_page reply by this many ms (in-flight pages test). */
  historyPageDelayMs?: number;
  /** Serve a list_virtual_groups cursor that repeats forever (cursor loop). */
  listCursorLoop?: boolean;
  /** Serve this many list_virtual_groups replies carrying a new non-empty cursor. */
  listCursorDepth?: number;
  /** Durable publish_result reports accepted instead of persisted. */
  durableAcceptedOnly?: boolean;
  /** Reply to a publish with this definite error code instead of a result. */
  publishErrorCode?: string;
  publishErrorRetryable?: boolean;
  transientState?: 'accepted' | 'internal';
  /** Do not echo hello.streamMode (simulates a server without the stream capability). */
  suppressStreamEcho?: boolean;
  /** Drop every stream_history reply (keeps a gap replay in flight). */
  suppressStreamHistory?: boolean;
  /** Refuse the relay/v1 control handshake (no welcome). */
  failControlRelay?: boolean;
  /** Test-only owner mapping and relay state for the read-only presence frame. */
  presenceOwners?: Record<string, string>;
  presenceStates?: Record<string, 'online' | 'offline' | 'unknown'>;
}

/** A client connection as seen by the fake service. */
export class FakeAgmsgConnection {
  readonly id: string;
  readonly dialect: FakeDialect;
  userId = '';
  clientInstanceId = '';
  sessionId: string;
  readonly frames: Json[] = [];
  closed = false;
  private readonly endpoint: FakeEndpoint;

  constructor(id: string, dialect: FakeDialect, sessionId: string, endpoint: FakeEndpoint) {
    this.id = id;
    this.dialect = dialect;
    this.sessionId = sessionId;
    this.endpoint = endpoint;
  }

  framesOfType<T = Json>(type: string): T[] {
    return this.frames.filter((frame) => frame.t === type || frame.type === type) as T[];
  }

  /** Write one frame to this client. */
  send(frame: Json, delayMs = 0): void {
    if (this.closed) return;
    const text = JSON.stringify(frame);
    if (delayMs > 0) {
      setTimeout(() => { if (!this.closed) this.endpoint.send(text); }, delayMs);
      return;
    }
    this.endpoint.send(text);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.endpoint.close();
  }

  drop(): void {
    if (this.closed) return;
    this.closed = true;
    this.endpoint.abort();
  }

  onClientFrame(handler: (frame: Json) => void): void {
    this.endpoint.addEventListener('message', (event) => {
      const data = (event as { data?: unknown }).data;
      if (typeof data !== 'string') return;
      try {
        handler(JSON.parse(data) as Json);
      } catch {
        // A malformed client frame is the client's bug; ignore it here.
      }
    });
  }
}

/** One fake server-side stream (replay_v1) of a sender inside a group. */
export interface FakeStreamEntry {
  groupId: string;
  senderUserId: string;
  streamId: string;
  status: 'active' | 'closing' | 'closed' | 'truncated';
  /** Delivery-frame-shaped records, strictly ascending by `stream.seq`. */
  records: Json[];
  updatedAtMs: number;
  expiresAtMs: number;
}

export function fakeStreamKey(groupId: string, senderUserId: string, streamId: string): string {
  return `${groupId}\u0000${senderUserId}\u0000${streamId}`;
}

export class FakeAgmsgServer {
  readonly connections: FakeAgmsgConnection[] = [];
  readonly publishes: Json[] = [];
  readonly callFrames: Json[] = [];
  readonly directoryChanges: Json[] = [];
  directoryEpoch = 'directory-v1';
  readonly historyGets: Json[] = [];
  readonly publishResults = new Map<string, Json>();
  readonly history: Record<string, Json[]>;
  /** Fake server-side streams keyed by fakeStreamKey(...). */
  readonly streams = new Map<string, FakeStreamEntry>();
  groups: Json[];
  readonly options: FakeAgmsgOptions;

  private nextConnection = 0;
  private nextMessage = 0;
  private readonly groupSeq = new Map<string, bigint>();
  private listCursorPage = 0;

  constructor(options: FakeAgmsgOptions = {}) {
    this.options = options;
    this.groups = options.groups ?? [];
    this.history = options.history ?? {};
  }

  get latest(): FakeAgmsgConnection {
    const connection = this.connections[this.connections.length - 1];
    if (!connection) throw new Error('no ag-message connection has been opened yet');
    return connection;
  }

  get latestAgmsg(): FakeAgmsgConnection {
    for (let i = this.connections.length - 1; i >= 0; i -= 1) {
      const connection = this.connections[i];
      if (connection.dialect === 'agmsg' && !connection.closed) return connection;
    }
    throw new Error('no open agmsg connection');
  }

  get latestControl(): FakeAgmsgConnection {
    for (let i = this.connections.length - 1; i >= 0; i -= 1) {
      const connection = this.connections[i];
      if (connection.dialect === 'relay' && !connection.closed) return connection;
    }
    throw new Error('no open control relay connection');
  }

  connectionFor(userId: string): FakeAgmsgConnection | undefined {
    return this.connections.find((connection) => connection.userId === userId && !connection.closed);
  }

  /** Transport factory handed to `advanced.webSocketFactory`. */
  readonly factory: WebSocketFactory = (url: string) => {
    const dialect: FakeDialect = url.includes('/relay/') ? 'relay' : 'agmsg';
    const client = new FakeEndpoint();
    const server = new FakeEndpoint();
    client.peer = server;
    server.peer = client;
    const connection = new FakeAgmsgConnection(
      `conn-${++this.nextConnection}`,
      dialect,
      `session-${this.nextConnection}`,
      server,
    );
    this.connections.push(connection);
    connection.onClientFrame((frame) => this.handleFrame(connection, frame));
    server.open();
    client.open();
    return client;
  };

  framesOfType<T = Json>(type: string): T[] {
    return this.connections.flatMap((connection) => connection.framesOfType<T>(type));
  }

  closeAll(): void {
    for (const connection of this.connections) connection.close();
  }

  /** Push one delivery frame to a specific user (all open matching connections). */
  pushDelivery(userId: string, frame: Json): void {
    for (const connection of this.connections) {
      if (connection.dialect === 'agmsg' && connection.userId === userId && !connection.closed) {
        connection.send(frame);
      }
    }
  }

  makeDurableDelivery(input: {
    groupId: string;
    seq: string;
    messageId?: string;
    clientMessageId?: string;
    senderUserId: string;
    data: Json;
  }): Json {
    return {
      t: 'delivery',
      groupId: input.groupId,
      messageId: input.messageId ?? `sm-${++this.nextMessage}`,
      clientMessageId: input.clientMessageId ?? `cm-${this.nextMessage}`,
      senderUserId: input.senderUserId,
      deliveryClass: 'durable',
      seq: input.seq,
      data: input.data,
    };
  }

  makeTransientDelivery(input: {
    groupId: string;
    messageId?: string;
    clientMessageId?: string;
    senderUserId: string;
    data: Json;
  }): Json {
    return {
      t: 'delivery',
      groupId: input.groupId,
      messageId: input.messageId ?? `sm-${++this.nextMessage}`,
      clientMessageId: input.clientMessageId ?? `cm-${this.nextMessage}`,
      senderUserId: input.senderUserId,
      deliveryClass: 'transient',
      seq: null,
      data: input.data,
    };
  }

  /** Delivery frame carrying replay_v1 stream metadata. */
  makeStreamDelivery(input: {
    groupId: string;
    senderUserId: string;
    streamId: string;
    seq: string;
    phase?: 'start' | 'delta' | 'end';
    issuedAtMs?: number;
    messageId?: string;
    clientMessageId?: string;
    data: Json;
  }): Json {
    return {
      t: 'delivery',
      groupId: input.groupId,
      messageId: input.messageId ?? `sm-${++this.nextMessage}`,
      clientMessageId: input.clientMessageId ?? `cm-${this.nextMessage}`,
      senderUserId: input.senderUserId,
      deliveryClass: 'transient',
      seq: null,
      data: input.data,
      stream: {
        id: input.streamId,
        phase: input.phase ?? (input.seq === '1' ? 'start' : 'delta'),
        seq: input.seq,
        issuedAtMs: input.issuedAtMs ?? (this.options.serverTimeMs ?? 1_790_000_000_000),
      },
    };
  }

  /** Register a fake server-side stream (status active, no records yet). */
  registerStream(input: { groupId: string; senderUserId: string; streamId: string; expiresAtMs?: number }): FakeStreamEntry {
    const now = this.options.serverTimeMs ?? 1_790_000_000_000;
    const entry: FakeStreamEntry = {
      groupId: input.groupId,
      senderUserId: input.senderUserId,
      streamId: input.streamId,
      status: 'active',
      records: [],
      updatedAtMs: now,
      expiresAtMs: input.expiresAtMs ?? now + 3_600_000,
    };
    this.streams.set(fakeStreamKey(input.groupId, input.senderUserId, input.streamId), entry);
    return entry;
  }

  /** Append one packet to a registered stream; returns the delivery-shaped record. */
  appendStreamPacket(input: {
    groupId: string;
    senderUserId: string;
    streamId: string;
    seq?: string;
    phase?: 'start' | 'delta' | 'end';
    issuedAtMs?: number;
    messageId?: string;
    clientMessageId?: string;
    data: Json;
  }): Json {
    const entry = this.streams.get(fakeStreamKey(input.groupId, input.senderUserId, input.streamId));
    if (!entry) throw new Error('fake stream is not registered');
    const last = entry.records[entry.records.length - 1] as { stream?: { seq?: unknown } } | undefined;
    const lastSeq = typeof last?.stream?.seq === 'string' ? last.stream.seq : '0';
    const seq = input.seq ?? (BigInt(lastSeq) + 1n).toString();
    const record = this.makeStreamDelivery({ ...input, seq });
    entry.records.push(record);
    entry.updatedAtMs = this.options.serverTimeMs ?? 1_790_000_000_000;
    return record;
  }

  closeFakeStream(groupId: string, senderUserId: string, streamId: string): void {
    const entry = this.streams.get(fakeStreamKey(groupId, senderUserId, streamId));
    if (entry) entry.status = 'closed';
  }

  /** Trim the stream so records below minSeq are gone (explicit truncation). */
  truncateFakeStream(groupId: string, senderUserId: string, streamId: string, minSeq: string): void {
    const entry = this.streams.get(fakeStreamKey(groupId, senderUserId, streamId));
    if (!entry) return;
    entry.status = 'truncated';
    entry.records = entry.records.filter((record) => BigInt(String((record.stream as Json).seq)) >= BigInt(minSeq));
  }

  /** Delete the stream entirely (state/history answer not_found). */
  expireFakeStream(groupId: string, senderUserId: string, streamId: string): void {
    this.streams.delete(fakeStreamKey(groupId, senderUserId, streamId));
  }

  /** Append a durable record to the fake server-side history. */
  appendHistory(groupId: string, record: Json): void {
    const list = this.history[groupId] ?? [];
    list.push(record);
    list.sort((a, b) => (BigInt(String(a.seq)) < BigInt(String(b.seq)) ? -1 : 1));
    this.history[groupId] = list;
  }

  private handleFrame(connection: FakeAgmsgConnection, frame: Json): void {
    connection.frames.push(frame);
    if (connection.dialect === 'relay') {
      this.handleRelayFrame(connection, frame);
      return;
    }
    switch (frame.t) {
      case 'hello': {
        const auth = frame.auth as Json | undefined;
        const token = typeof auth?.token === 'string' ? auth.token : '';
        connection.userId = typeof auth?.userId === 'string' ? auth.userId : token.replace(/^token-for-/, '') || 'user-1';
        connection.clientInstanceId = typeof frame.clientInstanceId === 'string' ? frame.clientInstanceId : '';
        if (!this.options.suppressGroupWelcome) {
          connection.send({
            t: 'welcome',
            ...(frame.groupSyncMode === 'on_demand' ? {groupSyncMode:'on_demand'} : {}),
            ...(!this.options.suppressStreamEcho && typeof frame.streamMode === 'string' ? { streamMode: frame.streamMode } : {}),
            v: 1,
            sessionId: connection.sessionId,
            userId: connection.userId,
            platformId: this.options.platformId ?? 2,
            clientType: 'web',
            serverTimeMs: this.options.serverTimeMs ?? 1_790_000_000_000,
            capability: 'virtual_group_v1',
            runForm: 'web',
          });
        }
        return;
      }
      case 'ping':
        connection.send({ t: 'pong', tsMs: frame.tsMs });
        return;
      case 'publish':
        this.handlePublish(connection, frame);
        return;
      case 'publish_state_get':
        this.handlePublishStateGet(connection, frame);
        return;
      case 'history_get':
        this.handleHistoryGet(connection, frame);
        return;
      case 'call':
        this.handleCall(connection, frame);
        return;
      case 'pong':
      default:
        return;
    }
  }

  private handleRelayFrame(connection: FakeAgmsgConnection, frame: Json): void {
    if (frame.type === 'hello') {
      const auth = frame.auth as Json | undefined;
      const token = typeof auth?.token === 'string' ? auth.token : '';
      connection.userId = token.replace(/^token-for-/, '') || 'user-1';
      connection.clientInstanceId = typeof frame.clientInstanceId === 'string' ? frame.clientInstanceId : '';
      if (this.options.failControlRelay) return;
      connection.send({
        version: 1,
        type: 'welcome',
        frameId: frame.frameId,
        sessionId: connection.sessionId,
        userId: connection.userId,
        serverTime: this.options.serverTimeMs ?? 1_790_000_000_000,
        dedupEpoch: 'epoch-test-1',
        limits: { dataBytes: 131072, frameBytes: 262144, maxSyncTimeoutMs: 120000 },
        data: null,
      });
      return;
    }
    if (frame.type === 'ping') {
      connection.send({ version: 1, type: 'pong', frameId: frame.frameId, data: null });
      return;
    }
    if (frame.type === 'presence_get') {
      const ids = frame.targetUserIds as string[];
      if (ids.some(id => this.options.presenceOwners?.[id] !== connection.userId)) {
        connection.send({ version: 1, type: 'error', frameId: frame.frameId,
          error: { code: 'FORBIDDEN', message: 'device presence is not authorized' }, data: null });
        return;
      }
      connection.send({ version: 1, type: 'presence_state', frameId: frame.frameId,
        checkedAtMs: this.options.serverTimeMs ?? 1_790_000_000_000,
        states: ids.map(userId => ({ userId, state: this.options.presenceStates?.[userId] ?? 'offline' })), data: null });
      return;
    }
    if (frame.type === 'request' && frame.mode === 'async') {
      connection.send({
        version: 1, type: 'ack', requestId: frame.requestId, groupId: 'rlg_test',
        status: 'accepted', acceptedAt: this.options.serverTimeMs ?? 1_790_000_000_000,
        dedupExpiresAt: (this.options.serverTimeMs ?? 1_790_000_000_000) + 86_400_000,
        persisted: false, data: null, error: null,
      });
    }
  }

  private handlePublish(connection: FakeAgmsgConnection, frame: Json): void {
    this.publishes.push(frame);
    if (this.options.publishErrorCode) {
      connection.send({
        t: 'error', frameId: frame.frameId, code: this.options.publishErrorCode,
        message: 'injected publish rejection', retryable: this.options.publishErrorRetryable === true,
        clientMessageId: String(frame.clientMessageId),
      });
      return;
    }
    const groupId = typeof frame.groupId === 'string' ? frame.groupId : '';
    const deliveryClass = frame.deliveryClass === 'transient' ? 'transient' : 'durable';
    const clientMessageId = String(frame.clientMessageId);
    const base: Json = {
      t: 'publish_result',
      frameId: frame.frameId,
      clientMessageId,
      serverMessageId: `sm-${++this.nextMessage}`,
      deliveryClass,
    };
    if (typeof frame.groupId === 'string') base.groupId = frame.groupId;
    if (typeof frame.conversationId === 'string') base.conversationId = frame.conversationId;
    if (deliveryClass === 'transient') {
      base.seq = null;
      base.persisted = false;
      base.state = this.options.transientState ?? 'accepted';
      if (frame.stream !== undefined) base.stream = frame.stream;
    } else if (this.options.durableAcceptedOnly) {
      base.seq = null;
      base.persisted = false;
      base.state = 'accepted';
    } else {
      const next = (this.groupSeq.get(groupId) ?? 0n) + 1n;
      this.groupSeq.set(groupId, next);
      base.seq = next.toString();
      base.persisted = true;
      base.state = 'persisted';
    }
    this.publishResults.set(clientMessageId, base);
    if (!this.options.suppressPublishResult) connection.send(base);
  }

  private handlePublishStateGet(connection: FakeAgmsgConnection, frame: Json): void {
    const clientMessageId = String(frame.clientMessageId);
    const stored = this.publishResults.get(clientMessageId);
    if (!stored) {
      connection.send({
        t: 'publish_result',
        frameId: frame.frameId,
        clientMessageId,
        serverMessageId: '',
        deliveryClass: 'durable',
        seq: null,
        persisted: false,
        state: 'unknown',
      });
      return;
    }
    connection.send({ ...stored, frameId: frame.frameId });
  }

  private handleHistoryGet(connection: FakeAgmsgConnection, frame: Json): void {
    this.historyGets.push(frame);
    if (this.options.suppressHistoryPage || this.options.suppressHistoryGroups?.includes(String(frame.groupId))) return;
    const groupId = String(frame.groupId);
    const afterSeq = BigInt(String(frame.afterSeq ?? '0'));
    const maxRecords = typeof frame.maxRecords === 'number' ? frame.maxRecords : 20;
    const sizes = this.options.historyPageSizes;
    const pageCap = sizes && sizes.length > 0 ? Math.min(sizes.shift() as number, maxRecords) : maxRecords;
    const all = (this.history[groupId] ?? []).slice().sort((a, b) => (BigInt(String(a.seq)) < BigInt(String(b.seq)) ? -1 : 1));
    const snapshotMax = all.length > 0 ? String(all[all.length - 1].seq) : '0';
    const floor = BigInt(this.options.groupReadFloor?.[groupId] ?? '0');
    if (afterSeq < floor) {
      // A read below the backend-approved membership start is answered with
      // an empty page carrying the approved cursor, never hidden rows.
      connection.send({
        t: 'history_page',
        frameId: frame.frameId,
        groupId,
        snapshotMaxSeq: snapshotMax,
        nextAfterSeq: floor.toString(),
        more: all.some((record) => BigInt(String(record.seq)) > floor),
        records: [],
      });
      return;
    }
    const remaining = all.filter((record) => BigInt(String(record.seq)) > afterSeq);
    const page = remaining.slice(0, pageCap);
    const more = remaining.length > page.length;
    const nextAfterSeq = page.length > 0 ? String(page[page.length - 1].seq) : String(frame.afterSeq ?? '0');
    connection.send({
      t: 'history_page',
      frameId: frame.frameId,
      groupId,
      snapshotMaxSeq: snapshotMax,
      nextAfterSeq,
      more,
      records: page,
    }, this.options.historyPageDelayMs ?? 0);
  }

  private handleCall(connection: FakeAgmsgConnection, frame: Json): void {
    this.callFrames.push(frame);
    const operation = String(frame.operation);
    if (operation === 'list_virtual_groups_v1') {
      const q=(frame.request??{}) as Json;
      const scope=JSON.stringify([connection.userId,q.controllerUserId??'',q.controllerClientInstanceId??'',q.conversationId??'']);
      let after=0;
      if(q.cursor){try{const c=JSON.parse(String(q.cursor));if(c.scope!==scope)throw Error();after=c.after;}catch{connection.send({t:'error',frameId:frame.frameId,code:'INVALID_ARGUMENT',message:'cursor scope changed',retryable:false});return;}}
      const rows=[...this.groups].sort((a,b)=>String(a.groupId).localeCompare(String(b.groupId)));
      const end=Math.min(rows.length,after+Math.min(Number(q.limit??50),this.options.directoryPageSize??200));
      const groups=rows.slice(after,end).filter(g=>g.status==='ready'&&(!q.controllerUserId||(g.controllerUserId??'machine-a')===q.controllerUserId)&&(!q.conversationId||g.conversationId===q.conversationId))
        .map(g=>({controllerUserId:'machine-a',...g}));
      const more=end<rows.length;
      connection.send({t:'call_result',frameId:frame.frameId,operation,result:{groups,more,nextCursor:more?JSON.stringify({scope,after:end}):''}},this.options.directoryReplyDelayMs??0);return;
    }
    if(operation==='get_virtual_groups_v1'){
      const ids=((frame.request as Json)?.groupIds??[]) as string[];
      const groups:Json[]=[],unavailable:Json[]=[];
      for(const id of ids){const g=this.groups.find(row=>row.groupId===id);
        if(g&&g.status==='ready')groups.push({controllerUserId:'machine-a',...g});
        else unavailable.push({groupId:id,code:g?'VIRTUAL_GROUP_CLOSED':'NOT_FOUND'});
      }
      connection.send({t:'call_result',frameId:frame.frameId,operation,result:{groups,unavailable}});return;
    }
    if(operation==='list_group_changes_v1'){
      if(this.options.changesErrorCode){connection.send({t:'error',frameId:frame.frameId,code:this.options.changesErrorCode,message:'directory Redis unavailable',retryable:true});return;}
      const q=(frame.request??{}) as Json,token=String(q.cursor??'');
      const split=token.lastIndexOf(':'),epoch=token.slice(0,split);
      const reset=!!token&&epoch!==this.directoryEpoch;
      const from=!token||reset?this.directoryChanges.length:Number(token.slice(split+1));
      const changes=!token||reset?[]:this.directoryChanges.slice(from,from+Number(q.limit??50));
      const next=from+changes.length;
      connection.send({t:'call_result',frameId:frame.frameId,operation,result:{changes,nextCursor:`${this.directoryEpoch}:${next}`,more:next<this.directoryChanges.length,resetRequired:reset,serverTimeMs:this.options.serverTimeMs??1790000000000}});return;
    }
  if (operation === 'list_recent_virtual_groups') {
    if (this.options.recentErrorCode) {
      connection.send({t:'error',frameId:frame.frameId,code:this.options.recentErrorCode,message:'recent selection unavailable',retryable:false});
      return;
    }
    // 仅为本地协议/调度测试模拟全局活动排序，不证明真实OTS/Redis查询性能或可见性。
    if (this.options.suppressRecentResult) return;
    const request = (frame.request ?? {}) as Json;
    const limit = Number(request.limit ?? 10);
    const groups = this.groups.filter(g => g.status !== 'closing' && g.status !== 'closed').map(g => ({ ...g,
      createdAtMs: g.createdAtMs ?? 1, lastMessageAtMs: g.lastMessageAtMs ?? 0,
      activityAtMs: g.activityAtMs ?? g.createdAtMs ?? 1,
    } as Json)).sort((a,b) => Number(b.activityAtMs) - Number(a.activityAtMs) || String(a.groupId).localeCompare(String(b.groupId))).slice(0,limit);
    connection.send({t:'call_result',frameId:frame.frameId,operation,result:this.options.recentResult ?? {
      groups,selectionComplete:true,indexSource:'redis',indexGeneration:'fake-v1',indexUpdatedAtMs:1,
    }});
    return;
  }
    if (operation === 'list_virtual_groups' && this.options.suppressListResult) return;
    if (operation === 'list_virtual_groups' && this.options.suppressNextListResult) {
      this.options.suppressNextListResult = false;
      return;
    }
    if (operation === 'list_virtual_groups') {
      let nextCursor = '';
      if (this.options.listCursorLoop) {
        nextCursor = 'loop';
      } else if (this.options.listCursorDepth !== undefined && this.listCursorPage < this.options.listCursorDepth) {
        this.listCursorPage += 1;
        nextCursor = `page-${this.listCursorPage}`;
      }
      connection.send({
        t: 'call_result',
        frameId: frame.frameId,
        operation,
        result: { groups: this.groups, nextCursor },
      });
      return;
    }
    if (operation === 'get_virtual_group') {
      const request = (frame.request ?? {}) as Json;
      const groupId = typeof request.groupId === 'string' ? request.groupId : '';
      const conversationId = typeof request.conversationId === 'string' ? request.conversationId : '';
      const group = this.groups.find((candidate) => (
        (groupId !== '' && candidate.groupId === groupId)
        || (conversationId !== '' && candidate.conversationId === conversationId)
      ));
      connection.send({
        t: 'call_result',
        frameId: frame.frameId,
        operation,
        result: group ?? {},
      });
      return;
    }
    if (operation === 'stream_list') {
      const request = (frame.request ?? {}) as Json;
      const groupId = String(request.groupId ?? '');
      const streams = [...this.streams.values()]
        .filter((entry) => entry.groupId === groupId)
        .map((entry) => this.projectStreamState(entry));
      connection.send({ t: 'call_result', frameId: frame.frameId, operation, result: { streams, nextCursor: '' } });
      return;
    }
    if (operation === 'stream_state') {
      const request = (frame.request ?? {}) as Json;
      const ids = {
        groupId: String(request.groupId ?? ''),
        senderUserId: String(request.senderUserId ?? ''),
        streamId: String(request.streamId ?? ''),
      };
      const entry = this.streams.get(fakeStreamKey(ids.groupId, ids.senderUserId, ids.streamId));
      connection.send({ t: 'call_result', frameId: frame.frameId, operation, result: this.projectStreamState(entry, ids) });
      return;
    }
    if (operation === 'stream_history') {
      if (this.options.suppressStreamHistory) return;
      const request = (frame.request ?? {}) as Json;
      const ids = {
        groupId: String(request.groupId ?? ''),
        senderUserId: String(request.senderUserId ?? ''),
        streamId: String(request.streamId ?? ''),
      };
      const entry = this.streams.get(fakeStreamKey(ids.groupId, ids.senderUserId, ids.streamId));
      const afterSeqText = String(request.afterSeq ?? '0');
      const afterSeq = BigInt(/^[0-9]{1,16}$/.test(afterSeqText) ? afterSeqText : '0');
      const maxRecords = typeof request.maxRecords === 'number' ? request.maxRecords : 20;
      if (!entry) {
        connection.send({ t: 'call_result', frameId: frame.frameId, operation, result: {
          ...this.projectStreamState(undefined, ids),
          records: [], nextAfterSeq: afterSeqText, more: false,
        } });
        return;
      }
      const seqOf = (record: Json): bigint => BigInt(String((record.stream as Json).seq));
      const minSeq = entry.records.length > 0 ? seqOf(entry.records[0]) : 0n;
      if (entry.records.length > 0 && afterSeq < minSeq - 1n) {
        // Explicit truncation: rows below minSeq are gone; the cursor is never
        // silently jumped — the reader sees `truncated` and an empty page.
        connection.send({ t: 'call_result', frameId: frame.frameId, operation, result: {
          ...this.projectStreamState(entry),
          status: 'truncated',
          records: [], nextAfterSeq: (minSeq - 1n).toString(), more: false,
        } });
        return;
      }
      const remaining = entry.records.filter((record) => seqOf(record) > afterSeq);
      const page = remaining.slice(0, maxRecords);
      // 与IM真实补拉一致按编码字节截页，不能构造100条大包超出200KiB的假响应。
      while (page.length > 1 && new TextEncoder().encode(JSON.stringify({ ...this.projectStreamState(entry), records: page })).byteLength > 190 * 1024) page.pop();
      const more = remaining.length > page.length;
      const nextAfterSeq = page.length > 0 ? seqOf(page[page.length - 1]).toString() : afterSeqText;
      connection.send({ t: 'call_result', frameId: frame.frameId, operation, result: {
        ...this.projectStreamState(entry),
        records: page, nextAfterSeq, more,
      } });
      return;
    }
    connection.send({ t: 'call_result', frameId: frame.frameId, operation, result: {} });
  }

  private projectStreamState(
    entry: FakeStreamEntry | undefined,
    ids?: { groupId: string; senderUserId: string; streamId: string },
  ): Json {
    if (!entry) {
      const identity = ids ?? { groupId: '', senderUserId: '', streamId: '' };
      return {
        groupId: identity.groupId, senderUserId: identity.senderUserId, streamId: identity.streamId,
        status: 'not_found', minSeq: '0', maxSeq: '0', updatedAtMs: 0, expiresAtMs: 0,
      };
    }
    const seqOf = (record: Json): string => String((record.stream as Json).seq);
    return {
      groupId: entry.groupId, senderUserId: entry.senderUserId, streamId: entry.streamId,
      status: entry.status,
      minSeq: entry.records.length > 0 ? seqOf(entry.records[0]) : '0',
      maxSeq: entry.records.length > 0 ? seqOf(entry.records[entry.records.length - 1]) : '0',
      updatedAtMs: entry.updatedAtMs, expiresAtMs: entry.expiresAtMs,
    };
  }
}

/** Convenience: assert an AgMessageError-shaped rejection (used by tests). */
export async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

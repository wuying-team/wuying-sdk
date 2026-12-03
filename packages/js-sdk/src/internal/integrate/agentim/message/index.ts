/** Internal Agent IM implementation barrel; not a package export.
 * Keep transport independent from business managers and the OpenIM stack.
 */

// Internal combined transport Client; not exported by the package root.
export { AgMessageClient as Client, agMessageRandomId, DEFAULT_AG_MESSAGE_TIMING } from './client';
export type { RelayRequestDiagnostic } from '../relay/request-diagnostics';
export { RelayError, isRelayError } from '../relay/errors';
export type {
  CallOptions as RelayCallOptions, CancelAck as RelayCancelAck, HistoryPage as RelayHistoryPage,
  HistoryQuery as RelayHistoryQuery, LateResponse as RelayLateResponse,
  RelayMessageHandler, RelayRequestHandler, RelayResult, RequestOptions as RelayRequestOptions,
  RequestState as RelayRequestState, RetryEnvelope as RelayRetryEnvelope,
  SendOptions as RelaySendOptions, SendReceipt as RelaySendReceipt,
} from '../relay/types';
export {
  canonicalByteLength, canonicalHash, canonicalNumber, canonicalString, canonicalTextHash, canonicalize,
  jsonDeepEqual, sha256Hex, utf8ByteLength,
} from './canonical';
export { AgMessageError, isAgMessageError, isStorageError } from './errors';
export type { AgMessageErrorInit } from './errors';
export {
  AGMSG_DEFAULTS, CAPABILITY_VIRTUAL_GROUP,
  CONVERSATION_ID_PREFIX, CONVERSATION_TYPE, CONTROL_RELAY_WS_PATH, DELIVERY_CLASSES,
  DURABLE_BATCH_MODE_ORDERED_V1, DURABLE_BATCH_OPERATION, ERROR_CODES,
  FRAME_DIRECTIONS, FRAME_TYPES, GROUP_ID_PREFIX, GROUP_STATUS, GROUP_TYPE, PROTOCOL_VERSION,
  REQUEST_ID_PATTERN, RUN_FORM_AGENT_GATEWAY, RUN_FORM_MIND_CENTER, RUN_FORM_WEB, SEQ_PATTERN, WS_PATH,
  STREAM_DEFAULTS, STREAM_MODE_REPLAY_V1, STREAM_PHASES, STREAM_SEQ_MAX,
  canonicalFrame, compareSeq, decodeFrame, encodeClientFrame, encodeServerFrame,
  helloFrame, historyGetFrame, isSeq, isVirtualConversationId, isVirtualGroupId, nextSeq,
  parseCallResultFrame, parseDeliveryFrame, parseErrorFrame, parseHistoryPageFrame, parsePublishResultFrame,
  parseWelcomeFrame, pingFrame, pongFrame, publishFrame, publishStateGetFrame, strictParseJson, validateFrame,
} from './protocol';
export type {
  AgMessageClientFrame, AgMessageFrame, AgMessageServerFrame, CallFrame, CallOperation, CallResultFrame,
  ControllerProofWire, DecodeOptions, DeliveryFrame, ErrorFrame, FrameDirection, FrameType, HelloFrame,
  HistoryGetFrame, HistoryPageFrame, HistoryRecordWire, PingFrame, PongFrame, PublishFrame, PublishResultFrame,
  PublishStateGetFrame, StreamMetadataWire, WelcomeFrame,
} from './protocol';
export {
  AG_MESSAGE_DB_NAME, AG_MESSAGE_DB_VERSION, AG_MESSAGE_STORE_NAMES, IndexedDbAgMessageStore, ZERO_SEQ,
  defaultGroupState, defaultStreamSendState, isDurableBatchWriterStale, supportsDurableBatchStore,
} from './store';
export type {
  AcceptDurableBatchInput, AgMessageStore, AppendDurableResult, CancelDurableMessageResult, DurableBatchStore,
  DurableRecord, FreezeDurableBatchInput, GroupCursors, GroupState, IndexedDbDatabaseLike,
  IndexedDbFactoryLike, IndexedDbObjectStoreLike, IndexedDbOpenRequestLike, IndexedDbRequestLike,
  IndexedDbTransactionLike, OutboundEnvelope, OutboundStreamMeta, RejectDurableBatchInput, StreamSendState,
  VisibleGroupRecord,
} from './store';
export {
  DURABLE_BATCH_HASH_PATTERN, DURABLE_BATCH_MAX_FRAME_BYTES, DURABLE_BATCH_MAX_GROUPS, DURABLE_BATCH_MAX_ITEMS,
  DURABLE_BATCH_MAX_QUEUED_BYTES, DURABLE_BATCH_MAX_QUEUED_ITEMS, DURABLE_BATCH_MAX_REQUEST_BYTES,
  DURABLE_BATCH_MAX_RETRIES_PER_CONNECTION, DURABLE_BATCH_VERSION, DEFAULT_DURABLE_BATCH_OPTIONS,
  assertDurableClientMessageId, assertSendableBatch, buildDurableBatchRequest, canonicalDurableBatchRequest,
  durableBatchHash, durableBatchRequestBytes, normalizeDurableBatchOptions, parseDurableBatchResult,
  validateDurableBatchRecord,
} from './durable-batch';
export type {
  DurableBatchEnqueueInput, DurableBatchEnqueueResult, DurableBatchGroupRecord, DurableBatchHashInput,
  DurableBatchItem, DurableBatchLeaseRecord, DurableBatchMetaRecord, DurableBatchQueueRow, DurableBatchRecord,
  DurableBatchRequest, DurableBatchResult, DurableBatchResultItem,
} from './durable-batch';
export { DurableBatchSender, isDurableBatchPublishEnvelope } from './durable-batch-sender';
export type {
  DurableBatchPublishInput, DurableBatchPublishWait, DurableBatchSenderPorts,
} from './durable-batch-sender';
export { StreamReceive, assertStreamId, parseStreamHistoryResult, parseStreamListResult, parseStreamState } from './stream';
export type { StreamFence, StreamHistoryQuery, StreamListQuery, StreamReceivePorts, StreamStateQuery } from './stream';
export { AgMessageTransport } from './transport/agmsg-transport';
export type { AgMessageTransportOptions, TransportState } from './transport/agmsg-transport';
export { attachSocketHandlers, defaultWebSocketFactory, resolveGatewayUrls, toWebSocketLike } from './transport/websocket';
export type { WebSocketFactory, WebSocketLike } from './transport/websocket';
export { AGMSG_ERROR_CODES } from './types';
export type {
  AgMessageAdvancedOptions, AgMessageCredential, AgMessageErrorCode, AgMessageLink, AgMessageLinkState,
  AgMessageLinkStatus, AgMessageOptions, AgMessageTiming, CredentialsProvider, DeliveryClass, DeliveryHandler,
  DeliveryMessage, DevicePresence, DurableBatchOptions, DurableHandler, DurableMessage, HistoryPage, HistoryQuery,
  HistoryRecord, JSONValue,
  LinkStatusHandler, NormalizedDurableBatchOptions, PublishOptions, PublishReceipt, PublishRetryHandle, PublishState,
  TransientHandler,
  // 对外导出进度类型，不新增必填登录参数或改变消息确认语义。
  TransientMessage, Unsubscribe, VisibleGroup, InitialSyncProgress,
  // Stream replay (replay_v1) opaque event surface; additive only.
  StreamDeliveryPacket, StreamEvent, StreamEventHandler, StreamHistoryPage, StreamLifecycleStatus,
  StreamListResult, StreamMetadata, StreamPhase, StreamPublishOptions, StreamState,
} from './types';

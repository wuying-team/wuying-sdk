/** Internal Agent IM implementation barrel; not a package export.
 * Keep transport independent from business managers and the OpenIM stack.
 */

export { RelayClient, relayRandomId, assertSerializableData } from './client';
export { RelayError, RelayCancelledError, isRelayError, isRelayErrorCode, normalizeErrorData } from './errors';
export type { RelayErrorInit } from './errors';
export { HistoryReader, isHistoryEnd, shouldContinueHistory } from './history';
export { PendingOutboundRegistry } from './pending';
export type { PendingOutboundRecord } from './pending';
export { InboundRegistry } from './inbound';
export type { InboundDecision, InboundRecord } from './inbound';
export { resolveCredential, validateCredential } from './credentials';
export {
  canonicalByteLength, canonicalize, requestFingerprint, utf8ByteLength,
} from './canonical';
export {
  FRAME_DIRECTIONS, FRAME_TYPES, HISTORY_CURSOR_MAX_LENGTH, PROTOCOL_VERSION, RELAY_DEFAULTS, REQUEST_ID_PATTERN,
  VIOLATION_CODES, decodeFrame, encodeClientFrame, encodeFrame, strictParseJson, validateFrame,
} from './protocol';
export type { FrameDirection, FrameType, RelayClientFrame, RelayFrame, RelayServerFrame } from './protocol';
export { DEFAULT_RELAY_TIMING, RelayTransport } from './transport/relay-transport';
export type { RelayTransportOptions } from './transport/relay-transport';
export { defaultWebSocketFactory, resolveRelaySocketUrl, toWebSocketLike } from './transport/websocket';
export type { WebSocketFactory, WebSocketLike } from './transport/websocket';
export type {
  Acceptance, CallOptions, CancelAck, CancelAckState, CancelResultState, CancelState, ConnectionInfo,
  ConnectionState, CredentialsProvider, Execution, HistoryPage, HistoryQuery, HistoryRecord, IMCredential,
  JSONValue, LateResponse, PeerKind, RelayAdvancedOptions, RelayErrorCode, RelayErrorData, RelayInboundMessage,
  RelayInboundRequest, RelayLimits, RelayMessageHandler, RelayMode, RelayOptions, RelayRequestContext,
  RelayRequestHandler, RelayResult, RelayTiming, RequestOptions, RequestState, RetryEnvelope, SendOptions,
  SendReceipt, TimeoutPolicy, Unsubscribe, WaiterState,
} from './types';

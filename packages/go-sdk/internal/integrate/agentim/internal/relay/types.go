package relay

import (
	"context"
	"encoding/json"
	"errors"
	"time"
)

// Mode is the request mode. request() always sends sync, send() always sends
// async.
type Mode string

const (
	ModeSync  Mode = "sync"
	ModeAsync Mode = "async"
)

// TimeoutPolicy selects what happens when a sync request deadline elapses.
type TimeoutPolicy string

const (
	// TimeoutPolicyContinue lets the receiver finish after the caller timed
	// out (only legal with mode=sync).
	TimeoutPolicyContinue TimeoutPolicy = "continue"
	// TimeoutPolicyCancel stops not-yet-started dispatch and signals an
	// in-flight handler. It is the default.
	TimeoutPolicyCancel TimeoutPolicy = "cancel"
)

// PeerKind is the pairing metadata declared in hello. It is not an
// authorization claim.
type PeerKind string

const (
	PeerKindHuman   PeerKind = "human"
	PeerKindDesktop PeerKind = "desktop"
)

// WaiterState describes the local (caller-side) wait result.
type WaiterState string

const (
	WaiterWaiting      WaiterState = "waiting"
	WaiterCompleted    WaiterState = "completed"
	WaiterFailed       WaiterState = "failed"
	WaiterTimedOut     WaiterState = "timed_out"
	WaiterCancelled    WaiterState = "cancelled"
	WaiterDisconnected WaiterState = "disconnected"
)

// CancelState is the caller-side cancellation fact.
type CancelState string

const (
	CancelStateNone      CancelState = "none"
	CancelStateRequested CancelState = "requested"
	CancelStateConfirmed CancelState = "confirmed"
	CancelStateTooLate   CancelState = "too_late"
	CancelStateUnknown   CancelState = "unknown"
)

// CancelAckState is the raw cancel_ack value returned by IM. Only
// "not_started" is proof that delivery never started; "requested" is an
// intent, never a confirmed cancellation.
type CancelAckState string

const (
	CancelAckRequested       CancelAckState = "requested"
	CancelAckNotStarted      CancelAckState = "not_started"
	CancelAckAlreadyFinished CancelAckState = "already_finished"
	CancelAckUnknown         CancelAckState = "unknown"
)

// LookupState is the request_state lookup result. unknown_or_expired is a
// successful query answer, never a "never happened" conclusion.
type LookupState string

const (
	LookupFound            LookupState = "found"
	LookupUnknownOrExpired LookupState = "unknown_or_expired"
)

// ResponseStatus is a terminal business status.
type ResponseStatus string

const (
	ResponseCompleted ResponseStatus = "completed"
	ResponseFailed    ResponseStatus = "failed"
)

// ConnectionState is the public lifecycle state. The transition sequence is
// idle -> connecting -> authenticating -> connected -> reconnecting ->
// connected, and closed is terminal after Close.
type ConnectionState string

const (
	StateIdle           ConnectionState = "idle"
	StateConnecting     ConnectionState = "connecting"
	StateAuthenticating ConnectionState = "authenticating"
	StateConnected      ConnectionState = "connected"
	StateReconnecting   ConnectionState = "reconnecting"
	StateClosed         ConnectionState = "closed"
)

// RecordDirection is the direction of one history record.
type RecordDirection string

const (
	DirectionOutgoing RecordDirection = "outgoing"
	DirectionIncoming RecordDirection = "incoming"
)

// RecordType distinguishes history request records from response records.
type RecordType string

const (
	RecordTypeRequest  RecordType = "request"
	RecordTypeResponse RecordType = "response"
)

// SendOptions describes an async send. Data must be present: a nil or empty
// Data field is missing data (INVALID_ARGUMENT); use json.RawMessage("null")
// for a legal JSON null.
type SendOptions struct {
	// RequestID is the caller-chosen request id (1-128 bytes of
	// [A-Za-z0-9._:-]). Empty lets the SDK generate a UUID v4.
	RequestID string
	// TargetUserID is the peer IM user id (case sensitive).
	TargetUserID string
	// Data is the business payload. nil/empty means missing.
	Data json.RawMessage
	// Persist requests business history persistence.
	Persist bool
	// AllowHistoryPull is only legal together with Persist.
	AllowHistoryPull bool
}

// RequestOptions describes a sync request.
type RequestOptions struct {
	SendOptions
	// Timeout is the business deadline budget. 0 uses the default 30s.
	// Negative values are invalid; values outside [1s, 120s] are invalid.
	Timeout time.Duration
	// TimeoutPolicy defaults to TimeoutPolicyCancel when empty.
	TimeoutPolicy TimeoutPolicy
}

// Response is a terminal business result (status=completed).
type Response struct {
	RequestID    string
	DeliveryID   string
	GroupID      string
	SenderUserID string
	Status       ResponseStatus
	Persisted    bool
	AcceptedAt   int64
	// Data is the business result payload; nil means the peer sent null.
	Data json.RawMessage
	// Error is set when Status is failed.
	Error *RelayError
}

// Receipt is the admission receipt of an async send. It only proves that IM
// accepted the request; execution stays unknown.
type Receipt struct {
	RequestID      string
	GroupID        string
	AcceptedAt     int64
	DedupExpiresAt int64
	Persisted      bool
	Acceptance     Acceptance
	// RetryEnvelope can be saved by the caller to recover the request later.
	RetryEnvelope *RetryEnvelope
}

// RequestState is the answer of GetRequest. WaiterState and Execution are
// independent facts.
type RequestState struct {
	RequestID   string
	GroupID     string
	Lookup      LookupState
	Acceptance  Acceptance
	Execution   Execution
	WaiterState WaiterState
	CancelState CancelState
	// DedupExpiresAt is 0 when the server sent null.
	DedupExpiresAt int64
	// Result is the recorded business response in full, or nil when nothing was
	// recorded. A successful result keeps its data, so a caller that lost the
	// original response recovers everything from here.
	Result *StateResult
}

// StateResult is a recorded business response as returned by a state query. It
// carries the same facts as a response, so a lost response is recoverable.
type StateResult struct {
	RequestID    string
	DeliveryID   string
	GroupID      string
	SenderUserID string
	Status       ResponseStatus
	Persisted    bool
	// AcceptedAt is 0 when the server did not send it.
	AcceptedAt    int64
	HasAcceptedAt bool
	// Data is the business payload; nil means the payload was JSON null.
	Data json.RawMessage
	// Error is present when the recorded result failed.
	Error *RelayError
}

// HistoryQuery selects one page request. Cursor "" means null (first page).
type HistoryQuery struct {
	GroupID string
	Cursor  string
	// Limit 0 uses the default of 20; the maximum is 100.
	Limit int
}

// HistoryRecord is one entry of a relay group history page.
type HistoryRecord struct {
	Seq              string
	Direction        RecordDirection
	RecordType       RecordType
	RequestID        string
	SenderUserID     string
	CreatedAt        int64
	ExpiresAt        int64
	HasExpiresAt     bool
	AllowHistoryPull bool
	Persisted        bool
	Status           ResponseStatus
	Error            *RelayError
	Data             json.RawMessage
}

// HistoryPage is a fully accumulated history scan (the SDK follows
// nextCursor until it is null). NextCursor is "" when the scan ended.
type HistoryPage struct {
	GroupID        string
	Records        []HistoryRecord
	NextCursor     string
	SnapshotMaxSeq string
	Pages          int
}

// RelayRequest is one inbound sync delivery handed to the OnRequest handler.
// The handler must return the business result data (nil means JSON null) or
// an error. Returning a *RelayError attaches its RemoteCode/Data to the
// failure response; any other error is reported as REMOTE_ERROR.
type RelayRequest struct {
	RequestFence     *requestFence `json:"requestFence,omitempty"`
	RequestID        string
	SenderUserID     string
	TargetUserID     string
	GroupID          string
	DeliveryID       string
	Mode             Mode
	Timeout          time.Duration
	TimeoutPolicy    TimeoutPolicy
	Persist          bool
	AllowHistoryPull bool
	IssuedAt         int64
	DedupEpoch       string
	AcceptedAt       int64
	// DeadlineAt is the server-fixed sync deadline (Unix millis); 0 for
	// async deliveries.
	DeadlineAt int64
	// Data is the business input exactly as sent.
	Data json.RawMessage
}

// RelayMessage is one inbound async delivery handed to the OnMessage
// handler. Async handlers report only local success/failure; they never
// synthesize a business response.
type RelayMessage struct {
	RequestID    string
	SenderUserID string
	TargetUserID string
	GroupID      string
	DeliveryID   string
	AcceptedAt   int64
	Persist      bool
	Data         json.RawMessage
}

// RequestHandler processes inbound sync deliveries on a bounded worker. It
// must honor ctx cancellation and must not touch the socket.
type RequestHandler func(ctx context.Context, req RelayRequest) (json.RawMessage, error)

// MessageHandler processes inbound async deliveries on a bounded worker.
type MessageHandler func(ctx context.Context, msg RelayMessage) error

// requestFence 是内部来源凭据，不进入业务 data 或语义指纹。
// 调用方只保存 SDK 返回的 RetryEnvelope，不需要构造或维护该字段。
type requestFence struct {
	SessionID string `json:"sessionId"`
	Sequence  int64  `json:"sequence"`
}

// RetryEnvelope is the immutable original request saved by the SDK on
// failures. It carries no token. Retry re-submits these exact fields; never
// change requestId/issuedAt/dedupEpoch to retry a request whose outcome is
// unknown.
type RetryEnvelope struct {
	// DeliveryMode / ReturnEndpointID bind a retry to the original memory return
	// route when negotiated. ResumeToken is strictly private and never stored here.
	DeliveryMode     string `json:"deliveryMode,omitempty"`
	ReturnEndpointID string `json:"returnEndpointId,omitempty"`
	// SDK 内部冻结的来源凭据；旧保存数据缺省时仍合法，重试绝不能补发新凭据。
	RequestFence *requestFence `json:"requestFence,omitempty"`
	RequestID    string
	TargetUserID string
	Mode         Mode
	// Broadcast is a local SDK handling mode, not a wire request field. It
	// preserves first-response waiting and multiple-response observation across a retry.
	Broadcast        bool
	Timeout          time.Duration
	TimeoutPolicy    TimeoutPolicy
	Persist          bool
	AllowHistoryPull bool
	IssuedAt         int64
	DedupEpoch       string
	Data             json.RawMessage
}

// RetryResult is the outcome of Retry. Exactly one field is set: Response for
// single-target or broadcast sync, Receipt for async.
type RetryResult struct {
	Response *Response
	Receipt  *Receipt
}

// CancelResult is the outcome of Cancel. Ack is the raw cancel_ack state;
// Local is the mapped caller-side state and Execution carries the execution
// fact when the ACK proved one (not_started).
type CancelResult struct {
	RequestID string
	Ack       CancelAckState
	Local     CancelState
	Execution Execution
}

// MarshalData is a helper that encodes a Go value into the json.RawMessage
// form accepted by SendOptions.Data/RequestOptions.Data. Passing nil encodes
// an explicit JSON null; it does not make a missing Data field legal.
func MarshalData(v any) (json.RawMessage, error) {
	if v == nil {
		return json.RawMessage("null"), nil
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(raw), nil
}

// isClosedError reports whether err is the terminal CLIENT_CLOSED error.
func isClosedError(err error) bool {
	var re *RelayError
	return errors.As(err, &re) && re.Code == CodeClientClosed
}

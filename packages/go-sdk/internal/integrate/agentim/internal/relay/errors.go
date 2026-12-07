package relay

import (
	"encoding/json"
	"fmt"
	"strings"
)

// ErrorCode is the closed set of relay error codes defined by the protocol
// contract (doc 02 §6 plus doc 05 §4.1). The SDK never invents codes and
// never maps a remote code to a synonym.
type ErrorCode string

const (
	CodeLocalOffline          ErrorCode = "LOCAL_OFFLINE"
	CodePeerOffline           ErrorCode = "PEER_OFFLINE"
	CodeUnauthorized          ErrorCode = "UNAUTHORIZED"
	CodeInvalidArgument       ErrorCode = "INVALID_ARGUMENT"
	CodeDataTooLarge          ErrorCode = "DATA_TOO_LARGE"
	CodeRequestConflict       ErrorCode = "REQUEST_CONFLICT"
	CodeBusy                  ErrorCode = "BUSY"
	CodeAcceptTimeout         ErrorCode = "ACCEPT_TIMEOUT"
	CodeResponseTimeout       ErrorCode = "RESPONSE_TIMEOUT"
	CodeConnectionLost        ErrorCode = "CONNECTION_LOST"
	CodeRemoteHandlerNotFound ErrorCode = "REMOTE_HANDLER_NOT_FOUND"
	CodeRemoteError           ErrorCode = "REMOTE_ERROR"
	CodeInternalError         ErrorCode = "INTERNAL_ERROR"
	CodeUnsupportedVersion    ErrorCode = "UNSUPPORTED_VERSION"
	CodeProtocolError         ErrorCode = "PROTOCOL_ERROR"
	CodeTargetNotFound        ErrorCode = "TARGET_NOT_FOUND"
	CodeForbidden             ErrorCode = "FORBIDDEN"
	CodeRequestExpired        ErrorCode = "REQUEST_EXPIRED"
	CodeRequestStateLost      ErrorCode = "REQUEST_STATE_LOST"
	CodeRequestInProgress     ErrorCode = "REQUEST_IN_PROGRESS"
	CodeCancelled             ErrorCode = "CANCELLED"
	CodeClientClosed          ErrorCode = "CLIENT_CLOSED"
	CodeStorageUnavailable    ErrorCode = "STORAGE_UNAVAILABLE"
)

// knownErrorCodes mirrors common.json#/$defs/ErrorCode.
var knownErrorCodes = map[string]bool{
	string(CodeLocalOffline): true, string(CodePeerOffline): true,
	string(CodeUnauthorized): true, string(CodeInvalidArgument): true,
	string(CodeDataTooLarge): true, string(CodeRequestConflict): true,
	string(CodeBusy): true, string(CodeAcceptTimeout): true,
	string(CodeResponseTimeout): true, string(CodeConnectionLost): true,
	string(CodeRemoteHandlerNotFound): true, string(CodeRemoteError): true,
	string(CodeInternalError): true, string(CodeUnsupportedVersion): true,
	string(CodeProtocolError): true, string(CodeTargetNotFound): true,
	string(CodeForbidden): true, string(CodeRequestExpired): true,
	string(CodeRequestStateLost): true, string(CodeRequestInProgress): true,
	string(CodeCancelled): true, string(CodeClientClosed): true,
	string(CodeStorageUnavailable): true,
}

// Acceptance is the closed admission fact set.
type Acceptance string

const (
	AcceptanceNotAccepted Acceptance = "not_accepted"
	AcceptanceAccepted    Acceptance = "accepted"
	AcceptanceUnknown     Acceptance = "unknown"
)

// Execution is the closed execution fact set. It is only ever filled from
// explicit evidence; transport success and missing acknowledgements prove
// nothing.
type Execution string

const (
	ExecutionNotStarted Execution = "not_started"
	ExecutionSucceeded  Execution = "succeeded"
	ExecutionFailed     Execution = "failed"
	ExecutionCancelled  Execution = "cancelled"
	ExecutionUnknown    Execution = "unknown"
)

// RelayError is the structured error returned by every relay operation. It
// preserves the remote facts (code, message, remoteCode, data) together with
// the local correlation (requestId, groupId), the independent
// acceptance/execution facts and, whenever the request had been issued, a
// saveable RetryEnvelope. *RelayError supports errors.As and errors.Is.
type RelayError struct {
	// Code is the relay error code. For business failures reported by the
	// peer it is the code from the peer's error object when it is part of
	// the closed set, otherwise CodeRemoteError with RemoteCode carrying
	// the peer's code.
	Code ErrorCode
	// Message is a human-readable, non-authoritative description. Never
	// parse it and never expect credentials in it.
	Message string
	// RemoteCode carries the peer business error code (for example
	// RESOURCE_NOT_READY) when one was supplied.
	RemoteCode string
	// RequestID correlates the failure with a business request.
	RequestID string
	// GroupID is the relay group when the server supplied one.
	GroupID string
	// Data is the optional business failure payload; nil means absent,
	// json.RawMessage("null") means an explicit JSON null.
	Data json.RawMessage
	// Acceptance is the admission fact, empty when not applicable.
	Acceptance Acceptance
	// Execution is the execution fact, empty when not applicable.
	Execution Execution
	// RetryEnvelope, when non-nil, is the immutable original request. It
	// never contains the token. Use Retry(ctx, envelope) to re-submit it.
	RetryEnvelope *RetryEnvelope

	cause error
}

// Error implements the error interface without ever including the token.
func (e *RelayError) Error() string {
	if e == nil {
		return "relay: <nil>"
	}
	var b strings.Builder
	b.WriteString("relay: ")
	b.WriteString(string(e.Code))
	if e.Message != "" {
		b.WriteString(": ")
		b.WriteString(e.Message)
	}
	if e.RemoteCode != "" {
		b.WriteString(" (remoteCode=")
		b.WriteString(e.RemoteCode)
		b.WriteString(")")
	}
	if e.RequestID != "" {
		b.WriteString(" requestId=")
		b.WriteString(e.RequestID)
	}
	if e.GroupID != "" {
		b.WriteString(" groupId=")
		b.WriteString(e.GroupID)
	}
	if e.Acceptance != "" {
		b.WriteString(" acceptance=")
		b.WriteString(string(e.Acceptance))
	}
	if e.Execution != "" {
		b.WriteString(" execution=")
		b.WriteString(string(e.Execution))
	}
	return b.String()
}

// Unwrap exposes the local cause, when one is attached. Causes are sanitized
// before attachment: they never contain credentials.
func (e *RelayError) Unwrap() error { return e.cause }

// Is matches *RelayError targets by code, so
// errors.Is(err, &relay.RelayError{Code: relay.CodeBusy}) works.
func (e *RelayError) Is(target error) bool {
	t, ok := target.(*RelayError)
	if !ok || t == nil || e == nil {
		return false
	}
	return e.Code == t.Code
}

// WithCause attaches a sanitized local cause and returns the receiver.
func (e *RelayError) WithCause(err error) *RelayError {
	e.cause = err
	return e
}

// newRelayError builds a RelayError with no cause.
func newRelayError(code ErrorCode, format string, args ...any) *RelayError {
	return &RelayError{Code: code, Message: fmt.Sprintf(format, args...)}
}

func errProtocol(format string, args ...any) *RelayError {
	return newRelayError(CodeProtocolError, format, args...)
}

func errInvalid(format string, args ...any) *RelayError {
	return newRelayError(CodeInvalidArgument, format, args...)
}

func errTooLarge(format string, args ...any) *RelayError {
	return newRelayError(CodeDataTooLarge, format, args...)
}

func errForbidden(format string, args ...any) *RelayError {
	return newRelayError(CodeForbidden, format, args...)
}

func errUnsupportedVersion(format string, args ...any) *RelayError {
	return newRelayError(CodeUnsupportedVersion, format, args...)
}

// clientClosedError is returned by every operation after Close.
func clientClosedError() *RelayError {
	return newRelayError(CodeClientClosed, "relay client is closed")
}

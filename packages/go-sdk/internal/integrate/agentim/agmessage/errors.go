package agmessage

import (
	"errors"
	"fmt"
	"strings"
)

// ErrorCode is the closed set of agmsg/v1 error codes (CONTRACT.md §4). The
// SDK never invents codes: local failures are classified into this same set.
type ErrorCode string

const (
	CodeInvalidArgument       ErrorCode = "INVALID_ARGUMENT"
	CodeDataTooLarge          ErrorCode = "DATA_TOO_LARGE"
	CodeNotVirtualGroupMember ErrorCode = "NOT_VIRTUAL_GROUP_MEMBER"
	CodeVirtualGroupClosed    ErrorCode = "VIRTUAL_GROUP_CLOSED"
	CodeMessageConflict       ErrorCode = "MESSAGE_CONFLICT"
	CodeStaleMemberRevision   ErrorCode = "STALE_MEMBER_REVISION"
	CodePersistenceUnknown    ErrorCode = "PERSISTENCE_UNKNOWN"
	CodeNotFound              ErrorCode = "NOT_FOUND"
	CodeUnauthorized          ErrorCode = "UNAUTHORIZED"
	CodeConflict              ErrorCode = "CONFLICT"
	CodeUnsupportedVersion    ErrorCode = "UNSUPPORTED_VERSION"
	// CodeOverloaded rejects an attempt when the local outstanding-exchange
	// budget or a server queue is full. It is neither acceptance nor an unknown
	// outcome; a frozen stream packet remains retryable with its original ID.
	CodeOverloaded ErrorCode = "OVERLOADED"
	CodeInternal   ErrorCode = "INTERNAL"
)

// knownErrorCodes is the closed wire set.
var knownErrorCodes = map[ErrorCode]bool{
	CodeInvalidArgument:       true,
	CodeDataTooLarge:          true,
	CodeNotVirtualGroupMember: true,
	CodeVirtualGroupClosed:    true,
	CodeMessageConflict:       true,
	CodeStaleMemberRevision:   true,
	CodePersistenceUnknown:    true,
	CodeNotFound:              true,
	CodeUnauthorized:          true,
	CodeConflict:              true,
	CodeUnsupportedVersion:    true,
	CodeOverloaded:            true,
	CodeInternal:              true,
}

// PublishRetry is the safe-retry handle for unknown or overloaded publishes. It
// freezes the identity of the original publish: retrying through
// Client.RetryPublish re-sends the SAME clientMessageId with the SAME stored
// data; the SDK never silently picks a new id.
type PublishRetry struct {
	ClientMessageID string
	GroupID         string
	ConversationID  string
	DeliveryClass   string
	DataHash        string
}

// AGMessageError is the structured error returned by every agmessage
// operation. It carries the closed error code, the local correlation
// (clientMessageId/groupId/conversationId) and, for unknown or overloaded publishes,
// a PublishRetry handle. It never carries the IM token and never includes one
// in Error().
type AGMessageError struct {
	// Code is the agmsg/v1 error code.
	Code ErrorCode
	// Message is a human-readable, non-authoritative description.
	Message string
	// ClientMessageID correlates a publish failure.
	ClientMessageID string
	// GroupID is the virtual group when known.
	GroupID string
	// ConversationID is the AG conversation id when known.
	ConversationID string
	// Retryable reports local capacity backpressure or the server's retryable hint.
	Retryable bool
	// Retry, when non-nil, freezes an unknown or overloaded publish for safe retry.
	Retry *PublishRetry

	// localTimeout marks a local wait that elapsed without server evidence.
	// Publish maps it to PERSISTENCE_UNKNOWN, never to a definite failure.
	localTimeout bool
	cause        error
}

// Error implements the error interface without ever including a token.
func (e *AGMessageError) Error() string {
	if e == nil {
		return "agmessage: <nil>"
	}
	var b strings.Builder
	b.WriteString("agmessage: ")
	b.WriteString(string(e.Code))
	if e.Message != "" {
		b.WriteString(": ")
		b.WriteString(e.Message)
	}
	if e.ClientMessageID != "" {
		b.WriteString(" clientMessageId=")
		b.WriteString(e.ClientMessageID)
	}
	if e.GroupID != "" {
		b.WriteString(" groupId=")
		b.WriteString(e.GroupID)
	}
	if e.Retryable {
		b.WriteString(" retryable=true")
	}
	return b.String()
}

// Unwrap exposes the sanitized local cause, when one is attached.
func (e *AGMessageError) Unwrap() error { return e.cause }

// Is matches *AGMessageError targets by code, so
// errors.Is(err, &agmessage.AGMessageError{Code: agmessage.CodeNotFound})
// works.
func (e *AGMessageError) Is(target error) bool {
	t, ok := target.(*AGMessageError)
	if !ok || t == nil || e == nil {
		return false
	}
	return e.Code == t.Code
}

// WithCause attaches a sanitized local cause (never a credential) and returns
// the receiver.
func (e *AGMessageError) WithCause(err error) *AGMessageError {
	e.cause = err
	return e
}

func newError(code ErrorCode, format string, args ...any) *AGMessageError {
	return &AGMessageError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// mapWireCode maps a server code string into the closed set. An unknown code
// is never propagated as a fabricated one: it becomes INTERNAL with the raw
// code preserved in the message.
func mapWireCode(code string) (ErrorCode, string) {
	c := ErrorCode(code)
	if knownErrorCodes[c] {
		return c, ""
	}
	return CodeInternal, code
}

// isCode reports whether err is an *AGMessageError with the given code.
func isCode(err error, code ErrorCode) bool {
	var e *AGMessageError
	return errors.As(err, &e) && e.Code == code
}

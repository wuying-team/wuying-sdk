package relay

import (
	"regexp"
	"strings"
)

const memoryDeliveryMode = "memory_wait_v1"

type memoryAttempt uint8

const (
	memoryAttemptNone memoryAttempt = iota
	memoryAttemptFresh
	memoryAttemptResume
)

var unknownMemoryHelloFieldPattern = regexp.MustCompile(`(?i)^(?:envelope-unknown-field|frame-field-unknown|unknown field)(?:\s*:\s*|\s+)(?:deliveryMode|resumeToken)(?:\s|$)`)

// memorySession keeps the private resumeToken isolated in memory only.
// It is never serialized into RetryEnvelope, RelayError, or diagnostics.
type memorySession struct {
	endpoint   string
	expiresAt  int64
	lifetimeMs int64
	token      string
	attempt    memoryAttempt
	disabled   bool
}

func (s *memorySession) endpointID() string { return s.endpoint }
func (s *memorySession) expiresAtMs() int64 { return s.expiresAt }

func (s *memorySession) needsRotation(nowMs, reqWindowMs int64) bool {
	if s.endpoint == "" || s.expiresAt <= 0 {
		return false
	}
	remaining := s.expiresAt - nowMs
	if remaining <= 0 {
		return true
	}
	return remaining <= reqWindowMs
}

func (s *memorySession) expire(nowMs int64) string {
	if s.endpoint == "" || s.expiresAt > nowMs {
		return ""
	}
	return s.clear()
}

func (s *memorySession) hello(enabled bool) (deliveryMode, resumeToken string) {
	if !enabled || s.disabled {
		s.attempt = memoryAttemptNone
		return "", ""
	}
	if s.endpoint != "" && s.token != "" {
		s.attempt = memoryAttemptResume
		return memoryDeliveryMode, s.token
	}
	s.attempt = memoryAttemptFresh
	return memoryDeliveryMode, ""
}

func (s *memorySession) welcome(info *welcomeInfo, serverNowMs int64) (lostEndpoint string, err *RelayError) {
	if info.DeliveryMode != memoryDeliveryMode {
		s.disabled = true
		return s.clear(), nil
	}
	if s.attempt == memoryAttemptNone || info.ReturnEndpointID == "" || info.ReturnEndpointExpiresAt <= 0 || info.ResumeToken == "" {
		return "", errProtocol("unexpected memory welcome")
	}
	if s.attempt == memoryAttemptResume && s.endpoint != info.ReturnEndpointID {
		return "", errProtocol("resumed return endpoint changed")
	}
	if s.attempt == memoryAttemptFresh && serverNowMs > 0 && info.ReturnEndpointExpiresAt > serverNowMs {
		s.lifetimeMs = info.ReturnEndpointExpiresAt - serverNowMs
	}
	s.endpoint = info.ReturnEndpointID
	s.expiresAt = info.ReturnEndpointExpiresAt
	s.token = info.ResumeToken
	return "", nil
}

// rejection only handles explicit mode/field rejections for the active hello.
// Auth failures and generic network errors never disable memory delivery.
func (s *memorySession) rejection(code ErrorCode, message string) (handled bool, lostEndpoint string) {
	if s.attempt == memoryAttemptNone {
		return false, ""
	}
	trimmed := strings.TrimSpace(message)
	unsupported := code == CodeProtocolError && unknownMemoryHelloFieldPattern.MatchString(trimmed)
	rejected := code == CodeForbidden && trimmed == "relay delivery mode negotiation rejected"
	if !unsupported && !rejected {
		return false, ""
	}
	wasResume := s.attempt == memoryAttemptResume
	lost := s.clear()
	if unsupported || !wasResume {
		s.disabled = true
	}
	return true, lost
}

func (s *memorySession) clear() string {
	lost := s.endpoint
	s.endpoint = ""
	s.expiresAt = 0
	s.lifetimeMs = 0
	s.token = ""
	return lost
}

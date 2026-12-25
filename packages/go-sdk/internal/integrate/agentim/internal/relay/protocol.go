package relay

import (
	"bytes"
	"encoding/json"
	"errors"
	"github.com/aliyun/wuying-sdk-go/internal/sdkinfo"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// 服务端对解码后的恢复令牌按 UTF-8 字节计数，独立于登录令牌。
const maxResumeTokenBytes = 2048

// Relay v1 的能力标识和帧类型。
const (
	deliveryDedupServerOnce       = "server_once_v1"
	requestFenceSessionSeq        = "session_seq_v1"
	maxRequestFenceSequence int64 = 9007199254740991
	frameHello                    = "hello"
	frameWelcome                  = "welcome"
	framePing                     = "ping"
	framePong                     = "pong"
	frameRequest                  = "request"
	frameQueued                   = "queued"
	frameAck                      = "ack"
	frameDelivery                 = "delivery"
	frameResponse                 = "response"
	frameResponseAck              = "response_ack"
	frameDeliveryRelese           = "delivery_release"
	frameCancel                   = "cancel"
	frameCancelAck                = "cancel_ack"
	frameCancelResult             = "cancel_result"
	frameRequestGet               = "request_get"
	frameRequestState             = "request_state"
	frameHistoryGet               = "history_get"
	frameHistoryPage              = "history_page"
	framePresenceGet              = "presence_get"
	framePresenceState            = "presence_state"
	frameError                    = "error"
)

var knownFrameTypes = map[string]bool{
	frameHello: true, frameWelcome: true, framePing: true, framePong: true,
	frameRequest: true, frameQueued: true, frameAck: true, frameDelivery: true, frameResponse: true,
	frameResponseAck: true, frameDeliveryRelese: true, frameCancel: true,
	frameCancelAck: true, frameCancelResult: true, frameRequestGet: true,
	frameRequestState: true, frameHistoryGet: true, frameHistoryPage: true,
	framePresenceGet: true, framePresenceState: true,
	frameError: true,
}

// frameDirections lists, per type, whether the frame may be sent by an SDK
// (sdk_to_im) and/or received by an SDK (im_to_sdk).
var frameDirections = map[string]struct{ sdkToIM, imToSDK bool }{
	frameHello:          {true, false},
	frameWelcome:        {false, true},
	framePing:           {true, true},
	framePong:           {true, true},
	frameRequest:        {true, false},
	frameQueued:         {false, true},
	frameAck:            {false, true},
	frameDelivery:       {false, true},
	frameResponse:       {true, true},
	frameResponseAck:    {false, true},
	frameDeliveryRelese: {true, false},
	frameCancel:         {true, true},
	frameCancelAck:      {false, true},
	frameCancelResult:   {true, false},
	frameRequestGet:     {true, false},
	frameRequestState:   {false, true},
	frameHistoryGet:     {true, false},
	frameHistoryPage:    {false, true},
	framePresenceGet:    {true, false},
	framePresenceState:  {false, true},
	frameError:          {false, true},
}

// frameAdditionallyAllowedFields lists the frame-specific top-level fields
// besides version/type/data taken from each schema/*.json.
var frameAllowedFields = map[string][]string{
	frameHello:          {"frameId", "auth", "peerKind", "clientInstanceId", "handlerCapacity", "inboundCapacity", "acceptSyncRequests", "clientInfo", "maxDataBytes", "deliveryDedupMode", "requestFenceMode", "deliveryMode", "resumeToken"},
	frameWelcome:        {"frameId", "sessionId", "userId", "serverTime", "dedupEpoch", "limits", "acceptSyncRequests", "deliveryDedupMode", "requestFenceMode", "deliveryMode", "returnEndpointId", "returnEndpointExpiresAt", "resumeToken"},
	framePing:           {"frameId"},
	framePong:           {"frameId"},
	frameRequest:        {"requestId", "targetUserId", "mode", "timeoutMs", "timeoutPolicy", "persist", "allowHistoryPull", "issuedAt", "dedupEpoch", "requestFence"},
	frameQueued:         {"requestId", "requestExpiresAt", "replyExpiresAt", "dedupExpiresAt"},
	frameAck:            {"requestId", "groupId", "status", "acceptedAt", "dedupExpiresAt", "persisted", "error"},
	frameDelivery:       {"requestId", "senderUserId", "targetUserId", "groupId", "deliveryId", "acceptedAt", "deadlineAt", "mode", "timeoutMs", "timeoutPolicy", "persist", "allowHistoryPull", "issuedAt", "dedupEpoch", "requestFence"},
	frameResponse:       {"requestId", "deliveryId", "groupId", "senderUserId", "status", "persisted", "acceptedAt", "error"},
	frameResponseAck:    {"deliveryId", "requestId", "status"},
	frameDeliveryRelese: {"deliveryId"},
	frameCancel:         {"frameId", "requestId", "deliveryId", "reason"},
	frameCancelAck:      {"frameId", "requestId", "cancelState"},
	frameCancelResult:   {"deliveryId", "requestId", "cancelState"},
	frameRequestGet:     {"frameId", "requestId"},
	frameRequestState:   {"frameId", "requestId", "groupId", "error"},
	frameHistoryGet:     {"frameId", "groupId", "cursor", "limit"},
	frameHistoryPage:    {"frameId", "groupId", "error"},
	framePresenceGet:    {"frameId", "targetUserIds"},
	framePresenceState:  {"frameId", "checkedAtMs", "states"},
	frameError:          {"frameId", "requestId", "groupId", "error"},
}

// frameRequiredFields lists the frame-specific required top-level fields
// (version/type/data are always required).
var frameRequiredFields = map[string][]string{
	frameHello:          {"frameId", "auth", "peerKind"},
	frameWelcome:        {"frameId", "sessionId", "userId", "serverTime", "dedupEpoch", "limits"},
	framePing:           {"frameId"},
	framePong:           {"frameId"},
	frameRequest:        {"requestId", "targetUserId", "mode", "issuedAt", "dedupEpoch"},
	frameQueued:         {"requestId", "requestExpiresAt", "replyExpiresAt", "dedupExpiresAt"},
	frameAck:            {"requestId", "groupId", "status", "acceptedAt", "dedupExpiresAt", "persisted"},
	frameDelivery:       {"requestId", "senderUserId", "targetUserId", "groupId", "deliveryId", "acceptedAt", "mode", "issuedAt", "dedupEpoch"},
	frameResponse:       {"requestId", "deliveryId", "groupId", "senderUserId", "status", "persisted"},
	frameResponseAck:    {"deliveryId", "status"},
	frameDeliveryRelese: {"deliveryId"},
	frameCancel:         {"frameId", "requestId", "reason"},
	frameCancelAck:      {"frameId", "requestId", "cancelState"},
	frameCancelResult:   {"deliveryId", "cancelState"},
	frameRequestGet:     {"frameId", "requestId"},
	frameRequestState:   {"frameId", "requestId"},
	frameHistoryGet:     {"frameId", "groupId"},
	frameHistoryPage:    {"frameId", "groupId"},
	framePresenceGet:    {"frameId", "targetUserIds"},
	framePresenceState:  {"frameId", "checkedAtMs", "states"},
	frameError:          {"error"},
}

// frameNullOnlyData marks frames whose data member must be exactly null.
var frameNullOnlyData = map[string]bool{
	frameHello: true, frameWelcome: true, framePing: true, framePong: true,
	frameQueued: true, frameAck: true, frameResponseAck: true, frameDeliveryRelese: true,
	frameCancel: true, frameCancelAck: true, frameCancelResult: true,
	frameRequestGet: true, frameHistoryGet: true, framePresenceGet: true, framePresenceState: true,
}

// identityFields may only be set by IM (delivery/response), never by a
// client on any other frame (violation-mapping.json).
var identityFields = map[string]bool{
	"senderUserId": true, "requesterUserId": true, "opUserId": true,
	"platformId": true, "token": true,
}

var requestIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]+$`)

// frame is a strictly validated relay frame. The member table keeps the raw
// bytes of every top-level value so that data can be preserved exactly.
type frame struct {
	Type    string
	Version int
	members map[string]*scannedValue
	order   []string
	raw     []byte
}

func (f *frame) has(name string) bool { _, ok := f.members[name]; return ok }

func (f *frame) field(name string) *scannedValue { return f.members[name] }

func (f *frame) rawData() json.RawMessage {
	if v, ok := f.members["data"]; ok {
		return json.RawMessage(f.raw[v.start:v.end])
	}
	return nil
}

// text reads a required string field.
func (f *frame) text(name string) (string, *RelayError) {
	v := f.members[name]
	if v == nil {
		return "", errProtocol("frame %s is missing required field %q", f.Type, name)
	}
	if v.kind != kindString {
		return "", errProtocol("frame %s field %q must be a string", f.Type, name)
	}
	return v.str, nil
}

// optText reads an optional string field. Absent or null yields ok=false.
func (f *frame) optText(name string) (string, bool, *RelayError) {
	v := f.members[name]
	if v == nil || v.kind == kindNull {
		return "", false, nil
	}
	if v.kind != kindString {
		return "", false, errProtocol("frame %s field %q must be a string", f.Type, name)
	}
	return v.str, true, nil
}

// integer reads a required integer field.
func (f *frame) integer(name string) (int64, *RelayError) {
	v := f.members[name]
	if v == nil {
		return 0, errProtocol("frame %s is missing required field %q", f.Type, name)
	}
	if v.kind != kindNumber || !v.isInt {
		return 0, errProtocol("frame %s field %q must be an integer", f.Type, name)
	}
	return v.intVal, nil
}

// optInteger reads an optional integer field.
func (f *frame) optInteger(name string) (int64, bool, *RelayError) {
	v := f.members[name]
	if v == nil || v.kind == kindNull {
		return 0, false, nil
	}
	if v.kind != kindNumber || !v.isInt {
		return 0, false, errProtocol("frame %s field %q must be an integer", f.Type, name)
	}
	return v.intVal, true, nil
}

// boolean reads a required boolean field.
func (f *frame) boolean(name string) (bool, *RelayError) {
	v := f.members[name]
	if v == nil {
		return false, errProtocol("frame %s is missing required field %q", f.Type, name)
	}
	if v.kind != kindBool {
		return false, errProtocol("frame %s field %q must be a boolean", f.Type, name)
	}
	return v.boolVal, nil
}

func (f *frame) optBoolean(name string) (bool, bool, *RelayError) {
	v := f.members[name]
	if v == nil || v.kind == kindNull {
		return false, false, nil
	}
	if v.kind != kindBool {
		return false, false, errProtocol("frame %s field %q must be a boolean", f.Type, name)
	}
	return v.boolVal, true, nil
}

func (f *frame) isNull(name string) bool {
	v := f.members[name]
	return v != nil && v.kind == kindNull
}

// ---------------------------------------------------------------------------
// Strict scanner
// ---------------------------------------------------------------------------

type nodeKind byte

const (
	kindObject nodeKind = '{'
	kindArray  nodeKind = '['
	kindString nodeKind = '"'
	kindNumber nodeKind = '#'
	kindBool   nodeKind = 'b'
	kindNull   nodeKind = 'n'
)

type scannedValue struct {
	kind    nodeKind
	start   int
	end     int
	str     string
	boolVal bool
	intVal  int64
	isInt   bool
	members []scannedMember
	elems   []*scannedValue
}

type scannedMember struct {
	key   string
	value *scannedValue
}

type strictScanner struct {
	data []byte
	pos  int
}

// scanFrame strictly parses one frame document. It enforces: a single
// well-formed JSON value, no trailing content, no duplicate keys at any
// depth, depth <= MaxJSONDepth containers including the frame object, valid
// UTF-8 and Unicode escapes, finite numbers and integer literals within the
// safe range.
func scanFrame(raw []byte) (*scannedValue, *RelayError) {
	if len(raw) > MaxFrameBytes {
		return nil, errTooLarge("frame is %d bytes, limit is %d", len(raw), MaxFrameBytes)
	}
	if len(raw) == 0 {
		return nil, errProtocol("empty frame")
	}
	if !utf8.Valid(raw) {
		return nil, errProtocol("frame is not valid UTF-8")
	}
	s := &strictScanner{data: raw}
	s.skipWhitespace()
	if s.pos >= len(s.data) {
		return nil, errProtocol("empty frame")
	}
	v, err := s.value(1)
	if err != nil {
		return nil, err
	}
	s.skipWhitespace()
	if s.pos != len(s.data) {
		return nil, errProtocol("trailing content after the JSON value")
	}
	return v, nil
}

func (s *strictScanner) skipWhitespace() {
	for s.pos < len(s.data) {
		switch s.data[s.pos] {
		case ' ', '\t', '\n', '\r':
			s.pos++
		default:
			return
		}
	}
}

func (s *strictScanner) value(depth int) (*scannedValue, *RelayError) {
	if s.pos >= len(s.data) {
		return nil, errProtocol("unexpected end of JSON input")
	}
	switch c := s.data[s.pos]; c {
	case '{':
		return s.object(depth)
	case '[':
		return s.array(depth)
	case '"':
		return s.stringValue()
	case 't':
		if err := s.literal("true"); err != nil {
			return nil, err
		}
		return &scannedValue{kind: kindBool, boolVal: true, start: s.pos - 4, end: s.pos}, nil
	case 'f':
		if err := s.literal("false"); err != nil {
			return nil, err
		}
		return &scannedValue{kind: kindBool, boolVal: false, start: s.pos - 5, end: s.pos}, nil
	case 'n':
		if err := s.literal("null"); err != nil {
			return nil, err
		}
		return &scannedValue{kind: kindNull, start: s.pos - 4, end: s.pos}, nil
	default:
		if c == '-' || (c >= '0' && c <= '9') {
			return s.number()
		}
		return nil, errProtocol("unexpected JSON token")
	}
}

func (s *strictScanner) literal(lit string) *RelayError {
	end := s.pos + len(lit)
	if end > len(s.data) || string(s.data[s.pos:end]) != lit {
		return errProtocol("invalid JSON literal")
	}
	if end < len(s.data) {
		switch c := s.data[end]; {
		case c == '_' || c == '.' || c == '+' || c == '-' ||
			(c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'):
			return errProtocol("invalid JSON literal")
		}
	}
	s.pos = end
	return nil
}

func (s *strictScanner) object(depth int) (*scannedValue, *RelayError) {
	if depth > MaxJSONDepth {
		return nil, errProtocol("JSON nesting exceeds %d levels", MaxJSONDepth)
	}
	start := s.pos
	s.pos++ // '{'
	v := &scannedValue{kind: kindObject, start: start}
	seen := make(map[string]struct{})
	s.skipWhitespace()
	if s.pos < len(s.data) && s.data[s.pos] == '}' {
		s.pos++
		v.end = s.pos
		return v, nil
	}
	for {
		s.skipWhitespace()
		if s.pos >= len(s.data) || s.data[s.pos] != '"' {
			return nil, errProtocol("object key must be a string")
		}
		key, err := s.string()
		if err != nil {
			return nil, err
		}
		if _, dup := seen[key]; dup {
			return nil, errProtocol("duplicate JSON key")
		}
		seen[key] = struct{}{}
		s.skipWhitespace()
		if s.pos >= len(s.data) || s.data[s.pos] != ':' {
			return nil, errProtocol("missing ':' in object")
		}
		s.pos++
		s.skipWhitespace()
		val, err := s.value(depth + 1)
		if err != nil {
			return nil, err
		}
		v.members = append(v.members, scannedMember{key: key, value: val})
		s.skipWhitespace()
		if s.pos >= len(s.data) {
			return nil, errProtocol("unterminated object")
		}
		switch s.data[s.pos] {
		case ',':
			s.pos++
		case '}':
			s.pos++
			v.end = s.pos
			return v, nil
		default:
			return nil, errProtocol("expected ',' or '}' in object")
		}
	}
}

func (s *strictScanner) array(depth int) (*scannedValue, *RelayError) {
	if depth > MaxJSONDepth {
		return nil, errProtocol("JSON nesting exceeds %d levels", MaxJSONDepth)
	}
	start := s.pos
	s.pos++ // '['
	v := &scannedValue{kind: kindArray, start: start}
	s.skipWhitespace()
	if s.pos < len(s.data) && s.data[s.pos] == ']' {
		s.pos++
		v.end = s.pos
		return v, nil
	}
	for {
		s.skipWhitespace()
		val, err := s.value(depth + 1)
		if err != nil {
			return nil, err
		}
		v.elems = append(v.elems, val)
		s.skipWhitespace()
		if s.pos >= len(s.data) {
			return nil, errProtocol("unterminated array")
		}
		switch s.data[s.pos] {
		case ',':
			s.pos++
		case ']':
			s.pos++
			v.end = s.pos
			return v, nil
		default:
			return nil, errProtocol("expected ',' or ']' in array")
		}
	}
}

func (s *strictScanner) stringValue() (*scannedValue, *RelayError) {
	start := s.pos
	str, err := s.string()
	if err != nil {
		return nil, err
	}
	return &scannedValue{kind: kindString, str: str, start: start, end: s.pos}, nil
}

// string reads one JSON string and validates escapes and surrogates.
func (s *strictScanner) string() (string, *RelayError) {
	s.pos++ // '"'
	var sb strings.Builder
	for s.pos < len(s.data) {
		c := s.data[s.pos]
		switch {
		case c == '"':
			s.pos++
			return sb.String(), nil
		case c == '\\':
			s.pos++
			if s.pos >= len(s.data) {
				return "", errProtocol("unterminated escape")
			}
			esc := s.data[s.pos]
			switch esc {
			case '"', '\\', '/':
				sb.WriteByte(esc)
				s.pos++
			case 'b':
				sb.WriteByte('\b')
				s.pos++
			case 'f':
				sb.WriteByte('\f')
				s.pos++
			case 'n':
				sb.WriteByte('\n')
				s.pos++
			case 'r':
				sb.WriteByte('\r')
				s.pos++
			case 't':
				sb.WriteByte('\t')
				s.pos++
			case 'u':
				r, err := s.unicodeEscape()
				if err != nil {
					return "", err
				}
				sb.WriteRune(r)
			default:
				return "", errInvalid("invalid string escape")
			}
		case c < 0x20:
			return "", errProtocol("unescaped control character in string")
		default:
			sb.WriteByte(c)
			s.pos++
		}
	}
	return "", errProtocol("unterminated string")
}

func (s *strictScanner) unicodeEscape() (rune, *RelayError) {
	// s.pos points at 'u'.
	if s.pos+4 >= len(s.data) {
		return 0, errInvalid("truncated unicode escape")
	}
	digits := string(s.data[s.pos+1 : s.pos+5])
	v, ok := parseHex4(digits)
	if !ok {
		return 0, errInvalid("invalid unicode escape")
	}
	s.pos += 5
	r := rune(v)
	if utf16.IsSurrogate(r) {
		// A high surrogate must be followed by a low surrogate escape.
		if s.pos+5 < len(s.data) && s.data[s.pos] == '\\' && s.data[s.pos+1] == 'u' {
			if v2, ok := parseHex4(string(s.data[s.pos+2 : s.pos+6])); ok {
				if combined := utf16.DecodeRune(r, rune(v2)); combined != utf8.RuneError {
					s.pos += 6
					return combined, nil
				}
			}
		}
		return 0, errInvalid("lone surrogate escape")
	}
	return r, nil
}

func parseHex4(s string) (uint32, bool) {
	if len(s) != 4 {
		return 0, false
	}
	var v uint32
	for i := 0; i < 4; i++ {
		c := s[i]
		v <<= 4
		switch {
		case c >= '0' && c <= '9':
			v |= uint32(c - '0')
		case c >= 'a' && c <= 'f':
			v |= uint32(c-'a') + 10
		case c >= 'A' && c <= 'F':
			v |= uint32(c-'A') + 10
		default:
			return 0, false
		}
	}
	return v, true
}

func (s *strictScanner) number() (*scannedValue, *RelayError) {
	start := s.pos
	for s.pos < len(s.data) && isNumberChar(s.data[s.pos]) {
		s.pos++
	}
	token := string(s.data[start:s.pos])
	f, err := strconv.ParseFloat(token, 64)
	if err != nil {
		if errors.Is(err, strconv.ErrRange) && f == 0 {
			// ES6 underflow (for example 1e-1000) is 0.
			return &scannedValue{kind: kindNumber, isInt: false, start: start, end: s.pos}, nil
		}
		return nil, errInvalid("number literal is not representable: %s", token)
	}
	if math.IsInf(f, 0) || math.IsNaN(f) {
		return nil, errInvalid("number literal is not finite")
	}
	if !strings.ContainsAny(token, ".eE") {
		if f > 9007199254740991 || f < -9007199254740991 {
			return nil, errInvalid("integer literal is outside the safe range; use a decimal string")
		}
		return &scannedValue{kind: kindNumber, isInt: true, intVal: int64(f), start: start, end: s.pos}, nil
	}
	return &scannedValue{kind: kindNumber, isInt: false, start: start, end: s.pos}, nil
}

func isNumberChar(c byte) bool {
	return (c >= '0' && c <= '9') || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E'
}

// ---------------------------------------------------------------------------
// Frame decoding / validation
// ---------------------------------------------------------------------------

// decodeFrame strictly validates one inbound or outbound frame.
func decodeFrame(raw []byte, dir Direction) (*frame, *RelayError) {
	top, err := scanFrame(raw)
	if err != nil {
		return nil, err
	}
	if top.kind != kindObject {
		return nil, errProtocol("frame must be a JSON object")
	}
	f := &frame{members: make(map[string]*scannedValue, len(top.members)), raw: raw}
	for _, m := range top.members {
		f.members[m.key] = m.value
		f.order = append(f.order, m.key)
	}
	// version: missing is PROTOCOL_ERROR, any non-integer-1 is
	// UNSUPPORTED_VERSION.
	v := f.members["version"]
	if v == nil {
		return nil, errProtocol("frame is missing version")
	}
	if v.kind != kindNumber || !v.isInt || v.intVal != 1 {
		return nil, errUnsupportedVersion("unsupported protocol version")
	}
	f.Version = 1
	// type.
	tv := f.members["type"]
	if tv == nil {
		return nil, errProtocol("frame is missing type")
	}
	if tv.kind != kindString {
		return nil, errProtocol("frame type must be a string")
	}
	if !knownFrameTypes[tv.str] {
		return nil, errProtocol("unknown frame type")
	}
	f.Type = tv.str
	// data presence.
	if f.members["data"] == nil {
		return nil, errProtocol("frame %s is missing data", f.Type)
	}
	// direction.
	if dirs := frameDirections[f.Type]; (dir == DirectionOutbound && !dirs.sdkToIM) || (dir == DirectionInbound && !dirs.imToSDK) {
		return nil, errProtocol("frame %s is not allowed in direction %s", f.Type, dir)
	}
	if err := f.validateFields(); err != nil {
		return nil, err
	}
	if err := f.validateType(); err != nil {
		return nil, err
	}
	return f, nil
}

// Direction selects which end produced a frame.
type Direction string

const (
	// DirectionOutbound validates frames the SDK sends to IM.
	DirectionOutbound Direction = "sdk_to_im"
	// DirectionInbound validates frames the SDK receives from IM.
	DirectionInbound Direction = "im_to_sdk"
)

func (f *frame) validateFields() *RelayError {
	allowed := make(map[string]bool)
	allowed["version"] = true
	allowed["type"] = true
	allowed["data"] = true
	for _, name := range frameAllowedFields[f.Type] {
		allowed[name] = true
	}
	for _, name := range f.order {
		if allowed[name] {
			continue
		}
		if identityFields[name] {
			return errForbidden("frame %s must not carry %q; it is filled from the authenticated session", f.Type, name)
		}
		return errProtocol("frame %s has unknown field %q", f.Type, name)
	}
	for _, name := range frameRequiredFields[f.Type] {
		if !f.has(name) {
			return errProtocol("frame %s is missing required field %q", f.Type, name)
		}
	}
	return nil
}

func (f *frame) validateType() *RelayError {
	// data rules common to every frame.
	if frameNullOnlyData[f.Type] {
		if !f.isNull("data") {
			return errProtocol("frame %s requires data=null", f.Type)
		}
	} else if f.Type == frameRequest || f.Type == frameDelivery || f.Type == frameResponse {
		if err := checkDataSize(f.rawData()); err != nil {
			return err
		}
	}
	switch f.Type {
	case frameHello:
		return f.validateHello()
	case frameWelcome:
		return f.validateWelcome()
	case framePing, framePong:
		_, err := f.text("frameId")
		return err
	case frameRequest:
		return f.validateRequest()
	case frameQueued:
		return f.validateQueued()
	case frameAck:
		return f.validateAck()
	case frameDelivery:
		return f.validateDelivery()
	case frameResponse:
		return f.validateResponse()
	case frameResponseAck:
		if _, err := f.text("deliveryId"); err != nil {
			return err
		}
		if status, err := f.text("status"); err != nil {
			return err
		} else if status != "recorded" {
			return errProtocol("response_ack status must be recorded")
		}
		_, _, err := f.optText("requestId")
		return err
	case frameDeliveryRelese:
		_, err := f.text("deliveryId")
		return err
	case frameCancel:
		return f.validateCancel()
	case frameCancelAck:
		return f.validateCancelAck()
	case frameCancelResult:
		if _, err := f.text("deliveryId"); err != nil {
			return err
		}
		if _, _, err := f.optText("requestId"); err != nil {
			return err
		}
		state, err := f.text("cancelState")
		if err != nil {
			return err
		}
		switch state {
		case "cancelled", "too_late", "unknown":
			return nil
		default:
			return errProtocol("cancel_result has invalid cancelState %q", state)
		}
	case frameRequestGet:
		_, err := f.text("requestId")
		return err
	case frameRequestState:
		return f.validateRequestState()
	case frameHistoryGet:
		return f.validateHistoryGet()
	case frameHistoryPage:
		return f.validateHistoryPage()
	case framePresenceGet:
		return f.validatePresenceGet()
	case framePresenceState:
		return f.validatePresenceState()
	case frameError:
		return f.validateErrorFrame()
	}
	return nil
}

// validateDeliveryDedupMode 只接受明确协商的服务端一次投递能力，不能把未知值当开启。
func (f *frame) validateDeliveryDedupMode() *RelayError {
	if !f.has("deliveryDedupMode") {
		return nil
	}
	mode, err := f.text("deliveryDedupMode")
	if err != nil {
		return err
	}
	if mode != deliveryDedupServerOnce {
		return errProtocol("unsupported deliveryDedupMode")
	}
	return nil
}

// requestFenceMode 必须显式确认为冻结版本，空值和未知能力不得启用回收。
func (f *frame) validateRequestFenceMode() *RelayError {
	if !f.has("requestFenceMode") {
		return nil
	}
	mode, err := f.text("requestFenceMode")
	if err != nil {
		return err
	}
	if mode != requestFenceSessionSeq {
		return errProtocol("unsupported requestFenceMode")
	}
	return nil
}

func (f *frame) parseRequestFence() (*requestFence, *RelayError) {
	v := f.field("requestFence")
	if v == nil {
		return nil, nil
	}
	if v.kind != kindObject || len(v.members) != 2 {
		return nil, errProtocol("requestFence requires only sessionId and sequence")
	}
	for _, member := range v.members {
		if member.key != "sessionId" && member.key != "sequence" {
			return nil, errProtocol("requestFence has unknown field")
		}
	}
	session, sequence := authMember(v, "sessionId"), authMember(v, "sequence")
	if session == nil || session.kind != kindString {
		return nil, errProtocol("requestFence.sessionId must be a string")
	}
	if len(session.str) < 1 || len(session.str) > 128 {
		return nil, errInvalid("requestFence.sessionId must be 1..128 bytes")
	}
	if sequence == nil || sequence.kind != kindNumber || !sequence.isInt {
		return nil, errProtocol("requestFence.sequence must be an integer")
	}
	if sequence.intVal < 1 || sequence.intVal > maxRequestFenceSequence {
		return nil, errInvalid("requestFence.sequence must be a safe positive integer")
	}
	return &requestFence{SessionID: session.str, Sequence: sequence.intVal}, nil
}

func (f *frame) validateHello() *RelayError {
	if err := f.validateRequestFenceMode(); err != nil {
		return err
	}
	if err := f.validateDeliveryDedupMode(); err != nil {
		return err
	}
	memMode, hasMemMode, err := f.optText("deliveryMode")
	if err != nil {
		return err
	}
	if hasMemMode && memMode != memoryDeliveryMode {
		return errProtocol("hello deliveryMode must be %s", memoryDeliveryMode)
	}
	resumeTok, hasResume, err := f.optText("resumeToken")
	if err != nil {
		return err
	}
	if hasResume && (len(resumeTok) < 1 || len(resumeTok) > maxResumeTokenBytes) {
		return errInvalid("hello resumeToken out of range")
	}
	if hasResume && memMode != memoryDeliveryMode {
		return errInvalid("resume requires memory mode")
	}
	if memMode == memoryDeliveryMode {
		inst, hasInst, _ := f.optText("clientInstanceId")
		fenceMode, _, _ := f.optText("requestFenceMode")
		if !hasInst || inst == "" || fenceMode != requestFenceSessionSeq {
			return errInvalid("memory hello requires instance and fence")
		}
	}
	if limit, ok, err := f.optInteger("maxDataBytes"); err != nil {
		return err
	} else if ok && (limit < 1 || limit > MaxDataBytes) {
		return errInvalid("hello maxDataBytes out of range")
	}
	if value := f.field("clientInfo"); value != nil {
		if _, err := sdkinfo.Parse(f.raw[value.start:value.end]); err != nil {
			return errInvalid("invalid clientInfo")
		}
	}
	if f.has("acceptSyncRequests") {
		if _, err := f.boolean("acceptSyncRequests"); err != nil {
			return err
		}
	}
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	if _, _, err := f.optText("clientInstanceId"); err != nil {
		return err
	}
	if kind, err := f.text("peerKind"); err != nil {
		return err
	} else if kind != string(PeerKindHuman) && kind != string(PeerKindDesktop) {
		return errProtocol("hello peerKind must be human or desktop")
	}
	if cap, ok, err := f.optInteger("handlerCapacity"); err != nil {
		return err
	} else if ok && (cap < 1 || cap > MaxHandlerConcurrency) {
		return errProtocol("hello handlerCapacity out of range")
	}
	if cap, ok, err := f.optInteger("inboundCapacity"); err != nil {
		return err
	} else if ok && (cap < 1 || cap > MaxInboundCapacity) {
		return errProtocol("hello inboundCapacity out of range")
	}
	auth := f.field("auth")
	if auth.kind != kindObject {
		return errProtocol("hello auth must be an object")
	}
	allowed := map[string]bool{"userId": true, "platformId": true, "token": true}
	for _, m := range auth.members {
		if !allowed[m.key] {
			return errProtocol("hello auth has unknown field %q", m.key)
		}
	}
	for _, name := range []string{"token"} {
		if authMember(auth, name) == nil {
			return errProtocol("hello auth is missing %q", name)
		}
	}
	if userID := authMember(auth, "userId"); userID != nil {
		if userID.kind != kindString || len(userID.str) < 1 || len(userID.str) > 128 {
			return errInvalid("hello auth.userId is invalid")
		}
	}
	if platform := authMember(auth, "platformId"); platform != nil {
		if platform.kind != kindNumber || !platform.isInt || platform.intVal < 0 || platform.intVal > math.MaxInt32 {
			return errInvalid("hello auth.platformId is invalid")
		}
	}
	token := authMember(auth, "token")
	if token.kind != kindString || len(token.str) < 1 || len(token.str) > 4096 {
		return errProtocol("hello auth.token is invalid")
	}
	return nil
}

func authMember(obj *scannedValue, name string) *scannedValue {
	for _, m := range obj.members {
		if m.key == name {
			return m.value
		}
	}
	return nil
}

func (f *frame) validateWelcome() *RelayError {
	if err := f.validateRequestFenceMode(); err != nil {
		return err
	}
	if err := f.validateDeliveryDedupMode(); err != nil {
		return err
	}
	if f.has("acceptSyncRequests") {
		if _, err := f.boolean("acceptSyncRequests"); err != nil {
			return err
		}
	}
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	if _, err := f.text("sessionId"); err != nil {
		return err
	}
	if _, err := f.text("userId"); err != nil {
		return err
	}
	if _, err := f.integer("serverTime"); err != nil {
		return err
	}
	if _, err := f.text("dedupEpoch"); err != nil {
		return err
	}
	memMode, hasMemMode, merr := f.optText("deliveryMode")
	if merr != nil {
		return merr
	}
	if hasMemMode && memMode != memoryDeliveryMode {
		return errProtocol("welcome deliveryMode must be %s", memoryDeliveryMode)
	}
	ep, hasEP, eperr := f.optText("returnEndpointId")
	if eperr != nil {
		return eperr
	}
	exp, hasExp, experr := f.optInteger("returnEndpointExpiresAt")
	if experr != nil {
		return experr
	}
	tok, hasTok, tokerr := f.optText("resumeToken")
	if tokerr != nil {
		return tokerr
	}
	if memMode == memoryDeliveryMode {
		fenceMode, _, _ := f.optText("requestFenceMode")
		serverTime, _ := f.integer("serverTime")
		if fenceMode != requestFenceSessionSeq || !hasEP || len(ep) < 1 || len(ep) > 128 || !hasExp || exp <= serverTime || !hasTok || len(tok) < 1 || len(tok) > maxResumeTokenBytes {
			return errProtocol("memory welcome requires endpoint, recovery and fence fields")
		}
	} else if hasEP || hasExp || hasTok {
		return errProtocol("recovery fields require memory mode")
	}
	limits := f.field("limits")
	if limits.kind != kindObject {
		return errProtocol("welcome limits must be an object")
	}
	want := map[string]int64{
		"dataBytes":        MaxDataBytes,
		"frameBytes":       MaxFrameBytes,
		"maxSyncTimeoutMs": int64(MaxSyncTimeout / 1e6),
	}
	if len(limits.members) != len(want) {
		return errProtocol("welcome limits has unknown fields")
	}
	for name, expected := range want {
		m := authMember(limits, name)
		if m == nil || m.kind != kindNumber || !m.isInt || (name == "maxSyncTimeoutMs" && m.intVal != expected) {
			return errProtocol("welcome limits.%s is outside the supported range", name)
		}
		if m.intVal <= 0 || m.intVal > expected {
			return errInvalid("welcome limits.%s is outside the supported range", name)
		}
	}
	return nil
}

func (f *frame) validateQueued() *RelayError {
	id, err := f.text("requestId")
	if err != nil {
		return err
	}
	if err := formatCheckRequestID(id); err != nil {
		return err
	}
	reqExp, err := f.integer("requestExpiresAt")
	if err != nil {
		return err
	}
	repExp, err := f.integer("replyExpiresAt")
	if err != nil {
		return err
	}
	dedupExp, err := f.integer("dedupExpiresAt")
	if err != nil {
		return err
	}
	if reqExp <= 0 || repExp <= 0 || dedupExp <= 0 || reqExp > repExp || repExp > dedupExp {
		return errProtocol("queued deadline order invalid")
	}
	return nil
}

type queuedInfo struct {
	RequestID        string
	RequestExpiresAt int64
	ReplyExpiresAt   int64
	DedupExpiresAt   int64
}

func parseQueuedFrame(f *frame) (*queuedInfo, *RelayError) {
	if err := f.validateQueued(); err != nil {
		return nil, err
	}
	id, _ := f.text("requestId")
	reqExp, _ := f.integer("requestExpiresAt")
	repExp, _ := f.integer("replyExpiresAt")
	dedupExp, _ := f.integer("dedupExpiresAt")
	return &queuedInfo{
		RequestID:        id,
		RequestExpiresAt: reqExp,
		ReplyExpiresAt:   repExp,
		DedupExpiresAt:   dedupExp,
	}, nil
}

func formatCheckRequestID(id string) *RelayError {
	if len(id) == 0 || len(id) > RequestIDMaxBytes {
		return errInvalid("requestId must be 1..%d bytes", RequestIDMaxBytes)
	}
	if !requestIDPattern.MatchString(id) {
		return errInvalid("requestId allows only [A-Za-z0-9._:-]")
	}
	return nil
}

func checkIDString(value string, name string) *RelayError {
	if len(value) == 0 || len(value) > 128 {
		return errProtocol("frame field %q must be 1..128 bytes", name)
	}
	return nil
}

func checkEpoch(value string) *RelayError {
	if len(value) == 0 || len(value) > 128 {
		return errProtocol("dedupEpoch must be 1..128 bytes")
	}
	return nil
}

func (f *frame) validateRequest() *RelayError {
	if _, err := f.parseRequestFence(); err != nil {
		return err
	}
	requestID, err := f.text("requestId")
	if err != nil {
		return err
	}
	if err := formatCheckRequestID(requestID); err != nil {
		return err
	}
	target, err := f.text("targetUserId")
	if err != nil {
		return err
	}
	if err := checkIDString(target, "targetUserId"); err != nil {
		return err
	}
	mode, err := f.text("mode")
	if err != nil {
		return err
	}
	if mode != string(ModeSync) && mode != string(ModeAsync) {
		return errProtocol("request mode must be sync or async")
	}
	if _, err := f.integer("issuedAt"); err != nil {
		return err
	}
	epoch, err := f.text("dedupEpoch")
	if err != nil {
		return err
	}
	if err := checkEpoch(epoch); err != nil {
		return err
	}
	allowPull, hasPull, err := f.optBoolean("allowHistoryPull")
	if err != nil {
		return err
	}
	persist, hasPersist, err := f.optBoolean("persist")
	if err != nil {
		return err
	}
	if hasPull && allowPull && (!hasPersist || !persist) {
		return errInvalid("allowHistoryPull=true requires persist=true")
	}
	_, hasTimeout, err := f.optInteger("timeoutMs")
	if err != nil {
		return err
	}
	_, _, err = f.optText("timeoutPolicy")
	if err != nil {
		return err
	}
	if hasTimeout {
		if ms, _, _ := f.optInteger("timeoutMs"); ms < int64(MinSyncTimeout/1e6) || ms > int64(MaxSyncTimeout/1e6) {
			return errInvalid("timeoutMs must be within [%d,%d]", MinSyncTimeout/1e6, MaxSyncTimeout/1e6)
		}
	}
	if policy, ok, _ := f.optText("timeoutPolicy"); ok {
		if policy != string(TimeoutPolicyContinue) && policy != string(TimeoutPolicyCancel) {
			return errProtocol("request timeoutPolicy must be continue or cancel")
		}
		if mode == string(ModeAsync) {
			return errInvalid("async requests must not carry timeoutPolicy")
		}
	}
	if mode == string(ModeAsync) && hasTimeout {
		return errInvalid("async requests must not carry timeoutMs")
	}
	return nil
}

func (f *frame) validateAck() *RelayError {
	if _, err := f.text("requestId"); err != nil {
		return err
	}
	if _, err := f.text("groupId"); err != nil {
		return err
	}
	if status, err := f.text("status"); err != nil {
		return err
	} else if status != "accepted" {
		return errProtocol("ack status must be accepted")
	}
	if _, err := f.integer("acceptedAt"); err != nil {
		return err
	}
	if _, err := f.integer("dedupExpiresAt"); err != nil {
		return err
	}
	if _, err := f.boolean("persisted"); err != nil {
		return err
	}
	if f.has("error") && !f.isNull("error") {
		return errProtocol("ack error must be null")
	}
	return nil
}

func (f *frame) validateDelivery() *RelayError {
	if _, err := f.parseRequestFence(); err != nil {
		return err
	}
	requestID, err := f.text("requestId")
	if err != nil {
		return err
	}
	if err := formatCheckRequestID(requestID); err != nil {
		return err
	}
	for _, name := range []string{"senderUserId", "targetUserId", "groupId", "deliveryId"} {
		v, err := f.text(name)
		if err != nil {
			return err
		}
		if err := checkIDString(v, name); err != nil {
			return err
		}
	}
	if _, err := f.integer("acceptedAt"); err != nil {
		return err
	}
	mode, err := f.text("mode")
	if err != nil {
		return err
	}
	if mode != string(ModeSync) && mode != string(ModeAsync) {
		return errProtocol("delivery mode must be sync or async")
	}
	if _, err := f.integer("issuedAt"); err != nil {
		return err
	}
	epoch, err := f.text("dedupEpoch")
	if err != nil {
		return err
	}
	if err := checkEpoch(epoch); err != nil {
		return err
	}
	_, hasDeadline, err := f.optInteger("deadlineAt")
	if err != nil {
		return err
	}
	_, hasTimeout, err := f.optInteger("timeoutMs")
	if err != nil {
		return err
	}
	_, hasPolicy, err := f.optText("timeoutPolicy")
	if err != nil {
		return err
	}
	if mode == string(ModeSync) {
		if !hasDeadline {
			return errProtocol("sync delivery requires deadlineAt")
		}
		if hasTimeout {
			if ms, _, _ := f.optInteger("timeoutMs"); ms < int64(MinSyncTimeout/1e6) || ms > int64(MaxSyncTimeout/1e6) {
				return errInvalid("timeoutMs must be within [%d,%d]", MinSyncTimeout/1e6, MaxSyncTimeout/1e6)
			}
		}
		if hasPolicy {
			if policy, _, _ := f.optText("timeoutPolicy"); policy != string(TimeoutPolicyContinue) && policy != string(TimeoutPolicyCancel) {
				return errProtocol("delivery timeoutPolicy must be continue or cancel")
			}
		}
	} else if hasDeadline || hasTimeout || hasPolicy {
		return errProtocol("async delivery must not carry deadline or timeout fields")
	}
	allowPull, hasPull, err := f.optBoolean("allowHistoryPull")
	if err != nil {
		return err
	}
	persist, hasPersist, err := f.optBoolean("persist")
	if err != nil {
		return err
	}
	if hasPull && allowPull && (!hasPersist || !persist) {
		return errInvalid("allowHistoryPull=true requires persist=true")
	}
	return nil
}

func (f *frame) validateResponse() *RelayError {
	requestID, err := f.text("requestId")
	if err != nil {
		return err
	}
	if err := formatCheckRequestID(requestID); err != nil {
		return err
	}
	for _, name := range []string{"deliveryId", "groupId", "senderUserId"} {
		v, err := f.text(name)
		if err != nil {
			return err
		}
		if err := checkIDString(v, name); err != nil {
			return err
		}
	}
	status, err := f.text("status")
	if err != nil {
		return err
	}
	if status != string(ResponseCompleted) && status != string(ResponseFailed) {
		return errProtocol("response status must be completed or failed")
	}
	if _, err := f.boolean("persisted"); err != nil {
		return err
	}
	if _, _, err := f.optInteger("acceptedAt"); err != nil {
		return err
	}
	if status == string(ResponseFailed) {
		if !f.has("error") || f.isNull("error") {
			return errProtocol("failed response requires a structured error")
		}
		if _, err := parseWireError(f.field("error"), f.raw); err != nil {
			return err
		}
	} else if f.has("error") && !f.isNull("error") {
		if _, err := parseWireError(f.field("error"), f.raw); err != nil {
			return err
		}
	}
	return nil
}

func (f *frame) validateCancel() *RelayError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	requestID, err := f.text("requestId")
	if err != nil {
		return err
	}
	if err := formatCheckRequestID(requestID); err != nil {
		return err
	}
	if _, _, err := f.optText("deliveryId"); err != nil {
		return err
	}
	reason, err := f.text("reason")
	if err != nil {
		return err
	}
	if reason != "caller" && reason != "timeout" {
		return errProtocol("cancel reason must be caller or timeout")
	}
	return nil
}

func (f *frame) validateCancelAck() *RelayError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	requestID, err := f.text("requestId")
	if err != nil {
		return err
	}
	if err := formatCheckRequestID(requestID); err != nil {
		return err
	}
	state, err := f.text("cancelState")
	if err != nil {
		return err
	}
	switch state {
	case "requested", "not_started", "already_finished", "unknown":
		return nil
	default:
		return errProtocol("cancel_ack has invalid cancelState %q", state)
	}
}

func (f *frame) validateRequestState() *RelayError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	requestID, err := f.text("requestId")
	if err != nil {
		return err
	}
	if err := formatCheckRequestID(requestID); err != nil {
		return err
	}
	if _, _, err := f.optText("groupId"); err != nil {
		return err
	}
	if f.has("error") && !f.isNull("error") {
		return errProtocol("request_state error must be null")
	}
	data := f.field("data")
	if data.kind != kindObject {
		return errProtocol("request_state data must be an object")
	}
	return validateRequestStateData(data, f.raw)
}

func validateRequestStateData(data *scannedValue, rawForFrame []byte) *RelayError {
	allowed := map[string]bool{
		"lookup": true, "acceptance": true, "execution": true,
		"waiterState": true, "cancelState": true, "dedupExpiresAt": true,
		"result": true,
	}
	for _, m := range data.members {
		if !allowed[m.key] {
			return errProtocol("request_state data has unknown field %q", m.key)
		}
	}
	for _, name := range []string{"lookup", "acceptance", "execution", "waiterState", "cancelState", "dedupExpiresAt", "result"} {
		if authMember(data, name) == nil {
			return errProtocol("request_state data is missing %q", name)
		}
	}
	enums := map[string]map[string]bool{
		"lookup":      {"found": true, "unknown_or_expired": true},
		"acceptance":  {"not_accepted": true, "accepted": true, "unknown": true},
		"execution":   {"not_started": true, "succeeded": true, "failed": true, "cancelled": true, "unknown": true},
		"waiterState": {"waiting": true, "completed": true, "failed": true, "timed_out": true, "cancelled": true, "disconnected": true},
		"cancelState": {"none": true, "requested": true, "confirmed": true, "too_late": true, "unknown": true},
	}
	for name, set := range enums {
		v := authMember(data, name)
		if v.kind != kindString || !set[v.str] {
			return errProtocol("request_state data.%s is invalid", name)
		}
	}
	exp := authMember(data, "dedupExpiresAt")
	if exp.kind != kindNull && (exp.kind != kindNumber || !exp.isInt) {
		return errProtocol("request_state dedupExpiresAt must be an integer or null")
	}
	result := authMember(data, "result")
	if result.kind != kindNull {
		// The recorded result is a full response payload, so it is validated with
		// the response field set rather than as a bare error object.
		if err := validateStateResultPayload(result, rawForFrame); err != nil {
			return err
		}
	}
	return nil
}

func (f *frame) validateHistoryGet() *RelayError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	groupID, err := f.text("groupId")
	if err != nil {
		return err
	}
	if err := checkIDString(groupID, "groupId"); err != nil {
		return err
	}
	if cursor, ok, err := f.optText("cursor"); err != nil {
		return err
	} else if ok && len(cursor) > MaxCursorBytes {
		return errInvalid("cursor exceeds %d bytes", MaxCursorBytes)
	}
	if limit, ok, err := f.optInteger("limit"); err != nil {
		return err
	} else if ok && (limit < 1 || limit > MaxPageLimit) {
		return errInvalid("limit must be within [1,%d]", MaxPageLimit)
	}
	return nil
}

// The Go SDK does not expose device monitoring yet, but it must decode the
// shared relay/v1 contract strictly so its golden vectors cannot drift.
func (f *frame) validatePresenceGet() *RelayError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	values := f.field("targetUserIds")
	if values == nil || values.kind != kindArray || len(values.elems) < 1 || len(values.elems) > 100 {
		return errInvalid("presence_get targetUserIds must contain 1..100 entries")
	}
	seen := make(map[string]bool, len(values.elems))
	for _, value := range values.elems {
		if value.kind != kindString || len(value.str) < 1 || len(value.str) > 128 || seen[value.str] {
			return errInvalid("presence_get targetUserIds are invalid or duplicated")
		}
		seen[value.str] = true
	}
	return nil
}

func (f *frame) validatePresenceState() *RelayError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	checkedAt, err := f.integer("checkedAtMs")
	if err != nil || checkedAt < 0 || checkedAt > 9007199254740991 {
		return errInvalid("presence_state checkedAtMs is invalid")
	}
	values := f.field("states")
	if values == nil || values.kind != kindArray || len(values.elems) < 1 || len(values.elems) > 100 {
		return errInvalid("presence_state states must contain 1..100 entries")
	}
	seen := make(map[string]bool, len(values.elems))
	for _, value := range values.elems {
		if value.kind != kindObject || len(value.members) != 2 {
			return errProtocol("presence_state item must contain only userId and state")
		}
		userID := authMember(value, "userId")
		state := authMember(value, "state")
		if userID == nil || userID.kind != kindString || len(userID.str) < 1 || len(userID.str) > 128 || seen[userID.str] ||
			state == nil || state.kind != kindString ||
			(state.str != "online" && state.str != "offline" && state.str != "unknown") {
			return errInvalid("presence_state item is invalid or duplicated")
		}
		seen[userID.str] = true
	}
	return nil
}

func (f *frame) validateHistoryPage() *RelayError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	groupID, err := f.text("groupId")
	if err != nil {
		return err
	}
	if err := checkIDString(groupID, "groupId"); err != nil {
		return err
	}
	if f.has("error") && !f.isNull("error") {
		return errProtocol("history_page error must be null")
	}
	data := f.field("data")
	if data.kind != kindObject {
		return errProtocol("history_page data must be an object")
	}
	return validateHistoryPageData(data, f.raw)
}

func validateHistoryPageData(data *scannedValue, frameRaw []byte) *RelayError {
	allowed := map[string]bool{"records": true, "nextCursor": true, "snapshotMaxSeq": true}
	for _, m := range data.members {
		if !allowed[m.key] {
			return errProtocol("history_page data has unknown field %q", m.key)
		}
	}
	records := authMember(data, "records")
	if records == nil || records.kind != kindArray {
		return errProtocol("history_page data.records must be an array")
	}
	if len(records.elems) > MaxPageLimit {
		return errProtocol("history_page has more than %d records", MaxPageLimit)
	}
	cursor := authMember(data, "nextCursor")
	if cursor == nil {
		return errProtocol("history_page data is missing nextCursor")
	}
	if cursor.kind != kindNull {
		if cursor.kind != kindString || len(cursor.str) > MaxCursorBytes {
			return errProtocol("history_page nextCursor is invalid")
		}
	}
	snapshot := authMember(data, "snapshotMaxSeq")
	if snapshot == nil || snapshot.kind != kindString || !seqPattern.MatchString(snapshot.str) {
		return errProtocol("history_page snapshotMaxSeq must be a decimal string")
	}
	for _, rec := range records.elems {
		if err := validateHistoryRecord(rec, frameRaw); err != nil {
			return err
		}
	}
	return nil
}

var seqPattern = regexp.MustCompile(`^[0-9]{1,20}$`)

func validateHistoryRecord(rec *scannedValue, recordRaw []byte) *RelayError {
	if rec.kind != kindObject {
		return errProtocol("history record must be an object")
	}
	allowed := map[string]bool{
		"seq": true, "direction": true, "recordType": true, "requestId": true,
		"senderUserId": true, "createdAt": true, "expiresAt": true,
		"allowHistoryPull": true, "persisted": true, "status": true,
		"error": true, "data": true,
	}
	for _, m := range rec.members {
		if !allowed[m.key] {
			return errProtocol("history record has unknown field %q", m.key)
		}
	}
	for _, name := range []string{"seq", "direction", "recordType", "requestId", "createdAt", "allowHistoryPull", "data"} {
		if authMember(rec, name) == nil {
			return errProtocol("history record is missing %q", name)
		}
	}
	seq := authMember(rec, "seq")
	if seq.kind != kindString || !seqPattern.MatchString(seq.str) {
		return errProtocol("history record seq must be a decimal string")
	}
	direction := authMember(rec, "direction")
	if direction.kind != kindString || (direction.str != string(DirectionOutgoing) && direction.str != string(DirectionIncoming)) {
		return errProtocol("history record direction is invalid")
	}
	rtype := authMember(rec, "recordType")
	if rtype.kind != kindString || (rtype.str != string(RecordTypeRequest) && rtype.str != string(RecordTypeResponse)) {
		return errProtocol("history record recordType is invalid")
	}
	requestID := authMember(rec, "requestId")
	if requestID.kind != kindString {
		return errProtocol("history record requestId is invalid")
	}
	if err := formatCheckRequestID(requestID.str); err != nil {
		return err
	}
	if sender := authMember(rec, "senderUserId"); sender != nil && sender.kind != kindString {
		return errProtocol("history record senderUserId is invalid")
	}
	created := authMember(rec, "createdAt")
	if created.kind != kindNumber || !created.isInt || created.intVal < 0 {
		return errProtocol("history record createdAt is invalid")
	}
	if exp := authMember(rec, "expiresAt"); exp != nil && exp.kind != kindNull {
		if exp.kind != kindNumber || !exp.isInt || exp.intVal < 0 {
			return errProtocol("history record expiresAt is invalid")
		}
	}
	if pull := authMember(rec, "allowHistoryPull"); pull.kind != kindBool {
		return errProtocol("history record allowHistoryPull is invalid")
	}
	if persisted := authMember(rec, "persisted"); persisted != nil && persisted.kind != kindBool {
		return errProtocol("history record persisted is invalid")
	}
	if status := authMember(rec, "status"); status != nil && status.kind != kindNull {
		if status.kind != kindString || (status.str != string(ResponseCompleted) && status.str != string(ResponseFailed)) {
			return errProtocol("history record status is invalid")
		}
	}
	if e := authMember(rec, "error"); e != nil && e.kind != kindNull {
		if _, err := parseWireError(e, recordRaw); err != nil {
			return err
		}
	}
	if authMember(rec, "data") == nil {
		return errProtocol("history record is missing data")
	}
	return nil
}

func (f *frame) validateErrorFrame() *RelayError {
	if _, _, err := f.optText("frameId"); err != nil {
		return err
	}
	if rid, ok, err := f.optText("requestId"); err != nil {
		return err
	} else if ok {
		if err := formatCheckRequestID(rid); err != nil {
			return err
		}
	}
	if _, _, err := f.optText("groupId"); err != nil {
		return err
	}
	if f.isNull("error") {
		return errProtocol("error frame requires an error object")
	}
	_, err := parseWireError(f.field("error"), f.raw)
	return err
}

// wireError is the decoded common.json ErrorObject shape.
type wireError struct {
	Code       string
	Message    string
	HasMessage bool
	RemoteCode string
	HasRemote  bool
	Acceptance Acceptance
	Execution  Execution
	// Data is the optional structured failure payload; nil means absent.
	Data json.RawMessage
}

// validateStateResultPayload checks a recorded result against the response field
// set: same required fields, same enums, same failed-requires-error rule.
func validateStateResultPayload(v *scannedValue, rawForFrame []byte) *RelayError {
	if v.kind != kindObject {
		return errProtocol("state result must be an object or null")
	}
	allowed := map[string]bool{
		"requestId": true, "deliveryId": true, "groupId": true, "senderUserId": true,
		"status": true, "persisted": true, "acceptedAt": true, "data": true, "error": true,
	}
	for _, m := range v.members {
		if !allowed[m.key] {
			return errProtocol("state result has unknown field %q", m.key)
		}
	}
	for _, name := range []string{"requestId", "deliveryId", "groupId", "senderUserId", "status", "persisted", "data"} {
		if authMember(v, name) == nil {
			return errProtocol("state result is missing %q", name)
		}
	}
	status := authMember(v, "status")
	if status.kind != kindString || (status.str != string(ResponseCompleted) && status.str != string(ResponseFailed)) {
		return errProtocol("state result status is invalid")
	}
	if persisted := authMember(v, "persisted"); persisted.kind != kindBool {
		return errProtocol("state result persisted must be a boolean")
	}
	if accepted := authMember(v, "acceptedAt"); accepted != nil && accepted.kind != kindNull && accepted.kind != kindNumber {
		return errProtocol("state result acceptedAt must be an integer")
	}
	if errorNode := authMember(v, "error"); errorNode != nil && errorNode.kind != kindNull {
		if _, err := parseWireError(errorNode, rawForFrame); err != nil {
			return err
		}
	} else if status.str == string(ResponseFailed) {
		return errProtocol("state result with status failed requires an error")
	}
	return nil
}

func parseWireError(v *scannedValue, raw []byte) (*wireError, *RelayError) {
	if v == nil || v.kind != kindObject {
		return nil, errProtocol("error object must be an object")
	}
	allowed := map[string]bool{
		"code": true, "message": true, "remoteCode": true,
		"acceptance": true, "execution": true, "data": true,
	}
	for _, m := range v.members {
		if !allowed[m.key] {
			return nil, errProtocol("error object has unknown field %q", m.key)
		}
	}
	code := authMember(v, "code")
	if code == nil || code.kind != kindString || !knownErrorCodes[code.str] {
		return nil, errProtocol("error object has a missing or unknown code")
	}
	w := &wireError{Code: code.str}
	if m := authMember(v, "message"); m != nil && m.kind != kindNull {
		if m.kind != kindString {
			return nil, errProtocol("error message must be a string or null")
		}
		w.Message, w.HasMessage = m.str, true
	}
	if m := authMember(v, "remoteCode"); m != nil && m.kind != kindNull {
		if m.kind != kindString {
			return nil, errProtocol("error remoteCode must be a string or null")
		}
		w.RemoteCode, w.HasRemote = m.str, true
	}
	if m := authMember(v, "acceptance"); m != nil && m.kind != kindNull {
		if m.kind != kindString {
			return nil, errProtocol("error acceptance must be a string or null")
		}
		switch Acceptance(m.str) {
		case AcceptanceNotAccepted, AcceptanceAccepted, AcceptanceUnknown:
			w.Acceptance = Acceptance(m.str)
		default:
			return nil, errProtocol("error acceptance value is invalid")
		}
	}
	if m := authMember(v, "execution"); m != nil && m.kind != kindNull {
		if m.kind != kindString {
			return nil, errProtocol("error execution must be a string or null")
		}
		switch Execution(m.str) {
		case ExecutionNotStarted, ExecutionSucceeded, ExecutionFailed, ExecutionCancelled, ExecutionUnknown:
			w.Execution = Execution(m.str)
		default:
			return nil, errProtocol("error execution value is invalid")
		}
	}
	if m := authMember(v, "data"); m != nil && m.kind != kindNull {
		if raw == nil {
			return nil, errProtocol("error data is unavailable")
		}
		w.Data = json.RawMessage(raw[m.start:m.end])
	}
	return w, nil
}

// toRelayError converts a decoded error object into the public error value.
func (w *wireError) toRelayError(requestID, groupID string) *RelayError {
	if w == nil {
		return nil
	}
	code := ErrorCode(w.Code)
	if !knownErrorCodes[w.Code] {
		code = CodeRemoteError
	}
	re := &RelayError{
		Code:       code,
		Message:    w.Message,
		RemoteCode: w.RemoteCode,
		RequestID:  requestID,
		GroupID:    groupID,
		Acceptance: w.Acceptance,
		Execution:  w.Execution,
		Data:       w.Data,
	}
	// Preserve an unknown peer code in remoteCode so nothing is lost.
	if !knownErrorCodes[w.Code] && re.RemoteCode == "" {
		re.RemoteCode = w.Code
	}
	return re
}

// errorObjectFromFrame extracts and converts the frame's error member.
func errorObjectFromFrame(f *frame) *RelayError {
	v := f.field("error")
	if v == nil || v.kind == kindNull {
		return nil
	}
	w, err := parseWireError(v, f.raw)
	if err != nil {
		return err
	}
	requestID, _, _ := f.optText("requestId")
	groupID, _, _ := f.optText("groupId")
	return w.toRelayError(requestID, groupID)
}

// checkDataSize enforces the canonical-JSON byte budget for one data value.
func checkDataSize(raw json.RawMessage) *RelayError {
	if len(raw) > MaxFrameBytes {
		return errTooLarge("raw data exceeds frame limit")
	}
	canonical, err := jcs.CanonicalizeWithLimit(raw, MaxFrameBytes)
	if err != nil {
		return errProtocol("data is not a canonicalizable JSON value: %v", err)
	}
	if len(canonical) > MaxDataBytes {
		return errTooLarge("data is %d canonical bytes, limit is %d", len(canonical), MaxDataBytes)
	}
	return nil
}

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

type frameBuilder struct {
	buf bytes.Buffer
	err *RelayError
}

func newFrameBuilder(typ string) *frameBuilder {
	b := &frameBuilder{}
	b.buf.WriteString(`{"version":1,"type":`)
	b.writeRawJSONString(typ)
	return b
}

func (b *frameBuilder) writeRawJSONString(s string) {
	b.buf.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.buf.WriteString(`\"`)
		case '\\':
			b.buf.WriteString(`\\`)
		default:
			if r < 0x20 {
				b.buf.WriteString(`\u00`)
				const hexDigits = "0123456789abcdef"
				b.buf.WriteByte(hexDigits[(r>>4)&0xF])
				b.buf.WriteByte(hexDigits[r&0xF])
			} else {
				b.buf.WriteRune(r)
			}
		}
	}
	b.buf.WriteByte('"')
}

func (b *frameBuilder) rawField(name string, raw []byte) {
	b.buf.WriteByte(',')
	b.writeRawJSONString(name)
	b.buf.WriteByte(':')
	b.buf.Write(raw)
}

func (b *frameBuilder) str(name, value string) {
	b.buf.WriteByte(',')
	b.writeRawJSONString(name)
	b.buf.WriteByte(':')
	b.writeRawJSONString(value)
}

func (b *frameBuilder) integer(name string, value int64) {
	b.buf.WriteByte(',')
	b.writeRawJSONString(name)
	b.buf.WriteByte(':')
	b.buf.WriteString(itoa(value))
}

func (b *frameBuilder) boolean(name string, value bool) {
	b.buf.WriteByte(',')
	b.writeRawJSONString(name)
	b.buf.WriteByte(':')
	if value {
		b.buf.WriteString("true")
	} else {
		b.buf.WriteString("false")
	}
}

func (b *frameBuilder) null(name string) {
	b.buf.WriteByte(',')
	b.writeRawJSONString(name)
	b.buf.WriteString(":null")
}

func (b *frameBuilder) finish() ([]byte, *RelayError) {
	b.buf.WriteByte('}')
	out := b.buf.Bytes()
	if len(out) > MaxFrameBytes {
		return nil, errTooLarge("encoded frame is %d bytes, limit is %d", len(out), MaxFrameBytes)
	}
	return out, nil
}

func itoa(v int64) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	var buf [20]byte
	i := len(buf)
	u := uint64(v)
	if neg {
		u = uint64(-v)
	}
	for u > 0 {
		i--
		buf[i] = byte('0' + u%10)
		u /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// 登录凭据只随连接的首帧发送。
func encodeHello(frameID string, cred Credential, peerKind PeerKind, clientInstanceID string, handlerCapacity, inboundCapacity int) ([]byte, *RelayError) {
	return encodeHelloCapabilities(frameID, cred, peerKind, clientInstanceID, handlerCapacity, inboundCapacity, nil)
}

func encodeHelloCapabilities(frameID string, cred Credential, peerKind PeerKind, clientInstanceID string, handlerCapacity, inboundCapacity int, acceptSync *bool, metadata ...sdkinfo.Info) ([]byte, *RelayError) {
	return encodeHelloDeliveryDedup(frameID, cred, peerKind, clientInstanceID, handlerCapacity, inboundCapacity, acceptSync, "", metadata...)
}

func encodeHelloDeliveryDedup(frameID string, cred Credential, peerKind PeerKind, clientInstanceID string, handlerCapacity, inboundCapacity int, acceptSync *bool, deliveryDedupMode string, metadata ...sdkinfo.Info) ([]byte, *RelayError) {
	return encodeHelloSafetyModes(frameID, cred, peerKind, clientInstanceID, handlerCapacity, inboundCapacity, acceptSync, deliveryDedupMode, "", metadata...)
}

func encodeHelloSafetyModes(frameID string, cred Credential, peerKind PeerKind, clientInstanceID string, handlerCapacity, inboundCapacity int, acceptSync *bool, deliveryDedupMode, fenceMode string, metadata ...sdkinfo.Info) ([]byte, *RelayError) {
	return encodeHelloWithMemoryModes(frameID, cred, peerKind, clientInstanceID, handlerCapacity, inboundCapacity, acceptSync, deliveryDedupMode, fenceMode, "", "", metadata...)
}

func encodeHelloWithMemoryModes(frameID string, cred Credential, peerKind PeerKind, clientInstanceID string, handlerCapacity, inboundCapacity int, acceptSync *bool, deliveryDedupMode, fenceMode, memoryMode, resumeToken string, metadata ...sdkinfo.Info) ([]byte, *RelayError) {
	b := newFrameBuilder(frameHello)
	b.str("frameId", frameID)
	b.buf.WriteString(`,"auth":{`)
	if cred.UserID != "" {
		b.writeRawJSONString("userId")
		b.buf.WriteByte(':')
		b.writeRawJSONString(cred.UserID)
		b.buf.WriteByte(',')
	}
	if cred.HasPlatformID || cred.PlatformID != 0 {
		b.writeRawJSONString("platformId")
		b.buf.WriteByte(':')
		b.buf.WriteString(itoa(int64(cred.PlatformID)))
		b.buf.WriteByte(',')
	}
	b.buf.WriteString(`"token":`)
	b.writeRawJSONString(cred.Token)
	b.buf.WriteByte('}')
	if fenceMode != "" {
		b.str("requestFenceMode", fenceMode)
	}
	if deliveryDedupMode != "" {
		b.str("deliveryDedupMode", deliveryDedupMode)
	}
	if memoryMode != "" {
		b.str("deliveryMode", memoryMode)
		if resumeToken != "" {
			if len(resumeToken) > maxResumeTokenBytes {
				return nil, errInvalid("hello resumeToken out of range")
			}
			b.str("resumeToken", resumeToken)
		}
	}
	b.str("peerKind", string(peerKind))
	b.str("clientInstanceId", clientInstanceID)
	if len(metadata) != 0 {
		raw, _ := json.Marshal(metadata[0])
		b.buf.WriteString(`,"clientInfo":`)
		b.buf.Write(raw)
	}
	b.integer("handlerCapacity", int64(handlerCapacity))
	b.integer("inboundCapacity", int64(inboundCapacity))
	// 声明扩容能力；服务端对未声明的旧 SDK 继续返回旧尺寸 welcome。
	b.integer("maxDataBytes", MaxDataBytes)
	if acceptSync != nil {
		b.boolean("acceptSyncRequests", *acceptSync)
	}
	b.null("data")
	return b.finish()
}

func encodePing(frameID string) ([]byte, *RelayError) {
	b := newFrameBuilder(framePing)
	b.str("frameId", frameID)
	b.null("data")
	return b.finish()
}

func encodePong(frameID string) ([]byte, *RelayError) {
	b := newFrameBuilder(framePong)
	b.str("frameId", frameID)
	b.null("data")
	return b.finish()
}

// encodeRequestFrame builds the request frame from an immutable envelope.
func encodeRequestFrame(env RetryEnvelope) ([]byte, *RelayError) {
	if env.Mode != ModeSync && env.Mode != ModeAsync {
		return nil, errInvalid("mode must be sync or async")
	}
	b := newFrameBuilder(frameRequest)
	b.str("requestId", env.RequestID)
	b.str("targetUserId", env.TargetUserID)
	b.str("mode", string(env.Mode))
	if env.Mode == ModeSync {
		timeout := env.Timeout
		if timeout == 0 {
			timeout = DefaultSyncTimeout
		}
		b.integer("timeoutMs", clampDurationToMillis(timeout))
		policy := env.TimeoutPolicy
		if policy == "" {
			policy = TimeoutPolicyCancel
		}
		b.str("timeoutPolicy", string(policy))
	}
	b.boolean("persist", env.Persist)
	b.boolean("allowHistoryPull", env.AllowHistoryPull)
	b.integer("issuedAt", env.IssuedAt)
	b.str("dedupEpoch", env.DedupEpoch)
	if env.RequestFence != nil {
		if env.RequestFence.SessionID == "" || len(env.RequestFence.SessionID) > 128 || env.RequestFence.Sequence < 1 || env.RequestFence.Sequence > maxRequestFenceSequence {
			return nil, errInvalid("invalid frozen requestFence")
		}
		raw, _ := json.Marshal(env.RequestFence)
		b.rawField("requestFence", raw)
	}
	b.rawField("data", env.Data)
	return b.finish()
}

func encodeCancelFrame(frameID, requestID, reason string) ([]byte, *RelayError) {
	b := newFrameBuilder(frameCancel)
	b.str("frameId", frameID)
	b.str("requestId", requestID)
	b.str("reason", reason)
	b.null("data")
	return b.finish()
}

func encodeCancelResult(deliveryID, requestID, state string) ([]byte, *RelayError) {
	b := newFrameBuilder(frameCancelResult)
	b.str("deliveryId", deliveryID)
	if requestID != "" {
		b.str("requestId", requestID)
	}
	b.str("cancelState", state)
	b.null("data")
	return b.finish()
}

func encodeDeliveryRelease(deliveryID string) ([]byte, *RelayError) {
	b := newFrameBuilder(frameDeliveryRelese)
	b.str("deliveryId", deliveryID)
	b.null("data")
	return b.finish()
}

func encodeRequestGet(frameID, requestID string) ([]byte, *RelayError) {
	b := newFrameBuilder(frameRequestGet)
	b.str("frameId", frameID)
	b.str("requestId", requestID)
	b.null("data")
	return b.finish()
}

func encodeHistoryGet(frameID, groupID, cursor string, limit int) ([]byte, *RelayError) {
	b := newFrameBuilder(frameHistoryGet)
	b.str("frameId", frameID)
	b.str("groupId", groupID)
	if cursor == "" {
		b.null("cursor")
	} else {
		b.str("cursor", cursor)
	}
	b.integer("limit", int64(limit))
	b.null("data")
	return b.finish()
}

// encodeResponseFrame builds one business response from the target SDK.
// senderUserId is this client's own authenticated identity as returned by
// the welcome frame; IM re-fills it and rejects mismatches.
func encodeResponseFrame(requestID, deliveryID, groupID, senderUserID string, status ResponseStatus, persisted bool, acceptedAt int64, data json.RawMessage, failure *RelayError) ([]byte, *RelayError) {
	b := newFrameBuilder(frameResponse)
	b.str("requestId", requestID)
	b.str("deliveryId", deliveryID)
	b.str("groupId", groupID)
	b.str("senderUserId", senderUserID)
	b.str("status", string(status))
	b.boolean("persisted", persisted)
	if acceptedAt > 0 {
		b.integer("acceptedAt", acceptedAt)
	}
	if data == nil && failure != nil && len(failure.Data) > 0 {
		data = failure.Data
	}
	if data == nil {
		data = json.RawMessage("null")
	}
	b.rawField("data", data)
	if failure != nil {
		b.buf.WriteString(`,"error":{`)
		b.writeRawJSONString("code")
		b.buf.WriteByte(':')
		code := string(failure.Code)
		if code == "" {
			code = string(CodeRemoteError)
		}
		b.writeRawJSONString(code)
		if failure.Message != "" {
			b.buf.WriteString(`,"message":`)
			b.writeRawJSONString(failure.Message)
		} else {
			b.buf.WriteString(`,"message":null`)
		}
		if failure.RemoteCode != "" {
			b.buf.WriteString(`,"remoteCode":`)
			b.writeRawJSONString(failure.RemoteCode)
		}
		if failure.Acceptance != "" {
			b.buf.WriteString(`,"acceptance":`)
			b.writeRawJSONString(string(failure.Acceptance))
		}
		if failure.Execution != "" {
			b.buf.WriteString(`,"execution":`)
			b.writeRawJSONString(string(failure.Execution))
		}
		b.buf.WriteByte('}')
	} else {
		b.null("error")
	}
	return b.finish()
}

// ---------------------------------------------------------------------------
// Typed frame parsing helpers
// ---------------------------------------------------------------------------

type parsedAck struct {
	RequestID      string
	GroupID        string
	AcceptedAt     int64
	DedupExpiresAt int64
	Persisted      bool
}

func parseAckFrame(f *frame) (*parsedAck, *RelayError) {
	ack := &parsedAck{}
	var err *RelayError
	if ack.RequestID, err = f.text("requestId"); err != nil {
		return nil, err
	}
	if ack.GroupID, err = f.text("groupId"); err != nil {
		return nil, err
	}
	if ack.AcceptedAt, err = f.integer("acceptedAt"); err != nil {
		return nil, err
	}
	if ack.DedupExpiresAt, err = f.integer("dedupExpiresAt"); err != nil {
		return nil, err
	}
	if ack.Persisted, err = f.boolean("persisted"); err != nil {
		return nil, err
	}
	return ack, nil
}

func parseDeliveryFrame(f *frame) (*RelayRequest, *RelayError) {
	req := &RelayRequest{}
	var err *RelayError
	if req.RequestFence, err = f.parseRequestFence(); err != nil {
		return nil, err
	}
	if req.RequestID, err = f.text("requestId"); err != nil {
		return nil, err
	}
	if req.SenderUserID, err = f.text("senderUserId"); err != nil {
		return nil, err
	}
	if req.TargetUserID, err = f.text("targetUserId"); err != nil {
		return nil, err
	}
	if req.GroupID, err = f.text("groupId"); err != nil {
		return nil, err
	}
	if req.DeliveryID, err = f.text("deliveryId"); err != nil {
		return nil, err
	}
	if req.AcceptedAt, err = f.integer("acceptedAt"); err != nil {
		return nil, err
	}
	mode, err := f.text("mode")
	if err != nil {
		return nil, err
	}
	req.Mode = Mode(mode)
	if req.IssuedAt, err = f.integer("issuedAt"); err != nil {
		return nil, err
	}
	if req.DedupEpoch, err = f.text("dedupEpoch"); err != nil {
		return nil, err
	}
	if v, ok, err := f.optInteger("deadlineAt"); err != nil {
		return nil, err
	} else if ok {
		req.DeadlineAt = v
	}
	if v, ok, err := f.optInteger("timeoutMs"); err != nil {
		return nil, err
	} else if ok {
		req.Timeout = timeDurationMs(v)
	}
	if v, ok, err := f.optText("timeoutPolicy"); err != nil {
		return nil, err
	} else if ok {
		req.TimeoutPolicy = TimeoutPolicy(v)
	}
	if v, ok, err := f.optBoolean("persist"); err != nil {
		return nil, err
	} else if ok {
		req.Persist = v
	}
	if v, ok, err := f.optBoolean("allowHistoryPull"); err != nil {
		return nil, err
	} else if ok {
		req.AllowHistoryPull = v
	}
	req.Data = f.rawData()
	return req, nil
}

func parseResponseFrame(f *frame) (*Response, *RelayError) {
	resp := &Response{}
	var err *RelayError
	if resp.RequestID, err = f.text("requestId"); err != nil {
		return nil, err
	}
	if resp.DeliveryID, err = f.text("deliveryId"); err != nil {
		return nil, err
	}
	if resp.GroupID, err = f.text("groupId"); err != nil {
		return nil, err
	}
	if resp.SenderUserID, err = f.text("senderUserId"); err != nil {
		return nil, err
	}
	status, err := f.text("status")
	if err != nil {
		return nil, err
	}
	resp.Status = ResponseStatus(status)
	if resp.Persisted, err = f.boolean("persisted"); err != nil {
		return nil, err
	}
	if v, ok, err := f.optInteger("acceptedAt"); err != nil {
		return nil, err
	} else if ok {
		resp.AcceptedAt = v
	}
	resp.Data = f.rawData()
	resp.Error = errorObjectFromFrame(f)
	if resp.Status == ResponseFailed && resp.Error == nil {
		return nil, errProtocol("failed response requires a structured error")
	}
	return resp, nil
}

type parsedRequestState struct {
	RequestID string
	GroupID   string
	Data      *parsedRequestStateData
}

type parsedRequestStateData struct {
	Lookup         LookupState
	Acceptance     Acceptance
	Execution      Execution
	WaiterState    WaiterState
	CancelState    CancelState
	DedupExpiresAt int64
	HasDedupExpiry bool
	Result         *StateResult
}

func parseRequestStateFrame(f *frame) (*parsedRequestState, *RelayError) {
	state := &parsedRequestState{}
	var err *RelayError
	if state.RequestID, err = f.text("requestId"); err != nil {
		return nil, err
	}
	if v, ok, err := f.optText("groupId"); err != nil {
		return nil, err
	} else if ok {
		state.GroupID = v
	}
	data := f.field("data")
	d := &parsedRequestStateData{}
	d.Lookup = LookupState(authMember(data, "lookup").str)
	d.Acceptance = Acceptance(authMember(data, "acceptance").str)
	d.Execution = Execution(authMember(data, "execution").str)
	d.WaiterState = WaiterState(authMember(data, "waiterState").str)
	d.CancelState = CancelState(authMember(data, "cancelState").str)
	if exp := authMember(data, "dedupExpiresAt"); exp.kind == kindNumber {
		d.DedupExpiresAt = exp.intVal
		d.HasDedupExpiry = true
	}
	if result := authMember(data, "result"); result != nil && result.kind != kindNull {
		// The recorded result is a full response payload, not a bare error object:
		// status and data must survive so a lost response stays recoverable.
		parsed, err := parseStateResult(result, f.raw, state.RequestID, state.GroupID)
		if err != nil {
			return nil, err
		}
		d.Result = parsed
	}
	state.Data = d
	return state, nil
}

// parseStateResult decodes the recorded response inside a state answer. It uses
// the same field expectations as a response frame, because it is the same payload.
func scannedText(node *scannedValue, name string) (string, bool, *RelayError) {
	if node == nil || node.members == nil {
		return "", false, nil
	}
	value := authMember(node, name)
	if value == nil || value.kind == kindNull {
		return "", false, nil
	}
	if value.kind != kindString {
		return "", false, errProtocol("field %s must be a string", name)
	}
	return value.str, true, nil
}

func parseStateResult(node *scannedValue, raw []byte, fallbackRequestID, fallbackGroupID string) (*StateResult, *RelayError) {
	result := &StateResult{RequestID: fallbackRequestID, GroupID: fallbackGroupID}
	var err *RelayError
	if v, ok, e := scannedText(node, "requestId"); e != nil {
		return nil, e
	} else if ok {
		result.RequestID = v
	}
	if v, ok, e := scannedText(node, "deliveryId"); e != nil {
		return nil, e
	} else if ok {
		result.DeliveryID = v
	}
	if v, ok, e := scannedText(node, "groupId"); e != nil {
		return nil, e
	} else if ok {
		result.GroupID = v
	}
	if v, ok, e := scannedText(node, "senderUserId"); e != nil {
		return nil, e
	} else if ok {
		result.SenderUserID = v
	}
	status := authMember(node, "status")
	if status == nil || status.kind != kindString {
		return nil, errProtocol("state result is missing status")
	}
	result.Status = ResponseStatus(status.str)
	if persisted := authMember(node, "persisted"); persisted != nil && persisted.kind == kindBool {
		result.Persisted = persisted.boolVal
	}
	if accepted := authMember(node, "acceptedAt"); accepted != nil && accepted.kind == kindNumber {
		result.AcceptedAt = accepted.intVal
		result.HasAcceptedAt = true
	}
	if dataNode := authMember(node, "data"); dataNode != nil && dataNode.start >= 0 {
		result.Data = json.RawMessage(raw[dataNode.start:dataNode.end])
	}
	if errorNode := authMember(node, "error"); errorNode != nil && errorNode.kind != kindNull {
		we, e := parseWireError(errorNode, raw)
		if e != nil {
			return nil, e
		}
		result.Error = we.toRelayError(result.RequestID, result.GroupID)
	}
	if result.Status == ResponseFailed && result.Error == nil {
		result.Error = newRelayError(CodeRemoteError, "the recorded result failed")
	}
	return result, err
}

func parseHistoryPageFrame(f *frame) (*HistoryPage, *RelayError) {
	page := &HistoryPage{}
	var err *RelayError
	if page.GroupID, err = f.text("groupId"); err != nil {
		return nil, err
	}
	data := f.field("data")
	records := authMember(data, "records")
	for _, rec := range records.elems {
		hr := HistoryRecord{
			Seq:              authMember(rec, "seq").str,
			Direction:        RecordDirection(authMember(rec, "direction").str),
			RecordType:       RecordType(authMember(rec, "recordType").str),
			RequestID:        authMember(rec, "requestId").str,
			CreatedAt:        authMember(rec, "createdAt").intVal,
			AllowHistoryPull: authMember(rec, "allowHistoryPull").boolVal,
			Data:             json.RawMessage(f.raw[authMember(rec, "data").start:authMember(rec, "data").end]),
		}
		if sender := authMember(rec, "senderUserId"); sender != nil && sender.kind == kindString {
			hr.SenderUserID = sender.str
		}
		if exp := authMember(rec, "expiresAt"); exp != nil && exp.kind == kindNumber {
			hr.ExpiresAt = exp.intVal
			hr.HasExpiresAt = true
		}
		if p := authMember(rec, "persisted"); p != nil && p.kind == kindBool {
			hr.Persisted = p.boolVal
		}
		if st := authMember(rec, "status"); st != nil && st.kind == kindString {
			hr.Status = ResponseStatus(st.str)
		}
		if e := authMember(rec, "error"); e != nil && e.kind != kindNull {
			we, err := parseWireError(e, f.raw)
			if err != nil {
				return nil, err
			}
			hr.Error = we.toRelayError(hr.RequestID, page.GroupID)
		}
		page.Records = append(page.Records, hr)
	}
	if c := authMember(data, "nextCursor"); c.kind == kindString {
		page.NextCursor = c.str
	}
	page.SnapshotMaxSeq = authMember(data, "snapshotMaxSeq").str
	return page, nil
}

func timeDurationMs(ms int64) time.Duration { return time.Duration(ms) * time.Millisecond }

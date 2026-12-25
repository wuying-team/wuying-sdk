package agmessage

import (
	"bytes"
	"encoding/json"
	"errors"
	"github.com/aliyun/wuying-sdk-go/internal/sdkinfo"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// Frame type names of agmsg/v1 (CONTRACT.md §2 and §3).
const (
	frameHello           = "hello"
	frameGroupChanged    = "group_changed"
	frameWelcome         = "welcome"
	framePing            = "ping"
	framePong            = "pong"
	framePublish         = "publish"
	framePublishResult   = "publish_result"
	frameDelivery        = "delivery"
	frameHistoryGet      = "history_get"
	frameHistoryPage     = "history_page"
	framePublishStateGet = "publish_state_get"
	frameCall            = "call"
	frameCallResult      = "call_result"
	frameError           = "error"
	frameDrain           = "drain"
)

var knownFrameTypes = map[string]bool{
	frameGroupChanged: true,
	frameHello:        true, frameWelcome: true, framePing: true, framePong: true,
	framePublish: true, framePublishResult: true, frameDelivery: true,
	frameHistoryGet: true, frameHistoryPage: true, framePublishStateGet: true,
	frameCall: true, frameCallResult: true, frameError: true, frameDrain: true,
}

// Direction selects which end produced a frame.
type Direction string

const (
	// DirectionOutbound validates frames the SDK sends to IM.
	DirectionOutbound Direction = "sdk_to_im"
	// DirectionInbound validates frames the SDK receives from IM.
	DirectionInbound Direction = "im_to_sdk"
)

var frameDirections = map[string]struct{ sdkToIM, imToSDK bool }{
	frameGroupChanged:    {false, true},
	frameHello:           {true, false},
	frameWelcome:         {false, true},
	framePing:            {true, true},
	framePong:            {true, true},
	framePublish:         {true, false},
	framePublishResult:   {false, true},
	frameDelivery:        {false, true},
	frameHistoryGet:      {true, false},
	frameHistoryPage:     {false, true},
	framePublishStateGet: {true, false},
	frameCall:            {true, false},
	frameCallResult:      {false, true},
	frameError:           {false, true},
	frameDrain:           {false, true},
}

// frameAllowedFields lists the frame-specific top-level fields besides "t".
var frameAllowedFields = map[string][]string{
	frameGroupChanged:    {"groupId", "event", "membershipGeneration", "memberRevision", "joinedAtMs"},
	frameHello:           {"v", "clientInstanceId", "capability", "runForm", "auth", "identityKind", "receiveGroupMessages", "clientInfo", "groupSyncMode", "streamMode", "durableBatchMode", "drainMode", "streamBatchMode", "dataLimitMode"},
	frameWelcome:         {"v", "sessionId", "userId", "platformId", "clientType", "serverTimeMs", "capability", "runForm", "identityKind", "receiveGroupMessages", "groupSyncMode", "streamMode", "durableBatchMode", "durableBatchOwnerUserId", "drainMode", "streamBatchMode", "dataLimitMode", "maxPublishDataBytes"},
	framePing:            {"tsMs"},
	framePong:            {"tsMs"},
	framePublish:         {"frameId", "groupId", "conversationId", "clientMessageId", "deliveryClass", "data", "stream"},
	framePublishResult:   {"frameId", "groupId", "conversationId", "clientMessageId", "serverMessageId", "deliveryClass", "seq", "persisted", "state", "stream"},
	frameDelivery:        {"groupId", "messageId", "clientMessageId", "senderUserId", "deliveryClass", "seq", "data", "stream"},
	frameHistoryGet:      {"frameId", "groupId", "afterSeq", "maxRecords"},
	frameHistoryPage:     {"frameId", "groupId", "snapshotMaxSeq", "nextAfterSeq", "more", "records"},
	framePublishStateGet: {"frameId", "groupId", "clientMessageId"},
	frameCall:            {"frameId", "operation", "request", "proof"},
	frameCallResult:      {"frameId", "operation", "result"},
	frameError:           {"frameId", "code", "message", "retryable", "clientMessageId"},
	frameDrain:           {"reason", "jitterMinMs", "jitterMaxMs"},
}

// frameRequiredFields lists the always-required top-level fields.
var frameRequiredFields = map[string][]string{
	frameGroupChanged:    {"groupId", "event", "membershipGeneration", "memberRevision", "joinedAtMs"},
	frameHello:           {"v", "clientInstanceId", "capability", "runForm", "auth"},
	frameWelcome:         {"v", "sessionId", "userId", "platformId", "serverTimeMs", "capability"},
	framePing:            {"tsMs"},
	framePong:            {"tsMs"},
	framePublish:         {"frameId", "clientMessageId", "deliveryClass", "data"},
	framePublishResult:   {"frameId", "clientMessageId", "serverMessageId", "deliveryClass", "seq", "persisted", "state"},
	frameDelivery:        {"groupId", "messageId", "clientMessageId", "senderUserId", "deliveryClass", "seq", "data"},
	frameHistoryGet:      {"frameId", "groupId", "afterSeq"},
	frameHistoryPage:     {"frameId", "groupId", "snapshotMaxSeq", "nextAfterSeq", "more", "records"},
	framePublishStateGet: {"frameId", "clientMessageId"},
	frameCall:            {"frameId", "operation", "request"},
	frameCallResult:      {"frameId", "operation", "result"},
	frameError:           {"code", "retryable"},
	frameDrain:           {"reason"},
}

// identityFields are trusted identity fields. A client frame carrying one at
// the top level is rejected: identity is derived from the verified token only.
var identityFields = map[string]bool{
	"senderUserId":    true,
	"originSessionId": true,
	"platformId":      true,
	"role":            true,
}

var (
	requestIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]+$`)
	seqPattern       = regexp.MustCompile(`^[0-9]{1,20}$`)
	streamIDPattern  = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)
)

// frame is a strictly validated agmsg frame. The member table keeps the raw
// bytes of every top-level value so data/request/result can be preserved.
type frame struct {
	Type    string
	members map[string]*scannedValue
	order   []string
	raw     []byte
}

func (f *frame) has(name string) bool { _, ok := f.members[name]; return ok }

func (f *frame) field(name string) *scannedValue { return f.members[name] }

func (f *frame) rawField(name string) json.RawMessage {
	if v, ok := f.members[name]; ok {
		return json.RawMessage(f.raw[v.start:v.end])
	}
	return nil
}

func (f *frame) rawData() json.RawMessage { return f.rawField("data") }

func (f *frame) text(name string) (string, *AGMessageError) {
	v := f.members[name]
	if v == nil {
		return "", newError(CodeInvalidArgument, "frame %s is missing required field %q", f.Type, name)
	}
	if v.kind != kindString {
		return "", newError(CodeInvalidArgument, "frame %s field %q must be a string", f.Type, name)
	}
	return v.str, nil
}

func (f *frame) optText(name string) (string, bool, *AGMessageError) {
	v := f.members[name]
	if v == nil || v.kind == kindNull {
		return "", false, nil
	}
	if v.kind != kindString {
		return "", false, newError(CodeInvalidArgument, "frame %s field %q must be a string", f.Type, name)
	}
	return v.str, true, nil
}

func (f *frame) integer(name string) (int64, *AGMessageError) {
	v := f.members[name]
	if v == nil {
		return 0, newError(CodeInvalidArgument, "frame %s is missing required field %q", f.Type, name)
	}
	if v.kind != kindNumber || !v.isInt {
		return 0, newError(CodeInvalidArgument, "frame %s field %q must be an integer", f.Type, name)
	}
	return v.intVal, nil
}

func (f *frame) boolean(name string) (bool, *AGMessageError) {
	v := f.members[name]
	if v == nil {
		return false, newError(CodeInvalidArgument, "frame %s is missing required field %q", f.Type, name)
	}
	if v.kind != kindBool {
		return false, newError(CodeInvalidArgument, "frame %s field %q must be a boolean", f.Type, name)
	}
	return v.boolVal, nil
}

func (f *frame) isNull(name string) bool {
	v := f.members[name]
	return v != nil && v.kind == kindNull
}

// alias for the shared scanned-member lookup.
func memberOf(obj *scannedValue, name string) *scannedValue { return authMember(obj, name) }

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
// depth, depth <= MaxJSONDepth, valid UTF-8 and Unicode escapes, finite
// numbers and safe-range integer literals.
func scanFrame(raw []byte) (*scannedValue, *AGMessageError) {
	if len(raw) > MaxFrameBytes {
		return nil, newError(CodeDataTooLarge, "frame is %d bytes, limit is %d", len(raw), MaxFrameBytes)
	}
	if len(raw) == 0 {
		return nil, newError(CodeInvalidArgument, "empty frame")
	}
	if !utf8.Valid(raw) {
		return nil, newError(CodeInvalidArgument, "frame is not valid UTF-8")
	}
	s := &strictScanner{data: raw}
	s.skipWhitespace()
	if s.pos >= len(s.data) {
		return nil, newError(CodeInvalidArgument, "empty frame")
	}
	v, err := s.value(1)
	if err != nil {
		return nil, err
	}
	s.skipWhitespace()
	if s.pos != len(s.data) {
		return nil, newError(CodeInvalidArgument, "trailing content after the JSON value")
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

func (s *strictScanner) value(depth int) (*scannedValue, *AGMessageError) {
	if s.pos >= len(s.data) {
		return nil, newError(CodeInvalidArgument, "unexpected end of JSON input")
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
		return nil, newError(CodeInvalidArgument, "unexpected JSON token")
	}
}

func (s *strictScanner) literal(lit string) *AGMessageError {
	end := s.pos + len(lit)
	if end > len(s.data) || string(s.data[s.pos:end]) != lit {
		return newError(CodeInvalidArgument, "invalid JSON literal")
	}
	if end < len(s.data) {
		switch c := s.data[end]; {
		case c == '_' || c == '.' || c == '+' || c == '-' ||
			(c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'):
			return newError(CodeInvalidArgument, "invalid JSON literal")
		}
	}
	s.pos = end
	return nil
}

func (s *strictScanner) object(depth int) (*scannedValue, *AGMessageError) {
	if depth > MaxJSONDepth {
		return nil, newError(CodeInvalidArgument, "JSON nesting exceeds %d levels", MaxJSONDepth)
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
			return nil, newError(CodeInvalidArgument, "object key must be a string")
		}
		key, err := s.string()
		if err != nil {
			return nil, err
		}
		if _, dup := seen[key]; dup {
			return nil, newError(CodeInvalidArgument, "duplicate JSON key")
		}
		seen[key] = struct{}{}
		s.skipWhitespace()
		if s.pos >= len(s.data) || s.data[s.pos] != ':' {
			return nil, newError(CodeInvalidArgument, "missing ':' in object")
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
			return nil, newError(CodeInvalidArgument, "unterminated object")
		}
		switch s.data[s.pos] {
		case ',':
			s.pos++
		case '}':
			s.pos++
			v.end = s.pos
			return v, nil
		default:
			return nil, newError(CodeInvalidArgument, "expected ',' or '}' in object")
		}
	}
}

func (s *strictScanner) array(depth int) (*scannedValue, *AGMessageError) {
	if depth > MaxJSONDepth {
		return nil, newError(CodeInvalidArgument, "JSON nesting exceeds %d levels", MaxJSONDepth)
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
			return nil, newError(CodeInvalidArgument, "unterminated array")
		}
		switch s.data[s.pos] {
		case ',':
			s.pos++
		case ']':
			s.pos++
			v.end = s.pos
			return v, nil
		default:
			return nil, newError(CodeInvalidArgument, "expected ',' or ']' in array")
		}
	}
}

func (s *strictScanner) stringValue() (*scannedValue, *AGMessageError) {
	start := s.pos
	str, err := s.string()
	if err != nil {
		return nil, err
	}
	return &scannedValue{kind: kindString, str: str, start: start, end: s.pos}, nil
}

func (s *strictScanner) string() (string, *AGMessageError) {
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
				return "", newError(CodeInvalidArgument, "unterminated escape")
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
				return "", newError(CodeInvalidArgument, "invalid string escape")
			}
		case c < 0x20:
			return "", newError(CodeInvalidArgument, "unescaped control character in string")
		default:
			sb.WriteByte(c)
			s.pos++
		}
	}
	return "", newError(CodeInvalidArgument, "unterminated string")
}

func (s *strictScanner) unicodeEscape() (rune, *AGMessageError) {
	// s.pos points at 'u'.
	if s.pos+4 >= len(s.data) {
		return 0, newError(CodeInvalidArgument, "truncated unicode escape")
	}
	digits := string(s.data[s.pos+1 : s.pos+5])
	v, ok := parseHex4(digits)
	if !ok {
		return 0, newError(CodeInvalidArgument, "invalid unicode escape")
	}
	s.pos += 5
	r := rune(v)
	if utf16.IsSurrogate(r) {
		if s.pos+5 < len(s.data) && s.data[s.pos] == '\\' && s.data[s.pos+1] == 'u' {
			if v2, ok := parseHex4(string(s.data[s.pos+2 : s.pos+6])); ok {
				if combined := utf16.DecodeRune(r, rune(v2)); combined != utf8.RuneError {
					s.pos += 6
					return combined, nil
				}
			}
		}
		return 0, newError(CodeInvalidArgument, "lone surrogate escape")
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

func (s *strictScanner) number() (*scannedValue, *AGMessageError) {
	start := s.pos
	for s.pos < len(s.data) && isNumberChar(s.data[s.pos]) {
		s.pos++
	}
	token := string(s.data[start:s.pos])
	f, err := strconv.ParseFloat(token, 64)
	if err != nil {
		if errors.Is(err, strconv.ErrRange) && f == 0 {
			return &scannedValue{kind: kindNumber, isInt: false, start: start, end: s.pos}, nil
		}
		return nil, newError(CodeInvalidArgument, "number literal is not representable: %s", token)
	}
	if math.IsInf(f, 0) || math.IsNaN(f) {
		return nil, newError(CodeInvalidArgument, "number literal is not finite")
	}
	if !strings.ContainsAny(token, ".eE") {
		if f > 9007199254740991 || f < -9007199254740991 {
			return nil, newError(CodeInvalidArgument, "integer literal is outside the safe range; use a decimal string")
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
func decodeFrame(raw []byte, dir Direction) (*frame, *AGMessageError) {
	top, err := scanFrame(raw)
	if err != nil {
		return nil, err
	}
	if top.kind != kindObject {
		return nil, newError(CodeInvalidArgument, "frame must be a JSON object")
	}
	f := &frame{members: make(map[string]*scannedValue, len(top.members)), raw: raw}
	for _, m := range top.members {
		f.members[m.key] = m.value
		f.order = append(f.order, m.key)
	}
	tv := f.members["t"]
	if tv == nil {
		return nil, newError(CodeInvalidArgument, "frame is missing type")
	}
	if tv.kind != kindString || tv.str == "" {
		return nil, newError(CodeInvalidArgument, "frame type must be a non-empty string")
	}
	if !knownFrameTypes[tv.str] {
		return nil, newError(CodeInvalidArgument, "unknown frame type")
	}
	f.Type = tv.str
	if dirs := frameDirections[f.Type]; (dir == DirectionOutbound && !dirs.sdkToIM) || (dir == DirectionInbound && !dirs.imToSDK) {
		return nil, newError(CodeInvalidArgument, "frame %s is not allowed in direction %s", f.Type, dir)
	}
	if err := f.validateFields(dir); err != nil {
		return nil, err
	}
	if err := f.validateType(); err != nil {
		return nil, err
	}
	return f, nil
}

func (f *frame) validateFields(dir Direction) *AGMessageError {
	allowed := make(map[string]bool)
	allowed["t"] = true
	for _, name := range frameAllowedFields[f.Type] {
		allowed[name] = true
	}
	for _, name := range f.order {
		if allowed[name] {
			continue
		}
		if identityFields[name] {
			return newError(CodeInvalidArgument,
				"frame %s must not carry %q; it is filled from the verified token", f.Type, name)
		}
		return newError(CodeInvalidArgument, "frame %s has unknown field %q", f.Type, name)
	}
	for _, name := range frameRequiredFields[f.Type] {
		if !f.has(name) {
			return newError(CodeInvalidArgument, "frame %s is missing required field %q", f.Type, name)
		}
	}
	return nil
}

func (f *frame) validateType() *AGMessageError {
	switch f.Type {
	case frameGroupChanged:
		id, err := f.text("groupId")
		if err != nil {
			return err
		}
		if !IsVirtualGroupID(id) {
			return newError(CodeInvalidArgument, "invalid group change groupId")
		}
		event, err := f.text("event")
		if err != nil {
			return err
		}
		if event != "joined" && event != "removed" && event != "closed" {
			return newError(CodeInvalidArgument, "invalid group change event")
		}
		for _, key := range []string{"membershipGeneration", "memberRevision", "joinedAtMs"} {
			value, e := f.integer(key)
			if e != nil {
				return e
			}
			if value < 0 || value == 0 && key != "joinedAtMs" {
				return newError(CodeInvalidArgument, "invalid group change version")
			}
		}
		return nil
	case frameHello:
		return f.validateHello()
	case frameWelcome:
		return f.validateWelcome()
	case framePing, framePong:
		_, err := f.integer("tsMs")
		return err
	case framePublish:
		return f.validatePublish()
	case framePublishResult:
		return f.validatePublishResult()
	case frameDelivery:
		return f.validateDelivery()
	case frameHistoryGet:
		return f.validateHistoryGet()
	case frameHistoryPage:
		return f.validateHistoryPage()
	case framePublishStateGet:
		return f.validatePublishStateGet()
	case frameCall:
		return f.validateCall()
	case frameCallResult:
		return f.validateCallResult()
	case frameError:
		return f.validateErrorFrame()
	case frameDrain:
		_, err := parseDrainFrame(f)
		return err
	}
	return nil
}

func (f *frame) checkVersion() *AGMessageError {
	v, err := f.integer("v")
	if err != nil {
		return err
	}
	if v != ProtocolVersion {
		return newError(CodeUnsupportedVersion, "unsupported protocol version %d", v)
	}
	return nil
}

func (f *frame) validateHello() *AGMessageError {
	if value := f.field("clientInfo"); value != nil {
		if _, err := sdkinfo.Parse(f.raw[value.start:value.end]); err != nil {
			return newError(CodeInvalidArgument, "invalid clientInfo")
		}
	}
	if err := f.validateReceiveOptions(); err != nil {
		return err
	}
	if err := f.validateStreamModeOpt(); err != nil {
		return err
	}
	if err := f.validateExtensionOpts(); err != nil {
		return err
	}
	if err := f.checkVersion(); err != nil {
		return err
	}
	if _, err := f.text("clientInstanceId"); err != nil {
		return err
	}
	if cap, err := f.text("capability"); err != nil {
		return err
	} else if cap != CapabilityVirtualGroup {
		return newError(CodeInvalidArgument, "hello capability must be %s", CapabilityVirtualGroup)
	}
	if form, err := f.text("runForm"); err != nil {
		return err
	} else if form != RunFormWeb && form != RunFormAgentGateway && form != RunFormMindCenter {
		return newError(CodeInvalidArgument, "hello runForm is invalid")
	}
	auth := f.field("auth")
	if auth == nil || auth.kind != kindObject {
		return newError(CodeInvalidArgument, "hello auth must be an object")
	}
	allowed := map[string]bool{"token": true, "userId": true, "platformId": true}
	for _, m := range auth.members {
		if !allowed[m.key] {
			return newError(CodeInvalidArgument, "hello auth has unknown field %q", m.key)
		}
	}
	token := authMember(auth, "token")
	if token == nil || token.kind != kindString || len(token.str) < 1 || len(token.str) > 4096 {
		return newError(CodeInvalidArgument, "hello auth.token is invalid")
	}
	if userID := authMember(auth, "userId"); userID != nil {
		if userID.kind != kindString || len(userID.str) < 1 || len(userID.str) > 128 {
			return newError(CodeInvalidArgument, "hello auth.userId is invalid")
		}
	}
	if platform := authMember(auth, "platformId"); platform != nil {
		if platform.kind != kindNumber || !platform.isInt || platform.intVal < 0 || platform.intVal > math.MaxInt32 {
			return newError(CodeInvalidArgument, "hello auth.platformId is invalid")
		}
	}
	return nil
}

func (f *frame) validateWelcome() *AGMessageError {
	if err := f.validateReceiveOptions(); err != nil {
		return err
	}
	if err := f.validateStreamModeOpt(); err != nil {
		return err
	}
	if err := f.validateExtensionOpts(); err != nil {
		return err
	}
	if err := f.checkVersion(); err != nil {
		return err
	}
	for _, name := range []string{"sessionId", "userId"} {
		v, err := f.text(name)
		if err != nil {
			return err
		}
		if len(v) < 1 || len(v) > 128 {
			return newError(CodeInvalidArgument, "welcome %s must be 1..128 bytes", name)
		}
	}
	if _, err := f.integer("platformId"); err != nil {
		return err
	}
	if _, err := f.integer("serverTimeMs"); err != nil {
		return err
	}
	if cap, err := f.text("capability"); err != nil {
		return err
	} else if cap != CapabilityVirtualGroup {
		return newError(CodeInvalidArgument, "welcome capability must be %s", CapabilityVirtualGroup)
	}
	if v, ok, err := f.optText("clientType"); err != nil {
		return err
	} else if ok && len(v) > 128 {
		return newError(CodeInvalidArgument, "welcome clientType is too long")
	}
	if v, ok, err := f.optText("runForm"); err != nil {
		return err
	} else if ok && len(v) > 128 {
		return newError(CodeInvalidArgument, "welcome runForm is too long")
	}
	return nil
}

func (f *frame) validatePublish() *AGMessageError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	if err := checkAtLeastOneID(f); err != nil {
		return err
	}
	if _, err := f.text("clientMessageId"); err != nil {
		return err
	}
	if err := checkDeliveryClass(f, "deliveryClass"); err != nil {
		return err
	}
	if class, _ := f.text("deliveryClass"); f.has("stream") && class != DeliveryClassTransient {
		return newError(CodeInvalidArgument, "stream metadata is only valid on a transient publish")
	}
	if err := f.validateStreamField(true); err != nil {
		return err
	}
	return validateBusinessData(f.field("data"), f.raw)
}

func (f *frame) validatePublishResult() *AGMessageError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	if err := checkAtLeastOneID(f); err != nil {
		return err
	}
	if _, err := f.text("clientMessageId"); err != nil {
		return err
	}
	if _, err := f.text("serverMessageId"); err != nil {
		return err
	}
	class, err := f.text("deliveryClass")
	if err != nil {
		return err
	}
	if class != DeliveryClassDurable && class != DeliveryClassTransient {
		return newError(CodeInvalidArgument, "publish_result deliveryClass is invalid")
	}
	if f.has("stream") && class != DeliveryClassTransient {
		return newError(CodeInvalidArgument, "stream metadata is only valid on a transient publish_result")
	}
	if err := f.validateStreamField(true); err != nil {
		return err
	}
	if _, err := f.boolean("persisted"); err != nil {
		return err
	}
	if state, err := f.text("state"); err != nil {
		return err
	} else if state != "persisted" && state != "accepted" && state != "internal" && state != "unknown" {
		return newError(CodeInvalidArgument, "publish_result state %q is invalid", state)
	}
	return f.validateSeqForClass(class)
}

func (f *frame) validatePublishStateGet() *AGMessageError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	if _, err := f.text("clientMessageId"); err != nil {
		return err
	}
	if _, _, err := f.optText("groupId"); err != nil {
		return err
	}
	return nil
}

func (f *frame) validateCall() *AGMessageError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	op, err := f.text("operation")
	if err != nil {
		return err
	}
	if !knownOperations[op] {
		return newError(CodeInvalidArgument, "call operation %q is unknown", op)
	}
	if req := f.field("request"); req == nil || req.kind != kindObject {
		return newError(CodeInvalidArgument, "call request must be an object")
	}
	if proof := f.field("proof"); proof != nil && proof.kind != kindNull {
		if proof.kind != kindObject {
			return newError(CodeInvalidArgument, "call proof must be an object")
		}
		for _, name := range []string{"controller", "issuedAtMs", "nonce", "signature"} {
			if authMember(proof, name) == nil {
				return newError(CodeInvalidArgument, "call proof is missing %q", name)
			}
		}
	}
	return nil
}

var knownOperations = map[string]bool{
	durableBatchOperation: true,
	// 仍是闭集校验，仅增加已冻结的新只读操作，不接受任意operation。
	OpListRecentVirtualGroups: true,
	OpResolveVirtualGroupV1:   true,
	OpListVirtualGroupsV1:     true,
	OpGetVirtualGroupsV1:      true,
	OpListGroupChangesV1:      true,
	OpCreateVirtualGroup:      true, OpGetVirtualGroup: true, OpListVirtualGroups: true,
	OpAddMembers: true, OpRemoveMembers: true, OpListMembers: true,
	OpUpdateProfile: true, OpClose: true, OpAuditClosedHistory: true,
	OpStreamList: true, OpStreamState: true, OpStreamHistory: true, OpStreamBatchPublishV1: true,
}

func (f *frame) validateCallResult() *AGMessageError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	op, err := f.text("operation")
	if err != nil {
		return err
	}
	if !knownOperations[op] {
		return newError(CodeInvalidArgument, "call_result operation %q is unknown", op)
	}
	if result := f.field("result"); result == nil || result.kind != kindObject {
		return newError(CodeInvalidArgument, "call_result result must be an object")
	}
	return nil
}

func (f *frame) validateDelivery() *AGMessageError {
	if groupID, err := f.text("groupId"); err != nil {
		return err
	} else if !IsVirtualGroupID(groupID) {
		return newError(CodeInvalidArgument, "delivery groupId must have the %s prefix", GroupIDPrefix)
	}
	for _, name := range []string{"messageId", "clientMessageId", "senderUserId"} {
		v, err := f.text(name)
		if err != nil {
			return err
		}
		if len(v) < 1 || len(v) > 128 {
			return newError(CodeInvalidArgument, "delivery %s must be 1..128 bytes", name)
		}
	}
	class, err := f.text("deliveryClass")
	if err != nil {
		return err
	}
	if class != DeliveryClassDurable && class != DeliveryClassTransient {
		return newError(CodeInvalidArgument, "delivery deliveryClass is invalid")
	}
	if f.has("stream") && class != DeliveryClassTransient {
		return newError(CodeInvalidArgument, "stream metadata is only valid on a transient delivery")
	}
	if err := f.validateStreamField(false); err != nil {
		return err
	}
	if err := f.validateSeqForClass(class); err != nil {
		return err
	}
	return validateBusinessData(f.field("data"), f.raw)
}

func (f *frame) validateHistoryGet() *AGMessageError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	groupID, err := f.text("groupId")
	if err != nil {
		return err
	}
	if !IsVirtualGroupID(groupID) {
		return newError(CodeInvalidArgument, "history_get groupId must have the %s prefix", GroupIDPrefix)
	}
	if err := checkSeqString(f, "afterSeq", true); err != nil {
		return err
	}
	if max, ok := f.members["maxRecords"]; ok && max.kind != kindNull {
		if max.kind != kindNumber || !max.isInt || max.intVal < 1 || max.intVal > HistoryPageMaxLimit {
			return newError(CodeInvalidArgument, "history_get maxRecords must be within [1,%d]", HistoryPageMaxLimit)
		}
	}
	return nil
}

func (f *frame) validateHistoryPage() *AGMessageError {
	if _, err := f.text("frameId"); err != nil {
		return err
	}
	groupID, err := f.text("groupId")
	if err != nil {
		return err
	}
	if !IsVirtualGroupID(groupID) {
		return newError(CodeInvalidArgument, "history_page groupId must have the %s prefix", GroupIDPrefix)
	}
	if err := checkSeqString(f, "snapshotMaxSeq", true); err != nil {
		return err
	}
	if err := checkSeqString(f, "nextAfterSeq", true); err != nil {
		return err
	}
	if _, err := f.boolean("more"); err != nil {
		return err
	}
	records := f.field("records")
	if records == nil || records.kind != kindArray {
		return newError(CodeInvalidArgument, "history_page records must be an array")
	}
	if len(records.elems) > HistoryPageMaxLimit {
		return newError(CodeInvalidArgument, "history_page has more than %d records", HistoryPageMaxLimit)
	}
	for _, rec := range records.elems {
		if err := validateHistoryRecord(rec, f.raw); err != nil {
			return err
		}
	}
	return nil
}

func validateHistoryRecord(rec *scannedValue, raw []byte) *AGMessageError {
	if rec.kind != kindObject {
		return newError(CodeInvalidArgument, "history record must be an object")
	}
	allowed := map[string]bool{"seq": true, "messageId": true, "clientMessageId": true, "senderUserId": true, "data": true}
	for _, m := range rec.members {
		if !allowed[m.key] {
			return newError(CodeInvalidArgument, "history record has unknown field %q", m.key)
		}
	}
	seq := authMember(rec, "seq")
	if seq == nil || seq.kind != kindString || !seqPattern.MatchString(seq.str) {
		return newError(CodeInvalidArgument, "history record seq must be a decimal string")
	}
	for _, name := range []string{"messageId", "senderUserId"} {
		v := authMember(rec, name)
		if v == nil || v.kind != kindString || len(v.str) < 1 || len(v.str) > 128 {
			return newError(CodeInvalidArgument, "history record %s is invalid", name)
		}
	}
	if cid := authMember(rec, "clientMessageId"); cid != nil {
		if cid.kind != kindString || len(cid.str) < 1 || len(cid.str) > MaxClientMessageIDBytes {
			return newError(CodeInvalidArgument, "history record clientMessageId is invalid")
		}
	}
	data := authMember(rec, "data")
	if data == nil {
		return newError(CodeInvalidArgument, "history record is missing data")
	}
	return validateBusinessData(data, raw)
}

func (f *frame) validateErrorFrame() *AGMessageError {
	if _, _, err := f.optText("frameId"); err != nil {
		return err
	}
	if _, _, err := f.optText("message"); err != nil {
		return err
	}
	code, err := f.text("code")
	if err != nil {
		return err
	}
	if !knownErrorCodes[ErrorCode(code)] {
		return newError(CodeInvalidArgument, "error frame code %q is not in the closed set", code)
	}
	if _, err := f.boolean("retryable"); err != nil {
		return err
	}
	if cid, ok, err := f.optText("clientMessageId"); err != nil {
		return err
	} else if ok && len(cid) > MaxClientMessageIDBytes {
		return newError(CodeInvalidArgument, "error clientMessageId is too long")
	}
	return nil
}

// validateSeqForClass enforces the frozen seq joint: durable carries a decimal
// string (or null only for an unknown state), transient must be exactly null.
func (f *frame) validateSeqForClass(class string) *AGMessageError {
	seq := f.field("seq")
	if seq == nil {
		return newError(CodeInvalidArgument, "frame %s is missing seq", f.Type)
	}
	switch class {
	case DeliveryClassTransient:
		if seq.kind != kindNull {
			return newError(CodeInvalidArgument, "transient seq must be null")
		}
		if persisted, _ := f.boolean("persisted"); persisted {
			return newError(CodeInvalidArgument, "transient publish_result must not be persisted")
		}
	case DeliveryClassDurable:
		if seq.kind == kindNull {
			if f.Type == frameDelivery {
				return newError(CodeInvalidArgument, "durable delivery seq must be a decimal string")
			}
			if state, _, _ := f.optText("state"); state == "persisted" {
				return newError(CodeInvalidArgument, "persisted publish_result requires a seq")
			}
			return nil
		}
		if seq.kind != kindString || !seqPattern.MatchString(seq.str) {
			return newError(CodeInvalidArgument, "durable seq must be a decimal string")
		}
	}
	return nil
}

func checkAtLeastOneID(f *frame) *AGMessageError {
	groupID, hasGroup, err := f.optText("groupId")
	if err != nil {
		return err
	}
	conversationID, hasConversation, err := f.optText("conversationId")
	if err != nil {
		return err
	}
	if !hasGroup && !hasConversation {
		return newError(CodeInvalidArgument, "frame %s requires groupId or conversationId", f.Type)
	}
	if hasGroup && !IsVirtualGroupID(groupID) {
		return newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	if hasConversation && !IsVirtualConversationID(conversationID) {
		return newError(CodeInvalidArgument, "conversationId must have the %s prefix", ConversationIDPrefix)
	}
	return nil
}

func checkDeliveryClass(f *frame, name string) *AGMessageError {
	class, err := f.text(name)
	if err != nil {
		return err
	}
	if class != DeliveryClassDurable && class != DeliveryClassTransient {
		return newError(CodeInvalidArgument, "%s must be durable or transient", name)
	}
	return nil
}

func checkSeqString(f *frame, name string, required bool) *AGMessageError {
	v := f.field(name)
	if v == nil || v.kind == kindNull {
		if required {
			return newError(CodeInvalidArgument, "frame %s field %q must be a decimal string", f.Type, name)
		}
		return nil
	}
	if v.kind != kindString || !seqPattern.MatchString(v.str) {
		return newError(CodeInvalidArgument, "frame %s field %q must be a decimal string", f.Type, name)
	}
	return nil
}

// validateBusinessData enforces: JSON object, non-empty string type member,
// canonical JSON <= MaxDataBytes.
func validateBusinessData(data *scannedValue, raw []byte) *AGMessageError {
	if data == nil || data.kind != kindObject {
		return newError(CodeInvalidArgument, "data must be a JSON object")
	}
	typeNode := memberOf(data, "type")
	if typeNode == nil || typeNode.kind != kindString || typeNode.str == "" {
		return newError(CodeInvalidArgument, "data must contain a non-empty string type")
	}
	canonical, err := jcs.Canonicalize(json.RawMessage(raw[data.start:data.end]))
	if err != nil {
		return newError(CodeInvalidArgument, "data is not canonicalizable: %v", err)
	}
	if len(canonical) > MaxDataBytes {
		return newError(CodeDataTooLarge, "data is %d canonical bytes, limit is %d", len(canonical), MaxDataBytes)
	}
	return nil
}

// canonicalBusinessData validates caller-supplied data and returns its
// canonical bytes.
func canonicalBusinessData(data json.RawMessage) (json.RawMessage, string, *AGMessageError) {
	if len(data) == 0 {
		return nil, "", newError(CodeInvalidArgument, "data is required")
	}
	top, err := scanFrame(data)
	if err != nil {
		return nil, "", newError(CodeInvalidArgument, "data is not valid JSON: %v", err)
	}
	if verr := validateBusinessData(top, data); verr != nil {
		return nil, "", verr
	}
	canonical, cerr := jcs.Canonicalize(data)
	if cerr != nil {
		return nil, "", newError(CodeInvalidArgument, "data is not canonicalizable: %v", cerr)
	}
	hash, herr := jcs.HashString(data)
	if herr != nil {
		return nil, "", newError(CodeInvalidArgument, "data cannot be hashed: %v", herr)
	}
	return json.RawMessage(canonical), hash, nil
}

// authMember looks up one member of a scanned object.
func authMember(obj *scannedValue, name string) *scannedValue {
	if obj == nil {
		return nil
	}
	for _, m := range obj.members {
		if m.key == name {
			return m.value
		}
	}
	return nil
}

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

type frameBuilder struct {
	buf bytes.Buffer
}

func newFrameBuilder(typ string) *frameBuilder {
	b := &frameBuilder{}
	b.buf.WriteString(`{"t":`)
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

func (b *frameBuilder) finish() ([]byte, *AGMessageError) {
	b.buf.WriteByte('}')
	out := b.buf.Bytes()
	if len(out) > MaxFrameBytes {
		return nil, newError(CodeDataTooLarge, "encoded frame is %d bytes, limit is %d", len(out), MaxFrameBytes)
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

// encodeHello builds the first frame of a connection. The token appears only
// here, never in a URL, header, log or hash.
func encodeHello(clientInstanceID, runForm, token string) ([]byte, *AGMessageError) {
	return encodeHelloWithOptions(clientInstanceID, runForm, token, "", true)
}

// validateReceiveOptions keeps legacy handshakes unchanged while requiring an
// explicit, paired negotiation for role-aware sessions.
func (f *frame) validateReceiveOptions() *AGMessageError {
	if f.has("groupSyncMode") {
		mode, err := f.text("groupSyncMode")
		if err != nil {
			return err
		}
		if mode != "on_demand" {
			return newError(CodeInvalidArgument, "invalid groupSyncMode")
		}
		if f.has("receiveGroupMessages") {
			receive, e := f.boolean("receiveGroupMessages")
			if e != nil {
				return e
			}
			if !receive {
				return newError(CodeInvalidArgument, "publish-only cannot request group synchronization")
			}
		}
	}
	if f.has("identityKind") != f.has("receiveGroupMessages") {
		return newError(CodeInvalidArgument, "identityKind and receiveGroupMessages must be paired")
	}
	if !f.has("identityKind") {
		return nil
	}
	kind, err := f.text("identityKind")
	if err != nil {
		return err
	}
	if kind != "human" && kind != "desktop" {
		return newError(CodeInvalidArgument, "invalid identityKind")
	}
	_, err = f.boolean("receiveGroupMessages")
	return err
}

// validateStreamModeOpt keeps stream replay optional: the field is only ever
// the single frozen value, and its absence preserves the legacy handshake.
func (f *frame) validateStreamModeOpt() *AGMessageError {
	if !f.has("streamMode") {
		return nil
	}
	mode, err := f.text("streamMode")
	if err != nil {
		return err
	}
	if mode != StreamModeReplayV1 {
		return newError(CodeInvalidArgument, "invalid streamMode")
	}
	return nil
}

func (f *frame) validateExtensionOpts() *AGMessageError {
	if f.has("drainMode") {
		if mode, err := f.text("drainMode"); err != nil {
			return err
		} else if mode != DrainModeV1 {
			return newError(CodeInvalidArgument, "invalid drainMode")
		}
	}
	if f.has("streamBatchMode") {
		if mode, err := f.text("streamBatchMode"); err != nil {
			return err
		} else if mode != StreamBatchModeOrderedV1 {
			return newError(CodeInvalidArgument, "invalid streamBatchMode")
		}
	}
	if f.has("dataLimitMode") {
		if mode, err := f.text("dataLimitMode"); err != nil {
			return err
		} else if mode != DataLimitMode256KV1 {
			return newError(CodeInvalidArgument, "invalid dataLimitMode")
		}
	}
	if f.has("maxPublishDataBytes") {
		if n, err := f.integer("maxPublishDataBytes"); err != nil {
			return err
		} else if n < 1024 || n > MaxDataBytes {
			return newError(CodeInvalidArgument, "invalid maxPublishDataBytes")
		}
	}
	return nil
}

type drainInfo struct {
	Reason      string
	JitterMinMs int
	JitterMaxMs int
}

func parseDrainFrame(f *frame) (*drainInfo, *AGMessageError) {
	reason, err := f.text("reason")
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(reason) == "" {
		return nil, newError(CodeInvalidArgument, "drain reason must be non-empty")
	}
	info := &drainInfo{
		Reason:      reason,
		JitterMinMs: defaultDrainJitterMinMs,
		JitterMaxMs: defaultDrainJitterMaxMs,
	}
	if f.has("jitterMinMs") {
		v, err := f.integer("jitterMinMs")
		if err != nil || v < 0 {
			return nil, newError(CodeInvalidArgument, "drain jitterMinMs must be a non-negative integer")
		}
		info.JitterMinMs = int(v)
	}
	if f.has("jitterMaxMs") {
		v, err := f.integer("jitterMaxMs")
		if err != nil || v < 0 {
			return nil, newError(CodeInvalidArgument, "drain jitterMaxMs must be a non-negative integer")
		}
		info.JitterMaxMs = int(v)
	}
	if info.JitterMaxMs < info.JitterMinMs {
		info.JitterMaxMs = info.JitterMinMs
	}
	return info, nil
}

// validateStreamField validates an optional stream metadata object attached to
// a publish / publish_result / delivery frame. The object is only ever valid
// on a transient frame; requireGroup additionally pins the virtual-group scope
// of the stream binding.
func (f *frame) validateStreamField(requireGroup bool) *AGMessageError {
	node := f.field("stream")
	if node == nil {
		return nil
	}
	if err := validateStreamMeta(node); err != nil {
		return err
	}
	if requireGroup {
		if groupID, ok, _ := f.optText("groupId"); !ok || !IsVirtualGroupID(groupID) {
			return newError(CodeInvalidArgument, "frame %s with stream metadata must target a virtual groupId", f.Type)
		}
	}
	return nil
}

// validateStreamMeta validates one {id,phase,seq,issuedAtMs} object. The seq
// is a decimal string in [1,2^53-1]; contiguity and start/end ordering are
// per-stream semantic rules enforced by the sender, not per-frame syntax.
func validateStreamMeta(node *scannedValue) *AGMessageError {
	if node.kind != kindObject {
		return newError(CodeInvalidArgument, "stream must be an object")
	}
	allowed := map[string]bool{"id": true, "phase": true, "seq": true, "issuedAtMs": true}
	for _, m := range node.members {
		if !allowed[m.key] {
			return newError(CodeInvalidArgument, "stream has unknown field %q", m.key)
		}
	}
	id := authMember(node, "id")
	if id == nil || id.kind != kindString || !streamIDPattern.MatchString(id.str) {
		return newError(CodeInvalidArgument, "stream id must match [A-Za-z0-9._:-]{1,128}")
	}
	phase := authMember(node, "phase")
	if phase == nil || phase.kind != kindString ||
		(phase.str != StreamPhaseStart && phase.str != StreamPhaseDelta && phase.str != StreamPhaseEnd) {
		return newError(CodeInvalidArgument, "stream phase must be start, delta or end")
	}
	seq := authMember(node, "seq")
	if seq == nil || seq.kind != kindString || !seqPattern.MatchString(seq.str) {
		return newError(CodeInvalidArgument, "stream seq must be a decimal string")
	}
	if v, perr := strconv.ParseUint(seq.str, 10, 64); perr != nil || v < 1 || v > StreamSafetyMaxSeq || strconv.FormatUint(v, 10) != seq.str {
		return newError(CodeInvalidArgument, "stream seq must be within [1,%d]", StreamSafetyMaxSeq)
	}
	if (seq.str == "1") != (phase.str == StreamPhaseStart) {
		return newError(CodeInvalidArgument, "stream start must be seq 1 and only seq 1")
	}
	issued := authMember(node, "issuedAtMs")
	if issued == nil || issued.kind != kindNumber || !issued.isInt ||
		issued.intVal < 1 || issued.intVal > StreamSafetyMaxSeq {
		return newError(CodeInvalidArgument, "stream issuedAtMs must be a positive safe integer")
	}
	return nil
}

// parseStreamMetaValue decodes an already-validated stream object.
func parseStreamMetaValue(node *scannedValue) *StreamMeta {
	if node == nil || node.kind != kindObject {
		return nil
	}
	m := &StreamMeta{}
	if v := authMember(node, "id"); v != nil && v.kind == kindString {
		m.ID = v.str
	}
	if v := authMember(node, "phase"); v != nil && v.kind == kindString {
		m.Phase = v.str
	}
	if v := authMember(node, "seq"); v != nil && v.kind == kindString {
		m.SeqString = v.str
		if parsed, err := strconv.ParseUint(v.str, 10, 64); err == nil {
			m.Seq = parsed
		}
	}
	if v := authMember(node, "issuedAtMs"); v != nil && v.kind == kindNumber {
		m.IssuedAtMs = v.intVal
	}
	return m
}

func encodeHelloWithOptions(clientInstanceID, runForm, token, identityKind string, receiveGroupMessages bool, metadata ...sdkinfo.Info) ([]byte, *AGMessageError) {
	b := newFrameBuilder(frameHello)
	b.integer("v", ProtocolVersion)
	b.str("clientInstanceId", clientInstanceID)
	b.str("capability", CapabilityVirtualGroup)
	b.str("runForm", runForm)
	if len(metadata) != 0 {
		raw, _ := json.Marshal(metadata[0])
		b.buf.WriteString(`,"clientInfo":`)
		b.buf.Write(raw)
	}
	if identityKind != "" {
		b.str("identityKind", identityKind)
		b.boolean("receiveGroupMessages", receiveGroupMessages)
	}
	b.buf.WriteString(`,"auth":{"token":`)
	b.writeRawJSONString(token)
	b.buf.WriteByte('}')
	return b.finish()
}

func encodePing(tsMs int64) ([]byte, *AGMessageError) {
	b := newFrameBuilder(framePing)
	b.integer("tsMs", tsMs)
	return b.finish()
}

func encodePong(tsMs int64) ([]byte, *AGMessageError) {
	b := newFrameBuilder(framePong)
	b.integer("tsMs", tsMs)
	return b.finish()
}

func encodePublish(frameID, groupID, conversationID, clientMessageID, deliveryClass string, data json.RawMessage, stream *StreamMeta) ([]byte, *AGMessageError) {
	b := newFrameBuilder(framePublish)
	b.str("frameId", frameID)
	if groupID != "" {
		b.str("groupId", groupID)
	}
	if conversationID != "" {
		b.str("conversationId", conversationID)
	}
	b.str("clientMessageId", clientMessageID)
	b.str("deliveryClass", deliveryClass)
	b.rawField("data", data)
	if stream != nil {
		b.buf.WriteString(`,"stream":{"id":`)
		b.writeRawJSONString(stream.ID)
		b.buf.WriteString(`,"phase":`)
		b.writeRawJSONString(stream.Phase)
		b.buf.WriteString(`,"seq":"`)
		b.buf.WriteString(strconv.FormatUint(stream.Seq, 10))
		b.buf.WriteString(`","issuedAtMs":`)
		b.buf.WriteString(itoa(stream.IssuedAtMs))
		b.buf.WriteByte('}')
	}
	return b.finish()
}

func encodeHistoryGet(frameID, groupID string, afterSeq uint64, maxRecords int) ([]byte, *AGMessageError) {
	b := newFrameBuilder(frameHistoryGet)
	b.str("frameId", frameID)
	b.str("groupId", groupID)
	b.str("afterSeq", strconv.FormatUint(afterSeq, 10))
	b.integer("maxRecords", int64(maxRecords))
	return b.finish()
}

func encodePublishStateGet(frameID, groupID, clientMessageID string) ([]byte, *AGMessageError) {
	b := newFrameBuilder(framePublishStateGet)
	b.str("frameId", frameID)
	if groupID != "" {
		b.str("groupId", groupID)
	}
	b.str("clientMessageId", clientMessageID)
	return b.finish()
}

func encodeCall(frameID, operation string, request json.RawMessage, proof *ControllerProof) ([]byte, *AGMessageError) {
	b := newFrameBuilder(frameCall)
	b.str("frameId", frameID)
	b.str("operation", operation)
	b.rawField("request", request)
	if proof != nil {
		proofJSON, err := json.Marshal(proof)
		if err != nil {
			return nil, newError(CodeInternal, "controller proof cannot be encoded")
		}
		canonical, cerr := jcs.Canonicalize(proofJSON)
		if cerr != nil {
			return nil, newError(CodeInternal, "controller proof cannot be canonicalized")
		}
		b.rawField("proof", canonical)
	}
	return b.finish()
}

// ---------------------------------------------------------------------------
// Typed frame parsing
// ---------------------------------------------------------------------------

type welcomeInfo struct {
	DurableBatchOwnerUserID string
	DurableBatchMode        string
	GroupSyncMode           string
	StreamMode              string
	DrainMode               string
	StreamBatchMode         string
	DataLimitMode           string
	MaxPublishDataBytes     int64
	IdentityKind            string
	ReceiveGroupMessages    *bool
	SessionID               string
	UserID                  string
	PlatformID              int64
	ClientType              string
	ServerTimeMs            int64
	Capability              string
	RunForm                 string
}

func parseWelcomeFrame(f *frame) (*welcomeInfo, *AGMessageError) {
	w := &welcomeInfo{}
	w.DurableBatchMode, _, _ = f.optText("durableBatchMode")
	w.DurableBatchOwnerUserID, _, _ = f.optText("durableBatchOwnerUserId")
	w.GroupSyncMode, _, _ = f.optText("groupSyncMode")
	w.StreamMode, _, _ = f.optText("streamMode")
	w.DrainMode, _, _ = f.optText("drainMode")
	w.StreamBatchMode, _, _ = f.optText("streamBatchMode")
	w.DataLimitMode, _, _ = f.optText("dataLimitMode")
	if f.has("maxPublishDataBytes") {
		if n, err := f.integer("maxPublishDataBytes"); err != nil {
			return nil, err
		} else {
			w.MaxPublishDataBytes = n
		}
	}
	w.IdentityKind, _, _ = f.optText("identityKind")
	if f.has("receiveGroupMessages") {
		value, err := f.boolean("receiveGroupMessages")
		if err != nil {
			return nil, err
		}
		w.ReceiveGroupMessages = &value
	}
	if v, err := f.text("sessionId"); err != nil {
		return nil, err
	} else {
		w.SessionID = v
	}
	if v, err := f.text("userId"); err != nil {
		return nil, err
	} else {
		w.UserID = v
	}
	if v, err := f.integer("platformId"); err != nil {
		return nil, err
	} else {
		w.PlatformID = v
	}
	if v, err := f.integer("serverTimeMs"); err != nil {
		return nil, err
	} else {
		w.ServerTimeMs = v
	}
	if v, err := f.text("capability"); err != nil {
		return nil, err
	} else {
		w.Capability = v
	}
	if v, _, err := f.optText("clientType"); err != nil {
		return nil, err
	} else {
		w.ClientType = v
	}
	if v, _, err := f.optText("runForm"); err != nil {
		return nil, err
	} else {
		w.RunForm = v
	}
	return w, nil
}

type publishResult struct {
	GroupID         string
	ConversationID  string
	ClientMessageID string
	ServerMessageID string
	DeliveryClass   string
	HasSeq          bool
	Seq             uint64
	SeqString       string
	Persisted       bool
	State           string
	Stream          *StreamMeta
}

func parsePublishResultFrame(f *frame) (*publishResult, *AGMessageError) {
	pr := &publishResult{}
	var err *AGMessageError
	if pr.GroupID, _, err = f.optText("groupId"); err != nil {
		return nil, err
	}
	if pr.ConversationID, _, err = f.optText("conversationId"); err != nil {
		return nil, err
	}
	if pr.ClientMessageID, err = f.text("clientMessageId"); err != nil {
		return nil, err
	}
	if pr.ServerMessageID, err = f.text("serverMessageId"); err != nil {
		return nil, err
	}
	if pr.DeliveryClass, err = f.text("deliveryClass"); err != nil {
		return nil, err
	}
	if pr.Persisted, err = f.boolean("persisted"); err != nil {
		return nil, err
	}
	if pr.State, err = f.text("state"); err != nil {
		return nil, err
	}
	if seq := f.field("seq"); seq != nil && seq.kind == kindString {
		val, perr := strconv.ParseUint(seq.str, 10, 64)
		if perr != nil {
			return nil, newError(CodeInvalidArgument, "publish_result seq is out of range")
		}
		pr.HasSeq = true
		pr.Seq = val
		pr.SeqString = seq.str
	}
	pr.Stream = parseStreamMetaValue(f.field("stream"))
	return pr, nil
}

type deliveryInfo struct {
	GroupID         string
	MessageID       string
	ClientMessageID string
	SenderUserID    string
	DeliveryClass   string
	HasSeq          bool
	Seq             uint64
	SeqString       string
	Data            json.RawMessage
	Stream          *StreamMeta
}

func parseDeliveryFrame(f *frame) (*deliveryInfo, *AGMessageError) {
	d := &deliveryInfo{}
	var err *AGMessageError
	if d.GroupID, err = f.text("groupId"); err != nil {
		return nil, err
	}
	if d.MessageID, err = f.text("messageId"); err != nil {
		return nil, err
	}
	if d.ClientMessageID, err = f.text("clientMessageId"); err != nil {
		return nil, err
	}
	if d.SenderUserID, err = f.text("senderUserId"); err != nil {
		return nil, err
	}
	if d.DeliveryClass, err = f.text("deliveryClass"); err != nil {
		return nil, err
	}
	if seq := f.field("seq"); seq != nil && seq.kind == kindString {
		val, perr := strconv.ParseUint(seq.str, 10, 64)
		if perr != nil {
			return nil, newError(CodeInvalidArgument, "delivery seq is out of range")
		}
		d.HasSeq = true
		d.Seq = val
		d.SeqString = seq.str
	}
	d.Data = f.rawData()
	d.Stream = parseStreamMetaValue(f.field("stream"))
	return d, nil
}

type historyPageInfo struct {
	GroupID        string
	SnapshotMaxSeq uint64
	NextAfterSeq   uint64
	More           bool
	Records        []historyRecord
}

type historyRecord struct {
	Seq             uint64
	SeqString       string
	MessageID       string
	ClientMessageID string
	SenderUserID    string
	Data            json.RawMessage
}

func parseHistoryPageFrame(f *frame) (*historyPageInfo, *AGMessageError) {
	page := &historyPageInfo{}
	var err *AGMessageError
	if page.GroupID, err = f.text("groupId"); err != nil {
		return nil, err
	}
	snapshot, _ := f.text("snapshotMaxSeq")
	if v, perr := strconv.ParseUint(snapshot, 10, 64); perr != nil {
		return nil, newError(CodeInvalidArgument, "history_page snapshotMaxSeq is out of range")
	} else {
		page.SnapshotMaxSeq = v
	}
	next, _ := f.text("nextAfterSeq")
	if v, perr := strconv.ParseUint(next, 10, 64); perr != nil {
		return nil, newError(CodeInvalidArgument, "history_page nextAfterSeq is out of range")
	} else {
		page.NextAfterSeq = v
	}
	if page.More, err = f.boolean("more"); err != nil {
		return nil, err
	}
	records := f.field("records")
	for _, rec := range records.elems {
		hr := historyRecord{}
		seqNode := authMember(rec, "seq")
		val, perr := strconv.ParseUint(seqNode.str, 10, 64)
		if perr != nil {
			return nil, newError(CodeInvalidArgument, "history record seq is out of range")
		}
		hr.Seq = val
		hr.SeqString = seqNode.str
		hr.MessageID = authMember(rec, "messageId").str
		if cid := authMember(rec, "clientMessageId"); cid != nil && cid.kind == kindString {
			hr.ClientMessageID = cid.str
		}
		hr.SenderUserID = authMember(rec, "senderUserId").str
		dataNode := authMember(rec, "data")
		hr.Data = json.RawMessage(f.raw[dataNode.start:dataNode.end])
		page.Records = append(page.Records, hr)
	}
	return page, nil
}

// wireError is the decoded error frame.
type wireError struct {
	FrameID         string
	Code            ErrorCode
	RawCode         string
	Message         string
	Retryable       bool
	ClientMessageID string
}

func parseErrorFrame(f *frame) *wireError {
	code, _ := f.text("code")
	mapped, raw := mapWireCode(code)
	we := &wireError{Code: mapped, RawCode: raw, Retryable: false}
	if v, _, err := f.optText("frameId"); err == nil {
		we.FrameID = v
	}
	if v, _, err := f.optText("message"); err == nil {
		we.Message = v
	}
	if v, err := f.boolean("retryable"); err == nil {
		we.Retryable = v
	}
	if v, _, err := f.optText("clientMessageId"); err == nil {
		we.ClientMessageID = v
	}
	if we.RawCode != "" {
		we.Message = "server code " + we.RawCode + ": " + we.Message
	}
	return we
}

func (w *wireError) toError(groupID string) *AGMessageError {
	if w == nil {
		return nil
	}
	e := &AGMessageError{
		Code:            w.Code,
		Message:         w.Message,
		ClientMessageID: w.ClientMessageID,
		GroupID:         groupID,
		Retryable:       w.Retryable,
	}
	return e
}

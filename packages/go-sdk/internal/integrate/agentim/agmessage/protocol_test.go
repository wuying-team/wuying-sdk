package agmessage

import (
	"strconv"
	"strings"
	"testing"
)

func mustReject(t *testing.T, raw string, dir Direction, code ErrorCode) {
	t.Helper()
	_, err := decodeFrame([]byte(raw), dir)
	if err == nil {
		t.Fatalf("expected reject with %s, got accept: %s", code, raw)
	}
	if err.Code != code {
		t.Fatalf("rejected with %s (%s), want %s", err.Code, err.Message, code)
	}
}

func TestDecodeRejectsDuplicateKeysAnywhere(t *testing.T) {
	mustReject(t, `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"type":"x","a":1,"a":2}}`,
		DirectionOutbound, CodeInvalidArgument)
}

func TestDecodeRejectsUnknownTopLevelFields(t *testing.T) {
	mustReject(t, `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"type":"x"},"extra":1}`,
		DirectionOutbound, CodeInvalidArgument)
	mustReject(t, `{"t":"history_page","frameId":"f","groupId":"agv_a","snapshotMaxSeq":"0","nextAfterSeq":"0","more":false,"records":[],"extra":1}`,
		DirectionInbound, CodeInvalidArgument)
}

func TestDecodeRejectsClientIdentityFields(t *testing.T) {
	for _, field := range []string{"senderUserId", "originSessionId", "platformId", "role"} {
		raw := `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","` +
			field + `":"x","data":{"type":"x"}}`
		mustReject(t, raw, DirectionOutbound, CodeInvalidArgument)
	}
}

func TestDecodeRejectsDepthBeyondLimit(t *testing.T) {
	depth := MaxJSONDepth + 2
	data := `{"type":"x","deep":` + strings.Repeat("[", depth) + `0` + strings.Repeat("]", depth) + `}`
	raw := `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":` + data + `}`
	mustReject(t, raw, DirectionOutbound, CodeInvalidArgument)
}

func TestDecodeRejectsOversizedFrame(t *testing.T) {
	big := strings.Repeat("a", MaxFrameBytes)
	raw := `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"type":"` + big + `"}}`
	mustReject(t, raw, DirectionOutbound, CodeDataTooLarge)
}

func TestDecodeRejectsOversizedData(t *testing.T) {
	// Canonical data above 32768 bytes but the frame still below 204800.
	big := strings.Repeat("a", MaxDataBytes)
	raw := `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"type":"` + big + `"}}`
	mustReject(t, raw, DirectionOutbound, CodeDataTooLarge)
}

func TestDecodeRejectsBadSeq(t *testing.T) {
	mustReject(t, `{"t":"delivery","groupId":"agv_a","messageId":"m","clientMessageId":"c","senderUserId":"u","deliveryClass":"durable","seq":7,"data":{"type":"x"}}`,
		DirectionInbound, CodeInvalidArgument)
	mustReject(t, `{"t":"delivery","groupId":"agv_a","messageId":"m","clientMessageId":"c","senderUserId":"u","deliveryClass":"durable","seq":"-1","data":{"type":"x"}}`,
		DirectionInbound, CodeInvalidArgument)
	mustReject(t, `{"t":"delivery","groupId":"agv_a","messageId":"m","clientMessageId":"c","senderUserId":"u","deliveryClass":"transient","seq":"3","data":{"type":"x"}}`,
		DirectionInbound, CodeInvalidArgument)
}

func TestDecodeRejectsInvalidData(t *testing.T) {
	cases := []string{
		`{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":[1]}`,
		`{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"type":""}}`,
		`{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"type":7}}`,
	}
	for _, raw := range cases {
		mustReject(t, raw, DirectionOutbound, CodeInvalidArgument)
	}
}

func TestDecodeRejectsWrongDirection(t *testing.T) {
	mustReject(t, `{"t":"welcome","v":1,"sessionId":"s","userId":"u","platformId":1,"serverTimeMs":1,"capability":"virtual_group_v1"}`,
		DirectionOutbound, CodeInvalidArgument)
	mustReject(t, `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"type":"x"}}`,
		DirectionInbound, CodeInvalidArgument)
}

func TestDecodePreservesCanonicalData(t *testing.T) {
	raw := `{"t":"publish","frameId":"f","groupId":"agv_a","clientMessageId":"c","deliveryClass":"durable","data":{"b":1,"a":"x","type":"t"}}`
	f, err := decodeFrame([]byte(raw), DirectionOutbound)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	canonical, _, cerr := canonicalBusinessData(f.rawData())
	if cerr != nil {
		t.Fatalf("canonicalize: %v", cerr)
	}
	if string(canonical) != `{"a":"x","b":1,"type":"t"}` {
		t.Fatalf("canonical data = %s", canonical)
	}
}

func TestEncodeHelloContainsTokenOnlyInAuth(t *testing.T) {
	raw, err := encodeHello("inst-1", RunFormMindCenter, "super-secret")
	if err != nil {
		t.Fatalf("encodeHello: %v", err)
	}
	f, derr := decodeFrame(raw, DirectionOutbound)
	if derr != nil {
		t.Fatalf("decode hello: %v", derr)
	}
	if _, ok := f.members["token"]; ok {
		t.Fatal("token must not be a top-level field")
	}
	auth := f.field("auth")
	if token := authMember(auth, "token"); token == nil || token.str != "super-secret" {
		t.Fatal("token missing from auth")
	}
}

func TestSeqParsing(t *testing.T) {
	raw := `{"t":"delivery","groupId":"agv_a","messageId":"m","clientMessageId":"c","senderUserId":"u","deliveryClass":"durable","seq":"18446744073709551615","data":{"type":"x"}}`
	f, err := decodeFrame([]byte(raw), DirectionInbound)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	d, perr := parseDeliveryFrame(f)
	if perr != nil {
		t.Fatalf("parse: %v", perr)
	}
	if !d.HasSeq || strconv.FormatUint(d.Seq, 10) != "18446744073709551615" {
		t.Fatalf("seq = %v", d.Seq)
	}
}

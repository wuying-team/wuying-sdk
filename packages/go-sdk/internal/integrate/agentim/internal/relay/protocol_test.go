package relay

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestDecodeRejectsDirectionMismatch(t *testing.T) {
	// A hello arrives at a client only if the peer pretends to be a server;
	// request/delivery_release never come from IM.
	hello := []byte(`{"version":1,"type":"hello","frameId":"f","auth":{"userId":"u","platformId":1,"token":"t"},"peerKind":"human","data":null}`)
	if _, err := decodeFrame(hello, DirectionInbound); err == nil || err.Code != CodeProtocolError {
		t.Fatalf("hello inbound = %v, want PROTOCOL_ERROR", err)
	}
	if _, err := decodeFrame(hello, DirectionOutbound); err != nil {
		t.Fatalf("hello outbound must be valid: %v", err)
	}
	request := requestFrameWithData(json.RawMessage("1"))
	if _, err := decodeFrame(request, DirectionInbound); err == nil || err.Code != CodeProtocolError {
		t.Fatalf("request inbound = %v, want PROTOCOL_ERROR", err)
	}
	welcome := welcomeFrame("f", "s", "u", "e")
	if _, err := decodeFrame(welcome, DirectionOutbound); err == nil || err.Code != CodeProtocolError {
		t.Fatalf("welcome outbound = %v, want PROTOCOL_ERROR", err)
	}
}

func TestDecodeRejectsUnknownTopLevelFieldInbound(t *testing.T) {
	raw := []byte(`{"version":1,"type":"pong","frameId":"p-1","data":null,"extra":true}`)
	if _, err := decodeFrame(raw, DirectionInbound); err == nil || err.Code != CodeProtocolError {
		t.Fatalf("unknown field = %v, want PROTOCOL_ERROR", err)
	}
	// Identity fields are FORBIDDEN, not merely unknown.
	raw = []byte(`{"version":1,"type":"request_get","frameId":"q","requestId":"r-1","senderUserId":"someone","data":null}`)
	if _, err := decodeFrame(raw, DirectionOutbound); err == nil || err.Code != CodeForbidden {
		t.Fatalf("senderUserId = %v, want FORBIDDEN", err)
	}
}

func TestDecodeRejectsDuplicateKeysAndNumberAbuse(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		code ErrorCode
	}{
		{"dup-key", `{"version":1,"type":"ping","frameId":"a","frameId":"b","data":null}`, CodeProtocolError},
		{"dup-key-in-data", `{"version":1,"type":"request","requestId":"r","targetUserId":"t","mode":"async","issuedAt":1,"dedupEpoch":"e","data":{"a":1,"a":2}}`, CodeProtocolError},
		{"non-finite", `{"version":1,"type":"request","requestId":"r","targetUserId":"t","mode":"async","issuedAt":1,"dedupEpoch":"e","data":1e999}`, CodeInvalidArgument},
		{"unsafe-integer", `{"version":1,"type":"request","requestId":"r","targetUserId":"t","mode":"async","issuedAt":1,"dedupEpoch":"e","data":12345678901234567890}`, CodeInvalidArgument},
		{"lone-surrogate", `{"version":1,"type":"request","requestId":"r","targetUserId":"t","mode":"async","issuedAt":1,"dedupEpoch":"e","data":"\ud800"}`, CodeInvalidArgument},
		{"trailing", `{"version":1,"type":"ping","frameId":"a","data":null}{}`, CodeProtocolError},
		{"truncated", `{"version":1,"type":"ping","frameId":"a","data":nu`, CodeProtocolError},
		{"not-object", `[1]`, CodeProtocolError},
		{"version-string", `{"version":"1","type":"ping","frameId":"a","data":null}`, CodeUnsupportedVersion},
		{"frame-too-large", `{"version":1,"type":"ping","frameId":"a","data":null,"pad":"` + strings.Repeat("x", MaxFrameBytes) + `"}`, CodeDataTooLarge},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			_, err := decodeFrame([]byte(tc.raw), DirectionOutbound)
			if err == nil {
				t.Fatalf("expected reject %s", tc.code)
			}
			if err.Code != tc.code {
				t.Fatalf("code = %s (%s), want %s", err.Code, err.Message, tc.code)
			}
		})
	}
}

func TestDecodeDepthBoundary(t *testing.T) {
	build := func(depth int) []byte {
		return requestFrameWithData(json.RawMessage(strings.Repeat("[", depth) + `"x"` + strings.Repeat("]", depth)))
	}
	if _, err := decodeFrame(build(63), DirectionOutbound); err != nil {
		t.Fatalf("data depth 63 (document depth 64) must be accepted: %v", err)
	}
	if _, err := decodeFrame(build(64), DirectionOutbound); err == nil || err.Code != CodeProtocolError {
		t.Fatalf("data depth 64 = %v, want PROTOCOL_ERROR", err)
	}
	// A control frame nested beyond the limit is rejected before any use.
	deepData := `{"version":1,"type":"ping","frameId":"a","data":` + strings.Repeat("[", 64) + `"x"` + strings.Repeat("]", 64) + `}`
	if _, err := decodeFrame([]byte(deepData), DirectionOutbound); err == nil || err.Code != CodeProtocolError {
		t.Fatalf("deep ping data = %v, want PROTOCOL_ERROR", err)
	}
}

func TestDataSizeBoundaryIsByteCounted(t *testing.T) {
	exact := requestFrameWithData(json.RawMessage(`"` + strings.Repeat("a", MaxDataBytes-2) + `"`))
	if _, err := decodeFrame(exact, DirectionOutbound); err != nil {
		t.Fatalf("exact 128 KiB data must be accepted: %v", err)
	}
	over := requestFrameWithData(json.RawMessage(`"` + strings.Repeat("a", MaxDataBytes-1) + `"`))
	if _, err := decodeFrame(over, DirectionOutbound); err == nil || err.Code != CodeDataTooLarge {
		t.Fatalf("over-limit data = %v, want DATA_TOO_LARGE", err)
	}
	// Multi-byte characters are counted by UTF-8 bytes, not characters.
	multibyte := requestFrameWithData(json.RawMessage(`"` + strings.Repeat("é", (MaxDataBytes-2)/2) + `"`))
	if _, err := decodeFrame(multibyte, DirectionOutbound); err != nil {
		t.Fatalf("exact 128 KiB of multi-byte data must be accepted: %v", err)
	}
}

func TestEncodedRequestFrameRoundTripAndNoToken(t *testing.T) {
	env := RetryEnvelope{
		RequestID:        "req-enc",
		TargetUserID:     "peer-X",
		Mode:             ModeSync,
		Timeout:          30 * time.Second,
		TimeoutPolicy:    TimeoutPolicyCancel,
		Persist:          true,
		AllowHistoryPull: true,
		IssuedAt:         1790000000000,
		DedupEpoch:       "epoch-1",
		Data:             json.RawMessage(`{"b":2,"a":[false,0,""]}`),
	}
	raw, err := encodeRequestFrame(env)
	if err != nil {
		t.Fatalf("encodeRequestFrame: %v", err)
	}
	if bytes.Contains(raw, []byte("test-token")) {
		t.Fatal("request frame contains a token")
	}
	f, derr := decodeFrame(raw, DirectionOutbound)
	if derr != nil {
		t.Fatalf("encoded frame rejected: %v", derr)
	}
	if f.Type != frameRequest {
		t.Fatalf("type = %s", f.Type)
	}
	rebuilt, rerr := rebuildEnvelopeFromFrame(f)
	if rerr != nil {
		t.Fatalf("rebuild: %v", rerr)
	}
	if rebuilt.RequestID != env.RequestID || rebuilt.TargetUserID != env.TargetUserID ||
		rebuilt.Mode != env.Mode || rebuilt.Timeout != env.Timeout ||
		rebuilt.TimeoutPolicy != env.TimeoutPolicy || rebuilt.Persist != env.Persist ||
		rebuilt.AllowHistoryPull != env.AllowHistoryPull || rebuilt.IssuedAt != env.IssuedAt ||
		rebuilt.DedupEpoch != env.DedupEpoch || string(rebuilt.Data) != string(env.Data) {
		t.Fatalf("round trip mismatch:\n%+v\n%+v", rebuilt, env)
	}
}

func rebuildEnvelopeFromFrame(f *frame) (RetryEnvelope, error) {
	env := RetryEnvelope{Data: f.rawData()}
	var err *RelayError
	if env.RequestID, err = f.text("requestId"); err != nil {
		return env, err
	}
	if env.TargetUserID, err = f.text("targetUserId"); err != nil {
		return env, err
	}
	if mode, err := f.text("mode"); err != nil {
		return env, err
	} else {
		env.Mode = Mode(mode)
	}
	if v, ok, err := f.optInteger("timeoutMs"); err != nil {
		return env, err
	} else if ok {
		env.Timeout = time.Duration(v) * time.Millisecond
	}
	if v, ok, err := f.optText("timeoutPolicy"); err != nil {
		return env, err
	} else if ok {
		env.TimeoutPolicy = TimeoutPolicy(v)
	}
	if v, ok, err := f.optBoolean("persist"); err != nil {
		return env, err
	} else if ok {
		env.Persist = v
	}
	if v, ok, err := f.optBoolean("allowHistoryPull"); err != nil {
		return env, err
	} else if ok {
		env.AllowHistoryPull = v
	}
	if env.IssuedAt, err = f.integer("issuedAt"); err != nil {
		return env, err
	}
	if env.DedupEpoch, err = f.text("dedupEpoch"); err != nil {
		return env, err
	}
	return env, nil
}

func TestHelloCarriesTokenOnlyInAuth(t *testing.T) {
	cred := Credential{UserID: "human-001", PlatformID: 5, Token: "secret-token-value"}
	raw, err := encodeHello("frame-1", cred, PeerKindHuman, "instance-1", 8, 64)
	if err != nil {
		t.Fatalf("encodeHello: %v", err)
	}
	if !bytes.Contains(raw, []byte(`"auth":{"userId":"human-001","platformId":5,"token":"secret-token-value"}`)) {
		t.Fatalf("hello must carry the token only in auth: %s", raw)
	}
	if bytes.Count(raw, []byte("secret-token-value")) != 1 {
		t.Fatal("the token must appear exactly once in hello")
	}
	if _, derr := decodeFrame(raw, DirectionOutbound); derr != nil {
		t.Fatalf("hello rejected: %v", derr)
	}
	// The token never enters a retry envelope.
	env := RetryEnvelope{RequestID: "r", TargetUserID: "t", Mode: ModeAsync, Data: json.RawMessage("1")}
	encoded, merr := json.Marshal(env)
	if merr != nil {
		t.Fatalf("marshal envelope: %v", merr)
	}
	if bytes.Contains(encoded, []byte("secret-token-value")) || bytes.Contains(encoded, []byte("token")) {
		t.Fatalf("retry envelope mentions credentials: %s", encoded)
	}
}

func TestHelloTokenOnlyAndOptionalZeroPlatform(t *testing.T) {
	raw, err := encodeHello("f-token-only", Credential{Token: "t"}, PeerKindHuman, "sdk-1", 8, 64)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(raw, []byte(`"auth":{"token":"t"}`)) {
		t.Fatalf("token-only auth shape is wrong: %s", raw)
	}
	if _, err := decodeFrame(raw, DirectionOutbound); err != nil {
		t.Fatalf("token-only hello rejected: %v", err)
	}
	declared, err := encodeHello("f-platform-zero", Credential{Token: "t", HasPlatformID: true}, PeerKindHuman, "sdk-1", 8, 64)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(declared, []byte(`"platformId":0`)) {
		t.Fatalf("explicit zero platform declaration was lost: %s", declared)
	}
}

func TestConfigValidation(t *testing.T) {
	base := DefaultConfig()
	base.URL = "ws://relay.example/relay/v1/ws"
	base.PeerKind = PeerKindHuman
	if _, err := New(base, &staticProvider{}); err == nil {
		t.Fatal("ws:// outside loopback must be rejected without AllowInsecureLoopback")
	}
	base.AllowInsecureLoopback = true
	if _, err := New(base, &staticProvider{}); err == nil {
		t.Fatal("ws:// with a non-loopback host must be rejected")
	}
	base.URL = "ws://127.0.0.1:18088/relay/v1/ws"
	c, err := New(base, &staticProvider{})
	if err != nil {
		t.Fatalf("loopback ws config rejected: %v", err)
	}
	if c.ClientInstanceID() == "" {
		t.Fatal("ClientInstanceID must be generated once")
	}
	again := c.ClientInstanceID()
	if again == "" {
		t.Fatal("ClientInstanceID changed")
	}
	if _, err := New(Config{URL: "wss://relay.example", PeerKind: "robot"}, &staticProvider{}); err == nil {
		t.Fatal("invalid peerKind must be rejected")
	}
	if _, err := New(Config{URL: "wss://relay.example", PeerKind: PeerKindHuman}, nil); err == nil {
		t.Fatal("a missing credential provider must be rejected")
	}
	cfg := base
	cfg.HandlerConcurrency = 65
	if _, err := New(cfg, &staticProvider{}); err == nil {
		t.Fatal("HandlerConcurrency above 64 must be rejected")
	}
	cfg = base
	cfg.InboundCapacity = 257
	if _, err := New(cfg, &staticProvider{}); err == nil {
		t.Fatal("InboundCapacity above 256 must be rejected")
	}
}

func TestMarshalData(t *testing.T) {
	raw, err := MarshalData(map[string]any{"a": 1})
	if err != nil {
		t.Fatalf("MarshalData: %v", err)
	}
	if string(raw) != `{"a":1}` {
		t.Fatalf("raw = %s", raw)
	}
	nullRaw, err := MarshalData(nil)
	if err != nil {
		t.Fatalf("MarshalData(nil): %v", err)
	}
	if string(nullRaw) != "null" {
		t.Fatalf("nil = %s, want null", nullRaw)
	}
}

func TestClientClosedErrorsAreClientClosed(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, client)
	if err := client.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	ctx := context.Background()
	for name, err := range map[string]error{
		"send": func() error {
			_, err := client.Send(ctx, SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")})
			return err
		}(),
		"request": func() error {
			_, err := client.Request(ctx, RequestOptions{SendOptions: SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")}})
			return err
		}(),
		"cancel": func() error {
			_, err := client.Cancel(ctx, "r")
			return err
		}(),
		"getrequest": func() error {
			_, err := client.GetRequest(ctx, "r")
			return err
		}(),
		"gethistory": func() error {
			_, err := client.GetHistory(ctx, HistoryQuery{GroupID: "rlg_x"})
			return err
		}(),
		"retry": func() error {
			_, err := client.Retry(ctx, RetryEnvelope{RequestID: "r", TargetUserID: "t", Mode: ModeAsync, Data: json.RawMessage("1")})
			return err
		}(),
	} {
		if !isClosedError(err) {
			t.Fatalf("%s after Close = %v, want CLIENT_CLOSED", name, err)
		}
	}
}

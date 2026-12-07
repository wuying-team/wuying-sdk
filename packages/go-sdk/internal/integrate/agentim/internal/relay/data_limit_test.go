package relay

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// 覆盖原故障 397969 字节、精确边界以及落库/客户端较小上限。
func TestConfiguredRelayDataLimits(t *testing.T) {
	for _, tc := range []struct {
		name            string
		bytes, limit    int
		persist, reject bool
	}{
		{"original-response", 397969, 0, false, false},
		{"nonpersist-exact", MaxDataBytes, 0, false, false},
		{"nonpersist-over", MaxDataBytes + 1, 0, false, true},
		{"persist-exact", MaxPersistDataBytes, 0, true, false},
		{"persist-over", MaxPersistDataBytes + 1, 0, true, true},
		{"custom-exact", 1024, 1024, false, false},
		{"custom-over", 1025, 1024, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := json.RawMessage(`"` + strings.Repeat("a", tc.bytes-2) + `"`)
			err := checkConfiguredDataSize(data, tc.limit, tc.persist)
			if (err != nil) != tc.reject || err != nil && err.Code != CodeDataTooLarge {
				t.Fatalf("reject=%v error=%v", tc.reject, err)
			}
		})
	}
}

func TestRelayConfigDataLimitValidation(t *testing.T) {
	cfg := DefaultConfig()
	cfg.URL = "wss://example.test/relay/v1/ws"
	cfg.PeerKind = PeerKindHuman
	for _, limit := range []int{-1, MaxDataBytes + 1} {
		cfg.MaxDataBytes = limit
		if _, err := cfg.withDefaults(); err == nil {
			t.Fatalf("accepted %d", limit)
		}
	}
	cfg.MaxDataBytes = 0
	resolved, err := cfg.withDefaults()
	if err != nil || resolved.MaxDataBytes != MaxDataBytes {
		t.Fatalf("default=%d error=%v", resolved.MaxDataBytes, err)
	}
}

func TestHandlerResultRespectsPersistAndConfiguredLimit(t *testing.T) {
	c := &Client{cfg: Config{MaxDataBytes: 1024}}
	m := &inboundManager{c: c}
	_, err := m.invokeRequestHandler(context.Background(), func(context.Context, RelayRequest) (json.RawMessage, error) {
		return json.RawMessage(`"` + strings.Repeat("a", 1023) + `"`), nil
	}, RelayRequest{})
	re, ok := err.(*RelayError)
	if !ok || re.Code != CodeDataTooLarge {
		t.Fatalf("want DATA_TOO_LARGE, got %v", err)
	}
}

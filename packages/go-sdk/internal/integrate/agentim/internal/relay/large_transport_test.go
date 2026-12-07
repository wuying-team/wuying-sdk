package relay

import (
	"context"
	"net/http"
	"net/http/httptest"
	"nhooyr.io/websocket"
	"strings"
	"testing"
	"time"
)

// 真 socket 验证生产 Dialer 的读限制，而不只依赖 fake transport 接收大帧。
func TestProductionTransportReadsTenMiB(t *testing.T) {
	payload := []byte(`"` + strings.Repeat("a", MaxDataBytes-2) + `"`)
	done := make(chan error, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			done <- err
			return
		}
		defer conn.CloseNow()
		done <- conn.Write(r.Context(), websocket.MessageText, payload)
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	dialer := &productionDialer{writeTimeout: 5 * time.Second}
	conn, err := dialer.DialTransport(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseWithCode(1000, "test complete")
	raw, err := conn.Read(ctx)
	if err != nil || len(raw) != MaxDataBytes {
		t.Fatalf("read bytes=%d error=%v", len(raw), err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

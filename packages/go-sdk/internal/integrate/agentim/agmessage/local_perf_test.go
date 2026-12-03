package agmessage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// TestLocalColdSyncPerf is opt-in and only accepts the loopback synthetic
// Gateway. It cannot access cloud resources or use real credentials.
func TestLocalColdSyncPerf(t *testing.T) {
	base := os.Getenv("AGMSG_LOCAL_PERF_URL")
	if base == "" {
		t.Skip("local performance probe is opt-in")
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "http" || u.Hostname() != "127.0.0.1" || u.Port() == "" || u.Path != "" || u.RawQuery != "" || u.User != nil {
		t.Fatal("explicit synthetic loopback URL required")
	}
	type fixture struct {
		GroupID string `json:"groupId"`
		Count   int    `json:"count"`
		Digest  string `json:"digest"`
	}
	type metadata struct {
		Kind     string    `json:"kind"`
		Fixtures []fixture `json:"fixtures"`
		Calls    int64     `json:"historyCalls"`
	}
	readMeta := func() metadata {
		t.Helper()
		httpClient := &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return fmt.Errorf("redirect forbidden") }}
		response, err := httpClient.Get(base + "/bench/meta")
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var m metadata
		if err := json.NewDecoder(response.Body).Decode(&m); err != nil || m.Kind != "agmsg-local-synthetic-benchmark" {
			t.Fatal("not the local synthetic server", err)
		}
		return m
	}
	meta := readMeta()
	store := newMemStore()
	build := func() *Client {
		t.Helper()
		cfg := DefaultConfig()
		cfg.Store = store
		cfg.URL = strings.Replace(base, "http:", "ws:", 1) + WSPath
		cfg.AllowInsecureLoopback = true
		cfg.DisableControlRelay = true
		cfg.RunForm = RunFormAgentGateway
		cfg.ReconcileInterval = -1
		cfg.AcceptTimeout = 3 * time.Second
		c, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "local-benchmark-only"}})
		if err != nil {
			t.Fatal(err)
		}
		_, err = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = c.Close() })
		return c
	}
	c := build()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	started := time.Now()
	err = c.Connect(ctx)
	readyMs := float64(time.Since(started).Microseconds()) / 1000
	after := readMeta()
	complete := err == nil
	rows := 0
	for _, g := range meta.Fixtures {
		rows += store.inboxCount(g.GroupID)
		if store.receivedSeq(g.GroupID) != uint64(g.Count) || store.inboxCount(g.GroupID) != g.Count {
			complete = false
		}
	}
	status := "PASS"
	if !complete {
		status = "INCOMPLETE_READY"
	}
	result := map[string]any{"status": status, "readyMs": readyMs, "historyCalls": after.Calls - meta.Calls, "rows": rows, "groupState": c.LinkState(LinkGroupMessage)}
	if err != nil {
		result["error"] = err.Error()
		result["status"] = "FAIL"
	}
	if complete {
		for _, g := range meta.Fixtures {
			if !waitFor(t, 10*time.Second, func() bool { return store.appliedSeq(g.GroupID) == uint64(g.Count) }) {
				t.Fatal("application cursor incomplete")
			}
			records, err := store.LoadDurable(ctx, g.GroupID, 0, g.Count+1)
			if err != nil {
				t.Fatal(err)
			}
			hash := sha256.New()
			for i, rec := range records {
				if rec.Seq != uint64(i+1) {
					t.Fatal("non-contiguous inbox")
				}
				fmt.Fprintf(hash, "%d\t%s\n", rec.Seq, rec.Data)
			}
			if hex.EncodeToString(hash.Sum(nil)) != g.Digest {
				t.Fatal("content digest mismatch")
			}
		}
		result["appliedMs"] = float64(time.Since(started).Microseconds()) / 1000
		_ = c.Close()
		c = build()
		startWarm := time.Now()
		if err := c.Connect(ctx); err != nil {
			t.Fatal(err)
		}
		result["warmMs"] = float64(time.Since(startWarm).Microseconds()) / 1000
	}
	raw, _ := json.Marshal(result)
	fmt.Printf("LOCAL_PERF_JSON=%s\n", raw)
	if !complete {
		t.Error("Ready did not prove complete synthetic history")
	}
}

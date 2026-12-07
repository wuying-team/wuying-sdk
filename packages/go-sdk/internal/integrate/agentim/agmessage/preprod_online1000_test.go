package agmessage

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// TestEnterprisePreprodOnline1000OptIn is a bounded, explicitly authorized
// preprod probe. It pipelines 1000 unique durable publishes over one SDK
// connection; the receiver is a separate always-online Web SDK process.
func TestEnterprisePreprodOnline1000OptIn(t *testing.T) {
	if os.Getenv("AGMSG_ONLINE1000_EXECUTE") != "1" {
		t.Skip("explicit online-1000 preprod write gate required")
	}
	const groupID = "agv_76fb258aad6e8b820989e26dde135d6aa98bffddedc67677f2f4b171ffa6a8c8"
	url := os.Getenv("AGMSG_PREPROD_URL")
	loopback := url == "ws://127.0.0.1:11012/agmsg/v1/ws" && os.Getenv("AGMSG_PREPROD_PORT_FORWARD") == "1"
	public := url == "wss://jvs-im-ws-enterprise-test0.wuyinggw.com/agmsg/v1/ws" && os.Getenv("AGMSG_ONLINE1000_PUBLIC") == "1"
	if os.Getenv("AGMSG_PREPROD_OTS_INSTANCE") != "acagentimtest0" || !(loopback || public) ||
		os.Getenv("AGMSG_ONLINE1000_GROUP_ID") != groupID ||
		os.Getenv("AGMSG_ONLINE1000_MAX_NEW_ROWS") != "1000" {
		t.Fatal("online-1000 probe requires the approved preprod endpoint, group and exact 1000-row budget")
	}
	runID := os.Getenv("AGMSG_ONLINE1000_RUN_ID")
	if !strings.HasPrefix(runID, "agmsg-online1000-20260924-") || len(runID) > 90 {
		t.Fatal("a unique bounded agmsg-online1000-20260924-* run ID is required")
	}
	credentials, err := readPreprodTestCredentials(os.Getenv("AGMSG_PREPROD_CREDENTIAL_FILE"))
	if err != nil {
		t.Fatal(err)
	}
	token := credentials["IM_V2_AGENT_GATEWAY_BOT_TOKEN"]
	if token == "" {
		t.Fatal("AG test token is missing")
	}
	cfg := DefaultConfig()
	cfg.URL = os.Getenv("AGMSG_PREPROD_URL")
	cfg.RunForm = RunFormAgentGateway
	cfg.Store = newMemStore()
	cfg.AcceptTimeout = 20 * time.Second
	cfg.AllowInsecureLoopback = loopback
	cfg.DisableControlRelay = true
	client, err := New(cfg, &staticProvider{cred: relay.Credential{Token: token}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	defer cancel()
	if err := client.Connect(ctx); err != nil {
		t.Fatalf("connect AG publisher: %v", err)
	}
	group, err := client.GetVirtualGroup(ctx, groupID, "")
	if err != nil || group == nil || group.Status != GroupStatusReady {
		t.Fatalf("approved test group is not ready: group=%+v err=%v", group, err)
	}
	t.Logf("ONLINE1000_AG_READY runID=%s count=1000 inFlight=32 public=%v", runID, public)

	type result struct {
		index     int
		latencyMs int64
		ackAtMs   int64
		err       error
	}
	jobs := make(chan int, 1000)
	results := make(chan result, 1000)
	var workers sync.WaitGroup
	for worker := 0; worker < 32; worker++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for index := range jobs {
				id := fmt.Sprintf("%s-%04d", runID, index)
				begin := time.Now()
				data, marshalErr := json.Marshal(map[string]any{
					"type": "agmsg_online_1000_probe", "runId": runID,
					"index": index, "sentAtMs": begin.UnixMilli(),
				})
				if marshalErr != nil {
					results <- result{index: index, err: marshalErr}
					continue
				}
				receipt, publishErr := client.PublishDurable(ctx, groupID, "", id, data)
				if publishErr == nil && (receipt.State != PublishStateAccepted || receipt.Persisted || receipt.Seq != nil || receipt.GroupID != groupID) {
					publishErr = fmt.Errorf("unexpected publish receipt state=%s persisted=%v", receipt.State, receipt.Persisted)
				}
				results <- result{index: index, latencyMs: time.Since(begin).Milliseconds(), ackAtMs: time.Now().UnixMilli(), err: publishErr}
			}
		}()
	}
	start := time.Now()
	for index := 1; index <= 1000; index++ {
		jobs <- index
	}
	close(jobs)
	workers.Wait()
	close(results)
	latencies := make([]int64, 0, 1000)
	var firstErr error
	var lastAckAtMs int64
	for item := range results {
		if item.err != nil && firstErr == nil {
			firstErr = fmt.Errorf("message %d: %w", item.index, item.err)
		}
		if item.err == nil {
			latencies = append(latencies, item.latencyMs)
		}
		if item.ackAtMs > lastAckAtMs {
			lastAckAtMs = item.ackAtMs
		}
	}
	if firstErr != nil || len(latencies) != 1000 {
		t.Fatalf("online-1000 acceptance incomplete: accepted=%d/1000 firstErr=%v", len(latencies), firstErr)
	}
	sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
	percentile := func(percent int) int64 { return latencies[(len(latencies)*percent+99)/100-1] }
	t.Logf("ONLINE1000_AG_ACCEPTED runID=%s count=1000 totalMs=%d firstSubmitAtMs=%d lastAckAtMs=%d p50Ms=%d p95Ms=%d p99Ms=%d maxMs=%d",
		runID, time.Since(start).Milliseconds(), start.UnixMilli(), lastAckAtMs,
		percentile(50), percentile(95), percentile(99), latencies[len(latencies)-1])
}

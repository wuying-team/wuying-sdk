package agmessage

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// TestEnterprisePreprodAGBurstOptIn sends only to the dedicated full-chain
// test group. It is bounded, sequential and never retries an uncertain write
// under a new clientMessageId.
func TestEnterprisePreprodAGBurstOptIn(t *testing.T) {
	if os.Getenv("AGMSG_BURST_EXECUTE") != "1" {
		t.Skip("explicit preprod burst gate required")
	}
	if os.Getenv("AGMSG_PREPROD_OTS_INSTANCE") != "acagentimtest0" ||
		os.Getenv("AGMSG_PREPROD_URL") != "ws://127.0.0.1:11012/agmsg/v1/ws" ||
		os.Getenv("AGMSG_PREPROD_PORT_FORWARD") != "1" {
		t.Fatal("burst must use the approved preprod instance and Gateway-0 port-forward")
	}
	groupID := os.Getenv("AGMSG_BURST_GROUP_ID")
	if groupID != "agv_76fb258aad6e8b820989e26dde135d6aa98bffddedc67677f2f4b171ffa6a8c8" &&
		groupID != "agv_ee4210166e12e8aa4e49e2fc1fab1e10384b4f2f03ed1756a141ec9304048c96" {
		t.Fatal("burst may only target a dedicated full-chain test group")
	}
	count, err := strconv.Atoi(os.Getenv("AGMSG_BURST_COUNT"))
	if err != nil || count < 1 || count > 200 {
		t.Fatal("burst count must be 1..200")
	}
	budget, err := strconv.Atoi(os.Getenv("AGMSG_BURST_MAX_NEW_ROWS"))
	if err != nil || budget != count {
		t.Fatal("burst msg row budget must equal the requested count")
	}
	runID := os.Getenv("AGMSG_BURST_RUN_ID")
	if !strings.HasPrefix(runID, "agmsg-burst-20260924-") || len(runID) > 90 {
		t.Fatal("burst needs one unique, bounded run ID")
	}
	randomMaxDelayMs := 0
	if raw := os.Getenv("AGMSG_BURST_RANDOM_MAX_DELAY_MS"); raw != "" {
		randomMaxDelayMs, err = strconv.Atoi(raw)
		if err != nil || randomMaxDelayMs < 0 || randomMaxDelayMs > 250 {
			t.Fatal("random delay must be 0..250 ms")
		}
	}
	maxTotalMs := 120000
	if raw := os.Getenv("AGMSG_BURST_MAX_TOTAL_MS"); raw != "" {
		maxTotalMs, err = strconv.Atoi(raw)
		if err != nil || maxTotalMs < 1 || maxTotalMs > 120000 {
			t.Fatal("burst total duration must not exceed 120000 ms")
		}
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
	cfg.AllowInsecureLoopback = true
	cfg.DisableControlRelay = true
	client, err := New(cfg, &staticProvider{cred: relay.Credential{Token: token}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Second)
	defer cancel()
	if err := client.Connect(ctx); err != nil {
		t.Fatalf("connect AG publisher: %v", err)
	}
	group, err := client.GetVirtualGroup(ctx, groupID, "")
	if err != nil {
		t.Fatalf("get dedicated test group: %v", err)
	}
	if group == nil || group.Status != GroupStatusReady {
		t.Fatalf("dedicated test group is not ready: %+v", group)
	}
	t.Logf("BURST_AG_READY runID=%s count=%d", runID, count)
	latencies := make([]int64, 0, count)
	messageIDs := make([]string, 0, count)
	start := time.Now()
	publishCtx, stopPublish := context.WithTimeout(ctx, time.Duration(maxTotalMs)*time.Millisecond)
	defer stopPublish()
	randomSeed := time.Now().UnixNano()
	random := rand.New(rand.NewSource(randomSeed))
	var totalRandomDelayMs int64
	for index := 1; index <= count; index++ {
		if index > 1 && randomMaxDelayMs > 0 {
			delay := time.Duration(random.Intn(randomMaxDelayMs+1)) * time.Millisecond
			totalRandomDelayMs += delay.Milliseconds()
			select {
			case <-time.After(delay):
			case <-publishCtx.Done():
				t.Fatalf("burst exceeded %d ms before message %d", maxTotalMs, index)
			}
		}
		clientMessageID := fmt.Sprintf("%s-%03d", runID, index)
		data, marshalErr := json.Marshal(map[string]any{
			"type": "agmsg_burst_probe", "runId": runID, "index": index, "sentAtMs": time.Now().UnixMilli(),
		})
		if marshalErr != nil {
			t.Fatal(marshalErr)
		}
		begin := time.Now()
		receipt, publishErr := client.PublishDurable(publishCtx, groupID, "", clientMessageID, data)
		if publishErr != nil || receipt.State != PublishStateAccepted || receipt.Persisted || receipt.Seq != nil {
			t.Fatalf("burst stopped at %d/%d, messageID=%s state=%s err=%v", index, count,
				clientMessageID, receipt.State, publishErr)
		}
		messageIDs = append(messageIDs, clientMessageID)
		latencies = append(latencies, time.Since(begin).Milliseconds())
	}
	if elapsed := time.Since(start); elapsed > time.Duration(maxTotalMs)*time.Millisecond {
		t.Fatalf("burst exceeded the %d ms budget: %s", maxTotalMs, elapsed)
	}
	sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
	percentile := func(percent int) int64 {
		index := (len(latencies)*percent + 99) / 100
		if index < 1 {
			index = 1
		}
		return latencies[index-1]
	}
	t.Logf("BURST_AG_ACCEPTED runID=%s count=%d totalMs=%d randomSeed=%d randomMaxDelayMs=%d totalRandomDelayMs=%d publishP50Ms=%d publishP95Ms=%d publishP99Ms=%d publishMaxMs=%d",
		runID, count, time.Since(start).Milliseconds(), randomSeed, randomMaxDelayMs, totalRandomDelayMs,
		percentile(50), percentile(95), percentile(99), latencies[len(latencies)-1])
	// The fast send timer above measures Kafka admission only. Verify eventual
	// persistence independently so an accepted ACK cannot masquerade as OTS PASS.
	verifyCtx, stopVerify := context.WithTimeout(ctx, 90*time.Second)
	defer stopVerify()
	for _, messageID := range messageIDs {
		for {
			state, stateErr := client.GetPublishState(verifyCtx, messageID)
			if stateErr == nil && state == PublishStatePersisted {
				break
			}
			if verifyCtx.Err() != nil {
				t.Fatalf("burst accepted but not proven persisted: messageID=%s state=%s err=%v", messageID, state, stateErr)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	t.Logf("BURST_AG_PERSISTED runID=%s count=%d", runID, count)
}

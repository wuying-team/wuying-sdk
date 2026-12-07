package business

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
)

type localBatchCredential string

func (p localBatchCredential) GetCredential(context.Context) (sdk.Credential, error) {
	return sdk.Credential{Token: string(p)}, nil
}

// 仅由IM本地L2父测试启动，地址精确限制回环，不读取预发凭据。
func TestLocalDurableBatchServer(t *testing.T) {
	endpoint := os.Getenv("AGMSG_BATCH_LOCAL_URL")
	if endpoint == "" {
		t.Skip("local IM harness not running")
	}
	u, e := url.Parse(endpoint)
	if e != nil || u.Hostname() != "127.0.0.1" || u.Scheme != "http" {
		t.Fatal("only local loopback harness allowed")
	}
	group := os.Getenv("AGMSG_BATCH_LOCAL_GROUP")
	if !strings.HasPrefix(group, "agv_") || len(group) != 68 {
		t.Fatal("invalid local group")
	}
	count, _ := strconv.Atoi(os.Getenv("AGMSG_BATCH_LOCAL_COUNT"))
	size, _ := strconv.Atoi(os.Getenv("AGMSG_BATCH_LOCAL_BYTES"))
	if count < 1 || count > 500 || size < 128 || size > 32768 {
		t.Fatal("local workload outside bound")
	}
	batched := os.Getenv("AGMSG_BATCH_LOCAL_MODE") == "batch"
	db := testDB(t)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	newClient := func(scope, token string, machine bool) *sdk.Client {
		cfg := sdk.DefaultConfig()
		cfg.GatewayAddr = endpoint
		cfg.AllowInsecureLoopback = true
		cfg.DisableControlRelay = true
		cfg.Store = db.State(scope)
		cfg.ReconcileInterval = -1
		cfg.InitialSync = &sdk.InitialSyncConfig{WaitForAllGroups: true}
		if machine {
			cfg.Role = sdk.RoleMachine
			cfg.ReceiveMode = sdk.ReceivePublishOnly
			if batched {
				cfg.DurableBatch = &sdk.DurableBatchConfig{Enabled: true, MaxDelay: 2 * time.Millisecond}
			} else {
				// 压测的single对照必须明确关闭，不能随SDK默认值悄悄变成batch。
				cfg.DurableBatch = &sdk.DurableBatchConfig{Enabled: false}
			}
		} else {
			cfg.Role = sdk.RoleHuman
		}
		c, e := sdk.New(cfg, localBatchCredential(token))
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { _ = c.Close() })
		return c
	}
	receiver := newClient("human", "human-token", false)
	var receiveMu sync.Mutex
	received := map[string]time.Time{}
	var start time.Time
	_, e = receiver.OnDurableMessage(func(_ context.Context, m sdk.DurableMessage) error {
		receiveMu.Lock()
		defer receiveMu.Unlock()
		if _, ok := received[m.ClientMessageID]; ok {
			return fmt.Errorf("duplicate application callback")
		}
		received[m.ClientMessageID] = time.Now()
		return nil
	})
	if e != nil {
		t.Fatal(e)
	}
	if e = receiver.Connect(ctx); e != nil {
		t.Fatal("receiver connect", e)
	}
	sender := newClient("machine", "machine-token", true)
	if e = sender.Connect(ctx); e != nil {
		t.Fatal("sender connect", e)
	}
	senders := []*sdk.Client{sender}
	if os.Getenv("AGMSG_BATCH_LOCAL_AG_COUNT") == "2" {
		other := newClient("machine-b", "machine-b-token", true)
		if e = other.Connect(ctx); e != nil {
			t.Fatal("second AG connect", e)
		}
		senders = append(senders, other)
	}
	jobs := make(chan int, count)
	for i := 0; i < count; i++ {
		jobs <- i
	}
	close(jobs)
	queue := make([]float64, count)
	ack := make([]float64, count)
	total := make([]float64, count)
	var wg sync.WaitGroup
	start = time.Now()
	for range 32 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				called := time.Now()
				queue[i] = float64(called.Sub(start)) / 1e6
				data := map[string]any{"type": "local-batch", "index": i, "text": ""}
				raw, _ := json.Marshal(data)
				data["text"] = strings.Repeat("x", size-len(raw))
				raw, _ = json.Marshal(data)
				r, e := senders[i%len(senders)].PublishDurable(ctx, group, "", fmt.Sprintf("local-%04d", i), raw)
				end := time.Now()
				ack[i] = float64(end.Sub(called)) / 1e6
				total[i] = float64(end.Sub(start)) / 1e6
				if e != nil || r.State != sdk.PublishStateAccepted {
					t.Errorf("publish %d: %v %v", i, r, e)
					return
				}
			}
		}()
	}
	wg.Wait()
	acceptedMs := float64(time.Since(start)) / 1e6
	if t.Failed() {
		return
	}
	until := time.Now().Add(10 * time.Second)
	for {
		receiveMu.Lock()
		n := len(received)
		receiveMu.Unlock()
		if n == count {
			break
		}
		if time.Now().After(until) {
			t.Fatalf("receiver incomplete %d/%d", n, count)
		}
		time.Sleep(10 * time.Millisecond)
	}
	var history []sdk.DurableMessage
	for time.Now().Before(until) {
		history, e = sender.GetHistory(ctx, group, 0, count)
		if e == nil && len(history) == count {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if e != nil || len(history) != count {
		t.Fatalf("history %d/%d err=%v", len(history), count, e)
	}
	prior := make([]uint64, len(senders))
	seen := map[string]bool{}
	for i, m := range history {
		if m.Seq != uint64(i+1) || seen[m.ClientMessageID] {
			t.Fatal("history gap/duplicate")
		}
		seen[m.ClientMessageID] = true
		var data struct {
			Type  string
			Index int
			Text  string
		}
		if json.Unmarshal(m.Data, &data) != nil || data.Type != "local-batch" || len(m.Data) != size || data.Index < 0 || data.Index >= count || m.ClientMessageID != fmt.Sprintf("local-%04d", data.Index) {
			t.Fatal("history content mismatch")
		}
		if batched {
			agIndex := data.Index % len(senders)
			scope := "machine"
			if agIndex == 1 {
				scope = "machine-b"
			}
			env, ok, err := db.State(scope).LoadOutbound(ctx, m.ClientMessageID)
			if err != nil || !ok || env.DurableBatchOrder <= prior[agIndex] {
				t.Fatal("local send order changed", m.ClientMessageID, err)
			}
			prior[agIndex] = env.DurableBatchOrder
		}
	}
	percentile := func(v []float64) map[string]float64 {
		sort.Float64s(v)
		sum := 0.
		for _, n := range v {
			sum += n
		}
		return map[string]float64{"meanMs": sum / float64(len(v)), "p95Ms": v[(len(v)*95+99)/100-1], "maxMs": v[len(v)-1]}
	}
	receiveMu.Lock()
	web := make([]float64, 0, len(received))
	for _, at := range received {
		web = append(web, float64(at.Sub(start))/1e6)
	}
	receiveMu.Unlock()
	result := map[string]any{"mode": os.Getenv("AGMSG_BATCH_LOCAL_MODE"), "agCount": len(senders), "count": count, "dataBytes": size, "acceptedMs": acceptedMs, "queue": percentile(queue), "ack": percentile(ack), "enqueueToAck": percentile(total), "enqueueToReceive": percentile(web), "history": len(history), "received": len(web), "integrity": "PASS"}
	encoded, _ := json.Marshal(result)
	t.Log("LOCAL_BATCH_RESULT " + string(encoded))
}

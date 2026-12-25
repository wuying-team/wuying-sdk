package agmessage

import (
	"context"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestHelloExtensionOrderAndSameConnZeroMsFallback(t *testing.T) {
	// 1. 模拟早于 bc11236c 的老网关：收到未知扩展字段返回 frameId="" + INVALID_ARGUMENT 且不断连。
	peer, store := newFakePeer(t), newMemStore()
	var helloCount atomic.Int32
	var firstHello, secondHello string
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		n := helloCount.Add(1)
		if n == 1 {
			firstHello = string(f.raw)
			// 验证严格按上线序输出：drainMode -> streamBatchMode -> dataLimitMode
			dIdx := strings.Index(firstHello, `"drainMode"`)
			sbIdx := strings.Index(firstHello, `"streamBatchMode"`)
			dlIdx := strings.Index(firstHello, `"dataLimitMode"`)
			if !(dIdx > 0 && sbIdx > dIdx && dlIdx > sbIdx) {
				t.Errorf("hello extension fields out of order: %s", firstHello)
			}
			fc.send([]byte(`{"t":"error","code":"INVALID_ARGUMENT","message":"json: unknown field \"drainMode\"","retryable":false}`))
			return true
		}
		secondHello = string(f.raw)
		if f.has("drainMode") || f.has("streamBatchMode") || f.has("dataLimitMode") {
			t.Errorf("fallback hello should strip all unsupported extensions: %s", secondHello)
		}
		return false // 交给 fakePeer 正常回 welcome
	})
	cfg := testConfig(peer, store)
	cfg.StreamMode = StreamModeReplayV1
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	if helloCount.Load() != 2 {
		t.Fatalf("expected 1 same-conn fallback hello (total 2), got %d", helloCount.Load())
	}
	if got := c.effectivePublishDataBytes(); got != DefaultPublishDataBytes {
		t.Fatalf("expected legacy server fallback publish limit %d, got %d", DefaultPublishDataBytes, got)
	}
}

func TestDrainFrameDecodingAndJitterDelay(t *testing.T) {
	f, err := decodeFrame([]byte(`{"t":"drain","reason":"gateway_shutdown","jitterMinMs":200,"jitterMaxMs":3000}`), DirectionInbound)
	if err != nil {
		t.Fatalf("decode drain frame failed: %v", err)
	}
	info, perr := parseDrainFrame(f)
	if perr != nil || info.Reason != "gateway_shutdown" || info.JitterMinMs != 200 || info.JitterMaxMs != 3000 {
		t.Fatalf("unexpected drain info: %+v err=%v", info, perr)
	}
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	for range 20 {
		d := c.drainJitterDelay(200, 3000)
		if d < 200*time.Millisecond || d > 3000*time.Millisecond {
			t.Fatalf("jitter delay out of range: %v", d)
		}
	}
}

func TestDualConditionBatchSealLimitAndStreamBatchCutoff(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	gen := &activeConn{}
	c.mu.Lock()
	c.groupLink = gen
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.groupLink = nil
		c.mu.Unlock()
	}()

	sender := &durableBatchSender{
		client: c,
		cfg:    DurableBatchConfig{Enabled: true, MaxItems: 32, MaxBytes: DurableBatchLegacyMaxBytes},
	}
	// 阶段 1/2：即使回显 256k_v1，只要 maxPublishDataBytes == 32768 必须守住 192 KiB。
	gen.dataLimit256K.Store(true)
	gen.maxPublishDataBytes.Store(DefaultPublishDataBytes)
	if got := sender.effectiveSealMaxBytes(); got != DurableBatchLegacyMaxBytes {
		t.Fatalf("phase 1/2 durable batch limit widened prematurely: %d", got)
	}
	if got := c.streamBatch.cutoffBytes(gen); got != StreamBatchLegacyCutoffBytes {
		t.Fatalf("phase 1/2 stream batch cutoff widened prematurely: %d", got)
	}

	// 阶段 3：256k_v1 且 maxPublishDataBytes == 262144 -> 默认配置直接放宽至 480 KiB / 448 KiB。
	gen.maxPublishDataBytes.Store(MaxDataBytes)
	if got := sender.effectiveSealMaxBytes(); got != DurableBatchMaxBytes {
		t.Fatalf("phase 3 default durable batch limit expected %d, got %d", DurableBatchMaxBytes, got)
	}
	// 显式指定更小上限（如 192 KiB）时，按 max(explicit, dataCap+4096) 封顶 480 KiB。
	sender.explicitMaxBytes = true
	if got := sender.effectiveSealMaxBytes(); got != MaxDataBytes+4096 {
		t.Fatalf("phase 3 explicit durable batch limit expected %d, got %d", MaxDataBytes+4096, got)
	}
	if got := c.streamBatch.cutoffBytes(gen); got != StreamBatchExpandedCutoffBytes {
		t.Fatalf("phase 3 stream batch cutoff expected %d, got %d", StreamBatchExpandedCutoffBytes, got)
	}

	// 256 KiB 密集 '<>&' 载荷应通过本地编解码。
	raw := json.RawMessage(`{"type":"code","text":"` + strings.Repeat("<>&", 85000) + `"}`)
	if _, _, derr := canonicalBusinessData(raw); derr != nil {
		t.Fatalf("256 KiB canonical data rejected: %v", derr)
	}
	_ = context.Background()
}

package relay

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

const protocolDir = "testdata/protocol"

type goldenVector struct {
	ID        string          `json:"id"`
	Kind      string          `json:"kind"`
	Direction string          `json:"direction"`
	Raw       string          `json:"raw"`
	Frame     json.RawMessage `json:"frame"`
	Data      json.RawMessage `json:"data"`
	Build     *struct {
		Kind           string `json:"kind"`
		Depth          int    `json:"depth"`
		Leaf           string `json:"leaf"`
		CanonicalBytes int    `json:"canonicalBytes"`
		Char           string `json:"char"`
	} `json:"build"`
	Expect struct {
		Verdict   string          `json:"verdict"`
		Type      string          `json:"type"`
		ErrorCode string          `json:"errorCode"`
		DataValue json.RawMessage `json:"dataValue"`
	} `json:"expect"`
}

// TestGoldenManifestHashes proves the copy in relay/testdata is byte-for-byte
// the frozen contract in the IM repository.
func TestGoldenManifestHashes(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(protocolDir, "manifest.json"))
	if err != nil {
		t.Fatalf("read manifest: %v", err)
	}
	var manifest struct {
		Protocol        string            `json:"protocol"`
		ProtocolVersion int               `json:"protocolVersion"`
		Files           map[string]string `json:"files"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("parse manifest: %v", err)
	}
	if manifest.Protocol != "relay/v1" || manifest.ProtocolVersion != 1 {
		t.Fatalf("unexpected manifest header: %s v%d", manifest.Protocol, manifest.ProtocolVersion)
	}
	for name, want := range manifest.Files {
		data, err := os.ReadFile(filepath.Join(protocolDir, filepath.FromSlash(name)))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		sum := sha256.Sum256(data)
		got := "sha256:" + hex.EncodeToString(sum[:])
		if got != want {
			t.Errorf("%s hash drifted: got %s want %s", name, got, want)
		}
	}
}

func loadVectorSet(t *testing.T, name string) []goldenVector {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(protocolDir, "golden", name))
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	var set struct {
		Vectors []goldenVector `json:"vectors"`
	}
	if err := json.Unmarshal(raw, &set); err != nil {
		t.Fatalf("parse %s: %v", name, err)
	}
	if len(set.Vectors) == 0 {
		t.Fatalf("vector set %s is empty", name)
	}
	return set.Vectors
}

func vectorBytes(t *testing.T, v goldenVector) []byte {
	t.Helper()
	if v.Raw != "" {
		return []byte(v.Raw)
	}
	if len(v.Frame) > 0 {
		// frame vectors are data, not raw text: re-encode them.
		var compact map[string]any
		if err := json.Unmarshal(v.Frame, &compact); err != nil {
			t.Fatalf("vector %s frame: %v", v.ID, err)
		}
		data, err := json.Marshal(compact)
		if err != nil {
			t.Fatalf("vector %s marshal: %v", v.ID, err)
		}
		return data
	}
	t.Fatalf("vector %s has neither raw nor frame", v.ID)
	return nil
}

func TestGoldenEnvelopeValid(t *testing.T) {
	for _, v := range loadVectorSet(t, "envelope-valid.json") {
		v := v
		t.Run(v.ID, func(t *testing.T) {
			dir := DirectionInbound
			if v.Direction == "sdk_to_im" {
				dir = DirectionOutbound
			}
			f, err := decodeFrame(vectorBytes(t, v), dir)
			if err != nil {
				t.Fatalf("expected accept, got %v", err)
			}
			if f.Type != v.Expect.Type {
				t.Fatalf("decoded type %s, want %s", f.Type, v.Expect.Type)
			}
		})
	}
}

func TestGoldenEnvelopeInvalid(t *testing.T) {
	for _, v := range loadVectorSet(t, "envelope-invalid.json") {
		v := v
		t.Run(v.ID, func(t *testing.T) {
			raw := vectorBytes(t, v)
			// 按共享向量声明的接收方向验证，不能让方向错误掩盖真正的尺寸/字段错误。
			direction := DirectionOutbound
			if v.Direction == "im_to_sdk" {
				direction = DirectionInbound
			}
			_, err := decodeFrame(raw, direction)
			if err == nil {
				t.Fatalf("expected reject with %s, got accept", v.Expect.ErrorCode)
			}
			if string(err.Code) != v.Expect.ErrorCode {
				t.Fatalf("rejected with %s (%s), want %s", err.Code, err.Message, v.Expect.ErrorCode)
			}
		})
	}
}

func TestGoldenCanonicalJSON(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(protocolDir, "golden", "canonical-json.json"))
	if err != nil {
		t.Fatalf("read canonical-json: %v", err)
	}
	var set struct {
		Vectors []struct {
			ID        string `json:"id"`
			Raw       string `json:"raw"`
			Canonical string `json:"canonical"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(raw, &set); err != nil {
		t.Fatalf("parse canonical-json: %v", err)
	}
	if len(set.Vectors) == 0 {
		t.Fatal("canonical-json has no vectors")
	}
	for _, v := range set.Vectors {
		v := v
		t.Run(v.ID, func(t *testing.T) {
			got, err := jcs.Canonicalize([]byte(v.Raw))
			if err != nil {
				t.Fatalf("Canonicalize(%s): %v", v.Raw, err)
			}
			if string(got) != v.Canonical {
				t.Fatalf("canonical mismatch: got %s want %s", got, v.Canonical)
			}
		})
	}
}

// buildBoundaryData materializes the data-boundaries builders.
func buildBoundaryData(t *testing.T, v goldenVector) json.RawMessage {
	t.Helper()
	if v.Build == nil {
		if len(v.Data) == 0 {
			t.Fatalf("vector %s has no data", v.ID)
		}
		// The golden file is indented; use its canonical form so the
		// byte-preservation assertion is exact.
		canonical, err := jcs.Canonicalize(v.Data)
		if err != nil {
			t.Fatalf("vector %s data is not canonicalizable: %v", v.ID, err)
		}
		return json.RawMessage(canonical)
	}
	switch v.Build.Kind {
	case "nested-arrays":
		depth := v.Build.Depth
		if depth < 0 {
			t.Fatalf("vector %s has a negative depth", v.ID)
		}
		return json.RawMessage(strings.Repeat("[", depth) + `"` + v.Build.Leaf + `"` + strings.Repeat("]", depth))
	case "string":
		char := v.Build.Char
		if char == "" {
			char = "a"
		}
		bytes := v.Build.CanonicalBytes - 2 // exclude the quotes
		charLen := len(char)
		if charLen == 0 || bytes%charLen != 0 {
			t.Fatalf("vector %s cannot be built exactly", v.ID)
		}
		return json.RawMessage(`"` + strings.Repeat(char, bytes/charLen) + `"`)
	default:
		t.Fatalf("vector %s uses unknown builder %q", v.ID, v.Build.Kind)
		return nil
	}
}

func TestGoldenDataBoundaries(t *testing.T) {
	for _, v := range loadVectorSet(t, "data-boundaries.json") {
		v := v
		t.Run(v.ID, func(t *testing.T) {
			data := buildBoundaryData(t, v)
			frameBytes := requestFrameWithData(data)
			f, err := decodeFrame(frameBytes, DirectionOutbound)
			switch v.Expect.Verdict {
			case "accept":
				if err != nil {
					t.Fatalf("expected accept, got %v", err)
				}
				// 中继使用独立帧预算；不能受共享 JCS 默认 8 MiB 输入预算限制。
				canonical, cerr := jcs.CanonicalizeWithLimit(data, MaxFrameBytes)
				if cerr != nil {
					t.Fatalf("canonicalize data: %v", cerr)
				}
				if got := string(f.rawData()); got != string(canonical) {
					t.Fatalf("data was not preserved: got %s want %s", got, canonical)
				}
				if len(v.Expect.DataValue) > 0 {
					wantCanonical, cerr := jcs.CanonicalizeWithLimit(v.Expect.DataValue, MaxFrameBytes)
					if cerr != nil {
						t.Fatalf("canonicalize expected value: %v", cerr)
					}
					if string(canonical) != string(wantCanonical) {
						t.Fatalf("data value mismatch: got %s want %s", canonical, wantCanonical)
					}
					// false/0/""/null must not be flattened to a missing value.
					if string(canonical) != string(v.Expect.DataValue) {
						t.Fatalf("falsy value was normalized: got %s want %s", canonical, v.Expect.DataValue)
					}
				}
			case "reject":
				if err == nil {
					t.Fatalf("expected reject with %s, got accept", v.Expect.ErrorCode)
				}
				if string(err.Code) != v.Expect.ErrorCode {
					t.Fatalf("rejected with %s (%s), want %s", err.Code, err.Message, v.Expect.ErrorCode)
				}
			default:
				t.Fatalf("vector %s has unknown verdict %q", v.ID, v.Expect.Verdict)
			}
		})
	}
}

func requestFrameWithData(data json.RawMessage) []byte {
	b := newFrameBuilder(frameRequest)
	b.str("requestId", "data-vector")
	b.str("targetUserId", "peer-1")
	b.str("mode", "async")
	b.integer("issuedAt", 1790000000000)
	b.str("dedupEpoch", "epoch-1")
	b.rawField("data", data)
	raw, _ := b.finish()
	return raw
}

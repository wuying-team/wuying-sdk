package agmessage

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

type goldenFile struct {
	Protocol        string `json:"protocol"`
	ProtocolVersion int    `json:"protocolVersion"`
	Vectors         []struct {
		ID        string `json:"id"`
		Direction string `json:"direction"`
		Raw       string `json:"raw"`
		Expect    struct {
			Verdict   string `json:"verdict"`
			Type      string `json:"type"`
			ErrorCode string `json:"errorCode"`
		} `json:"expect"`
	} `json:"vectors"`
	Canonical []struct {
		ID        string `json:"id"`
		Data      string `json:"data"`
		Canonical string `json:"canonical"`
		Hash      string `json:"hash"`
	} `json:"canonical"`
}

func loadGolden(t *testing.T) goldenFile {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "agmsg", "vectors.json"))
	if err != nil {
		t.Fatalf("read vectors: %v", err)
	}
	var g goldenFile
	if err := json.Unmarshal(raw, &g); err != nil {
		t.Fatalf("parse vectors: %v", err)
	}
	if g.Protocol != "agmsg/v1" || g.ProtocolVersion != ProtocolVersion {
		t.Fatalf("unexpected golden header: %s v%d", g.Protocol, g.ProtocolVersion)
	}
	if len(g.Vectors) < 3 {
		t.Fatalf("expected at least 3 vectors, got %d", len(g.Vectors))
	}
	return g
}

// TestGoldenVectors decodes the frozen vector set through the strict codec and
// asserts accept/reject and the error code for each case.
func TestGoldenVectors(t *testing.T) {
	g := loadGolden(t)
	for _, v := range g.Vectors {
		v := v
		t.Run(v.ID, func(t *testing.T) {
			dir := DirectionInbound
			if v.Direction == "sdk_to_im" {
				dir = DirectionOutbound
			}
			f, err := decodeFrame([]byte(v.Raw), dir)
			switch v.Expect.Verdict {
			case "accept":
				if err != nil {
					t.Fatalf("expected accept, got %v", err)
				}
				if f.Type != v.Expect.Type {
					t.Fatalf("decoded type %s, want %s", f.Type, v.Expect.Type)
				}
			case "reject":
				if err == nil {
					t.Fatalf("expected reject with %s, got accept", v.Expect.ErrorCode)
				}
				if string(err.Code) != v.Expect.ErrorCode {
					t.Fatalf("rejected with %s (%s), want %s", err.Code, err.Message, v.Expect.ErrorCode)
				}
			default:
				t.Fatalf("unknown verdict %q", v.Expect.Verdict)
			}
		})
	}
}

// TestGoldenCanonicalHashes proves the canonical form and hash of the frozen
// data vectors, so all SDKs agree bit for bit.
func TestGoldenCanonicalHashes(t *testing.T) {
	g := loadGolden(t)
	if len(g.Canonical) == 0 {
		t.Fatal("no canonical vectors")
	}
	for _, v := range g.Canonical {
		v := v
		t.Run(v.ID, func(t *testing.T) {
			canonical, err := jcs.Canonicalize([]byte(v.Data))
			if err != nil {
				t.Fatalf("Canonicalize: %v", err)
			}
			if string(canonical) != v.Canonical {
				t.Fatalf("canonical mismatch: got %s want %s", canonical, v.Canonical)
			}
			hash, err := jcs.HashString([]byte(v.Data))
			if err != nil {
				t.Fatalf("HashString: %v", err)
			}
			if hash != v.Hash {
				t.Fatalf("hash mismatch: got %s want %s", hash, v.Hash)
			}
		})
	}
}

// TestGoldenProtocolValues pins the namespace values copied from
// agmsgconst/CONTRACT.md.
func TestGoldenProtocolValues(t *testing.T) {
	if ProtocolVersion != 1 || CapabilityVirtualGroup != "virtual_group_v1" || WSPath != "/agmsg/v1/ws" {
		t.Fatal("protocol namespace drifted")
	}
	if GroupIDPrefix != "agv_" || ConversationIDPrefix != "agc_" || GroupType != 1002 {
		t.Fatal("ID prefixes or types drifted")
	}
	if MaxDataBytes != 262144 || MaxFrameBytes != 524288 || MaxJSONDepth != 64 {
		t.Fatal("limits drifted")
	}
	for _, code := range []ErrorCode{
		CodeInvalidArgument, CodeDataTooLarge, CodeNotVirtualGroupMember,
		CodeVirtualGroupClosed, CodeMessageConflict, CodeStaleMemberRevision,
		CodePersistenceUnknown, CodeNotFound, CodeUnauthorized, CodeConflict,
		CodeUnsupportedVersion, CodeOverloaded, CodeInternal,
	} {
		if !knownErrorCodes[code] {
			t.Fatalf("error code %s missing from the closed set", code)
		}
	}
}

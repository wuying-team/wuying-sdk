package agmessage

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// 仅冻结新批次的摘要互通基础；不表示批量发送/恢复功能已经启用。
func TestDurableBatchCanonicalVectors(t *testing.T) {
	raw, err := os.ReadFile("testdata/durable-batch-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Version int
		Vectors []struct {
			Name    string
			Payload json.RawMessage
			Hash    string
		}
	}
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if file.Version != 1 || len(file.Vectors) < 2 {
		t.Fatal("missing batch vectors")
	}
	for _, v := range file.Vectors {
		t.Run(v.Name, func(t *testing.T) {
			hash, err := jcs.HashString(v.Payload)
			if err != nil || hash != v.Hash {
				t.Fatalf("hash=%s want=%s err=%v", hash, v.Hash, err)
			}
			// 新的固定字段编码快路径也必须重放同一共享向量，不能只验证JCS库。
			var request batchRequest
			if err := json.Unmarshal(v.Payload, &request); err != nil {
				t.Fatal(err)
			}
			wire, err := canonicalBatchRequest(&request, false)
			if err != nil || request.BatchHash != v.Hash {
				t.Fatal("fast path hash changed", request.BatchHash, err)
			}
			normalized, err := jcs.Canonicalize(wire)
			if err != nil || string(normalized) != string(wire) {
				t.Fatal("fast path wire is not canonical", err)
			}
		})
	}
}

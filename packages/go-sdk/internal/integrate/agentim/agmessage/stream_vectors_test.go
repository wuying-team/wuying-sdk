package agmessage

import (
	"encoding/json"
	"os"
	"testing"
)

// 元数据合同与IM、Node使用逐字节一致的向量。
func TestSharedStreamVectors(t *testing.T) {
	raw, err := os.ReadFile("testdata/agmsg/stream-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Cases []struct {
			Name  string
			Valid bool
			Meta  string
		}
	}
	if err = json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	for _, c := range v.Cases {
		t.Run(c.Name, func(t *testing.T) {
			raw := `{"t":"delivery","groupId":"agv_test","senderUserId":"sender","messageId":"m","clientMessageId":"c","deliveryClass":"transient","seq":null,"data":{"type":"opaque"},"stream":` + c.Meta + `}`
			_, err := decodeFrame([]byte(raw), DirectionInbound)
			if (err == nil) != c.Valid {
				t.Fatalf("valid=%v error=%v", c.Valid, err)
			}
		})
	}
}

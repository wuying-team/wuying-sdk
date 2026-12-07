package agmessage

import (
	"encoding/json"
	"os"
	"testing"
)

func TestOnDemandSharedProtocolVectors(t *testing.T) {
	raw, err := os.ReadFile("testdata/agmsg/on-demand-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Cases []struct {
			Name      string
			Valid     bool
			Direction Direction
			Wire      string
		}
	}
	if err = json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, v := range vectors.Cases {
		t.Run(v.Name, func(t *testing.T) {
			_, err := decodeFrame([]byte(v.Wire), v.Direction)
			if (err == nil) != v.Valid {
				t.Fatalf("valid=%v error=%v", v.Valid, err)
			}
		})
	}
}

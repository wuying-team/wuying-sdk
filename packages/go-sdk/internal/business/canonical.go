package business

import (
	"encoding/json"
	agentim "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim"
)

func CanonicalJSON(value any) ([]byte, error) {
	b, e := json.Marshal(value)
	if e != nil {
		return nil, e
	}
	return agentim.CanonicalJSON(b)
}

package relay

import (
	"encoding/json"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// checkConfiguredDataSize 先执行统一 JSON 合法性检查，再应用本 Client 和落库的较小上限。
func checkConfiguredDataSize(data json.RawMessage, limit int, persist bool) *RelayError {
	if err := checkDataSize(data); err != nil {
		return err
	}
	if limit == 0 {
		limit = MaxDataBytes
	}
	if persist && limit > MaxPersistDataBytes {
		limit = MaxPersistDataBytes
	}
	canonical, err := jcs.CanonicalizeWithLimit(data, MaxFrameBytes)
	if err != nil {
		return errInvalid("invalid business data")
	}
	if len(canonical) > limit {
		return errTooLarge("data is %d canonical bytes, limit is %d (persist=%t)", len(canonical), limit, persist)
	}
	return nil
}

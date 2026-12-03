package business

import "time"

func nativeAttachmentTime(value any) error {
	if stamp, ok := value.(string); ok && len(stamp) >= 20 && len(stamp) <= 35 {
		if _, e := time.Parse(time.RFC3339Nano, stamp); e == nil {
			return nil
		}
	}
	_, e := uintText(value)
	return e
}

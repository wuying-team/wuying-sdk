package model

// GenerateSceneKeyResponse contains a secret. Never log or persist Key, or append it to BaseURL.
type GenerateSceneKeyResponse struct {
	RequestID  string `json:"requestId"`
	BaseURL    string `json:"baseUrl"`
	Key        string `json:"key"`
	ExpireTime string `json:"expireTime,omitempty"`
}

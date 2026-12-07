package model

type SceneFeatureInfo struct {
	FeatureID   string `json:"feature_id"`
	FeatureName string `json:"feature_name"`
	Icon        string `json:"icon"`
}
type SceneURLItem struct {
	RequestID string           `json:"request_id"`
	URL       string           `json:"url"`
	Feature   SceneFeatureInfo `json:"feature"`
}

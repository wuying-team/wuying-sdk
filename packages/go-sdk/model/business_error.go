package model

import "fmt"

type BusinessError struct {
	Code      string `json:"code"`
	Outcome   string `json:"outcome"`
	Retryable bool   `json:"retryable"`
	TraceID   string `json:"traceId,omitempty"`
}

func (e *BusinessError) Error() string {
	return fmt.Sprintf("wuying: %s (outcome=%s)", e.Code, e.Outcome)
}
func NewBusinessError(code, outcome string) *BusinessError {
	return &BusinessError{Code: code, Outcome: outcome}
}

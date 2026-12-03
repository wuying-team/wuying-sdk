package model

import "encoding/json"

// OperationTaskWaitError retains original accepted cloud-operation task IDs when
// a later composite step or terminal observation failed. It does not authorize replay.
type OperationTaskWaitError struct {
	taskIDs  []string
	cause    error
	business *BusinessError
}

func NewOperationTaskWaitError(taskIDs []string, cause error) *OperationTaskWaitError {
	return &OperationTaskWaitError{taskIDs: append([]string(nil), taskIDs...), cause: cause, business: NewBusinessError("OUTCOME_UNKNOWN", "unknown")}
}
func (e *OperationTaskWaitError) AcceptedTaskIDs() []string {
	return append([]string(nil), e.taskIDs...)
}
func (e *OperationTaskWaitError) Error() string { return "wuying: OUTCOME_UNKNOWN (outcome=unknown)" }
func (e *OperationTaskWaitError) Unwrap() []error {
	b := e.business
	if b == nil {
		b = NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	if e.cause == nil {
		return []error{b}
	}
	return []error{b, e.cause}
}
func (e *OperationTaskWaitError) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Code      string   `json:"code"`
		Outcome   string   `json:"outcome"`
		Retryable bool     `json:"retryable"`
		TaskIDs   []string `json:"taskIds"`
	}{"OUTCOME_UNKNOWN", "unknown", false, e.AcceptedTaskIDs()})
}

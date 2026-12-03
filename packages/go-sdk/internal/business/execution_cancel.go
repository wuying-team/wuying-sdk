package business

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
)

// CancelExecution reads and cancels under one immutable Runtime authorization grant.
func (s *Service) CancelExecution(ctx context.Context, r m.CancelExecutionRequest) (m.StateResult, error) {
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return m.StateResult{}, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return m.StateResult{}, e
	}
	raw, e := s.rpc(c, t, "gateway.getSession", map[string]any{"conversationId": r.ConversationID}, uuid.NewString())
	if e != nil {
		return m.StateResult{}, e
	}
	if !s.targetCurrent(t) {
		return m.StateResult{}, failure("FORBIDDEN")
	}
	snapshot, e := ExecutionSnapshot(raw, r.ConversationRef)
	if e != nil {
		return m.StateResult{}, e
	}
	for _, x := range snapshot.Executions {
		if x.ExecutionID == r.ExecutionID && x.Revision == r.ExpectedVersion && x.Cancel.Supported {
			raw, e = s.rpc(c, t, "gateway.cancelConversationTurn", map[string]any{"conversationId": x.OwnerConversationID, "turnId": x.TurnID}, uuid.NewString())
			if !s.targetCurrent(t) {
				return m.StateResult{}, failure("FORBIDDEN")
			}
			if e != nil {
				return m.StateResult{}, e
			}
			state := "requested"
			if obj(raw)["cancelled"] == true {
				state = "cancelled"
			}
			return m.StateResult{State: state}, nil
		}
	}
	return m.StateResult{}, failure("CONFLICT")
}

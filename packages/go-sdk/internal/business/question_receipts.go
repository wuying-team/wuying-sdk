package business

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
)

func questionResult(id string, v map[string]any) m.InteractionResponse {
	state, outcome := lifecycle(text(v["status"]), text(v["outcome"]))
	phase := "applied"
	if state == "pending" || state == "resolving" {
		phase = "pending"
	}
	return m.InteractionResponse{InteractionID: id, State: phase, Status: text(v["status"]), Outcome: outcome, SelectedOptionID: text(v["selectedOptionId"]), ResolvedAt: text(v["resolvedAt"]), IsAuto: v["isAuto"] == true}
}
func (s *Service) RespondQuestionMutation(ctx context.Context, r m.QuestionRequest, options m.MutationOptions) (m.InteractionResponse, error) {
	prepare := func(c context.Context) (any, error) {
		var params map[string]any
		_, e := s.respondInteraction(c, r.ConversationRef, r.InteractionID, r.ExpectedVersion, "question", "", &r, func(n NativeInteraction, p map[string]any) {
			params = p
			params["_sdkInteractionID"] = r.InteractionID
			params["_sdkExpectedVersion"] = r.ExpectedVersion
		})
		return params, e
	}
	raw, e := s.Mutate(ctx, r.ConversationRef, "gateway.respondInteraction", prepare, options.MutationID, r)
	if e != nil {
		return m.InteractionResponse{}, e
	}
	if v, ok := raw.(m.InteractionResponse); ok {
		return v, nil
	}
	return questionResult(r.InteractionID, obj(raw)), nil
}
func (s *Service) QuestionResponseReceipt(ctx context.Context, r m.QuestionResponseRef) (m.Snapshot[m.CommandReceipt], error) {
	var out m.Snapshot[m.CommandReceipt]
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return out, e
	}
	var rec operationRecord
	ok, e := s.Scope(t).get(c, "operation/"+r.ClientCommandID, &rec)
	if e != nil {
		return out, failure("STORAGE_UNAVAILABLE")
	}
	if ok && (rec.Method != "gateway.respondInteraction" || rec.Conversation != r.ConversationID || rec.InteractionID != r.InteractionID || rec.OwnerConversationID != r.OwnerConversationID || rec.TurnID != r.TurnID || rec.ExpectedVersion != r.ExpectedVersion) {
		return out, failure("FORBIDDEN")
	}
	receipt, e := s.CommandReceipt(c, m.CommandReceiptRef{RuntimeRef: r.RuntimeRef, ConversationID: r.ConversationID, ClientCommandID: r.ClientCommandID})
	if e != nil {
		return out, e
	}
	if !s.targetCurrent(t) {
		return out, failure("FORBIDDEN")
	}
	out.Data = receipt
	out.Projection = s.scopedProjection(t, r.ConversationID, "conversation", m.Projection{Generation: t.Installation, ViewVersion: "receipt", StatusVersion: "0"})
	return out, nil
}

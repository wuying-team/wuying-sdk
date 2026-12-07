package manager

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
)

func (a *ConversationManager) readListInteractions(ctx context.Context, r m.InteractionQuery) (m.Snapshot[[]m.Interaction], error) {
	if !validRef(r.ConversationRef) {
		return m.Snapshot[[]m.Interaction]{}, invalid()
	}
	return a.service.ListInteractions(ctx, r)
}
func (a *ConversationManager) RespondPermission(ctx context.Context, r m.PermissionRequest) (m.InteractionResponse, error) {
	if !validRef(r.ConversationRef) || r.InteractionID == "" || r.ExpectedVersion == "" || r.OptionID == "" {
		return m.InteractionResponse{}, invalid()
	}
	return a.service.RespondInteraction(ctx, r.ConversationRef, r.InteractionID, r.ExpectedVersion, "permission", r.OptionID, nil)
}
func (a *ConversationManager) RespondQuestion(ctx context.Context, r m.QuestionRequest, options ...m.MutationOptions) (m.InteractionResponse, error) {
	if !validRef(r.ConversationRef) || r.InteractionID == "" || r.ExpectedVersion == "" {
		return m.InteractionResponse{}, invalid()
	}
	opts, e := mutationOptions(options)
	if e != nil {
		return m.InteractionResponse{}, e
	}
	if opts != nil {
		if real, ok := a.service.(interface {
			RespondQuestionMutation(context.Context, m.QuestionRequest, m.MutationOptions) (m.InteractionResponse, error)
		}); ok {
			return real.RespondQuestionMutation(ctx, r, *opts)
		}
		return m.InteractionResponse{}, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return a.service.RespondInteraction(ctx, r.ConversationRef, r.InteractionID, r.ExpectedVersion, "question", "", &r)
}

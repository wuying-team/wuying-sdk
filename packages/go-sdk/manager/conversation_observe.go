package manager

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
)

// SubscribeConversation observes one conversation's read-only server summary.
// It uses the same authenticated read path as GetConversation with refresh.
func (a *ConversationManager) SubscribeConversation(ctx context.Context, r m.ConversationRef, o m.SubscriptionListener[m.Conversation]) (m.Subscription, error) {
	if !validRef(r) {
		return nil, invalid()
	}
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[m.Conversation], error) {
		return a.readConversationFromServer(c, r)
	}, o)
}

func (a *ConversationManager) SubscribeConversations(ctx context.Context, r m.ConversationQuery, o m.SubscriptionListener[m.Page[m.Conversation]]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[m.Page[m.Conversation]], error) {
		return a.readListConversations(c, r)
	}, o)
}
func (a *ConversationManager) SubscribeConversationConfig(ctx context.Context, r m.ConversationRef, o m.SubscriptionListener[m.EffectiveConfig]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[m.EffectiveConfig], error) { return a.GetConversationConfig(c, r) }, o)
}
func (a *ConversationManager) SubscribeMembers(ctx context.Context, r m.MemberQuery, o m.SubscriptionListener[[]m.Member]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[[]m.Member], error) { return a.readListMembers(c, r) }, o)
}
func (a *ConversationManager) SubscribeMessages(ctx context.Context, r m.MessageQuery, o m.SubscriptionListener[m.Page[m.Message]]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[m.Page[m.Message]], error) { return a.readListMessages(c, r) }, o)
}
func (a *ConversationManager) SubscribeExecutionActivity(ctx context.Context, r m.ConversationRef, o m.SubscriptionListener[[]m.ExecutionActivity]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[[]m.ExecutionActivity], error) {
		return a.readListExecutionActivity(c, r)
	}, o)
}
func (a *ConversationManager) SubscribeTurn(ctx context.Context, r m.TurnRef, o m.SubscriptionListener[*m.Turn]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[*m.Turn], error) { return a.GetTurn(c, r) }, o)
}
func (a *ConversationManager) SubscribeInteractions(ctx context.Context, r m.InteractionQuery, o m.SubscriptionListener[[]m.Interaction]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[[]m.Interaction], error) { return a.readListInteractions(c, r) }, o)
}

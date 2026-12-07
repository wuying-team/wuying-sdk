package business

import (
	"context"
	"errors"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"time"
)

type nativeGroupSynchronizer interface {
	SyncGroup(context.Context, string) error
	GetGroupSyncState(string) (sdk.GroupSyncState, bool)
}

// A directory revision can change while a read-only backfill completes. Retry
// only that explicit stale-revision result, with the same caller cancellation.
// Readiness is always obtained from the SDK; this never publishes optimistic ready.
func nativeSynchronize(ctx context.Context, c nativeGroupSynchronizer, id string) (sdk.GroupSyncState, error) {
	var state sdk.GroupSyncState
	for attempt := 0; attempt < 3; attempt++ {
		if e := ctx.Err(); e != nil {
			return state, e
		}
		e := c.SyncGroup(ctx, id)
		if e != nil {
			var transport *sdk.AGMessageError
			if errors.As(e, &transport) && transport.Code == sdk.CodeStaleMemberRevision {
				continue
			}
			return state, e
		}
		state, ok := c.GetGroupSyncState(id)
		if !ok || state.State != "ready" {
			return state, failure("SYNC_NOT_READY")
		}
		return state, nil
	}
	return state, failure("SYNC_NOT_READY")
}

// A successful create receipt can precede IM group publication. Retry only this
// authorized read/backfill, never a business command or an uncertain mutation.
func nativeWaitRead[T any](ctx context.Context, read func() (T, error)) (T, error) {
	var state T
	for attempt := 0; attempt < 6; attempt++ {
		if ctx.Err() != nil {
			return state, contextError(ctx.Err(), false)
		}
		next, e := read()
		state = next
		var b *m.BusinessError
		if e == nil || attempt == 5 || !errors.As(e, &b) || (b.Code != "NOT_FOUND" && b.Code != "SYNC_NOT_READY") {
			return state, e
		}
		delay := 500 * time.Millisecond * time.Duration(1<<attempt)
		if delay > 2*time.Second {
			delay = 2 * time.Second
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return state, contextError(ctx.Err(), false)
		case <-timer.C:
		}
	}
	return state, failure("SYNC_NOT_READY")
}
func nativeWaitConversation(ctx context.Context, read func() (m.GroupSyncState, error)) (m.GroupSyncState, error) {
	return nativeWaitRead(ctx, read)
}
func (s *Service) ResolveConversationRead(ctx context.Context, q m.ConversationReadQuery) (m.ConversationReadBinding, error) {
	return nativeWaitRead(ctx, func() (m.ConversationReadBinding, error) { return s.nativeResolveConversationReadOnce(ctx, q) })
}
func (s *Service) SyncConversation(ctx context.Context, ref m.ConversationRef) (m.GroupSyncState, error) {
	return nativeWaitConversation(ctx, func() (m.GroupSyncState, error) { return s.nativeSyncConversationOnce(ctx, ref) })
}

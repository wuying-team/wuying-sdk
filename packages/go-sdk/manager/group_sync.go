package manager

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
)

type groupSyncPort interface {
	ListGroupSyncStates(context.Context, string) ([]m.GroupSyncState, error)
	SyncConversation(context.Context, m.ConversationRef) (m.GroupSyncState, error)
	SubscribeGroupSyncStates(context.Context, string, func(m.GroupSyncState)) (m.Subscription, error)
}

// 新目录/按群ID操作是独立可选能力，不改变原groupSyncPort接入实现的必选方法。
type groupDirectoryPort interface {
	ListGroups(context.Context, m.GroupDirectoryQuery) (m.GroupDirectoryPage, error)
}
type groupIDSyncPort interface {
	SyncGroup(context.Context, m.GroupRef) (m.GroupSyncState, error)
}

// ListGroups读取服务器群目录的一页，按 runtimeId（必要时加 AG 原始会话 ID）
// 服务端过滤；不连接全部 AG、不等待消息 Ready、不自动翻页。
func (a *ConversationManager) readListGroups(ctx context.Context, q m.GroupDirectoryQuery) (m.GroupDirectoryPage, error) {
	if (q.RuntimeID == "" && (q.ConversationID != "" || q.ControllerClientInstanceID != "")) || q.Limit < 0 || q.Limit > 200 {
		return m.GroupDirectoryPage{}, invalid()
	}
	s, ok := a.service.(groupDirectoryPort)
	if !ok {
		return m.GroupDirectoryPage{}, &m.BusinessError{Code: "SYNC_NOT_READY"}
	}
	return s.ListGroups(ctx, q)
}

// SyncGroup按 groupId 显式同步单个群，适合从目录分页拿到 groupId 后调用。
func (a *ConversationManager) syncGroup(ctx context.Context, r m.GroupRef) (m.GroupSyncState, error) {
	if r.RuntimeID == "" || r.GroupID == "" {
		return m.GroupSyncState{}, invalid()
	}
	s, ok := a.service.(groupIDSyncPort)
	if !ok {
		return m.GroupSyncState{}, &m.BusinessError{Code: "SYNC_NOT_READY"}
	}
	return s.SyncGroup(ctx, r)
}

// ListGroupSyncStates只读取该Runtime的群目录状态，不下载非热点群历史。
func (a *ConversationManager) readListGroupSyncStates(ctx context.Context, r m.RuntimeRef) ([]m.GroupSyncState, error) {
	if r.RuntimeID == "" {
		return nil, invalid()
	}
	s, ok := a.service.(groupSyncPort)
	if !ok {
		return nil, &m.BusinessError{Code: "SYNC_NOT_READY"}
	}
	return s.ListGroupSyncStates(ctx, r.RuntimeID)
}

// SyncConversation按业务会话定位唯一群，等待本轮历史完整接收和应用；取消只结束当前调用等待。
func (a *ConversationManager) syncConversation(ctx context.Context, r m.ConversationRef) (m.GroupSyncState, error) {
	if r.RuntimeID == "" || r.ConversationID == "" {
		return m.GroupSyncState{}, invalid()
	}
	s, ok := a.service.(groupSyncPort)
	if !ok {
		return m.GroupSyncState{}, &m.BusinessError{Code: "SYNC_NOT_READY"}
	}
	return s.SyncConversation(ctx, r)
}

// OnGroupSyncState订阅后立即获得已有状态，不要求业务方理解或维护内部seq。
func (a *ConversationManager) subscribeGroupSyncStates(ctx context.Context, r m.RuntimeRef, h func(m.GroupSyncState)) (m.Subscription, error) {
	if r.RuntimeID == "" || h == nil {
		return nil, invalid()
	}
	s, ok := a.service.(groupSyncPort)
	if !ok {
		return nil, &m.BusinessError{Code: "SYNC_NOT_READY"}
	}
	return s.SubscribeGroupSyncStates(ctx, r.RuntimeID, h)
}

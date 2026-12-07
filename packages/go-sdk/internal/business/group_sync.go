package business

import (
	"context"
	"errors"
	"strconv"
	"sync"

	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
)

func groupSyncModel(s sdk.GroupSyncState) m.GroupSyncState {
	return m.GroupSyncState{GroupID: s.GroupID, ConversationID: s.ConversationID, ControllerUserID: s.ControllerUserID, GroupName: s.GroupName, MembershipGeneration: s.MembershipGeneration, State: s.State, TargetSeq: strconv.FormatUint(s.TargetSeq, 10), ReceivedSeq: strconv.FormatUint(s.ReceivedSeq, 10), AppliedSeq: strconv.FormatUint(s.AppliedSeq, 10), HasUpdates: s.HasUpdates, ErrorCode: string(s.ErrorCode)}
}

// 目录查询只需要已验证的 Runtime→AG 用户映射与 IM 鉴权，不初始化整套
// Runtime 业务（中继 open/listAgents），也不等待消息 Ready。
func (s *Service) directoryTarget(ctx context.Context, runtimeID string) (*Target, error) {
	if runtimeID == "" {
		return nil, failure("INVALID_ARGUMENT")
	}
	if err := s.list(ctx); err != nil {
		return nil, err
	}
	s.mu.Lock()
	d := s.directory[runtimeID]
	s.mu.Unlock()
	if d == nil {
		return nil, failure("FORBIDDEN")
	}
	if d.Machine == "" {
		return nil, failure("UNSUPPORTED")
	}
	return &Target{RuntimeID: d.RuntimeID, Machine: d.Machine, Tenant: d.Tenant, Name: d.Name}, nil
}

func (s *Service) directoryClient(ctx context.Context) (*sdk.Client, error) {
	historyDiagnosticResolveStep(ctx, "client")
	if err := s.ensure(ctx); err != nil {
		return nil, err
	}
	s.mu.Lock()
	c := s.client
	s.mu.Unlock()
	if c == nil {
		return nil, failure("SYNC_NOT_READY")
	}
	historyDiagnosticResolveStep(ctx, "directory_auth")
	if err := c.WaitGroupDirectory(ctx); err != nil {
		return nil, historyGroupSyncError(ctx, "resolve", err)
	}
	return c, nil
}

// ListGroupSyncStates 只读取本地已知同步状态；不触发远端目录全量扫描。
func (s *Service) ListGroupSyncStates(ctx context.Context, runtimeID string) ([]m.GroupSyncState, error) {
	if s.auth.cfg.InitialSync().WaitForAllGroups {
		return nil, failure("UNSUPPORTED")
	}
	// 保留原业务处理器的Runtime授权准备，只移除原先隐式全量列群。
	t, err := s.Runtime(ctx, runtimeID)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	c := s.client
	s.mu.Unlock()
	if c == nil {
		return []m.GroupSyncState{}, nil
	}
	var out []m.GroupSyncState
	for _, v := range c.ListGroupSyncStates() {
		if v.ControllerUserID == t.Machine {
			out = append(out, groupSyncModel(v))
		}
	}
	return out, nil
}

// ListGroups 查询服务器目录的一页；只合并本页元数据，不拉取旧群历史。
func (s *Service) ListGroups(ctx context.Context, q m.GroupDirectoryQuery) (m.GroupDirectoryPage, error) {
	var page m.GroupDirectoryPage
	controller := ""
	if q.RuntimeID != "" {
		t, err := s.directoryTarget(ctx, q.RuntimeID)
		if err != nil {
			return page, err
		}
		controller = t.Machine
	} else if q.ConversationID != "" || q.ControllerClientInstanceID != "" {
		return page, failure("INVALID_ARGUMENT")
	}
	c, err := s.directoryClient(ctx)
	if err != nil {
		return page, err
	}
	result, err := c.ListVirtualGroupsV1(ctx, controller, q.ControllerClientInstanceID, q.ConversationID, q.Cursor, q.Limit)
	if err != nil {
		return page, groupSyncError(err)
	}
	page.NextCursor = result.NextCursor
	page.HasMore = result.More
	page.Groups = make([]m.Group, 0, len(result.Groups))
	// 反查只使用已有授权目录，不为一页群查询逐个访问AG或云API。
	routes := map[string]string{}
	ambiguous := map[string]bool{}
	s.mu.Lock()
	for runtimeID, target := range s.directory {
		if target.Machine == "" {
			continue
		}
		if old, ok := routes[target.Machine]; ok && old != runtimeID {
			ambiguous[target.Machine] = true
		}
		routes[target.Machine] = runtimeID
	}
	s.mu.Unlock()
	for _, g := range result.Groups {
		runtimeID := q.RuntimeID
		if runtimeID == "" && !ambiguous[g.ControllerUserID] {
			runtimeID = routes[g.ControllerUserID]
		}
		page.Groups = append(page.Groups, m.Group{RuntimeID: runtimeID, GroupID: g.GroupID, ConversationID: g.ConversationID, ConversationIDIm: g.ConversationIDIm, ControllerUserID: g.ControllerUserID, GroupName: g.GroupName, FaceURL: g.FaceURL, Status: g.Status, MembershipGeneration: g.MembershipGeneration, MemberRevision: g.MemberRevision, JoinedAtMs: g.JoinedAtMs})
	}
	return page, nil
}

func (s *Service) SyncGroup(ctx context.Context, ref m.GroupRef) (m.GroupSyncState, error) {
	return s.syncGroupBound(ctx, ref, nil)
}

// A CID read binding is supplied only by the existing owner resolver. The
// original group sync remains the sole activation/completion owner.
func (s *Service) syncGroupBound(ctx context.Context, ref m.GroupRef, binding *m.ConversationReadBinding) (m.GroupSyncState, error) {
	var empty m.GroupSyncState
	if s.auth.cfg.InitialSync().WaitForAllGroups {
		return empty, failure("UNSUPPORTED")
	}
	if binding != nil {
		historyDiagnosticStage(ctx, "runtime_activation", -1)
	}
	target, err := s.Runtime(ctx, ref.RuntimeID)
	if err != nil {
		return empty, err
	}
	if binding != nil {
		historyDiagnosticStage(ctx, "resolve", -1)
	}
	c, err := s.directoryClient(ctx)
	if err != nil {
		return empty, err
	}
	if binding != nil {
		historyDiagnosticStage(ctx, "verify", -1)
	}
	batch, err := c.GetVirtualGroupsV1(ctx, []string{ref.GroupID})
	if err != nil {
		if binding != nil {
			return empty, historyGroupSyncError(ctx, "verify", err)
		}
		return empty, groupSyncError(err)
	}
	if batch == nil || len(batch.Groups) != 1 || batch.Groups[0].ControllerUserID != target.Machine {
		return empty, failure("FORBIDDEN")
	}
	if binding != nil {
		g := batch.Groups[0]
		if g.GroupID != binding.GroupID || g.ConversationID != binding.ConversationID || g.ControllerUserID != binding.ControllerUserID || g.MembershipGeneration != binding.MembershipGeneration || strconv.FormatUint(g.JoinedAfterSeq, 10) != binding.JoinedAfterSeq || g.Status != "ready" {
			return empty, failure("FORBIDDEN")
		}
		historyDiagnosticStage(ctx, "sync_group", -1)
	}
	if err = c.SyncGroup(ctx, ref.GroupID); err != nil {
		return empty, historyGroupSyncError(ctx, "sync_group", err)
	}
	state, ok := c.GetGroupSyncState(ref.GroupID)
	if !ok || state.State != "ready" {
		return empty, failure("SYNC_NOT_READY")
	}
	if binding != nil {
		if state.GroupID != binding.GroupID || state.ConversationID != binding.ConversationID || state.ControllerUserID != binding.ControllerUserID || state.MembershipGeneration != binding.MembershipGeneration {
			return empty, failure("FORBIDDEN")
		}
		// Do not return ready if membership changed while durable history was applied.
		if err = s.verifyRead(ctx, c, *binding); err != nil {
			return empty, err
		}
	}
	return groupSyncModel(state), nil
}

// SyncConversation uses the same OWNER-authorized CID locator as independent
// history reads. A valid locator never substitutes for original SyncGroup completion.
func (s *Service) SyncConversation(ctx context.Context, ref m.ConversationRef) (result m.GroupSyncState, finalError error) {
	var empty m.GroupSyncState
	ctx, diagnostic := s.beginConversationSyncDiagnostic(ctx, ref)
	defer func() { s.finishHistoryReadDiagnostic(ctx, diagnostic, finalError) }()
	// Keep the original authorization/Runtime directory boundary before IM lookup.
	if _, err := s.directoryTarget(ctx, ref.RuntimeID); err != nil {
		return empty, err
	}
	c, err := s.directoryClient(ctx)
	if err != nil {
		return empty, err
	}
	binding, err := s.resolveRead(ctx, m.ConversationReadQuery{RuntimeID: ref.RuntimeID, ConversationID: ref.ConversationID}, c)
	if err != nil {
		return empty, err
	}
	historyDiagnosticBinding(ctx, binding)
	return s.syncGroupBound(ctx, m.GroupRef{RuntimeID: ref.RuntimeID, GroupID: binding.GroupID}, &binding)
}

type groupSyncSubscription struct {
	once sync.Once
	stop func()
}

func (s *groupSyncSubscription) Unsubscribe() { s.once.Do(s.stop) }
func (s *Service) SubscribeGroupSyncStates(ctx context.Context, runtimeID string, handler func(m.GroupSyncState)) (m.Subscription, error) {
	if s.auth.cfg.InitialSync().WaitForAllGroups {
		return nil, failure("UNSUPPORTED")
	}
	if handler == nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	t, err := s.Runtime(ctx, runtimeID)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	c := s.client
	s.mu.Unlock()
	if c == nil {
		return nil, failure("SYNC_NOT_READY")
	}
	stop := c.SubscribeGroupSyncStates(func(state sdk.GroupSyncState) {
		s.mu.Lock()
		valid := !s.closed && s.targets[runtimeID] == t
		s.mu.Unlock()
		if valid && ctx.Err() == nil && state.ControllerUserID == t.Machine {
			handler(groupSyncModel(state))
		}
	})
	return &groupSyncSubscription{stop: stop}, nil
}

// 根业务接口维持统一BusinessError，传输错误仅作为SDK内部诊断，不要求业务解释底层协议。
func groupSyncError(err error) error {
	var business *m.BusinessError
	if errors.As(err, &business) {
		return business
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return contextError(err, false)
	}
	var transport *sdk.AGMessageError
	if errors.As(err, &transport) {
		switch transport.Code {
		case sdk.CodeUnauthorized, sdk.CodeNotVirtualGroupMember, sdk.CodeVirtualGroupClosed:
			return failure("FORBIDDEN")
		case sdk.CodeInvalidArgument:
			return failure("INVALID_ARGUMENT")
		}
	}
	return failure("SYNC_NOT_READY")
}

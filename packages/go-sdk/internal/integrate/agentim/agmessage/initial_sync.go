package agmessage

import (
	"context"
	"encoding/json"
)

// InitialSyncConfig 只控制新虚拟群消息链路的初始化等待边界，不改变单群历史完整性。
type InitialSyncConfig struct {
	ReadyGroupLimit  int  // 未传或0默认5，合法范围1..100；选中群仍须从允许起点完整补齐。
	WaitForAllGroups bool // true显式沿用全部群补齐才Ready的旧策略，不依赖最近群索引。
}

// InitialSyncProgress 描述当前连接代际的一轮同步；Ready与complete不是同一个条件。
// 按需模式complete表示本轮热点群已应用完成，不表示所有历史群已同步或UI渲染完成。
type InitialSyncProgress struct {
	Phase                            string
	PriorityTotal, PriorityCompleted int
	DiscoveredGroups, SyncedGroups   int
	DiscoveryComplete                bool
	FailedGroups                     []string
	Generation                       uint64
}

// clone 深拷贝失败群切片，避免调用方/订阅者修改内部进度或影响其他订阅者。
func (p InitialSyncProgress) clone() InitialSyncProgress {
	p.FailedGroups = append([]string(nil), p.FailedGroups...)
	return p
}

// InitialSyncProgress 返回线程安全的副本，不把Ready误当成所有群历史已同步完。
func (c *Client) InitialSyncProgress() InitialSyncProgress {
	c.progressMu.Lock()
	defer c.progressMu.Unlock()
	return c.syncProgress.clone()
}

// OnInitialSyncProgress 注册观察者并返回取消函数，回调失败不得改变消息同步状态。
func (c *Client) OnInitialSyncProgress(handler func(InitialSyncProgress)) func() {
	if handler == nil {
		return func() {}
	}
	c.progressMu.Lock()
	c.progressNextID++
	id := c.progressNextID
	c.progressSubs[id] = handler
	c.progressMu.Unlock()
	return func() { c.progressMu.Lock(); delete(c.progressSubs, id); c.progressMu.Unlock() }
}

// reportSyncProgress 丢弃旧连接代际结果；释放锁后回调，且为每个订阅者提供独立副本。
func (c *Client) reportSyncProgress(gen *activeConn, p InitialSyncProgress) {
	c.mu.Lock()
	valid := !c.closed && c.groupLink == gen && gen.ctx.Err() == nil
	c.mu.Unlock()
	if !valid {
		return
	}
	c.progressMu.Lock()
	p.Generation = c.syncProgress.Generation
	c.syncProgress = p.clone()
	subs := make([]func(InitialSyncProgress), 0, len(c.progressSubs))
	for _, h := range c.progressSubs {
		subs = append(subs, h)
	}
	c.progressMu.Unlock()
	for _, h := range subs {
		func() { defer func() { _ = recover() }(); h(p.clone()) }()
	}
}

// recentGroups 直接请求服务端最近N群，不先全量列群再在SDK排序。
// 必须校验明确完成标识、来源、群绑定和必要时间字段，不能把坏响应当作空列表。
func (c *Client) recentGroups(ctx context.Context, gen *activeConn) ([]VirtualGroup, error) {
	raw, err := c.internalCall(ctx, OpListRecentVirtualGroups, map[string]any{"limit": c.cfg.InitialSync.ReadyGroupLimit})
	if err != nil {
		return nil, err
	}
	var body struct {
		Groups     *[]VirtualGroup `json:"groups"`
		Complete   *bool           `json:"selectionComplete"`
		Source     string          `json:"indexSource"`
		Generation string          `json:"indexGeneration"`
		Updated    *int64          `json:"indexUpdatedAtMs"`
	}
	if err = json.Unmarshal(raw, &body); err != nil || body.Groups == nil || body.Complete == nil || !*body.Complete ||
		(body.Source != "redis" && body.Source != "ots") || body.Generation == "" || body.Updated == nil || *body.Updated < 0 || len(*body.Groups) > c.cfg.InitialSync.ReadyGroupLimit {
		return nil, newError(CodeInvalidArgument, "recent-group selection is malformed or incomplete")
	}
	seen := map[string]bool{}
	var rawProjection struct {
		Groups []map[string]json.RawMessage `json:"groups"`
	}
	if json.Unmarshal(raw, &rawProjection) != nil {
		return nil, newError(CodeInvalidArgument, "recent-group metadata is invalid")
	}
	for i := range *body.Groups {
		g := &(*body.Groups)[i]
		for _, key := range []string{"createdAtMs", "lastMessageAtMs", "activityAtMs"} {
			if len(rawProjection.Groups[i][key]) == 0 {
				return nil, newError(CodeInvalidArgument, "recent-group activity metadata is missing")
			}
		}
		if !IsVirtualGroupID(g.GroupID) || seen[g.GroupID] || g.Status != GroupStatusReady || g.CreatedAtMs <= 0 || g.LastMessageAtMs < 0 ||
			g.ActivityAtMs < g.CreatedAtMs || g.ActivityAtMs < g.LastMessageAtMs || g.ActivityAtMs > 9007199254740991 || g.MembershipGeneration == 0 || g.MemberRevision == 0 {
			return nil, newError(CodeInvalidArgument, "recent-group projection is invalid or duplicated")
		}
		if g.ConversationIDIm != ConversationIDPrefix+g.GroupID[len(GroupIDPrefix):] {
			return nil, newError(CodeConflict, "recent-group conversation binding differs")
		}
		seen[g.GroupID] = true
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	c.mu.Lock()
	valid := !c.closed && c.groupLink == gen
	c.mu.Unlock()
	if !valid {
		return nil, context.Canceled
	}
	return *body.Groups, nil
}

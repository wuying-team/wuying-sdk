package agmessage

import (
	"context"
	"encoding/json"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// VirtualGroup is one virtual-group projection returned by management calls.
type VirtualGroup struct {
	ControllerUserID     string `json:"controllerUserId"`
	JoinedAtMs           int64  `json:"joinedAtMs"`
	ConversationID       string `json:"conversationId"`
	GroupID              string `json:"groupId"`
	ConversationIDIm     string `json:"conversationIdIm"`
	Status               string `json:"status"`
	JoinedAfterSeq       uint64 `json:"joinedAfterSeq"`
	PersistedSeq         uint64 `json:"persistedSeq"`
	MembershipGeneration uint64 `json:"membershipGeneration"`
	GroupRevision        uint64 `json:"groupRevision"`
	MemberRevision       uint64 `json:"memberRevision"`
	ProfileRevision      uint64 `json:"profileRevision"`
	GroupName            string `json:"groupName"`
	FaceURL              string `json:"faceURL"`
	Introduction         string `json:"introduction"`
	MemberCount          int    `json:"memberCount"`
	// 以下毫秒时间只用于群发现/展示，不能当作消息排序或接收游标。
	CreatedAtMs     int64 `json:"createdAtMs"`
	LastMessageAtMs int64 `json:"lastMessageAtMs"`
	ActivityAtMs    int64 `json:"activityAtMs"`
}

// VirtualGroupPage is one page of ListVirtualGroups.
type VirtualGroupPage struct {
	Groups     []VirtualGroup
	NextCursor string
}

// VirtualGroupPageV1 是目录 v1 的分页结果。More 与 NextCursor 分开表达：
// 服务端扫描预算耗尽时允许 groups 为空但 More=true，调用方自行决定是否继续。
type VirtualGroupPageV1 struct {
	Groups     []VirtualGroup
	NextCursor string
	More       bool
}

// VirtualGroupUnavailable 是批量查询中单个群的明确不可用原因。
// 基础设施失败会让整个调用返回错误，不能降级成“不可用”。
type VirtualGroupUnavailable struct {
	GroupID string
	Code    string
}

// VirtualGroupBatch 是 get_virtual_groups_v1 的结果。
type VirtualGroupBatch struct {
	Groups      []VirtualGroup
	Unavailable []VirtualGroupUnavailable
}

// GroupChange 是 list_group_changes_v1 的一条成员变化提示。
type GroupChange struct {
	T                    string `json:"t"`
	GroupID              string `json:"groupId"`
	Event                string `json:"event"`
	MembershipGeneration uint64 `json:"membershipGeneration"`
	MemberRevision       uint64 `json:"memberRevision"`
	JoinedAtMs           int64  `json:"joinedAtMs"`
}

// GroupChangePage 是增量变化的一页。
type GroupChangePage struct {
	Changes       []GroupChange
	NextCursor    string
	More          bool
	ResetRequired bool
	ServerTimeMs  int64
}

// CreateVirtualGroupRequest is the create input. conversationId is the AG
// business conversation id; the binding also uses the authenticated
// controller identity and this client instance.
type CreateVirtualGroupRequest struct {
	ConversationID string
	GroupName      string
	FaceURL        string
	Introduction   string
}

// ProfileUpdate carries the profile fields to change. nil means "keep";
// a pointer to "" clears the field.
type ProfileUpdate struct {
	GroupName    *string
	FaceURL      *string
	Introduction *string
}

// MemberOperationResult is one per-user result of an add/remove call.
type MemberOperationResult struct {
	UserID string `json:"userId"`
	Status string `json:"status"`
	Code   string `json:"code"`
}

// MemberChangeResult is the result of an add/remove call.
type MemberChangeResult struct {
	GroupID        string                  `json:"groupId"`
	MemberRevision uint64                  `json:"memberRevision"`
	Results        []MemberOperationResult `json:"results"`
}

// Member is one group member entry.
type Member struct {
	UserID               string `json:"userId"`
	Status               string `json:"status"`
	MembershipGeneration uint64 `json:"membershipGeneration"`
	JoinedAfterSeq       uint64 `json:"joinedAfterSeq"`
	MemberRevision       uint64 `json:"memberRevision"`
}

// MemberPage is one page of ListVirtualGroupMembers.
type MemberPage struct {
	GroupID        string   `json:"groupId"`
	MemberRevision uint64   `json:"memberRevision"`
	Members        []Member `json:"members"`
	NextCursor     string   `json:"nextCursor"`
}

// managementCall sends one `call` frame. The current contract authorizes every
// operation from the verified IM identity and server-side owner/controller
// binding, so requireProof is false for all public calls. Keep the optional
// proof branch only for a future operation that explicitly requires it.
func (c *Client) managementCall(ctx context.Context, operation string, request any, requireProof bool) (json.RawMessage, error) {
	gen, gerr := c.currentConn()
	if gerr != nil {
		return nil, gerr
	}
	body, err := json.Marshal(request)
	if err != nil {
		return nil, newError(CodeInvalidArgument, "request cannot be encoded")
	}
	canonical, cerr := jcs.Canonicalize(body)
	if cerr != nil {
		return nil, newError(CodeInvalidArgument, "request cannot be canonicalized")
	}
	var proof *ControllerProof
	if requireProof && c.cfg.ControllerProofProvider != nil {
		p, perr := c.cfg.ControllerProofProvider.ControllerProof(ctx, operation)
		if perr != nil {
			return nil, newError(CodeUnauthorized, "controller proof provider failed")
		}
		if p.Controller == "" || p.Nonce == "" || p.Signature == "" {
			return nil, newError(CodeUnauthorized, "controller proof provider returned an incomplete proof")
		}
		proof = &p
	} else if requireProof {
		return nil, newError(CodeUnauthorized, "no trusted controller proof provider is configured; management calls are disabled")
	}
	frameID := c.cfg.IDs.NewID()
	raw, encErr := encodeCall(frameID, operation, canonical, proof)
	if encErr != nil {
		return nil, encErr
	}
	kind := "call"
	// 仅新目录后台查询使用内部调度标记；不改变wire帧或其他管理操作。
	if origin, ok := ctx.Value(backgroundDirectoryContextKey{}).(*activeConn); ok {
		if origin != gen || ctx.Err() != nil {
			return nil, context.Canceled
		}
		kind = "directory"
	}
	reply, xerr := c.exchange(ctx, gen, frameID, kind, raw)
	if xerr != nil {
		return nil, xerr
	}
	if reply.Type != frameCallResult {
		return nil, newError(CodeInvalidArgument, "unexpected reply type %s", reply.Type)
	}
	repOp, oerr := reply.text("operation")
	if oerr != nil {
		return nil, oerr
	}
	if repOp != operation {
		return nil, newError(CodeConflict, "call_result operation mismatch")
	}
	return reply.rawField("result"), nil
}

// internalCall is used by automatic sync. A configured legacy proof provider
// is not consulted for an operation that the current contract does not gate.
func (c *Client) internalCall(ctx context.Context, operation string, request any) (json.RawMessage, error) {
	return c.managementCall(ctx, operation, request, false)
}

// CreateVirtualGroup projects one AG conversation as a virtual group.
func (c *Client) CreateVirtualGroup(ctx context.Context, req CreateVirtualGroupRequest) (*VirtualGroup, error) {
	if req.ConversationID == "" {
		return nil, newError(CodeInvalidArgument, "conversationId is required")
	}
	body := map[string]any{"conversationId": req.ConversationID}
	if req.GroupName != "" {
		body["groupName"] = req.GroupName
	}
	if req.FaceURL != "" {
		body["faceURL"] = req.FaceURL
	}
	if req.Introduction != "" {
		body["introduction"] = req.Introduction
	}
	raw, err := c.managementCall(ctx, OpCreateVirtualGroup, body, false)
	if err != nil {
		return nil, err
	}
	g, derr := decodeGroup(raw)
	if derr != nil {
		return nil, derr
	}
	c.cacheGroup(g)
	return g, nil
}

// GetVirtualGroup reads one group by groupId or controller-scoped
// conversationId.
func (c *Client) GetVirtualGroup(ctx context.Context, groupID, conversationID string) (*VirtualGroup, error) {
	if groupID == "" && conversationID == "" {
		return nil, newError(CodeInvalidArgument, "groupId or conversationId is required")
	}
	body := map[string]any{}
	if groupID != "" {
		body["groupId"] = groupID
	}
	if conversationID != "" {
		body["conversationId"] = conversationID
	}
	raw, err := c.managementCall(ctx, OpGetVirtualGroup, body, false)
	if err != nil {
		return nil, err
	}
	g, derr := decodeGroup(raw)
	if derr != nil {
		return nil, derr
	}
	c.cacheGroup(g)
	return g, nil
}

// ListVirtualGroups lists groups visible to the authenticated identity.
// closing/closed groups are never returned to the end user.
func (c *Client) ListVirtualGroups(ctx context.Context, cursor string, limit int) (*VirtualGroupPage, error) {
	if limit == 0 {
		limit = MemberListDefaultLimit
	}
	if limit < 1 || limit > MemberListMaxLimit {
		return nil, newError(CodeInvalidArgument, "limit must be within [1,%d]", MemberListMaxLimit)
	}
	body := map[string]any{"limit": limit}
	if cursor != "" {
		body["cursor"] = cursor
	}
	raw, err := c.managementCall(ctx, OpListVirtualGroups, body, false)
	if err != nil {
		return nil, err
	}
	page, derr := decodeGroupList(raw)
	if derr != nil {
		return nil, derr
	}
	visible := page.Groups[:0]
	for _, g := range page.Groups {
		if g.Status == GroupStatusClosing || g.Status == GroupStatusClosed {
			continue
		}
		visible = append(visible, g)
		c.cacheGroup(&g)
	}
	page.Groups = visible
	return page, nil
}

// ListVirtualGroupsV1 读取一页由服务端筛选的目录。conversationId 是 AG 原始
// 会话 ID，不是 agc_；带会话过滤时必须同时给出 controllerUserId，避免跨设备
// 猜测范围。本方法只返回一页，绝不自动翻页填满结果。
func (c *Client) ListVirtualGroupsV1(ctx context.Context, controllerUserID, controllerInstanceID, conversationID, cursor string, limit int) (*VirtualGroupPageV1, error) {
	if limit == 0 {
		limit = MemberListDefaultLimit
	}
	if limit < 1 || limit > MemberListMaxLimit {
		return nil, newError(CodeInvalidArgument, "limit must be within [1,%d]", MemberListMaxLimit)
	}
	if conversationID != "" && controllerUserID == "" {
		return nil, newError(CodeInvalidArgument, "controllerUserId is required with conversationId")
	}
	if controllerInstanceID != "" && controllerUserID == "" {
		return nil, newError(CodeInvalidArgument, "controllerUserId is required with controllerClientInstanceId")
	}
	body := map[string]any{"limit": limit}
	if cursor != "" {
		body["cursor"] = cursor
	}
	if controllerUserID != "" {
		body["controllerUserId"] = controllerUserID
	}
	if controllerInstanceID != "" {
		body["controllerClientInstanceId"] = controllerInstanceID
	}
	if conversationID != "" {
		body["conversationId"] = conversationID
	}
	raw, err := c.managementCall(ctx, OpListVirtualGroupsV1, body, false)
	if err != nil {
		return nil, err
	}
	var decoded struct {
		Groups     []VirtualGroup `json:"groups"`
		NextCursor string         `json:"nextCursor"`
		More       bool           `json:"more"`
	}
	if derr := decodeDirectoryResult(raw, &decoded, "groups", "nextCursor", "more"); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	if decoded.More && decoded.NextCursor == "" {
		return nil, newError(CodeInternal, "call_result reported more without a cursor")
	}
	if decoded.NextCursor == cursor && cursor != "" {
		return nil, newError(CodeInternal, "directory pagination made no progress")
	}
	visible := decoded.Groups[:0]
	seen := map[string]bool{}
	if len(decoded.Groups) > limit {
		return nil, newError(CodeInternal, "directory response exceeds page limit")
	}
	for i := range decoded.Groups {
		g := decoded.Groups[i]
		if !IsVirtualGroupID(g.GroupID) || g.MembershipGeneration == 0 || seen[g.GroupID] || controllerUserID != "" && g.ControllerUserID != controllerUserID || conversationID != "" && g.ConversationID != conversationID {
			return nil, newError(CodeInternal, "invalid directory group or filter scope")
		}
		seen[g.GroupID] = true
		if g.Status == GroupStatusClosing || g.Status == GroupStatusClosed {
			continue
		}
		visible = append(visible, g)
		if err := c.cacheGroupContext(ctx, &g); err != nil {
			return nil, err
		}
	}
	return &VirtualGroupPageV1{Groups: visible, NextCursor: decoded.NextCursor, More: decoded.More}, nil
}

// GetVirtualGroupsV1 批量读取群摘要，用于变化复核与对账；不存在的群通过
// unavailable 明确返回，权限失败不会退化成旧缓存。
func (c *Client) GetVirtualGroupsV1(ctx context.Context, groupIDs []string) (*VirtualGroupBatch, error) {
	if len(groupIDs) < 1 || len(groupIDs) > 50 {
		return nil, newError(CodeInvalidArgument, "groupIds must contain 1..50 entries")
	}
	for _, id := range groupIDs {
		if !IsVirtualGroupID(id) {
			return nil, newError(CodeInvalidArgument, "groupIds cannot contain an empty id")
		}
	}
	raw, err := c.managementCall(ctx, OpGetVirtualGroupsV1, map[string]any{"groupIds": groupIDs}, false)
	if err != nil {
		return nil, err
	}
	var decoded struct {
		Groups      []VirtualGroup            `json:"groups"`
		Unavailable []VirtualGroupUnavailable `json:"unavailable"`
	}
	if derr := decodeDirectoryResult(raw, &decoded, "groups", "unavailable"); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	// 批量权威复核不提前改写调度器状态；调用方要先比较旧代际再决定是否激活。
	want := map[string]bool{}
	for _, id := range groupIDs {
		if want[id] {
			return nil, newError(CodeInvalidArgument, "duplicate groupId")
		}
		want[id] = true
	}
	for _, g := range decoded.Groups {
		if !want[g.GroupID] || g.MembershipGeneration == 0 {
			return nil, newError(CodeInternal, "invalid batch group")
		}
		delete(want, g.GroupID)
	}
	for _, g := range decoded.Unavailable {
		if !want[g.GroupID] || g.Code == "" {
			return nil, newError(CodeInternal, "invalid unavailable group")
		}
		delete(want, g.GroupID)
	}
	if len(want) != 0 {
		return nil, newError(CodeInternal, "batch response omitted requested group")
	}
	return &VirtualGroupBatch{Groups: decoded.Groups, Unavailable: decoded.Unavailable}, nil
}

// ListGroupChangesV1 读取一页增量变化。空 cursor 建立新基线；resetRequired
// 表示游标失效，调用方应保留旧基线并安排低频全量对账，而不是把它当空页面。
func (c *Client) ListGroupChangesV1(ctx context.Context, cursor string, limit int) (*GroupChangePage, error) {
	if limit == 0 {
		limit = MemberListDefaultLimit
	}
	if limit < 1 || limit > MemberListMaxLimit {
		return nil, newError(CodeInvalidArgument, "limit must be within [1,%d]", MemberListMaxLimit)
	}
	body := map[string]any{"limit": limit}
	if cursor != "" {
		body["cursor"] = cursor
	}
	raw, err := c.managementCall(ctx, OpListGroupChangesV1, body, false)
	if err != nil {
		return nil, err
	}
	var decoded GroupChangePage
	if derr := decodeDirectoryResult(raw, &decoded, "changes", "nextCursor", "more", "resetRequired", "serverTimeMs"); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	if decoded.NextCursor == "" || len(decoded.Changes) > limit || decoded.ServerTimeMs < 0 || decoded.ResetRequired && (len(decoded.Changes) > 0 || decoded.More) {
		return nil, newError(CodeInternal, "invalid group change cursor")
	}
	if !decoded.ResetRequired {
		for _, ch := range decoded.Changes {
			if ch.T != "group_changed" || !IsVirtualGroupID(ch.GroupID) || ch.MembershipGeneration < 1 || ch.MembershipGeneration > 9007199254740991 || ch.MemberRevision < 1 || ch.MemberRevision > 9007199254740991 || ch.JoinedAtMs < 0 {
				return nil, newError(CodeInvalidArgument, "call_result carried an invalid group change")
			}
			switch ch.Event {
			case "joined", "removed", "closed":
			default:
				return nil, newError(CodeInvalidArgument, "call_result carried an unknown group change event")
			}
		}
		if decoded.More && decoded.NextCursor == "" {
			return nil, newError(CodeInternal, "call_result reported more changes without a cursor")
		}
		if decoded.More && decoded.NextCursor == cursor {
			return nil, newError(CodeInternal, "group change pagination made no progress")
		}
	}
	return &decoded, nil
}

// AddVirtualGroupMembers adds the given incremental member set.
func (c *Client) AddVirtualGroupMembers(ctx context.Context, groupID string, memberRevision uint64, userIDs []string) (*MemberChangeResult, error) {
	return c.changeMembers(ctx, OpAddMembers, groupID, memberRevision, userIDs)
}

// RemoveVirtualGroupMembers removes the given incremental member set.
func (c *Client) RemoveVirtualGroupMembers(ctx context.Context, groupID string, memberRevision uint64, userIDs []string) (*MemberChangeResult, error) {
	return c.changeMembers(ctx, OpRemoveMembers, groupID, memberRevision, userIDs)
}

func (c *Client) changeMembers(ctx context.Context, operation, groupID string, memberRevision uint64, userIDs []string) (*MemberChangeResult, error) {
	if !IsVirtualGroupID(groupID) {
		return nil, newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	if len(userIDs) == 0 {
		return nil, newError(CodeInvalidArgument, "userIds must not be empty")
	}
	raw, err := c.managementCall(ctx, operation, map[string]any{
		"groupId":        groupID,
		"memberRevision": memberRevision,
		"userIds":        userIDs,
	}, false)
	if err != nil {
		return nil, err
	}
	var res MemberChangeResult
	if derr := json.Unmarshal(raw, &res); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	if res.MemberRevision > 0 {
		c.updateMemberRevision(groupID, res.MemberRevision)
	}
	return &res, nil
}

// ListVirtualGroupMembers lists the members of one group (controller only).
func (c *Client) ListVirtualGroupMembers(ctx context.Context, groupID, cursor string, limit int) (*MemberPage, error) {
	if !IsVirtualGroupID(groupID) {
		return nil, newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	if limit == 0 {
		limit = MemberListDefaultLimit
	}
	if limit < 1 || limit > MemberListMaxLimit {
		return nil, newError(CodeInvalidArgument, "limit must be within [1,%d]", MemberListMaxLimit)
	}
	body := map[string]any{"groupId": groupID, "limit": limit}
	if cursor != "" {
		body["cursor"] = cursor
	}
	raw, err := c.managementCall(ctx, OpListMembers, body, false)
	if err != nil {
		return nil, err
	}
	var page MemberPage
	if derr := json.Unmarshal(raw, &page); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	return &page, nil
}

// UpdateVirtualGroupProfile changes display profile fields. A nil field keeps
// the current value; a pointer to "" clears it.
func (c *Client) UpdateVirtualGroupProfile(ctx context.Context, groupID string, profileRevision uint64, update ProfileUpdate) (*VirtualGroup, error) {
	if !IsVirtualGroupID(groupID) {
		return nil, newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	body := map[string]any{"groupId": groupID, "profileRevision": profileRevision}
	if update.GroupName != nil {
		body["groupName"] = *update.GroupName
	}
	if update.FaceURL != nil {
		body["faceURL"] = *update.FaceURL
	}
	if update.Introduction != nil {
		body["introduction"] = *update.Introduction
	}
	raw, err := c.managementCall(ctx, OpUpdateProfile, body, false)
	if err != nil {
		return nil, err
	}
	g, derr := decodeGroup(raw)
	if derr != nil {
		return nil, derr
	}
	c.cacheGroup(g)
	return g, nil
}

// CloseVirtualGroup starts closing one group. Locally the group is cleaned up
// immediately: it is hidden from the end-user list and its inbox/cursors are
// atomically discarded, so an old generation can never flow again.
func (c *Client) CloseVirtualGroup(ctx context.Context, groupID string, groupRevision uint64) (*VirtualGroup, error) {
	if !IsVirtualGroupID(groupID) {
		return nil, newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	raw, err := c.managementCall(ctx, OpClose, map[string]any{
		"groupId":       groupID,
		"groupRevision": groupRevision,
	}, false)
	if err != nil {
		return nil, err
	}
	if cerr := c.store.CleanupGroup(ctx, groupID); cerr != nil {
		c.reportError(newError(CodeInternal, "cleaning up the closed group failed").WithCause(cerr))
	}
	if rerr := c.removeVisibleGroup(ctx, groupID); rerr != nil {
		c.reportError(newError(CodeInternal, "updating the visible group list failed").WithCause(rerr))
	}
	g, derr := decodeGroup(raw)
	if derr != nil {
		return nil, derr
	}
	return g, nil
}

// AuditRecord is one owner-audit history row of a closed group.
type AuditRecord struct {
	Seq             uint64          `json:"seq"`
	MessageID       string          `json:"messageId"`
	ClientMessageID string          `json:"clientMessageId"`
	SenderUserID    string          `json:"senderUserId"`
	Data            json.RawMessage `json:"data"`
}

// AuditPage is one page of AuditClosedHistory.
type AuditPage struct {
	GroupID        string        `json:"groupId"`
	SnapshotMaxSeq uint64        `json:"snapshotMaxSeq"`
	Records        []AuditRecord `json:"records"`
}

// AuditClosedHistory reads the persisted history of a closed group. It is
// limited to the current human owner or the bound cloud agi proxy; ordinary
// member history stays refused. Authorization is enforced by IM.
func (c *Client) AuditClosedHistory(ctx context.Context, groupID string, afterSeq uint64, limit int) (*AuditPage, error) {
	if !IsVirtualGroupID(groupID) {
		return nil, newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	body := map[string]any{"groupId": groupID, "afterSeq": afterSeq}
	if limit > 0 {
		body["limit"] = limit
	}
	raw, err := c.managementCall(ctx, OpAuditClosedHistory, body, false)
	if err != nil {
		return nil, err
	}
	var page AuditPage
	if derr := json.Unmarshal(raw, &page); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	return &page, nil
}

func decodeGroup(raw json.RawMessage) (*VirtualGroup, *AGMessageError) {
	var g VirtualGroup
	if err := json.Unmarshal(raw, &g); err != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	if g.GroupID == "" {
		return nil, newError(CodeInvalidArgument, "call_result carried no groupId")
	}
	return &g, nil
}

func decodeGroupList(raw json.RawMessage) (*VirtualGroupPage, *AGMessageError) {
	var body struct {
		Groups     []VirtualGroup `json:"groups"`
		NextCursor string         `json:"nextCursor"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	return &VirtualGroupPage{Groups: body.Groups, NextCursor: body.NextCursor}, nil
}

// cacheGroup persists the group facts locally without disturbing cursors.
func (c *Client) cacheGroup(g *VirtualGroup) {
	if err := c.cacheGroupContext(context.Background(), g); err != nil {
		c.reportError(err)
	}
}

func (c *Client) cacheGroupContext(ctx context.Context, g *VirtualGroup) error {
	if g == nil || !IsVirtualGroupID(g.GroupID) {
		return newError(CodeInvalidArgument, "invalid virtual group projection")
	}
	// 创建/变更回执可能只含群摘要；成员代际0表示未知，不是旧成员也不是重入群。
	if c.demand != nil && g.MembershipGeneration == 0 {
		return nil
	}
	if c.demand != nil {
		gate := c.demand.gate(g.GroupID)
		gate.Lock()
		defer gate.Unlock()
	}
	state, ok, err := c.store.LoadGroupState(ctx, g.GroupID)
	if err != nil {
		return newError(CodeInternal, "loading group state failed").WithCause(err)
	}
	if !ok {
		state = GroupState{GroupID: g.GroupID}
	}
	if c.demand != nil {
		prior, _ := c.demand.state(g.GroupID)
		if g.MembershipGeneration < prior.MembershipGeneration {
			return newError(CodeStaleMemberRevision, "stale in-flight membership projection")
		}
		if prior.State == "revoked" && g.Status == GroupStatusReady && g.MembershipGeneration <= prior.MembershipGeneration {
			return newError(CodeNotVirtualGroupMember, "revoked membership cannot be reopened by a stale projection")
		}
		if g.MembershipGeneration < state.MembershipGeneration {
			return newError(CodeStaleMemberRevision, "stale group membership projection")
		}
		if ok && state.MembershipGeneration > 0 && g.MembershipGeneration > state.MembershipGeneration {
			// 重新入群只恢复本代际可读历史，旧代际未应用数据不能混入新成员状态。
			if err := c.store.CleanupGroup(ctx, g.GroupID); err != nil {
				return err
			}
			state = GroupState{GroupID: g.GroupID}
			c.demand.mu.Lock()
			delete(c.demand.applied, g.GroupID)
			delete(c.demand.frozen, g.GroupID)
			delete(c.demand.catchup, g.GroupID)
			c.demand.mu.Unlock()
		}
		c.demand.mu.Lock()
		if c.demand.floors == nil {
			c.demand.floors = map[string]uint64{}
		}
		c.demand.floors[g.GroupID] = g.JoinedAfterSeq
		s := c.demand.states[g.GroupID]
		s.GroupID = g.GroupID
		if g.MembershipGeneration > s.MembershipGeneration {
			if c.demand.active[g.GroupID] {
				s.State = "syncing"
			} else {
				s.State = "deferred"
			}
			s.TargetSeq = 0
			s.ReceivedSeq = g.JoinedAfterSeq
			s.AppliedSeq = g.JoinedAfterSeq
		}
		if s.State == "" {
			s.State = "deferred"
		}
		s.MembershipGeneration = g.MembershipGeneration
		c.demand.states[g.GroupID] = s
		c.demand.mu.Unlock()
	}
	state.ConversationID = firstNonEmpty(g.ConversationID, state.ConversationID)
	state.JoinedAtMs = g.JoinedAtMs
	state.ConversationIDIm = firstNonEmpty(g.ConversationIDIm, state.ConversationIDIm)
	if g.Status != "" {
		state.Status = g.Status
	}
	if state.Status == "" {
		state.Status = GroupStatusReady
	}
	if g.MemberRevision != 0 {
		state.MemberRevision = g.MemberRevision
	}
	if g.JoinedAfterSeq > state.JoinedAfterSeq {
		state.JoinedAfterSeq = g.JoinedAfterSeq
	}
	if g.PersistedSeq > state.PersistedSeq {
		state.PersistedSeq = g.PersistedSeq
	}
	if g.MembershipGeneration != 0 {
		state.MembershipGeneration = g.MembershipGeneration
	}
	if g.GroupRevision != 0 {
		state.GroupRevision = g.GroupRevision
	}
	if g.ProfileRevision != 0 {
		state.ProfileRevision = g.ProfileRevision
	}
	state.GroupName = firstNonEmpty(g.GroupName, state.GroupName)
	state.FaceURL = firstNonEmpty(g.FaceURL, state.FaceURL)
	state.Introduction = firstNonEmpty(g.Introduction, state.Introduction)
	// 较旧的群摘要不能覆盖本地较新活动时间；只合并元数据，不推进receivedSeq/appliedSeq。
	if g.CreatedAtMs > 0 {
		state.CreatedAtMs = g.CreatedAtMs
	}
	state.LastMessageAtMs = max(state.LastMessageAtMs, g.LastMessageAtMs)
	state.ActivityAtMs = max(state.ActivityAtMs, g.ActivityAtMs)
	state.Visible = state.Status != GroupStatusClosing && state.Status != GroupStatusClosed
	state.UpdatedAtMs = c.cfg.Clock.Now().UnixMilli()
	if err := c.store.SaveGroupState(ctx, state); err != nil {
		return newError(CodeInternal, "saving group state failed").WithCause(err)
	}
	return nil
}

func (c *Client) updateMemberRevision(groupID string, revision uint64) {
	ctx := context.Background()
	state, ok, err := c.store.LoadGroupState(ctx, groupID)
	if err != nil || !ok {
		return
	}
	if revision > state.MemberRevision {
		state.MemberRevision = revision
		state.UpdatedAtMs = c.cfg.Clock.Now().UnixMilli()
		_ = c.store.SaveGroupState(ctx, state)
	}
}

func (c *Client) removeVisibleGroup(ctx context.Context, groupID string) error {
	groups, err := c.store.LoadVisibleGroups(ctx)
	if err != nil {
		return err
	}
	out := groups[:0]
	for _, g := range groups {
		if g.GroupID != groupID {
			out = append(out, g)
		}
	}
	return c.store.SaveVisibleGroups(ctx, out)
}

// refreshGroupState re-reads one group projection without requiring a
// controller proof (it is an automatic membership check).
func (c *Client) refreshGroupState(ctx context.Context, groupID string) {
	if !IsVirtualGroupID(groupID) {
		return
	}
	raw, err := c.internalCall(ctx, OpGetVirtualGroup, map[string]any{"groupId": groupID})
	if err != nil {
		// Not fatal: the provisional state stays in place.
		return
	}
	if g, derr := decodeGroup(raw); derr == nil {
		if err := c.cacheGroupContext(ctx, g); err != nil {
			c.reportError(err)
		}
	}
}

// refreshVisibleGroups lists visible groups through an automatic sync call
// and replaces the persisted list. closing/closed groups are never persisted
// as visible.
func (c *Client) refreshVisibleGroups(ctx context.Context) error {
	// 全量目录属于同一连接代际；重连后不得把两次扫描拼成一个完整名单。
	c.mu.Lock()
	gen := c.groupLink
	c.mu.Unlock()
	checkGeneration := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		c.mu.Lock()
		current := !c.closed && gen != nil && c.groupLink == gen
		c.mu.Unlock()
		if !current || gen.ctx.Err() != nil {
			return context.Canceled
		}
		return nil
	}
	var groups []VisibleGroup
	var projections []VirtualGroup
	cursor := ""
	seen := make(map[string]bool)
	// 20页是单轮让行预算，不是账号的群数量上限。全量模式必须继续沿游标读取，
	// 否则超过1000群的账号会反复从第一页开始，永远无法完成初始化。
	for page := 0; ; page++ {
		if err := checkGeneration(); err != nil {
			return err
		}
		if page > 0 && page%20 == 0 {
			// 有界串行分页之间让出调度；Close/断线/调用预算仍能中断，不创建新协程。
			if err := c.sleep(ctx, time.Millisecond); err != nil {
				return err
			}
		}
		// 群目录分页与消息页大小分离，不能因消息首批20条将目录也拆成过多往返。
		body := map[string]any{"limit": MemberListDefaultLimit}
		if cursor != "" {
			body["cursor"] = cursor
		}
		raw, err := c.internalCall(ctx, OpListVirtualGroups, body)
		if err != nil {
			return err
		}
		if err := checkGeneration(); err != nil {
			return err
		}
		decoded, derr := decodeGroupList(raw)
		if derr != nil {
			return derr
		}
		for i := range decoded.Groups {
			g := decoded.Groups[i]
			if g.Status == GroupStatusClosing || g.Status == GroupStatusClosed {
				continue
			}
			projections = append(projections, g)
			groups = append(groups, VisibleGroup{
				ControllerUserID:     g.ControllerUserID,
				JoinedAtMs:           g.JoinedAtMs,
				GroupID:              g.GroupID,
				ConversationID:       g.ConversationID,
				ConversationIDIm:     g.ConversationIDIm,
				Status:               g.Status,
				MemberRevision:       g.MemberRevision,
				MembershipGeneration: g.MembershipGeneration,
				JoinedAfterSeq:       g.JoinedAfterSeq,
				PersistedSeq:         g.PersistedSeq,
				GroupName:            g.GroupName,
				FaceURL:              g.FaceURL,
				CreatedAtMs:          g.CreatedAtMs, LastMessageAtMs: g.LastMessageAtMs, ActivityAtMs: g.ActivityAtMs,
			})
		}
		if decoded.NextCursor == "" {
			break
		}
		if seen[decoded.NextCursor] || decoded.NextCursor == cursor {
			return newError(CodeInternal, "visible group pagination made no progress")
		}
		seen[decoded.NextCursor] = true
		cursor = decoded.NextCursor
	}
	if err := checkGeneration(); err != nil {
		return err
	}
	for i := range projections {
		if err := checkGeneration(); err != nil {
			return err
		}
		if err := c.cacheGroupContext(ctx, &projections[i]); err != nil {
			return err
		}
	}
	if err := checkGeneration(); err != nil {
		return err
	}
	if err := c.store.SaveVisibleGroups(ctx, groups); err != nil {
		return newError(CodeInternal, "saving the visible group list failed").WithCause(err)
	}
	return nil
}

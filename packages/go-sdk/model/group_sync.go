package model

// GroupSyncState表示某个群在当前SDK中的恢复状态；不等同服务端群已创建状态。
type GroupSyncState struct {
	GroupID              string `json:"groupId"`
	ConversationID       string `json:"conversationId"`
	ControllerUserID     string `json:"controllerUserId"`
	GroupName            string `json:"groupName"`
	MembershipGeneration uint64 `json:"membershipGeneration"`
	State                string `json:"state"`
	TargetSeq            string `json:"targetSeq"`
	ReceivedSeq          string `json:"receivedSeq"`
	AppliedSeq           string `json:"appliedSeq"`
	HasUpdates           bool   `json:"hasUpdates"`
	ErrorCode            string `json:"errorCode,omitempty"`
}

// GroupDirectoryQuery 查询服务器群目录的一页。ConversationID 是 AG 原始会话
// ID，不是 agc_；它不会触发消息同步或历史拉取。
type GroupDirectoryQuery struct {
	RuntimeID                  string `json:"runtimeId"`
	ConversationID             string `json:"conversationId,omitempty"`
	ControllerClientInstanceID string `json:"controllerClientInstanceId,omitempty"`
	Cursor                     string `json:"cursor,omitempty"`
	Limit                      int    `json:"limit,omitempty"`
}

// Group 是服务器目录中的群元数据；不等同本地消息已就绪。
type Group struct {
	RuntimeID            string `json:"runtimeId,omitempty"` // 仅在当前已授权目录中唯一关联时提供。
	GroupID              string `json:"groupId"`
	ConversationID       string `json:"conversationId"`
	ConversationIDIm     string `json:"conversationIdIm"`
	ControllerUserID     string `json:"controllerUserId"`
	GroupName            string `json:"groupName"`
	FaceURL              string `json:"faceURL"`
	Status               string `json:"status"`
	MembershipGeneration uint64 `json:"membershipGeneration"`
	MemberRevision       uint64 `json:"memberRevision"`
	JoinedAtMs           int64  `json:"joinedAtMs"`
}

// GroupDirectoryPage 是一页服务器目录；HasMore 与 NextCursor 分开表达。
type GroupDirectoryPage struct {
	Groups     []Group `json:"groups"`
	NextCursor string         `json:"nextCursor"`
	HasMore    bool           `json:"hasMore"`
}

// GroupRef 显式指定一个群执行消息同步，不经过会话 ID 猜测。
type GroupRef struct {
	RuntimeID string `json:"runtimeId"`
	GroupID   string `json:"groupId"`
}

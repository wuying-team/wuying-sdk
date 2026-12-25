package agmessage

import "time"

// Frozen agmsg/v1 namespace values. They mirror test/agmsg/protocol/CONTRACT.md
// and the IM repository's pkg/common/agmsgconst/constants.go byte for byte.
// The SDK module must not import that server package (it is a different Go
// module), so the values are duplicated here and pinned by the golden vectors
// under testdata/agmsg. Any change must update CONTRACT.md, agmsgconst, this
// file and the three SDK golden sets together.
const (
	// ProtocolVersion is the only accepted hello/welcome version.
	ProtocolVersion = 1
	// CapabilityVirtualGroup is the only negotiated capability.
	CapabilityVirtualGroup = "virtual_group_v1"
	// WSPath is the virtual-group message WebSocket endpoint path.
	WSPath = "/agmsg/v1/ws"

	// GroupIDPrefix and ConversationIDPrefix are the reserved ID prefixes.
	GroupIDPrefix        = "agv_"
	ConversationIDPrefix = "agc_"

	// GroupType and ConversationType are the virtual-group logical types.
	GroupType        = 1002
	ConversationType = 1002
)

// Limits frozen by the contract.
const (
	// MaxDataBytes is the canonical-JSON UTF-8 byte limit of one data value.
	MaxDataBytes = 262144
	// DefaultPublishDataBytes is the safe default publish cap until 256k_v1 is negotiated and enabled.
	DefaultPublishDataBytes = 32768
	// MaxFrameBytes is the encoded frame limit.
	MaxFrameBytes = 524288
	// MaxJSONDepth is the maximum container nesting including the frame.
	MaxJSONDepth = 64
	// MaxRequestIDBytes bounds frameId/clientMessageId strings.
	MaxRequestIDBytes = 128
	// MaxClientMessageIDBytes bounds a clientMessageId.
	MaxClientMessageIDBytes = 128

	// HistoryPageDefaultLimit is the history page size when none is given.
	HistoryPageDefaultLimit = 20
	// HistoryPageMaxLimit is the largest accepted history page size.
	HistoryPageMaxLimit = 500
	// MemberListDefaultLimit is the member page size when none is given.
	MemberListDefaultLimit = 50
	// MemberListMaxLimit is the largest accepted member page size.
	MemberListMaxLimit = 200
)

// Optional capability negotiation constants shared with the IM Gateway.
const (
	DrainModeV1                    = "v1"
	StreamBatchModeOrderedV1       = "ordered_v1"
	OpStreamBatchPublishV1         = "stream_batch_publish_v1"
	DataLimitMode256KV1            = "256k_v1"
	DurableBatchLegacyMaxBytes     = 192 * 1024
	DurableBatchMaxBytes           = 480 * 1024
	StreamBatchMaxItems            = 32
	StreamBatchLegacyCutoffBytes   = 160 * 1024
	StreamBatchExpandedCutoffBytes = 448 * 1024
	defaultDrainJitterMinMs        = 200
	defaultDrainJitterMaxMs        = 3000
	shortDisconnectSyncThreshold   = 15 * time.Second
	deferredFullSyncMinDelay       = 15 * time.Second
	deferredFullSyncMaxDelay       = 45 * time.Second
	streamTailSilenceProbeAfter    = 8 * time.Second
)

// Timing constants frozen by agmsgconst.
const (
	// HelloWait bounds waiting for the welcome frame after hello.
	HelloWait = 5 * time.Second
	// HeartbeatInterval is the ping period.
	HeartbeatInterval = 15 * time.Second
	// PresenceLease is the maximum inbound silence before the link is dead.
	PresenceLease = 45 * time.Second
	// WriteTimeout bounds one frame write.
	WriteTimeout = 5 * time.Second
	// OutboundQueueFrames bounds the single-writer queue.
	OutboundQueueFrames = 128
	// OutboundQueueBytes bounds the single-writer queue in bytes.
	OutboundQueueBytes = 4 << 20
	// MaxOutstandingPerConn bounds pending frame waiters per connection.
	MaxOutstandingPerConn = 64
)

// RunForm values select SDK behavior. They are declared by the business side
// and are not an authority proof.
const (
	RunFormWeb          = "web"
	RunFormAgentGateway = "agent_gateway"
	RunFormMindCenter   = "mindcenter"
)

// Delivery classes.
const (
	DeliveryClassDurable   = "durable"
	DeliveryClassTransient = "transient"
)

// Group ag_state values.
const (
	GroupStatusPreparing = "preparing"
	GroupStatusReady     = "ready"
	GroupStatusClosing   = "closing"
	GroupStatusClosed    = "closed"
)

// Management call operations (CONTRACT.md §2.6).
const (
	OpCreateVirtualGroup = "create_virtual_group"
	OpGetVirtualGroup    = "get_virtual_group"
	OpListVirtualGroups  = "list_virtual_groups"
	// 只读最近群操作，与旧OpListVirtualGroups的ID游标列群并存。
	OpListRecentVirtualGroups = "list_recent_virtual_groups"
	// 目录分页/批量/增量变化（group-directory 2026-10-19 冻结）。
	OpResolveVirtualGroupV1 = "resolve_virtual_group_v1"
	OpListVirtualGroupsV1   = "list_virtual_groups_v1"
	OpGetVirtualGroupsV1    = "get_virtual_groups_v1"
	OpListGroupChangesV1    = "list_group_changes_v1"
	OpAddMembers            = "add_members"
	OpRemoveMembers         = "remove_members"
	OpListMembers           = "list_members"
	OpUpdateProfile         = "update_profile"
	OpClose                 = "close"
	// OpAuditClosedHistory is the owner-only independent audit of a closed
	// group. It is not part of the Web surface.
	OpAuditClosedHistory = "audit_closed_history"

	// 流式重放只读操作（与 contract 2026-10-16 冻结）；沿原 call/call_result。
	OpStreamList    = "stream_list"
	OpStreamState   = "stream_state"
	OpStreamHistory = "stream_history"
)

// 流式重放（replay_v1）协商、相位与状态值。
const (
	// StreamModeReplayV1 is the only optional stream negotiation value.
	StreamModeReplayV1 = "replay_v1"

	// StreamPhaseStart/Delta/End are the frozen packet phases.
	StreamPhaseStart = "start"
	StreamPhaseDelta = "delta"
	StreamPhaseEnd   = "end"

	// StreamStatus* are the frozen stream states returned by stream_state /
	// stream_list / stream_history. An expired stream without retained
	// evidence is only not_found, never a fabricated "expired".
	StreamStatusActive    = "active"
	StreamStatusClosing   = "closing"
	StreamStatusClosed    = "closed"
	StreamStatusTruncated = "truncated"
	StreamStatusNotFound  = "not_found"
)

// 流式重放限制（与 contract 2026-10-16 冻结）。
const (
	// MaxStreamIDBytes bounds a stream id string.
	MaxStreamIDBytes = 128
	// MaxStreamPackets is the server-side Redis retention (replay) window of
	// one stream, NOT a sending budget: a stream may exceed it and the oldest
	// packets simply fall out of the replayable window. The SDK enforces no
	// lifetime packet cap.
	MaxStreamPackets = 2000
	// MaxStreamBytes is the server-side Redis retention (replay) window in
	// canonical data bytes of one stream, NOT a sending budget; see
	// MaxStreamPackets.
	MaxStreamBytes = 8 << 20
	// StreamSafetyMaxSeq is the largest allowed stream seq (2^53-1); it is the
	// only bound on send-side seq allocation.
	StreamSafetyMaxSeq = 9007199254740991
	// StreamListDefaultLimit is the stream_list page size when none is given.
	StreamListDefaultLimit = 50
	// StreamListMaxLimit is the largest accepted stream_list page size.
	StreamListMaxLimit = 100
	// StreamHistoryDefaultMaxRecords is the stream_history page size default.
	StreamHistoryDefaultMaxRecords = 50
	// StreamHistoryMaxRecords is the largest accepted stream_history page.
	StreamHistoryMaxRecords = 100
)

// StreamIdleTTL is the frozen idle lifetime after which a stream is expired
// and may be dropped; it also bounds the lifetime of idle local per-stream
// send locks (the durable send state itself is owned by the store).
const StreamIdleTTL = time.Hour

// IsVirtualGroupID reports whether the ID claims the reserved group namespace.
func IsVirtualGroupID(groupID string) bool {
	return len(groupID) > len(GroupIDPrefix) && groupID[:len(GroupIDPrefix)] == GroupIDPrefix
}

// IsVirtualConversationID reports whether the ID claims the reserved
// conversation namespace.
func IsVirtualConversationID(conversationID string) bool {
	return len(conversationID) > len(ConversationIDPrefix) && conversationID[:len(ConversationIDPrefix)] == ConversationIDPrefix
}

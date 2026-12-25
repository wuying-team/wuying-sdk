package agmessage

import (
	"context"
	"encoding/json"
)

// AtomicInstanceIDStore is the mandatory atomic identity capability of a
// MessageStateStore. The client refuses to connect when the injected store
// does not implement it: generating a fresh id per process start would let a
// restarted client silently take over a different install identity. The store
// must get-or-create under one transaction and return the SAME id on every
// later restart.
type AtomicInstanceIDStore interface {
	GetOrCreateClientInstanceID(ctx context.Context) (string, error)
}

// GroupState is the persistent per-group synchronization state owned by the
// store. Cursors (receivedSeq/appliedSeq) are NOT duplicated here; they are
// owned by the atomic store methods below.
type GroupState struct {
	JoinedAtMs           int64
	GroupID              string
	ConversationID       string // AG business conversation id
	ConversationIDIm     string // agc_* IM conversation id
	Status               string // preparing|ready|closing|closed
	MemberRevision       uint64
	MembershipGeneration uint64
	JoinedAfterSeq       uint64
	PersistedSeq         uint64 // server ag_persisted_seq watermark
	GroupRevision        uint64
	ProfileRevision      uint64
	GroupName            string
	FaceURL              string
	Introduction         string
	Visible              bool
	UpdatedAtMs          int64
	// 派生排名元数据，与群内连续接收/应用游标分离；已有自定义Store需保留这些字段。
	CreatedAtMs     int64
	LastMessageAtMs int64
	ActivityAtMs    int64
}

// VisibleGroup is one entry of the persisted visible-group list.
type VisibleGroup struct {
	ControllerUserID string
	JoinedAtMs       int64
	// 可见群缓存持有活动时间，但权威群全集仍从旧列群接口发现。
	CreatedAtMs          int64
	LastMessageAtMs      int64
	ActivityAtMs         int64
	GroupID              string
	ConversationID       string
	ConversationIDIm     string
	Status               string
	MemberRevision       uint64
	MembershipGeneration uint64
	JoinedAfterSeq       uint64
	PersistedSeq         uint64
	GroupName            string
	FaceURL              string
}

// DurableRecord is one durable message held in the local inbox. LocalOrigin
// marks a message this client published itself and merged locally from its
// persisted receipt; it is never a faked remote delivery.
type DurableRecord struct {
	GroupID         string
	Seq             uint64
	MessageID       string
	ClientMessageID string
	SenderUserID    string
	Data            json.RawMessage
	DataHash        string
	ReceivedAtMs    int64
	LocalOrigin     bool
}

// AppendResult reports the effect of one atomic AppendDurable transaction.
type AppendResult struct {
	// Duplicate is true when seq was already present with the same hash.
	Duplicate bool
	// Gap is true when receivedSeq could not advance because seq is not the
	// next contiguous value; the record is still durably stored.
	Gap bool
	// ReceivedSeq is the highest contiguous seq after the transaction.
	ReceivedSeq uint64
}

// OutboundEnvelope is the frozen identity of one published client message. It
// is stored before the frame is written and never changes clientMessageId.
type OutboundEnvelope struct {
	// DurableBatchOrder仅用于本地发送恢复，不是群seq；旧未决记录缺此字段时不冒充可有序恢复。
	DurableBatchOrder uint64
	ClientMessageID   string
	GroupID           string
	ConversationID    string
	DeliveryClass     string
	Data              json.RawMessage
	DataHash          string
	CreatedAtMs       int64
	ServerMessageID   string
	// Seq is nil until a durable publish was confirmed persisted.
	Seq       *uint64
	Persisted bool
	Accepted  bool
	// State is the last known publish state (accepted|persisted|unknown).
	State string
	// Stream freezes the replay packet metadata (id/phase/seq/issuedAtMs) of
	// one transient stream packet. It is nil for ordinary publishes and never
	// changes on a retry: the stored seq/issuedAtMs are re-sent verbatim.
	Stream *StreamMeta
}

// MessageStateStore is the business-injected durable state contract. The SDK
// ships no default disk database; production callers provide their own store
// (for example over SQL or a KV service) and tests may use the in-memory fake
// in this package's test files.
//
// Atomicity requirements:
//   - AppendDurable inserts the record AND advances receivedSeq in ONE
//     transaction; receivedSeq only ever advances over a contiguous chain.
//   - MarkApplied advances appliedSeq in ONE transaction with the applied
//     fact.
//   - CleanupGroup atomically removes the group state, inbox, cursors and
//     pending outbound envelopes of one group.
//
// Identity is a separate mandatory capability; see AtomicInstanceIDStore.
type MessageStateStore interface {
	// LoadGroupState returns the group state and whether it existed.
	LoadGroupState(ctx context.Context, groupID string) (GroupState, bool, error)
	// SaveGroupState upserts one group state.
	SaveGroupState(ctx context.Context, state GroupState) error
	// CleanupGroup atomically clears all local state of one group (member
	// removal / close). It must be idempotent.
	CleanupGroup(ctx context.Context, groupID string) error

	// AppendDurable atomically stores one durable record and advances
	// receivedSeq while the chain is contiguous. Re-appending the same seq
	// with the same DataHash is an idempotent Duplicate; the same seq with a
	// different hash is an error.
	AppendDurable(ctx context.Context, rec DurableRecord) (AppendResult, error)
	// LoadDurable returns records with seq > afterSeq in ascending seq order,
	// at most limit records.
	LoadDurable(ctx context.Context, groupID string, afterSeq uint64, limit int) ([]DurableRecord, error)
	// LoadReceivedSeq returns the highest contiguous durable seq written to
	// the local inbox.
	LoadReceivedSeq(ctx context.Context, groupID string) (uint64, error)

	// MarkApplied atomically records that the handler for seq succeeded and
	// advances appliedSeq. It must be monotonic and idempotent.
	MarkApplied(ctx context.Context, groupID string, seq uint64) error
	// LoadAppliedSeq returns the highest contiguous durable seq whose handler
	// succeeded.
	LoadAppliedSeq(ctx context.Context, groupID string) (uint64, error)

	// SaveOutbound stores the immutable publish envelope keyed by
	// clientMessageId.
	SaveOutbound(ctx context.Context, env OutboundEnvelope) error
	// LoadOutbound returns the envelope for one clientMessageId.
	LoadOutbound(ctx context.Context, clientMessageID string) (OutboundEnvelope, bool, error)

	// SaveVisibleGroups replaces the persisted visible-group list.
	SaveVisibleGroups(ctx context.Context, groups []VisibleGroup) error
	// LoadVisibleGroups returns the persisted visible-group list.
	LoadVisibleGroups(ctx context.Context) ([]VisibleGroup, error)
}

// StreamSendState is the durable send-side state of one stream, keyed by
// (groupId, streamId). The store is its only authority: the client keeps no
// in-memory copy, so a restarted process resumes the exact seq allocation,
// the unresolved packet set and the closed/broken lifecycle.
type StreamSendState struct {
	Closing  bool // end已分配后即关闭新包受理，不等待网络回执才阻止后续delta。
	GroupID  string
	StreamID string
	// NextSeq is the next contiguous replay seq to allocate, starting at 1.
	NextSeq uint64
	// Unresolved maps an allocated seq to its clientMessageId while the packet
	// has no definite outcome; an end is refused until it is empty again.
	Unresolved map[uint64]string
	// Ended is set by an accepted end packet: the stream is closed and cannot
	// be reopened with the same id.
	Ended bool
	// Broken is set by a definitely rejected packet: the stream can never
	// complete and a new stream requires a new id.
	Broken bool
}

// StreamPacketOutcome is the definite outcome of one stream packet, settled
// atomically with its outbound envelope.
type StreamPacketOutcome string

const (
	// StreamPacketAccepted means the entry accepted the packet (accepted or
	// internal admission). An accepted end closes the stream.
	StreamPacketAccepted StreamPacketOutcome = "accepted"
	// StreamPacketBroken means the packet was definitely rejected; the stream
	// is sunk and can never complete.
	StreamPacketBroken StreamPacketOutcome = "broken"
)

// AtomicStreamOutboxStore is the optional store capability required to publish
// transient stream packets. The legacy MessageStateStore contract is
// unchanged: a store without this capability still publishes ordinary
// durable/transient messages, and only a stream publish fails closed — before
// any frame is written.
//
// Atomicity requirements (envelope store and stream state must not be able to
// diverge):
//   - BeginStreamPacket allocates the next contiguous replay seq, freezes it
//     (with issuedAtMs) into the envelope's Stream metadata, and persists BOTH
//     the outbound envelope and the updated stream state (advanced NextSeq,
//     the packet registered as unresolved) in ONE transaction. It refuses —
//     without consuming a seq — a start that is not the first packet, a
//     delta/end that never started, any packet of an ended or broken stream,
//     an end while earlier packets are still unresolved, and a seq beyond
//     StreamSafetyMaxSeq. Re-beginning an already stored identical packet is
//     idempotent and returns the stored envelope unchanged.
//   - SettleStreamPacket persists the updated envelope and the stream state in
//     ONE transaction: the packet is no longer unresolved, an accepted end
//     sets Ended and a definite rejection sets Broken. It is idempotent.
//   - LoadStreamSendState reads the state; ok=false means the stream never
//     started (or the state was cleaned up with its group).
//
// The 2000-packet / 8 MiB limits are the server-side Redis retention window of
// the replay cache, NOT a sending budget: the store must not cap the stream
// lifetime by them. Only StreamSafetyMaxSeq bounds seq allocation.
type AtomicStreamOutboxStore interface {
	BeginStreamPacket(ctx context.Context, groupID string, env OutboundEnvelope, send StreamSend, issuedAtMs int64) (OutboundEnvelope, error)
	SettleStreamPacket(ctx context.Context, groupID, streamID string, seq uint64, outcome StreamPacketOutcome, env OutboundEnvelope) error
	LoadStreamSendState(ctx context.Context, groupID, streamID string) (StreamSendState, bool, error)
}

// AtomicStreamBatchOutboxStore is an optional extension of AtomicStreamOutboxStore
// that allocates and settles a contiguous batch of stream packets (including a
// trailing end packet) in a single atomic transaction. Stores that do not
// implement this interface remain fully supported: streamBatchSender flushes
// earlier packets and settles Unresolved before sending end alone.
type AtomicStreamBatchOutboxStore interface {
	AtomicStreamOutboxStore
	BeginStreamBatch(ctx context.Context, groupID string, envs []OutboundEnvelope, sends []StreamSend, issuedAtMs int64) ([]OutboundEnvelope, error)
	SettleStreamBatch(ctx context.Context, groupID, streamID string, outcome StreamPacketOutcome, envs []OutboundEnvelope) error
}

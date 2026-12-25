package agmessage

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"sync"
)

// ---------------------------------------------------------------------------
// Public stream types
// ---------------------------------------------------------------------------

// StreamMeta is the frozen metadata of one transient stream replay packet
// ({id,phase,seq,issuedAtMs}). id/phase are supplied by the caller; the SDK
// fills the contiguous seq and the issuedAtMs millisecond stamp once and
// re-sends them unchanged on a retry.
type StreamMeta struct {
	ID string
	// Phase is start, delta or end.
	Phase string
	// Seq is the per-stream replay sequence starting at 1; the first packet of
	// a stream is always phase=start with seq=1.
	Seq uint64
	// SeqString preserves the exact decimal wire form of Seq.
	SeqString string
	// IssuedAtMs is the SDK-filled packet issuance time in milliseconds.
	IssuedAtMs int64
}

// StreamSend is the caller-supplied part of one stream packet: AG passes the
// stream id and the phase; the SDK assigns seq and issuedAtMs.
type StreamSend struct {
	ID    string
	Phase string
}

// StreamEvent is one opaque stream delivery handed to SubscribeStreamEvents. The data
// stays exactly as delivered: the SDK never interprets stream business
// bodies, and the event is never written to the durable inbox or used to
// advance any cursor.
type StreamEvent struct {
	Type            string // packet或lifecycle；lifecycle不携带业务正文。
	Status          string
	GroupID         string
	SenderUserID    string
	MessageID       string
	ClientMessageID string
	Data            json.RawMessage
	Stream          StreamMeta
}

// StreamHandler processes stream deliveries in per-group FIFO order, after the
// original transient handler saw the same message. Its error is reported
// locally; stream messages are never replayed from the durable inbox.
type StreamHandler func(ctx context.Context, event StreamEvent) error

// StreamInfo is one stream state projection returned by the read operations.
type StreamInfo struct {
	GroupID      string
	SenderUserID string
	StreamID     string
	// Status is active, closing, closed, truncated or not_found.
	Status      string
	MinSeq      uint64
	MaxSeq      uint64
	UpdatedAtMs int64
	ExpiresAtMs int64
}

// StreamListPage is one page of StreamList.
type StreamListPage struct {
	Streams    []StreamInfo
	NextCursor string
}

// StreamRecord is one replayed packet of StreamHistory. Data is the opaque
// packet body exactly as stored; Raw preserves the whole delivery-shaped
// record (including the nested stream metadata) exactly as the service
// returned it.
type StreamRecord struct {
	GroupID         string
	StreamID        string
	MessageID       string
	ClientMessageID string
	SenderUserID    string
	Seq             uint64
	Phase           string
	IssuedAtMs      int64
	Data            json.RawMessage
	// Raw is the full record object as returned, byte for byte.
	Raw json.RawMessage
}

// StreamHistoryPage is one page of StreamHistory. Status truncated with no
// records means the requested afterSeq fell below the retained window; the
// SDK never fabricates skipped rows.
type StreamHistoryPage struct {
	StreamInfo
	Records      []StreamRecord
	NextAfterSeq uint64
	More         bool
}

// SubscribeStreamEvents registers the single opaque stream outlet and returns its
// unsubscribe function. The original transient handler still receives the
// same deliveries; this outlet exists so a business layer can consume raw
// stream packets without handing them to an AG body parser. A second
// registration fails explicitly.
func (c *Client) SubscribeStreamEvents(handler StreamHandler) (func(), error) {
	if err := c.requireReception(); err != nil {
		return nil, err
	}
	if handler == nil {
		return nil, newError(CodeInvalidArgument, "SubscribeStreamEvents requires a non-nil handler")
	}
	c.handlerMu.Lock()
	if c.streamHandler != nil {
		c.handlerMu.Unlock()
		return nil, newError(CodeConflict, "a stream handler is already registered")
	}
	c.streamHandler = handler
	c.handlerMu.Unlock()
	c.inbound.wakeAll()
	return func() {
		c.handlerMu.Lock()
		if c.streamHandler != nil {
			c.streamHandler = nil
		}
		c.handlerMu.Unlock()
	}, nil
}

// OnStreamEvent is a backward-compatible alias for SubscribeStreamEvents kept
// for hosts that probe stream capability via runtime interface assertions.
//
// Deprecated: Use SubscribeStreamEvents.
func (c *Client) OnStreamEvent(handler StreamHandler) (func(), error) {
	return c.SubscribeStreamEvents(handler)
}

func (c *Client) streamHandlerFn() StreamHandler {
	c.handlerMu.Lock()
	defer c.handlerMu.Unlock()
	return c.streamHandler
}

func invokeStream(ctx context.Context, handler StreamHandler, msg TransientMessage) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = newError(CodeInternal, "stream handler panicked")
		}
	}()
	return handler(ctx, StreamEvent{
		Type:            "packet",
		GroupID:         msg.GroupID,
		SenderUserID:    msg.SenderUserID,
		MessageID:       msg.MessageID,
		ClientMessageID: msg.ClientMessageID,
		Data:            msg.Data,
		Stream:          *msg.Stream,
	})
}

func validStreamStatus(status string) bool {
	switch status {
	case StreamStatusActive, StreamStatusClosing, StreamStatusClosed, StreamStatusTruncated, StreamStatusNotFound:
		return true
	}
	return false
}

// ---------------------------------------------------------------------------
// Read operations (read-only call operations)
// ---------------------------------------------------------------------------

// StreamList lists the streams of one virtual group visible to the current
// member within the retained window.
func (c *Client) StreamList(ctx context.Context, groupID, cursor string, limit int) (*StreamListPage, error) {
	if !IsVirtualGroupID(groupID) {
		return nil, newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	if limit == 0 {
		limit = StreamListDefaultLimit
	}
	if limit < 1 || limit > StreamListMaxLimit {
		return nil, newError(CodeInvalidArgument, "limit must be within [1,%d]", StreamListMaxLimit)
	}
	body := map[string]any{"groupId": groupID, "limit": limit}
	if cursor != "" {
		body["cursor"] = cursor
	}
	raw, err := c.managementCall(ctx, OpStreamList, body, false)
	if err != nil {
		return nil, err
	}
	var wire struct {
		Streams    []streamStateWire `json:"streams"`
		NextCursor string            `json:"nextCursor"`
	}
	if derr := json.Unmarshal(raw, &wire); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	page := &StreamListPage{NextCursor: wire.NextCursor}
	for i := range wire.Streams {
		w := &wire.Streams[i]
		if w.StreamID == "" || w.SenderUserID == "" {
			return nil, newError(CodeInvalidArgument, "call_result carried a stream state without streamId or senderUserId")
		}
		info, derr := streamInfoFromWire(w.GroupID, w.SenderUserID, w.StreamID, w.Status, w.MinSeq, w.MaxSeq, w.UpdatedAtMs, w.ExpiresAtMs)
		if derr != nil {
			return nil, derr
		}
		if info.GroupID == "" {
			info.GroupID = groupID
		}
		page.Streams = append(page.Streams, info)
	}
	return page, nil
}

// StreamState answers the retained state of one stream of one sender.
func (c *Client) StreamState(ctx context.Context, groupID, senderUserID, streamID string) (*StreamInfo, error) {
	if err := validateStreamLookup(groupID, senderUserID, streamID); err != nil {
		return nil, err
	}
	raw, err := c.managementCall(ctx, OpStreamState, map[string]any{
		"groupId":      groupID,
		"senderUserId": senderUserID,
		"streamId":     streamID,
	}, false)
	if err != nil {
		return nil, err
	}
	var wire streamStateWire
	if derr := json.Unmarshal(raw, &wire); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	info, derr := streamInfoFromWire(wire.GroupID, wire.SenderUserID, wire.StreamID, wire.Status, wire.MinSeq, wire.MaxSeq, wire.UpdatedAtMs, wire.ExpiresAtMs)
	if derr != nil {
		return nil, derr
	}
	if info.GroupID == "" {
		info.GroupID = groupID
	}
	if info.SenderUserID == "" {
		info.SenderUserID = senderUserID
	}
	if info.StreamID == "" {
		info.StreamID = streamID
	}
	return &info, nil
}

// StreamHistory reads a replayed window of one stream. afterSeq is the last
// already-seen replay seq; a reply whose status is truncated with no records
// means the requested point fell below the retained window and must not be
// treated as an empty history.
func (c *Client) StreamHistory(ctx context.Context, groupID, senderUserID, streamID string, afterSeq uint64, maxRecords int) (*StreamHistoryPage, error) {
	if err := validateStreamLookup(groupID, senderUserID, streamID); err != nil {
		return nil, err
	}
	if maxRecords == 0 {
		maxRecords = StreamHistoryDefaultMaxRecords
	}
	if maxRecords < 1 || maxRecords > StreamHistoryMaxRecords {
		return nil, newError(CodeInvalidArgument, "maxRecords must be within [1,%d]", StreamHistoryMaxRecords)
	}
	raw, err := c.managementCall(ctx, OpStreamHistory, map[string]any{
		"groupId":      groupID,
		"senderUserId": senderUserID,
		"streamId":     streamID,
		"afterSeq":     strconv.FormatUint(afterSeq, 10),
		"maxRecords":   maxRecords,
	}, false)
	if err != nil {
		return nil, err
	}
	var wire streamHistoryWire
	if derr := json.Unmarshal(raw, &wire); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	info, derr := streamInfoFromWire(wire.GroupID, wire.SenderUserID, wire.StreamID, wire.Status, wire.MinSeq, wire.MaxSeq, wire.UpdatedAtMs, wire.ExpiresAtMs)
	if derr != nil {
		return nil, derr
	}
	if info.GroupID == "" {
		info.GroupID = groupID
	}
	if info.SenderUserID == "" {
		info.SenderUserID = senderUserID
	}
	if info.StreamID == "" {
		info.StreamID = streamID
	}
	page := &StreamHistoryPage{StreamInfo: info, More: wire.More}
	page.NextAfterSeq, _ = decodeSeqValue(wire.NextAfterSeq)
	for i := range wire.Records {
		rec, rerr := streamRecordFromWire(&wire.Records[i])
		if rerr != nil {
			return nil, rerr
		}
		page.Records = append(page.Records, rec)
	}
	if err := validateStreamPage(page, groupID, senderUserID, streamID, afterSeq); err != nil {
		return nil, err
	}
	return page, nil
}

func validateStreamLookup(groupID, senderUserID, streamID string) *AGMessageError {
	if !IsVirtualGroupID(groupID) {
		return newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	if senderUserID == "" || len(senderUserID) > 128 {
		return newError(CodeInvalidArgument, "senderUserId is required")
	}
	if !streamIDPattern.MatchString(streamID) {
		return newError(CodeInvalidArgument, "streamId must match [A-Za-z0-9._:-]{1,128}")
	}
	return nil
}

type streamStateWire struct {
	GroupID      string          `json:"groupId"`
	SenderUserID string          `json:"senderUserId"`
	StreamID     string          `json:"streamId"`
	Status       string          `json:"status"`
	MinSeq       json.RawMessage `json:"minSeq"`
	MaxSeq       json.RawMessage `json:"maxSeq"`
	UpdatedAtMs  int64           `json:"updatedAtMs"`
	ExpiresAtMs  int64           `json:"expiresAtMs"`
}

type streamHistoryWire struct {
	GroupID      string                    `json:"groupId"`
	SenderUserID string                    `json:"senderUserId"`
	StreamID     string                    `json:"streamId"`
	Status       string                    `json:"status"`
	MinSeq       json.RawMessage           `json:"minSeq"`
	MaxSeq       json.RawMessage           `json:"maxSeq"`
	UpdatedAtMs  int64                     `json:"updatedAtMs"`
	ExpiresAtMs  int64                     `json:"expiresAtMs"`
	Records      []streamHistoryRecordWire `json:"records"`
	NextAfterSeq json.RawMessage           `json:"nextAfterSeq"`
	More         bool                      `json:"more"`
}

type streamHistoryRecordWire struct {
	MessageID       string          `json:"messageId"`
	ClientMessageID string          `json:"clientMessageId"`
	SenderUserID    string          `json:"senderUserId"`
	Seq             json.RawMessage `json:"seq"`
	Data            json.RawMessage `json:"data"`
	Stream          *streamMetaWire `json:"stream"`

	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON keeps the whole record object alongside the typed fields so a
// replay record is handed out as the full delivery frame it was.
func (w *streamHistoryRecordWire) UnmarshalJSON(raw []byte) error {
	type wireAlias streamHistoryRecordWire
	var a wireAlias
	if err := json.Unmarshal(raw, &a); err != nil {
		return err
	}
	*w = streamHistoryRecordWire(a)
	w.Raw = append(json.RawMessage(nil), raw...)
	return nil
}

type streamMetaWire struct {
	ID         string          `json:"id"`
	Phase      string          `json:"phase"`
	Seq        json.RawMessage `json:"seq"`
	IssuedAtMs int64           `json:"issuedAtMs"`
}

func streamInfoFromWire(groupID, senderUserID, streamID, status string, minSeq, maxSeq json.RawMessage, updatedAtMs, expiresAtMs int64) (StreamInfo, *AGMessageError) {
	if !validStreamStatus(status) {
		return StreamInfo{}, newError(CodeInvalidArgument, "call_result carried an unknown stream status")
	}
	info := StreamInfo{
		GroupID:      groupID,
		SenderUserID: senderUserID,
		StreamID:     streamID,
		Status:       status,
		UpdatedAtMs:  updatedAtMs,
		ExpiresAtMs:  expiresAtMs,
	}
	var minOK, maxOK bool
	info.MinSeq, minOK = decodeSeqValue(minSeq)
	info.MaxSeq, maxOK = decodeSeqValue(maxSeq)
	if !minOK || !maxOK || info.MinSeq > info.MaxSeq || info.MaxSeq > StreamSafetyMaxSeq {
		return StreamInfo{}, newError(CodeInvalidArgument, "invalid stream sequence bounds")
	}
	return info, nil
}

func streamRecordFromWire(w *streamHistoryRecordWire) (StreamRecord, *AGMessageError) {
	f, err := decodeFrame(w.Raw, DirectionInbound)
	if err != nil {
		return StreamRecord{}, err
	}
	if f.Type != frameDelivery {
		return StreamRecord{}, newError(CodeInvalidArgument, "history record must be delivery")
	}
	d, err := parseDeliveryFrame(f)
	if err != nil {
		return StreamRecord{}, err
	}
	if d.DeliveryClass != DeliveryClassTransient || d.Stream == nil {
		return StreamRecord{}, newError(CodeInvalidArgument, "history record must be stream delivery")
	}
	rec := StreamRecord{
		GroupID: d.GroupID, StreamID: d.Stream.ID,
		MessageID:       w.MessageID,
		ClientMessageID: w.ClientMessageID,
		SenderUserID:    w.SenderUserID,
		Data:            w.Data,
		Raw:             w.Raw,
	}
	if len(rec.Data) == 0 {
		return StreamRecord{}, newError(CodeInvalidArgument, "stream history record carries no data")
	}
	var hasSeq bool
	if w.Stream != nil {
		rec.Phase = w.Stream.Phase
		rec.IssuedAtMs = w.Stream.IssuedAtMs
		rec.Seq, hasSeq = decodeSeqValue(w.Stream.Seq)
	}
	if !hasSeq {
		rec.Seq, hasSeq = decodeSeqValue(w.Seq)
	}
	if !hasSeq || rec.Seq == 0 {
		return StreamRecord{}, newError(CodeInvalidArgument, "stream history record carries no replay seq")
	}
	return rec, nil
}

// decodeSeqValue accepts the frozen decimal-string seq form and, defensively,
// a plain JSON integer of the same safe range. Everything else decodes as
// "not set".
func decodeSeqValue(raw json.RawMessage) (uint64, bool) {
	if len(raw) == 0 {
		return 0, false
	}
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return 0, false
	}
	if s[0] == '"' {
		var str string
		if err := json.Unmarshal(raw, &str); err != nil || str == "" {
			return 0, false
		}
		s = str
	}
	v, err := strconv.ParseUint(s, 10, 64)
	if err != nil || v > StreamSafetyMaxSeq || strconv.FormatUint(v, 10) != s {
		return 0, false
	}
	return v, true
}

// ---------------------------------------------------------------------------
// Send-side per-stream locks
// ---------------------------------------------------------------------------

// streamSendLocks serializes only overlapping send calls. Sequence allocation,
// unresolved packets and terminal state belong to AtomicStreamOutboxStore, so
// an idle lock needs no replay TTL. Count holders AND waiters before releasing
// the registry mutex; otherwise a new call could create a second lock while an
// older waiter still holds the first entry.
type streamSendLocks struct {
	mu    sync.Mutex
	locks map[string]*streamSendLock
}

type streamSendLock struct {
	key   string
	token chan struct{}
	refs  int // guarded by streamSendLocks.mu
}

func newStreamSendLocks(_ Clock) *streamSendLocks {
	return &streamSendLocks{locks: make(map[string]*streamSendLock)}
}

// Waiting allocates no SDK goroutine and ends with the caller or connection.
// The transport's existing outstanding-request and frame-size budgets remain
// independent of the number of stream IDs previously used by this client.
func (l *streamSendLocks) acquire(ctx context.Context, connectionDone <-chan struct{}, groupID, streamID string) (*streamSendLock, *AGMessageError) {
	if err := streamWaitError(ctx, connectionDone); err != nil {
		return nil, err
	}
	key := groupID + "\x00" + streamID
	l.mu.Lock()
	e := l.locks[key]
	if e == nil {
		e = &streamSendLock{key: key, token: make(chan struct{}, 1)}
		e.token <- struct{}{}
		l.locks[key] = e
	}
	e.refs++
	l.mu.Unlock()
	select {
	case <-ctx.Done():
		l.unref(e)
		return nil, newError(CodeInternal, "stream send wait ended").WithCause(ctx.Err())
	case <-connectionDone:
		l.unref(e)
		return nil, newError(CodeInternal, "stream send connection ended while waiting").WithCause(context.Canceled)
	case <-e.token:
		// Cancellation can race an available token. Never freeze an envelope
		// or allocate a sequence for a call whose wait is already cancelled.
		if err := streamWaitError(ctx, connectionDone); err != nil {
			l.release(e)
			return nil, err
		}
		return e, nil
	}
}

func streamWaitError(ctx context.Context, connectionDone <-chan struct{}) *AGMessageError {
	if err := ctx.Err(); err != nil {
		return newError(CodeInternal, "stream send wait ended").WithCause(err)
	}
	select {
	case <-connectionDone:
		return newError(CodeInternal, "stream send connection ended while waiting").WithCause(context.Canceled)
	default:
		return nil
	}
}

func (l *streamSendLocks) release(e *streamSendLock) {
	e.token <- struct{}{}
	l.unref(e)
}

func (l *streamSendLocks) unref(e *streamSendLock) {
	l.mu.Lock()
	e.refs--
	if e.refs == 0 && l.locks[e.key] == e {
		delete(l.locks, e.key)
	}
	l.mu.Unlock()
}

// validateStreamSendArg validates the caller-supplied part of a stream packet.
func validateStreamSendArg(send *StreamMeta) *AGMessageError {
	if !streamIDPattern.MatchString(send.ID) {
		return newError(CodeInvalidArgument, "stream id must match [A-Za-z0-9._:-]{1,128}")
	}
	switch send.Phase {
	case StreamPhaseStart, StreamPhaseDelta, StreamPhaseEnd:
	default:
		return newError(CodeInvalidArgument, "stream phase must be start, delta or end")
	}
	return nil
}

// streamEchoMatches reports whether a publish_result stream echo mirrors the
// frozen request metadata. The echo is optional on the wire; when present it
// must never disagree with what was sent.
func streamEchoMatches(sent, echo *StreamMeta) bool {
	if sent == nil || echo == nil {
		return false
	}
	if sent.ID != echo.ID || sent.Phase != echo.Phase || sent.IssuedAtMs != echo.IssuedAtMs {
		return false
	}
	if sent.SeqString != "" && echo.SeqString != "" {
		return sent.SeqString == echo.SeqString
	}
	return sent.Seq == echo.Seq
}

// nowMillis stamps a stream packet with the server-aligned time of this
// connection, so issuedAtMs stays inside the server clock tolerance even when
// the local wall clock drifts.
func (c *Client) nowMillis(gen *activeConn) int64 {
	return c.cfg.Clock.Now().UnixMilli() + gen.clockOffsetMs.Load()
}

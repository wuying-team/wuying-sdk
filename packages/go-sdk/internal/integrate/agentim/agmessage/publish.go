package agmessage

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// PublishState is the closed publish-outcome fact set of PublishReceipt and
// GetPublishState. For durable, "accepted" is successful Kafka admission,
// but never means OTS persisted or receiver applied.
type PublishState string

const (
	// PublishStateNotAccepted means this SDK/store has no record of ever
	// accepting the clientMessageId. It is a local fact, never inferred from a
	// server lookup miss.
	PublishStateNotAccepted PublishState = "not_accepted"
	// PublishStateAccepted means the entry accepted the message but no
	// persisted evidence exists yet.
	PublishStateAccepted PublishState = "accepted"
	// PublishStatePersisted means a durable message was confirmed persisted.
	PublishStatePersisted PublishState = "persisted"
	// PublishStateUnknown means the outcome cannot be proven; the caller must
	// retry with the SAME clientMessageId through RetryPublish.
	PublishStateUnknown PublishState = "unknown"
	// PublishStateInternal is the transient internal acceptance boundary. The
	// public transient success semantics are not frozen by CONTRACT.md §11.
	PublishStateInternal PublishState = "internal"
)

// PublishReceipt is the accepted/persisted outcome of one publish.
type PublishReceipt struct {
	GroupID         string
	ConversationID  string
	ClientMessageID string
	ServerMessageID string
	DeliveryClass   string
	// Seq is nil for transient publishes and for durable publishes whose
	// persistence is not yet proven.
	Seq       *uint64
	Persisted bool
	State     PublishState
}

// PublishDurable hands one durable message to IM. Success proves the first
// Kafka broker acknowledged it (state=accepted), not that OTS assigned a seq
// or persisted it. The clientMessageID is frozen before send and never changes
// on an uncertain retry.
func (c *Client) PublishDurable(ctx context.Context, groupID, conversationID, clientMessageID string, data json.RawMessage) (PublishReceipt, error) {
	if c.batchSender != nil {
		return c.batchSender.publish(ctx, groupID, conversationID, clientMessageID, data)
	}
	return c.publish(ctx, DeliveryClassDurable, groupID, conversationID, clientMessageID, data, nil)
}

// PublishTransient publishes one transient message. An optional single
// StreamSend publishes it as a packet of a transient replay stream instead:
// the caller passes the stream id and the phase (start|delta|end), and the SDK
// assigns the contiguous replay seq and the issuedAtMs stamp exactly once,
// atomically with the stored envelope, and re-sends them unchanged through
// RetryPublish. A stream packet requires a connection that negotiated
// streamMode=replay_v1 and a store implementing AtomicStreamOutboxStore;
// otherwise it fails closed before any frame is written. Transient receipt
// semantics are unchanged.
func (c *Client) PublishTransient(ctx context.Context, groupID, conversationID, clientMessageID string, data json.RawMessage, stream ...StreamSend) (PublishReceipt, error) {
	if len(stream) > 1 {
		return PublishReceipt{}, newError(CodeInvalidArgument, "at most one StreamSend is accepted")
	}
	var meta *StreamMeta
	if len(stream) == 1 {
		meta = &StreamMeta{ID: stream[0].ID, Phase: stream[0].Phase}
	}
	return c.publish(ctx, DeliveryClassTransient, groupID, conversationID, clientMessageID, data, meta)
}

// PublishStreamTransient is the explicit single-packet convenience form of
// PublishTransient with a StreamSend.
func (c *Client) PublishStreamTransient(ctx context.Context, groupID, conversationID, clientMessageID string, send StreamSend, data json.RawMessage) (PublishReceipt, error) {
	return c.PublishTransient(ctx, groupID, conversationID, clientMessageID, data, send)
}

func (c *Client) publish(ctx context.Context, class, groupID, conversationID, clientMessageID string, data json.RawMessage, stream *StreamMeta) (PublishReceipt, error) {
	if err := validatePublishArgs(groupID, conversationID, clientMessageID); err != nil {
		return PublishReceipt{}, err
	}
	if stream != nil {
		if class != DeliveryClassTransient {
			return PublishReceipt{}, newError(CodeInvalidArgument, "stream metadata is only valid on a transient publish")
		}
		if groupID == "" {
			return PublishReceipt{}, newError(CodeInvalidArgument, "groupId is required for a stream publish")
		}
		// 在冻结出站信封前规范化路由，避免回执补全agc后与原本空值产生本地身份冲突。
		if conversationID == "" {
			conversationID = ConversationIDPrefix + groupID[len(GroupIDPrefix):]
		}
		if serr := validateStreamSendArg(stream); serr != nil {
			return PublishReceipt{}, serr
		}
	}
	canonical, hash, derr := canonicalBusinessData(data)
	if derr != nil {
		return PublishReceipt{}, derr
	}
	if maxPublish := c.effectivePublishDataBytes(); len(canonical) > maxPublish {
		return PublishReceipt{}, newError(CodeDataTooLarge, "data is %d canonical bytes, publish limit is %d", len(canonical), maxPublish)
	}
	if clientMessageID == "" {
		clientMessageID = c.cfg.IDs.NewID()
	}
	if len(clientMessageID) > MaxClientMessageIDBytes {
		return PublishReceipt{}, newError(CodeInvalidArgument, "clientMessageId exceeds %d bytes", MaxClientMessageIDBytes)
	}

	// A stream packet must fail closed before any state is created or any
	// frame is written: without the atomic outbox capability the frozen seq
	// and the end state could not be persisted together with the envelope.
	var gen *activeConn
	if stream != nil {
		if c.streamOutbox == nil {
			return PublishReceipt{}, newError(CodeUnsupportedVersion, "the injected MessageStateStore does not implement AtomicStreamOutboxStore; stream packets require atomic seq allocation and end-state persistence")
		}
		var gerr *AGMessageError
		gen, gerr = c.currentConn()
		if gerr != nil {
			return PublishReceipt{}, gerr
		}
		if !gen.streamOK.Load() {
			return PublishReceipt{}, newError(CodeUnsupportedVersion, "the connection did not negotiate %s", StreamModeReplayV1)
		}
		if c.streamBatch != nil && gen.streamBatchOK.Load() {
			return c.streamBatch.publish(ctx, gen, groupID, conversationID, clientMessageID, canonical, hash, stream)
		}
	}

	// One (groupId, streamId) lock is held across the whole begin/exchange/
	// settle span: packets of the same stream are strictly ordered and an end
	// can never overtake an earlier packet; different streams run concurrently.
	var streamLock *streamSendLock
	if stream != nil {
		var lerr *AGMessageError
		streamLock, lerr = c.streams.acquire(ctx, gen.ctx.Done(), groupID, stream.ID)
		if lerr != nil {
			return PublishReceipt{}, lerr
		}
		defer c.streams.release(streamLock)
	}

	env, exists, err := c.store.LoadOutbound(ctx, clientMessageID)
	if err != nil {
		return PublishReceipt{}, newError(CodeInternal, "loading the outbound envelope failed").WithCause(err)
	}
	if exists {
		if conflict := outboundConflict(env, groupID, conversationID, class, hash, stream); conflict != nil {
			return PublishReceipt{}, conflict
		}
		// Idempotent replay of an already proven publish. The durable stream
		// send state was settled atomically with this envelope; a repeated
		// settle only repairs a state left behind by a previously failed one.
		if env.Persisted || env.Accepted {
			if env.Stream != nil {
				c.settleAcceptedEnvelope(ctx, env)
			}
			return receiptFromEnvelope(env), nil
		}
	} else {
		env = OutboundEnvelope{
			ClientMessageID: clientMessageID,
			GroupID:         groupID,
			ConversationID:  conversationID,
			DeliveryClass:   class,
			Data:            canonical,
			DataHash:        hash,
			CreatedAtMs:     c.cfg.Clock.Now().UnixMilli(),
			Stream:          stream,
		}
		// A plain envelope is stored here; a stream envelope is stored by
		// BeginStreamPacket together with its frozen metadata and seq.
		if stream == nil {
			if serr := c.store.SaveOutbound(ctx, env); serr != nil {
				return PublishReceipt{}, newError(CodeInternal, "storing the outbound envelope failed").WithCause(serr)
			}
		}
	}

	if stream != nil {
		if exists {
			// A retry re-sends the stored envelope with the frozen seq and
			// issuedAtMs; the store already holds it as unresolved.
			if serr := c.checkStreamRetry(ctx, groupID, env.Stream.ID); serr != nil {
				return PublishReceipt{}, serr
			}
		} else {
			begun, serr := c.streamOutbox.BeginStreamPacket(ctx, groupID, env, StreamSend{ID: stream.ID, Phase: stream.Phase}, c.nowMillis(gen))
			if serr != nil {
				return PublishReceipt{}, streamStoreError("beginning the stream packet failed", serr)
			}
			env = begun
		}
	} else {
		var gerr *AGMessageError
		gen, gerr = c.currentConn()
		if gerr != nil {
			if c.isClosed() {
				return PublishReceipt{}, gerr
			}
			return PublishReceipt{}, c.unknownPublish(env, "the group message link is not connected")
		}
	}
	// settle freezes the definite outcome durably, with the envelope, in one
	// store transaction. Unknown outcomes never call it: the packet stays
	// registered as unresolved and an end is refused until it settles.
	settled := false
	settle := func(outcome StreamPacketOutcome) {
		if settled || env.Stream == nil {
			return
		}
		settled = true
		if serr := c.streamOutbox.SettleStreamPacket(ctx, groupID, env.Stream.ID, env.Stream.Seq, outcome, env); serr != nil {
			c.reportError(newError(CodeInternal, "settling the stream packet failed").WithCause(serr))
		}
	}

	frameID := c.cfg.IDs.NewID()
	raw, encErr := encodePublish(frameID, groupID, conversationID, clientMessageID, class, canonical, env.Stream)
	if encErr != nil {
		if env.Stream != nil {
			// The frame was never written, but its seq is allocated and the
			// frozen data re-encodes identically: the stream cannot complete
			// with this packet.
			env.State = "failed"
			settle(StreamPacketBroken)
		}
		return PublishReceipt{}, encErr
	}
	c.mu.Lock()
	c.publishByClient[clientMessageID] = frameID
	c.mu.Unlock()
	// 每次已结束的网络等待都必须清理关联，unknown的业务重试信封仍由Store保留。
	// 比较frameID，避免旧请求退出时删掉同clientMessageID的新等待者。
	defer func() {
		c.mu.Lock()
		if c.publishByClient[clientMessageID] == frameID {
			delete(c.publishByClient, clientMessageID)
		}
		c.mu.Unlock()
	}()

	reply, xerr := c.exchange(ctx, gen, frameID, "publish", raw)
	if xerr != nil {
		if xerr.Code == CodeMessageConflict || xerr.Code == CodeInvalidArgument ||
			xerr.Code == CodeDataTooLarge || xerr.Code == CodeNotVirtualGroupMember ||
			xerr.Code == CodeVirtualGroupClosed || xerr.Code == CodeStaleMemberRevision ||
			xerr.Code == CodeUnauthorized || xerr.Code == CodeNotFound ||
			xerr.Code == CodeConflict || xerr.Code == CodeUnsupportedVersion ||
			xerr.Code == CodeOverloaded {
			if xerr.Code == CodeOverloaded {
				// Surface the frozen identity even when the caller let the SDK
				// generate it. This is a rejected attempt, never acceptance or
				// UNKNOWN, and RetryPublish must reuse this exact envelope.
				xerr.ClientMessageID = env.ClientMessageID
				xerr.GroupID = env.GroupID
				xerr.ConversationID = env.ConversationID
				xerr.Retry = &PublishRetry{ClientMessageID: env.ClientMessageID, GroupID: env.GroupID, ConversationID: env.ConversationID, DeliveryClass: env.DeliveryClass, DataHash: env.DataHash}
			}
			switch {
			case env.Stream == nil:
				c.markEnvelopeState(ctx, clientMessageID, "failed")
			case xerr.Code == CodeOverloaded:
				// Local or server overload definitely rejects this attempt,
				// but the packet stays unresolved: it may be retried as-is and
				// an end remains refused until it is accepted.
				c.markEnvelopeState(ctx, clientMessageID, "failed")
			default:
				// A definite rejection sinks the packet and the stream.
				env.State = "failed"
				settle(StreamPacketBroken)
			}
			return PublishReceipt{}, xerr
		}
		// Timeouts, disconnects, unknown server codes and PERSISTENCE_UNKNOWN
		// are never reported as definite failures; a stream packet stays
		// registered as unresolved.
		return PublishReceipt{}, c.unknownPublish(env, xerr.Message)
	}
	pr, perr := parsePublishResultFrame(reply)
	if perr != nil {
		return PublishReceipt{}, c.unknownPublish(env, "publish_result was malformed")
	}
	if pr.ClientMessageID != clientMessageID {
		return PublishReceipt{}, c.unknownPublish(env, "publish_result correlation mismatch")
	}
	if pr.DeliveryClass != class {
		return PublishReceipt{}, c.unknownPublish(env, "publish_result deliveryClass mismatch")
	}
	if pr.GroupID != "" && groupID != "" && pr.GroupID != groupID {
		return PublishReceipt{}, c.unknownPublish(env, "publish_result groupId mismatch")
	}
	if pr.ConversationID != "" && conversationID != "" && pr.ConversationID != conversationID {
		return PublishReceipt{}, c.unknownPublish(env, "publish_result conversationId mismatch")
	}
	if env.Stream != nil && pr.Stream != nil && !streamEchoMatches(env.Stream, pr.Stream) {
		return PublishReceipt{}, c.unknownPublish(env, "publish_result stream metadata mismatch")
	}
	env.GroupID = firstNonEmpty(pr.GroupID, env.GroupID)
	env.ConversationID = firstNonEmpty(pr.ConversationID, env.ConversationID)

	receipt := PublishReceipt{
		GroupID:         firstNonEmpty(pr.GroupID, groupID),
		ConversationID:  firstNonEmpty(pr.ConversationID, conversationID),
		ClientMessageID: clientMessageID,
		ServerMessageID: pr.ServerMessageID,
		DeliveryClass:   class,
		Persisted:       pr.Persisted,
	}
	switch {
	case class == DeliveryClassDurable && pr.Persisted && pr.HasSeq:
		seq := pr.Seq
		receipt.Seq = &seq
		receipt.State = PublishStatePersisted
		env.ServerMessageID = pr.ServerMessageID
		env.Seq = &seq
		env.Persisted = true
		env.Accepted = true
		env.State = "persisted"
		if serr := c.store.SaveOutbound(ctx, env); serr != nil {
			c.reportError(newError(CodeInternal, "storing the persisted outbound state failed").WithCause(serr))
		}
		c.mergeOwnDurable(ctx, receipt.GroupID, pr.ServerMessageID, clientMessageID, seq, canonical)
	case class == DeliveryClassTransient:
		if env.Stream != nil && pr.State != "accepted" {
			return PublishReceipt{}, c.unknownPublish(env, "stream publish_result did not confirm Kafka acceptance")
		}
		receipt.Seq = nil
		receipt.Persisted = false
		switch pr.State {
		case "accepted":
			receipt.State = PublishStateAccepted
		case "internal":
			receipt.State = PublishStateInternal
		default:
			return PublishReceipt{}, c.unknownPublish(env, "unexpected transient publish_result state")
		}
		env.ServerMessageID = pr.ServerMessageID
		env.Accepted = true
		env.State = string(receipt.State)
		if env.Stream != nil {
			// 新流式仅Kafka accepted可关闭end；原transient的internal不作为此处成功证据。
			settle(StreamPacketAccepted)
		} else if serr := c.store.SaveOutbound(ctx, env); serr != nil {
			c.reportError(newError(CodeInternal, "storing the transient outbound state failed").WithCause(serr))
		}
	case class == DeliveryClassDurable && !pr.Persisted && pr.State == "accepted":
		// The broker acknowledged the first Kafka write. This is successful
		// IM admission, not proof of OTS persistence or receiver delivery.
		receipt.Seq = nil
		receipt.Persisted = false
		receipt.State = PublishStateAccepted
		env.ServerMessageID = pr.ServerMessageID
		env.Accepted = true
		env.State = "accepted"
		if serr := c.store.SaveOutbound(ctx, env); serr != nil {
			c.reportError(newError(CodeInternal, "storing the accepted outbound state failed").WithCause(serr))
		}
	case pr.State == "persisted" && !pr.HasSeq:
		return PublishReceipt{}, c.unknownPublish(env, "persisted publish_result carried no seq")
	default:
		// The entry explicitly reported an unknown outcome.
		return PublishReceipt{}, c.unknownPublish(env, "the entry could not prove the publish outcome")
	}
	return receipt, nil
}

// handlePublishResult routes a publish_result frame to its publisher.
func (c *Client) handlePublishResult(f *frame) {
	frameID, err := f.text("frameId")
	if err != nil {
		c.reportError(err)
		return
	}
	if !c.settlePending(frameID, f) {
		c.reportError(newError(CodeInvalidArgument, "publish_result for unknown frameId"))
	}
}

// GetPublishState answers what is provable about one clientMessageId. It
// distinguishes not_accepted / accepted / persisted / unknown. Unknown is
// returned as a structured PERSISTENCE_UNKNOWN error carrying the original
// clientMessageId and a safe retry handle; a server "no record" answer is
// never converted into a definite failure.
func (c *Client) GetPublishState(ctx context.Context, clientMessageID string) (PublishState, error) {
	if clientMessageID == "" || len(clientMessageID) > MaxClientMessageIDBytes {
		return PublishStateUnknown, newError(CodeInvalidArgument, "clientMessageId is required")
	}
	env, ok, err := c.store.LoadOutbound(ctx, clientMessageID)
	if err != nil {
		return PublishStateUnknown, newError(CodeInternal, "loading the outbound envelope failed").WithCause(err)
	}
	if !ok {
		return PublishStateNotAccepted, nil
	}
	if env.Persisted {
		return PublishStatePersisted, nil
	}
	if c.batchSender != nil && env.DeliveryClass == DeliveryClassDurable {
		// 新模式的受理事实属于整批；不以单条查询回写未决批次或造成状态倒退。
		if env.Accepted {
			return PublishStateAccepted, nil
		}
		return PublishStateUnknown, batchUnknown(env, "batch receipt not yet confirmed")
	}
	knownAccepted := env.Accepted
	if knownAccepted && env.DeliveryClass == DeliveryClassTransient {
		if env.Stream != nil {
			c.settleAcceptedEnvelope(ctx, env)
		}
		return PublishStateAccepted, nil
	}
	gen, gerr := c.currentConn()
	if gerr != nil {
		if knownAccepted {
			return PublishStateAccepted, nil
		}
		return PublishStateUnknown, c.unknownPublish(env, "the group message link is not connected")
	}
	frameID := c.cfg.IDs.NewID()
	raw, encErr := encodePublishStateGet(frameID, env.GroupID, clientMessageID)
	if encErr != nil {
		return PublishStateUnknown, encErr
	}
	reply, xerr := c.exchange(ctx, gen, frameID, "publish_state_get", raw)
	if xerr != nil {
		if knownAccepted {
			c.reportError(xerr)
			return PublishStateAccepted, nil
		}
		return PublishStateUnknown, c.unknownPublish(env, xerr.Message)
	}
	pr, perr := parsePublishResultFrame(reply)
	if perr != nil || pr.ClientMessageID != clientMessageID {
		if knownAccepted {
			return PublishStateAccepted, nil
		}
		return PublishStateUnknown, c.unknownPublish(env, "publish_state_get reply was malformed")
	}
	env.GroupID = firstNonEmpty(pr.GroupID, env.GroupID)
	env.ConversationID = firstNonEmpty(pr.ConversationID, env.ConversationID)
	env.ServerMessageID = firstNonEmpty(pr.ServerMessageID, env.ServerMessageID)
	switch {
	case pr.Persisted && pr.HasSeq:
		seq := pr.Seq
		env.GroupID = firstNonEmpty(pr.GroupID, env.GroupID)
		env.ConversationID = firstNonEmpty(pr.ConversationID, env.ConversationID)
		env.Seq = &seq
		env.Persisted = true
		env.Accepted = true
		env.State = "persisted"
		c.saveEnvelope(ctx, env)
		c.mergeOwnDurable(ctx, env.GroupID, env.ServerMessageID, clientMessageID, seq, env.Data)
		return PublishStatePersisted, nil
	case pr.State == "accepted":
		env.Accepted = true
		env.State = "accepted"
		if env.Stream != nil {
			c.settleAcceptedEnvelope(ctx, env)
		} else {
			c.saveEnvelope(ctx, env)
		}
		return PublishStateAccepted, nil
	case pr.State == "internal":
		if knownAccepted {
			return PublishStateAccepted, nil
		}
		return PublishStateUnknown, c.unknownPublish(env, "the entry did not confirm Kafka acceptance")
	default:
		if knownAccepted {
			return PublishStateAccepted, nil
		}
		return PublishStateUnknown, c.unknownPublish(env, "the entry could not prove the publish outcome")
	}
}

// RetryPublish 使用已冻结的消息身份和正文重试，流式包复用原序号及签发时间。
func (c *Client) RetryPublish(ctx context.Context, handle *PublishRetry) (PublishReceipt, error) {
	if handle == nil || handle.ClientMessageID == "" {
		return PublishReceipt{}, newError(CodeInvalidArgument, "a publish retry handle is required")
	}
	env, ok, err := c.store.LoadOutbound(ctx, handle.ClientMessageID)
	if err != nil || !ok {
		return PublishReceipt{}, newError(CodeInvalidArgument, "no stored outbound envelope matches the retry handle")
	}
	// 只有匹配原信封的句柄才能解除该群的暂停。兼容旧句柄缺省的可选字段。
	if (handle.DataHash != "" && handle.DataHash != env.DataHash) ||
		(handle.GroupID != "" && handle.GroupID != env.GroupID) ||
		(handle.ConversationID != "" && handle.ConversationID != env.ConversationID) ||
		(handle.DeliveryClass != "" && handle.DeliveryClass != env.DeliveryClass) {
		return PublishReceipt{}, newError(CodeMessageConflict, "the retry handle does not match the stored envelope")
	}
	if c.batchSender != nil && env.DeliveryClass == DeliveryClassDurable {
		c.batchSender.mu.Lock()
		delete(c.batchSender.paused, env.GroupID)
		c.batchSender.mu.Unlock()
		return c.batchSender.publish(ctx, env.GroupID, env.ConversationID, env.ClientMessageID, env.Data)
	}
	if state, serr := c.GetPublishState(ctx, env.ClientMessageID); serr == nil && state != PublishStateUnknown && state != PublishStateNotAccepted {
		updated, found, loadErr := c.store.LoadOutbound(ctx, env.ClientMessageID)
		if loadErr != nil || !found {
			return PublishReceipt{}, newError(CodeInternal, "loading the confirmed outbound envelope failed").WithCause(loadErr)
		}
		return receiptFromEnvelope(updated), nil
	}
	// A stream packet re-sends its stored envelope with the frozen seq and
	// issuedAtMs: the retry never re-assigns metadata.
	return c.publish(ctx, env.DeliveryClass, env.GroupID, env.ConversationID, env.ClientMessageID, env.Data, env.Stream)
}

// unknownPublish freezes the envelope and returns PERSISTENCE_UNKNOWN with a
// safe retry handle preserving the original clientMessageId.
func (c *Client) unknownPublish(env OutboundEnvelope, reason string) *AGMessageError {
	env.State = "unknown"
	c.saveEnvelope(context.Background(), env)
	e := newError(CodePersistenceUnknown, "publish outcome is unknown: %s", reason)
	// 原信封保留在Store中；可按原ID重试，但不改变现有重试调度。
	e.Retryable = true
	e.ClientMessageID = env.ClientMessageID
	e.GroupID = env.GroupID
	e.ConversationID = env.ConversationID
	e.Retry = &PublishRetry{
		ClientMessageID: env.ClientMessageID,
		GroupID:         env.GroupID,
		ConversationID:  env.ConversationID,
		DeliveryClass:   env.DeliveryClass,
		DataHash:        env.DataHash,
	}
	return e
}

// 只返回原始重试身份，不覆盖已经持久化的冻结包或受理结果。
func (c *Client) unknownWithoutSave(env OutboundEnvelope, reason string, cause error) *AGMessageError {
	e := newError(CodePersistenceUnknown, "publish outcome is unknown: %s", reason)
	if cause != nil {
		e.WithCause(cause)
	}
	e.Retryable = true
	e.ClientMessageID = env.ClientMessageID
	e.GroupID = env.GroupID
	e.ConversationID = env.ConversationID
	e.Retry = &PublishRetry{
		ClientMessageID: env.ClientMessageID,
		GroupID:         env.GroupID,
		ConversationID:  env.ConversationID,
		DeliveryClass:   env.DeliveryClass,
		DataHash:        env.DataHash,
	}
	return e
}

func (c *Client) saveEnvelope(ctx context.Context, env OutboundEnvelope) {
	if err := c.store.SaveOutbound(ctx, env); err != nil {
		c.reportError(newError(CodeInternal, "storing the outbound envelope failed").WithCause(err))
	}
}

// streamStoreError unwraps a store error: a coded *AGMessageError (for
// example a stream ordering conflict raised inside the store transaction) is
// preserved as-is; anything else is reported as INTERNAL.
func streamStoreError(reason string, err error) *AGMessageError {
	var e *AGMessageError
	if errors.As(err, &e) {
		return e
	}
	return newError(CodeInternal, "%s", reason).WithCause(err)
}

// 用已受理信封补齐流进度，结算失败时保留原状态。
func (c *Client) settleAcceptedEnvelope(ctx context.Context, env OutboundEnvelope) {
	if serr := c.settleAcceptedEnvelopeErr(ctx, env); serr != nil {
		c.reportError(serr)
	}
}

func (c *Client) settleAcceptedEnvelopeErr(ctx context.Context, env OutboundEnvelope) error {
	if c.streamOutbox == nil || env.Stream == nil {
		return nil
	}
	if serr := c.streamOutbox.SettleStreamPacket(ctx, env.GroupID, env.Stream.ID, env.Stream.Seq, StreamPacketAccepted, env); serr != nil {
		return newError(CodeInternal, "settling the accepted stream envelope failed").WithCause(serr)
	}
	return nil
}

// checkStreamRetry validates that a stored stream packet may still be
// re-driven: an ended or broken stream can never accept it again.
func (c *Client) checkStreamRetry(ctx context.Context, groupID, streamID string) *AGMessageError {
	state, ok, serr := c.streamOutbox.LoadStreamSendState(ctx, groupID, streamID)
	if serr != nil {
		return streamStoreError("loading the stream send state failed", serr)
	}
	if !ok {
		return newError(CodeConflict, "stream %s has no persisted send state; a new stream must start with phase=start", streamID)
	}
	if state.Ended {
		return newError(CodeConflict, "stream %s already ended; a closed stream cannot reopen with the same id", streamID)
	}
	if state.Broken {
		return newError(CodeConflict, "stream %s was broken by a failed packet; a new stream requires a new id", streamID)
	}
	return nil
}

// ownDurableByID preserves the local-origin contract when the quick Kafka
// acceptance has no seq yet. The later delivery/history record is matched to
// the frozen outbound identity instead of being executed as a remote handler.
func (c *Client) ownDurableByID(ctx context.Context, groupID, clientMessageID, dataHash string) (bool, error) {
	if clientMessageID == "" {
		return false, nil
	}
	env, found, err := c.store.LoadOutbound(ctx, clientMessageID)
	if err != nil {
		return false, err
	}
	if !found || env.DeliveryClass != DeliveryClassDurable || env.DataHash != dataHash {
		return false, nil
	}
	return env.GroupID == "" || env.GroupID == groupID, nil
}

func (c *Client) markEnvelopeState(ctx context.Context, clientMessageID, state string) {
	env, ok, err := c.store.LoadOutbound(ctx, clientMessageID)
	if err != nil || !ok {
		return
	}
	env.State = state
	c.saveEnvelope(ctx, env)
}

func (c *Client) currentConn() (*activeConn, *AGMessageError) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, clientClosedError()
	}
	if c.groupLink == nil {
		return nil, newError(CodeInternal, "the group message link is not connected")
	}
	return c.groupLink, nil
}

// mergeOwnDurable merges a persisted self-published durable message into the
// local inbox with the original data and the confirmed ids/seq. The handler is
// not invoked for local-origin records: this is a local merge, never a faked
// remote delivery.
func (c *Client) mergeOwnDurable(ctx context.Context, groupID, serverMessageID, clientMessageID string, seq uint64, data json.RawMessage) {
	if c.publishOnly() {
		return
	}
	if groupID == "" || !IsVirtualGroupID(groupID) {
		return
	}
	if c.demand != nil && !c.demand.isActive(groupID) {
		if gen, e := c.currentConn(); e == nil {
			c.demand.update(gen, groupID, func(s *GroupSyncState) { s.HasUpdates = true })
		}
		return
	}
	hash, err := jcs.HashString(data)
	if err != nil {
		return
	}
	rec := DurableRecord{
		GroupID:         groupID,
		Seq:             seq,
		MessageID:       serverMessageID,
		ClientMessageID: clientMessageID,
		SenderUserID:    c.UserID(),
		Data:            data,
		DataHash:        hash,
		ReceivedAtMs:    c.cfg.Clock.Now().UnixMilli(),
		LocalOrigin:     true,
	}
	var membership uint64
	if c.demand != nil {
		membership = c.demand.memberGeneration(groupID)
	}
	res, aerr := c.appendForGroup(ctx, rec, membership)
	if aerr != nil {
		c.reportError(newError(CodeInternal, "merging the local publish into the inbox failed").WithCause(aerr))
		return
	}
	if res.Gap {
		if c.demand != nil {
			if gen, err := c.currentConn(); err == nil {
				if c.demand.isActive(groupID) {
					c.demand.needCatchup(gen, groupID, seq)
				} else {
					c.demand.update(gen, groupID, func(s *GroupSyncState) { s.HasUpdates = true })
				}
			}
		} else {
			go c.backfillGroup(context.Background(), groupID)
		}
	}
	c.inbound.wake(groupID)
}

func validatePublishArgs(groupID, conversationID, clientMessageID string) *AGMessageError {
	if groupID == "" && conversationID == "" {
		return newError(CodeInvalidArgument, "groupId or conversationId is required")
	}
	if groupID != "" && !IsVirtualGroupID(groupID) {
		return newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	if conversationID != "" && !IsVirtualConversationID(conversationID) {
		return newError(CodeInvalidArgument, "conversationId must have the %s prefix", ConversationIDPrefix)
	}
	if clientMessageID != "" && len(clientMessageID) > MaxClientMessageIDBytes {
		return newError(CodeInvalidArgument, "clientMessageId exceeds %d bytes", MaxClientMessageIDBytes)
	}
	return nil
}

// outboundConflict detects a clientMessageId reused with different immutable
// content: a different group, delivery class, data hash or stream identity.
func outboundConflict(env OutboundEnvelope, groupID, conversationID, class, hash string, stream *StreamMeta) *AGMessageError {
	if env.DeliveryClass != class ||
		(env.GroupID != groupID && groupID != "" && env.GroupID != "") ||
		(env.ConversationID != conversationID && conversationID != "" && env.ConversationID != "") ||
		env.DataHash != hash ||
		!streamParamsMatch(env.Stream, stream) {
		e := newError(CodeMessageConflict, "clientMessageId was already used with different content")
		e.ClientMessageID = env.ClientMessageID
		e.GroupID = env.GroupID
		e.ConversationID = env.ConversationID
		return e
	}
	return nil
}

// streamParamsMatch checks that a repeat attempt does not silently change the
// immutable stream identity of a stored envelope. Only the caller-supplied id
// and phase are part of the request; the frozen seq/issuedAtMs stay stored.
func streamParamsMatch(stored, attempt *StreamMeta) bool {
	if stored == nil && attempt == nil {
		return true
	}
	if stored == nil || attempt == nil {
		return false
	}
	return stored.ID == attempt.ID && stored.Phase == attempt.Phase
}

func receiptFromEnvelope(env OutboundEnvelope) PublishReceipt {
	state := PublishState(env.State)
	if state == "" {
		state = PublishStateAccepted
	}
	return PublishReceipt{
		GroupID:         env.GroupID,
		ConversationID:  env.ConversationID,
		ClientMessageID: env.ClientMessageID,
		ServerMessageID: env.ServerMessageID,
		DeliveryClass:   env.DeliveryClass,
		Seq:             env.Seq,
		Persisted:       env.Persisted,
		State:           state,
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}

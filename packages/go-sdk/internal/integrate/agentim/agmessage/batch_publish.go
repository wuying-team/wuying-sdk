package agmessage

import (
	"context"
	"encoding/json"
)

// MaxBatchPublishItems 限制单次有序提交的项数，避免超出本地存储事务的键数预算。
// 一次调用可以按网络协议的条数和字节限制拆成多个请求。
const MaxBatchPublishItems = 256

// DurablePublishItem 表示同一个群内的一条持久消息。
type DurablePublishItem struct {
	ClientMessageID string
	Data            json.RawMessage
}

// StreamPublishItem 表示同一流中的一个包，序号和签发时间由 SDK 冻结。
type StreamPublishItem struct {
	ClientMessageID string
	Phase           string
	Data            json.RawMessage
}

// PublishItemResult 按输入顺序保留每一项的消息 ID、回执和错误。
type PublishItemResult struct {
	ClientMessageID string
	Receipt         PublishReceipt
	Err             error
}

// BatchPublishResult 即使在部分失败时也保留逐项结果。ConfirmedPrefix 只统计
// 从首项起连续确认的消息数，不能直接作为业务行数或最终落库凭证。
type BatchPublishResult struct {
	Items           []PublishItemResult
	ConfirmedPrefix int
}

// PublishDurableBatch 按切片顺序提交同群消息，需要机器端启用有序持久合批。
// 结果未知时使用原错误中的句柄调用 RetryPublish，不要换 ID 重新提交。
func (c *Client) PublishDurableBatch(
	ctx context.Context,
	groupID, conversationID string,
	items []DurablePublishItem,
) (BatchPublishResult, error) {
	if c.batchSender == nil {
		return BatchPublishResult{}, newError(CodeUnsupportedVersion, "durable batch is not enabled on this client")
	}
	return c.batchSender.publishBatch(ctx, groupID, conversationID, items)
}

// PublishStreamBatch 按切片顺序提交同一流的包，需要协商 replay_v1 和流式 ordered_v1。
// 同流前序包尚未确认时先按原序重试，未协商批量能力时不自动降级。
func (c *Client) PublishStreamBatch(
	ctx context.Context,
	groupID, conversationID, streamID string,
	items []StreamPublishItem,
) (BatchPublishResult, error) {
	if ctx == nil {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "context is required")
	}
	if len(items) == 0 || len(items) > MaxBatchPublishItems {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "stream batch items must be within [1,%d]", MaxBatchPublishItems)
	}
	if groupID == "" || !IsVirtualGroupID(groupID) {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "groupId with %s prefix is required for a stream batch publish", GroupIDPrefix)
	}
	expectedConv := ConversationIDPrefix + groupID[len(GroupIDPrefix):]
	if conversationID == "" {
		conversationID = expectedConv
	} else if !IsVirtualConversationID(conversationID) || conversationID != expectedConv {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "groupId and conversationId mismatch")
	}
	if !streamIDPattern.MatchString(streamID) {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "stream id must match [A-Za-z0-9._:-]{1,128}")
	}
	if c.streamOutbox == nil {
		return BatchPublishResult{}, newError(CodeUnsupportedVersion, "the injected MessageStateStore does not implement AtomicStreamOutboxStore; stream packets require atomic seq allocation and end-state persistence")
	}
	gen, gerr := c.currentConn()
	if gerr != nil {
		return BatchPublishResult{}, gerr
	}
	if !gen.streamOK.Load() {
		return BatchPublishResult{}, newError(CodeUnsupportedVersion, "the connection did not negotiate %s", StreamModeReplayV1)
	}
	if c.streamBatch == nil || !gen.streamBatchOK.Load() {
		return BatchPublishResult{}, newError(CodeUnsupportedVersion, "the connection did not negotiate %s", StreamBatchModeOrderedV1)
	}
	maxPublish := c.effectivePublishDataBytes()
	prepared := make([]preparedStreamBatchItem, len(items))
	seenIDs := make(map[string]struct{}, len(items))
	seenEnd := false
	for i, item := range items {
		if seenEnd {
			return BatchPublishResult{}, newError(CodeInvalidArgument, "stream end must be the last item in a batch")
		}
		if i > 0 && item.Phase == StreamPhaseStart {
			return BatchPublishResult{}, newError(CodeInvalidArgument, "stream start is only valid as the first item in a batch")
		}
		if serr := validateStreamSendArg(&StreamMeta{ID: streamID, Phase: item.Phase}); serr != nil {
			return BatchPublishResult{}, serr
		}
		if item.Phase == StreamPhaseEnd {
			seenEnd = true
		}
		id := item.ClientMessageID
		if id == "" {
			id = c.cfg.IDs.NewID()
		}
		if len(id) > MaxClientMessageIDBytes {
			return BatchPublishResult{}, newError(CodeInvalidArgument, "clientMessageId exceeds %d bytes", MaxClientMessageIDBytes)
		}
		if _, dup := seenIDs[id]; dup {
			return BatchPublishResult{}, newError(CodeInvalidArgument, "duplicate clientMessageId %s in stream batch", id)
		}
		seenIDs[id] = struct{}{}
		canonical, hash, derr := canonicalBusinessData(item.Data)
		if derr != nil {
			return BatchPublishResult{}, derr
		}
		if len(canonical) > maxPublish {
			return BatchPublishResult{}, newError(CodeDataTooLarge, "data is %d canonical bytes, publish limit is %d", len(canonical), maxPublish)
		}
		prepared[i] = preparedStreamBatchItem{
			clientMessageID: id,
			phase:           item.Phase,
			data:            canonical,
			hash:            hash,
		}
	}
	return c.streamBatch.publishBatch(ctx, gen, groupID, conversationID, streamID, prepared)
}

func finalizeBatchPublishResult(items []PublishItemResult) (BatchPublishResult, error) {
	prefix := 0
	for prefix < len(items) {
		it := items[prefix]
		if it.Err != nil || (it.Receipt.State != PublishStateAccepted && it.Receipt.State != PublishStatePersisted) {
			break
		}
		prefix++
	}
	res := BatchPublishResult{
		Items:           items,
		ConfirmedPrefix: prefix,
	}
	if prefix == len(items) {
		return res, nil
	}
	topErr := items[prefix].Err
	if topErr == nil {
		topErr = newError(CodePersistenceUnknown, "batch item at index %d was not confirmed", prefix)
	}
	return res, topErr
}

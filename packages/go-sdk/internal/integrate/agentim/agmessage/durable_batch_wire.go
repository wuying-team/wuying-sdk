package agmessage

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/safejson"
)

// 新合批专用：规范化一次后直接对规范字节求摘要，不改变旧publish/流式的校验路径。
func canonicalBatchBusinessData(raw json.RawMessage) (json.RawMessage, string, *AGMessageError) {
	canonical, err := jcs.Canonicalize(raw)
	if err != nil {
		return nil, "", newError(CodeInvalidArgument, "invalid durable batch data").WithCause(err)
	}
	if len(canonical) > MaxDataBytes {
		return nil, "", newError(CodeDataTooLarge, "durable batch data exceeds limit")
	}
	// 二次轻量扫描同时验证规范化后的数字仍可安全解码（如1e20会展开为unsafe整数）。
	shape, scanErr := scanFrame(canonical)
	if scanErr != nil {
		return nil, "", scanErr
	}
	typeNode := memberOf(shape, "type")
	if shape.kind != kindObject || typeNode == nil || typeNode.kind != kindString || strings.TrimSpace(typeNode.str) == "" {
		return nil, "", newError(CodeInvalidArgument, "durable batch data.type is required")
	}
	return canonical, jcs.HashBytes(canonical), nil
}

// 字段名顺序固定、ID字符集已校验，data逐项经JCS规范化；无需再解析整个大请求。
// verify=true用于读取已冻结记录，任何摘要变更都不能静默替换原批次身份。
func canonicalBatchRequest(r *batchRequest, verify bool) ([]byte, error) {
	if r.Version != 1 || !batchIDPattern.MatchString(r.BatchID) || !batchGroupPattern.MatchString(r.GroupID) || len(r.Items) < 1 || len(r.Items) > 32 {
		return nil, newError(CodeInvalidArgument, "invalid durable batch scope")
	}
	r.Items = append([]batchItem(nil), r.Items...)
	var payload bytes.Buffer
	payload.WriteString(`{"batchId":"`)
	payload.WriteString(r.BatchID)
	payload.WriteString(`","groupId":"`)
	payload.WriteString(r.GroupID)
	payload.WriteString(`","items":[`)
	seen := map[string]bool{}
	for i, item := range r.Items {
		if !batchIDPattern.MatchString(item.ClientMessageID) || seen[item.ClientMessageID] {
			return nil, newError(CodeInvalidArgument, "invalid durable batch member ID")
		}
		seen[item.ClientMessageID] = true
		data, _, err := canonicalBatchBusinessData(item.Data)
		if err != nil {
			return nil, err
		}
		r.Items[i].Data = data
		if i > 0 {
			payload.WriteByte(',')
		}
		payload.WriteString(`{"clientMessageId":"`)
		payload.WriteString(item.ClientMessageID)
		payload.WriteString(`","data":`)
		payload.Write(data)
		payload.WriteByte('}')
	}
	payload.WriteString(`],"version":1}`)
	hash := jcs.HashBytes(payload.Bytes())
	if verify && r.BatchHash != hash {
		return nil, newError(CodeMessageConflict, "frozen durable batch hash changed")
	}
	r.BatchHash = hash
	var wire bytes.Buffer
	wire.WriteString(`{"batchHash":"`)
	wire.WriteString(hash)
	wire.WriteString(`",`)
	wire.Write(payload.Bytes()[1:])
	if wire.Len() > DurableBatchMaxBytes {
		return nil, newError(CodeDataTooLarge, "durable batch request exceeds limit")
	}
	// call外层还会增加一级，不能只检查单条data的嵌套深度。
	if err := safejson.CheckDepth(wire.Bytes(), 63); err != nil {
		return nil, newError(CodeInvalidArgument, "durable batch frame nesting exceeds limit").WithCause(err)
	}
	return wire.Bytes(), nil
}

// 仅发送已准备的新批次；重试复用同一request字节，仍走原连接/写队列/回执关联机制。
func (c *Client) callDurableBatch(ctx context.Context, request []byte) (json.RawMessage, error) {
	gen, gerr := c.currentConn()
	if gerr != nil {
		return nil, gerr
	}
	if !gen.batchOK.Load() {
		return nil, newError(CodeUnsupportedVersion, "durable batch not negotiated")
	}
	id := c.cfg.IDs.NewID()
	if !batchIDPattern.MatchString(id) {
		return nil, newError(CodeInvalidArgument, "invalid batch frame ID source")
	}
	trace := batchAttempt(ctx)
	var encoding time.Time
	if trace != nil {
		encoding = time.Now()
		trace.event.FrameID = id
	}
	raw, err := encodeCall(id, durableBatchOperation, request, nil)
	if trace != nil {
		trace.event.FrameEncodeUs = time.Since(encoding).Microseconds()
	}
	if err != nil {
		return nil, err
	}
	reply, xerr := c.exchange(ctx, gen, id, "call", raw)
	if xerr != nil {
		return nil, xerr
	}
	if reply.Type != frameCallResult {
		return nil, newError(CodeInvalidArgument, "unexpected durable batch response")
	}
	op, oerr := reply.text("operation")
	if oerr != nil {
		return nil, oerr
	}
	if op != durableBatchOperation {
		return nil, newError(CodeConflict, "durable batch response operation mismatch")
	}
	return reply.rawField("result"), nil
}

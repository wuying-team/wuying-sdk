package business

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	bolt "go.etcd.io/bbolt"
	"regexp"
)

var mutationIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)

type operationRecord struct {
	InteractionID       string
	NativeInteractionID string
	OwnerConversationID string
	ExpectedVersion     string
	CreationKeys        []string
	Fingerprint         string
	Conversation        string
	Method              string
	State               string
	Result              any
	Code                string
	Effect              string
	TraceID             string
	WireID              string
	MemberID            string
	TurnID              string
}

// Intent/result receipts use the existing account/runtime/installation database.
// Pending records survive process loss and never authorize replaying a write.
func (s *Service) Mutate(ctx context.Context, r m.ConversationRef, method string, params any, id string, input any) (any, error) {
	if !mutationIDPattern.MatchString(id) {
		return nil, failure("INVALID_ARGUMENT")
	}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return nil, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return nil, e
	}
	state := s.Scope(t)
	raw, e := json.Marshal([]any{method, r.RuntimeID, input})
	if e != nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	sum := sha256.Sum256(raw)
	fingerprint := hex.EncodeToString(sum[:])
	key := "operation/" + id
	flightKey := state.scope + "\x00" + id
	s.operationMu.Lock()
	if s.operationRunning == nil {
		s.operationRunning = map[string]chan struct{}{}
	}
	var rec operationRecord
	exists, e := state.get(c, key, &rec)
	if e != nil {
		s.operationMu.Unlock()
		return nil, failure("STORAGE_UNAVAILABLE")
	}
	if exists {
		flight := s.operationRunning[flightKey]
		s.operationMu.Unlock()
		if !s.targetCurrent(t) {
			return nil, failure("FORBIDDEN")
		}
		if rec.Fingerprint != fingerprint {
			return nil, failure("CONFLICT")
		}
		switch rec.State {
		case "succeeded":
			return rec.Result, nil
		case "failed":
			outcome := "confirmed"
			if rec.Effect == "none" {
				outcome = "not_started"
			}
			return nil, m.NewBusinessError(rec.Code, outcome)
		}
		if flight != nil {
			select {
			case <-flight:
				return s.Mutate(c, r, method, params, id, input)
			case <-c.Done():
				return nil, contextError(c.Err(), true)
			}
		}
		return nil, m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	wireSum := sha256.Sum256([]byte(flightKey))
	wireID := "mutation:" + hex.EncodeToString(wireSum[:])
	rec = operationRecord{Fingerprint: fingerprint, Conversation: r.ConversationID, Method: method, State: "pending", TraceID: id, WireID: wireID}
	if method == "gateway.newSession" {
		request, err := Remarshal[m.CreateRequest](input)
		if err != nil {
			s.operationMu.Unlock()
			return nil, failure("INVALID_ARGUMENT")
		}
		for _, member := range request.Members {
			if member.ClientMemberKey != "" {
				rec.CreationKeys = append(rec.CreationKeys, member.ClientMemberKey)
			}
		}
	}
	if e = s.reserveOperation(c, state, key, rec); e != nil {
		s.operationMu.Unlock()
		return nil, failure("STORAGE_UNAVAILABLE")
	}
	flight := make(chan struct{})
	s.operationRunning[flightKey] = flight
	s.operationMu.Unlock()
	defer func() {
		s.operationMu.Lock()
		delete(s.operationRunning, flightKey)
		close(flight)
		s.operationMu.Unlock()
		s.signal()
	}()
	prepared := params
	if prepare, ok := params.(func(context.Context) (any, error)); ok {
		prepared, e = prepare(c)
		if e != nil {
			var b *m.BusinessError
			if errors.As(e, &b) && b.Outcome == "not_started" {
				rec.State = "failed"
				rec.Code = b.Code
				rec.Effect = "none"
				if err := state.save(s.life, key, rec); err != nil {
					return nil, m.NewBusinessError("STORAGE_UNAVAILABLE", "unknown")
				}
			}
			return nil, e
		}
	}
	p, e := Remarshal[map[string]any](prepared)
	if e != nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	if method == "gateway.respondInteraction" {
		rec.InteractionID = text(p["_sdkInteractionID"])
		rec.ExpectedVersion = text(p["_sdkExpectedVersion"])
		rec.NativeInteractionID = text(p["questionId"])
		rec.OwnerConversationID = text(p["conversationId"])
		delete(p, "_sdkInteractionID")
		delete(p, "_sdkExpectedVersion")
	}
	if e = s.admitCommand(c, t, r.ConversationID, method, p); e != nil {
		rec.State = "failed"
		rec.Code = "SYNC_NOT_READY"
		rec.Effect = "none"
		if err := state.save(s.life, key, rec); err != nil {
			return nil, m.NewBusinessError("STORAGE_UNAVAILABLE", "unknown")
		}
		return nil, e
	}
	rec.MemberID = text(p["memberId"])
	rec.TurnID = text(p["turnId"])
	if method == "gateway.sendMessage" {
		p["idempotencyKey"] = wireID
		p["clientUserMessageId"] = wireID
	}
	if method == "gateway.steerTurn" {
		p["messageId"] = wireID
	}
	if !s.targetCurrent(t) {
		return nil, failure("FORBIDDEN")
	}
	if e = state.save(c, key, rec); e != nil {
		return nil, failure("STORAGE_UNAVAILABLE")
	}
	result, e := s.rpc(c, t, method, p, wireID)
	if e != nil {
		var b *m.BusinessError
		if !errors.As(e, &b) {
			if c.Err() != nil {
				e = contextError(c.Err(), true)
			} else {
				e = m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
			}
		}
	}
	if s.Check() != nil {
		return nil, failure("CLIENT_CLOSED")
	}
	if !s.targetCurrent(t) {
		return nil, failure("FORBIDDEN")
	}
	if e == nil {
		result, e = compactOperationResult(rec, result)
		if e == nil {
			rec.State = "succeeded"
			rec.Result = result
		}
	} else {
		var b *m.BusinessError
		if errors.As(e, &b) && b.Outcome == "confirmed" {
			rec.State = "failed"
			rec.Code = b.Code
			rec.Effect = "unknown"
		}
	}
	if err := state.save(s.life, key, rec); err != nil {
		return nil, m.NewBusinessError("STORAGE_UNAVAILABLE", "unknown")
	}
	return result, e
}
func (s *Service) targetCurrent(t *Target) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.directory[t.RuntimeID]
	return !s.closed && s.targets[t.RuntimeID] == t && d != nil && d.Machine == t.Machine && d.Tenant == t.Tenant
}
func compactOperationResult(rec operationRecord, value any) (any, error) {
	v := obj(value)
	bad := func() (any, error) { return nil, m.NewBusinessError("PROTOCOL_ERROR", "unknown") }
	switch rec.Method {
	case "gateway.respondInteraction":
		if rec.NativeInteractionID == "" || v["interactionId"] != rec.NativeInteractionID || text(v["status"]) == "" {
			return bad()
		}
		state, _ := lifecycle(text(v["status"]), text(v["outcome"]))
		if state == "unknown" {
			return bad()
		}
		return map[string]any{"interactionId": v["interactionId"], "status": v["status"], "outcome": v["outcome"], "selectedOptionId": v["selectedOptionId"], "resolvedAt": v["resolvedAt"], "isAuto": v["isAuto"]}, nil

	case "gateway.newSession":
		if obj(v["conversation"])["id"] != rec.Conversation {
			return bad()
		}
		members := []any{}
		for _, raw := range array(v["members"]) {
			p := obj(raw)
			card := parseObject(p["agentCard"])
			members = append(members, map[string]any{"id": p["id"], "role": p["role"], "memberRole": p["memberRole"], "agentCard": map[string]any{"wuyingSdkClientMemberKey": card["wuyingSdkClientMemberKey"]}})
		}
		out := map[string]any{"conversation": map[string]any{"id": rec.Conversation}, "members": members}
		if _, err := CreatedConversationResult(m.ConversationRef{ConversationID: rec.Conversation}, rec.CreationKeys, out); err != nil {
			return nil, err
		}
		return out, nil
	case "gateway.sendMessage":
		if text(v["turnId"]) == "" || text(v["messageId"]) == "" {
			return bad()
		}
		return map[string]any{"turnId": v["turnId"], "messageId": v["messageId"], "conversationMessage": map[string]any{"id": obj(v["conversationMessage"])["id"]}, "clientMessageId": rec.WireID}, nil
	case "gateway.steerTurn":
		if v["turnId"] != rec.TurnID || text(v["messageId"]) == "" {
			return bad()
		}
		return map[string]any{"turnId": v["turnId"], "messageId": v["messageId"], "state": "accepted"}, nil
	case "gateway.addConversationMember", "gateway.updateConversationMember", "gateway.removeConversationMember":
		if v["id"] != rec.MemberID {
			return bad()
		}
		return map[string]any{"id": v["id"]}, nil
	}
	return map[string]any{}, nil
}
func (s *Service) CommandReceipt(ctx context.Context, r m.CommandReceiptRef) (m.CommandReceipt, error) {
	out := m.CommandReceipt{CommandReceiptRef: r, State: "unknown", FailureEffect: "unknown"}
	if !mutationIDPattern.MatchString(r.ClientCommandID) {
		return out, failure("INVALID_ARGUMENT")
	}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return out, e
	}
	state := s.Scope(t)
	key := "operation/" + r.ClientCommandID
	var rec operationRecord
	s.operationMu.Lock()
	ok, e := state.get(c, key, &rec)
	running := s.operationRunning[state.scope+"\x00"+r.ClientCommandID] != nil
	s.operationMu.Unlock()
	if e != nil {
		return out, failure("STORAGE_UNAVAILABLE")
	}
	if !ok {
		return out, nil
	}
	if r.ConversationID != "" && r.ConversationID != rec.Conversation {
		return out, failure("FORBIDDEN")
	}
	if rec.State == "pending" && !running {
		if recovered, ok := s.recoverOperation(c, t, rec); ok {
			rec = recovered
			if !s.targetCurrent(t) {
				return out, failure("FORBIDDEN")
			}
			if e = state.save(c, key, rec); e != nil {
				return out, failure("STORAGE_UNAVAILABLE")
			}
		}
	}
	if !s.targetCurrent(t) {
		return out, failure("FORBIDDEN")
	}
	out.ConversationID = rec.Conversation
	out.TraceID = rec.TraceID
	out.ErrorCode = rec.Code
	out.State = rec.State
	out.FailureEffect = rec.Effect
	if rec.State == "pending" {
		if !running {
			out.State = "unknown"
		}
		out.FailureEffect = "unknown"
	}
	if rec.State == "succeeded" {
		out.Result = operationResult(r.RuntimeID, rec)
	}
	return out, nil
}
func (s *Service) recoverOperation(ctx context.Context, t *Target, rec operationRecord) (operationRecord, bool) {
	s.mu.Lock()
	client := s.client
	s.mu.Unlock()
	var state *sdk.RelayRequestState
	var e error
	if s.lookupRequest != nil {
		state, e = s.lookupRequest(ctx, rec.WireID)
	} else if client != nil {
		state, e = client.RelayGetRequest(ctx, rec.WireID)
	} else {
		return rec, false
	}
	if e != nil || state == nil || string(state.Lookup) != "found" || state.Result == nil || state.RequestID != rec.WireID {
		return rec, false
	}
	v := state.Result
	if v.SenderUserID != t.Machine || v.RequestID != rec.WireID || string(v.Status) != "completed" || !s.targetCurrent(t) {
		return rec, false
	}
	var wire map[string]any
	if decode(v.Data, &wire) != nil || wire["jsonrpc"] != "2.0" || wire["id"] != rec.WireID {
		return rec, false
	}
	if err, ok := wire["error"]; ok {
		if wire["result"] != nil {
			return rec, false
		}
		failure := rpcResponseError(err)
		if failure.Outcome != "confirmed" {
			return rec, false
		}
		rec.State = "failed"
		rec.Code = failure.Code
		rec.Effect = "unknown"
		return rec, true
	}
	raw, ok := wire["result"]
	if !ok {
		return rec, false
	}
	result, e := compactOperationResult(rec, raw)
	if e != nil {
		return rec, false
	}
	rec.State = "succeeded"
	rec.Result = result
	return rec, true
}
func operationResult(runtime string, rec operationRecord) any {
	r := map[string]any{"runtimeId": runtime, "conversationId": rec.Conversation}
	v := obj(rec.Result)
	switch rec.Method {
	case "gateway.respondInteraction":
		return questionResult(rec.InteractionID, v)

	case "gateway.newSession":
		out, e := CreatedConversationResult(m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: runtime}, ConversationID: rec.Conversation}, rec.CreationKeys, v)
		if e == nil {
			return out
		}
		return nil
	case "gateway.sendMessage":
		r["messageId"] = str(obj(v["conversationMessage"])["id"], text(v["messageId"]))
		r["turnId"] = v["turnId"]
		r["clientMessageId"] = rec.WireID
	case "gateway.steerTurn":
		r["turnId"] = v["turnId"]
		r["messageId"] = v["messageId"]
		r["state"] = "accepted"
	case "gateway.addConversationMember", "gateway.updateConversationMember", "gateway.removeConversationMember":
		r["memberId"] = v["id"]
	}
	return r
}
func rpcBusinessCode(p map[string]any) string {
	codes := map[string]string{"invalid_param": "INVALID_ARGUMENT", "unauthorized": "FORBIDDEN", "forbidden": "FORBIDDEN", "conflict": "CONFLICT", "conversation_unavailable": "CONFLICT", "not_found": "NOT_FOUND", "conversation_not_found": "NOT_FOUND", "cancelled": "CANCELLED", "method_not_found": "UNSUPPORTED", "service_unavailable": "UNSUPPORTED"}
	if code := codes[text(p["code"])]; code != "" {
		return code
	}
	return "BUSINESS_REJECTED"
}

// The account budget and the intent commit atomically; receipts are never evicted to permit replay.
func (s *Service) reserveOperation(ctx context.Context, state *State, key string, rec operationRecord) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	s.mu.Lock()
	account := s.state
	s.mu.Unlock()
	if account == nil {
		return failure("STORAGE_UNAVAILABLE")
	}
	return s.db.db.Update(func(tx *bolt.Tx) error {
		bucket, e := state.bucket(tx, true)
		if e != nil {
			return e
		}
		accountBucket, e := account.bucket(tx, true)
		if e != nil {
			return e
		}
		var count int
		if _, e = read(accountBucket, "operation-count", &count); e != nil {
			return e
		}
		if count >= 10000 {
			return failure("STORAGE_UNAVAILABLE")
		}
		if e = put(bucket, key, rec); e != nil {
			return e
		}
		if e = put(accountBucket, "operation-count", count+1); e != nil {
			return e
		}
		return ctx.Err()
	})
}

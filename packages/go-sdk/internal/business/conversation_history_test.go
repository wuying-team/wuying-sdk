package business

import (
	"context"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"testing"
)

type historyFixture struct {
	group           sdk.VirtualGroup
	records         []sdk.DurableMessage
	lookups, reads  int
	reject          bool
	badSeq          bool
	changeAfterRead bool
	pages           []sdk.VirtualGroup
	more            bool
	resolveErr      error
}

func (h *historyFixture) ListVirtualGroupsV1(context.Context, string, string, string, string, int) (*sdk.VirtualGroupPageV1, error) {
	h.lookups++
	if h.pages != nil {
		return &sdk.VirtualGroupPageV1{Groups: h.pages, More: h.more, NextCursor: "next"}, nil
	}
	return &sdk.VirtualGroupPageV1{Groups: []sdk.VirtualGroup{h.group}}, nil
}
func (h *historyFixture) ResolveVirtualGroupV1(context.Context, string, string) (*sdk.VirtualGroup, error) {
	h.lookups++
	if h.resolveErr != nil {
		return nil, h.resolveErr
	}
	g := h.group
	return &g, nil
}
func (h *historyFixture) GetVirtualGroupsV1(context.Context, []string) (*sdk.VirtualGroupBatch, error) {
	if h.reject {
		return &sdk.VirtualGroupBatch{}, nil
	}
	return &sdk.VirtualGroupBatch{Groups: []sdk.VirtualGroup{h.group}}, nil
}
func (h *historyFixture) ReadHistoryPage(_ context.Context, g string, after uint64, limit int) (sdk.ReadHistoryPage, error) {
	h.reads++
	out := sdk.ReadHistoryPage{GroupID: g, SnapshotMaxSeq: uint64(len(h.records)), NextAfterSeq: after, Records: []sdk.DurableMessage{}}
	for _, r := range h.records {
		if r.Seq > after {
			out.Records = append(out.Records, r)
			out.NextAfterSeq = r.Seq
			if len(out.Records) >= limit {
				break
			}
		}
	}
	out.More = out.NextAfterSeq < out.SnapshotMaxSeq
	if h.badSeq && len(out.Records) > 0 {
		out.Records = append([]sdk.DurableMessage{}, out.Records...)
		out.Records[0].Seq++
	}
	if h.changeAfterRead {
		h.group.MembershipGeneration++
	}
	return out, nil
}
func historyService(t *testing.T) (*Service, *Target, *historyFixture) {
	s, target := webService(t)
	h := &historyFixture{group: sdk.VirtualGroup{ControllerUserID: target.Machine, GroupID: "g", ConversationID: "root", Status: "ready", MembershipGeneration: 1}}
	s.historyTransport = h
	s.request = func(context.Context, *Target, string, any, string) (any, error) {
		t.Error("history opened execution channel")
		return nil, failure("FORBIDDEN")
	}
	delete(s.targets, target.RuntimeID)
	return s, target, h
}
func historyRecord(seq uint64, row Row) sdk.DurableMessage {
	raw, _ := json.Marshal(Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: row})
	return sdk.DurableMessage{GroupID: "g", Seq: seq, SenderUserID: "machine", Data: raw}
}
func TestHistoryReadDoesNotOpenRuntimeOrWriteInbox(t *testing.T) {
	s, target, h := historyService(t)
	h.records = []sdk.DurableMessage{historyRecord(1, conversationRow("1", "historical"))}
	q := m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}}
	v, e := s.ListConversationHistory(context.Background(), q)
	if e != nil || v.Data.Conversation == nil || v.Data.Conversation.Name != "historical" || v.Projection.Coverage != "complete" {
		t.Fatal(v, e)
	}
	if len(s.targets) != 0 {
		t.Fatal("read activated runtime")
	}
	rows, e := s.rows(context.Background(), target)
	if e != nil || len(rows) != 0 {
		t.Fatal("history mutated business replica", rows, e)
	}
	if h.reads != 1 {
		t.Fatal(h.reads)
	}
}
func TestHistoryResolverErrorsAreNotReplacedByMemberDirectoryFallback(t *testing.T) {
	s, _, h := historyService(t)
	for _, code := range []string{"CONFLICT", "PROTOCOL_ERROR"} {
		h.resolveErr = failure(code)
		_, e := s.ResolveConversationRead(context.Background(), m.ConversationReadQuery{ConversationID: "root"})
		expectBusinessCode(t, e, code)
	}
}

func TestHistoryRejectsSpoofGapAndMembershipChange(t *testing.T) {
	for _, kind := range []string{"sender", "gap", "membership"} {
		t.Run(kind, func(t *testing.T) {
			s, _, h := historyService(t)
			h.records = []sdk.DurableMessage{historyRecord(1, conversationRow("1", "name"))}
			code := "FORBIDDEN"
			switch kind {
			case "sender":
				h.records[0].SenderUserID = "intruder"
			case "gap":
				h.badSeq = true
				code = "PROTOCOL_ERROR"
			case "membership":
				h.changeAfterRead = true
			}
			_, e := s.ListConversationHistory(context.Background(), m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}})
			expectBusinessCode(t, e, code)
		})
	}
}
func TestHistoryRefreshKeepsCompleteSnapshotOnFailure(t *testing.T) {
	s, _, h := historyService(t)
	h.records = []sdk.DurableMessage{historyRecord(1, conversationRow("1", "old"))}
	q := m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}}
	if _, e := s.ListConversationHistory(context.Background(), q); e != nil {
		t.Fatal(e)
	}
	h.records = append(h.records, historyRecord(2, conversationRow("2", "new")))
	h.badSeq = true
	if _, e := s.ListConversationHistory(context.Background(), q); e == nil {
		t.Fatal("bad page accepted")
	}
	owner := s.history.caches["g"]
	if owner.after != 1 || !owner.complete {
		t.Fatal("failed refresh poisoned complete snapshot", owner)
	}
	h.badSeq = false
	v, e := s.ListConversationHistory(context.Background(), q)
	if e != nil || v.Data.Conversation.Name != "new" || owner.snapshots[1] == nil {
		t.Fatal(v, e)
	}
	h.reject = true
	if _, e = s.ListConversationHistory(context.Background(), q); e == nil {
		t.Fatal("revoked membership accepted")
	}
}
func TestHistoryIgnoresUnrecognizedIMDataAndHonorsCancellation(t *testing.T) {
	s, _, h := historyService(t)
	h.records = []sdk.DurableMessage{{GroupID: "g", Seq: 1, SenderUserID: "unrelated", Data: json.RawMessage(`[1,2]`)}, historyRecord(2, conversationRow("1", "name"))}
	v, e := s.ListConversationHistory(context.Background(), m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}})
	if e != nil || v.Data.Conversation == nil {
		t.Fatal(v, e)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, e = s.ListConversationHistory(ctx, m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}})
	expectBusinessCode(t, e, "CANCELLED")
}

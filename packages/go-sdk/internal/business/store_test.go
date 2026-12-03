package business

import (
	"context"
	"encoding/json"
	"path/filepath"
	"sync"
	"testing"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
)

func testDB(t *testing.T) *Database {
	t.Helper()
	d, e := OpenDatabase(filepath.Join(t.TempDir(), "business.db"))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}
func TestTransportStoreAtomicGapAndIdentity(t *testing.T) {
	ctx := context.Background()
	s := testDB(t).State("alice")
	if e := s.SaveGroupState(ctx, sdk.GroupState{GroupID: "g", JoinedAfterSeq: 4}); e != nil {
		t.Fatal(e)
	}
	ids := make(chan string, 20)
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			id, e := s.GetOrCreateClientInstanceID(ctx)
			if e != nil {
				t.Error(e)
			}
			ids <- id
		}()
	}
	wg.Wait()
	close(ids)
	first := ""
	for id := range ids {
		if first == "" {
			first = id
		}
		if id != first {
			t.Fatal("installation changed")
		}
	}
	r := sdk.DurableRecord{GroupID: "g", Seq: 6, DataHash: "six", Data: json.RawMessage(`{"type":"test"}`)}
	res, e := s.AppendDurable(ctx, r)
	if e != nil || !res.Gap || res.ReceivedSeq != 4 {
		t.Fatalf("gap: %+v %v", res, e)
	}
	r.Seq = 5
	r.DataHash = "five"
	res, e = s.AppendDurable(ctx, r)
	if e != nil || res.ReceivedSeq != 6 {
		t.Fatalf("contiguous: %+v %v", res, e)
	}
	if e = s.MarkApplied(ctx, "g", 6); e == nil {
		t.Fatal("applied skipped missing predecessor")
	}
	if e = s.MarkApplied(ctx, "g", 5); e != nil {
		t.Fatal(e)
	}
	if e = s.MarkApplied(ctx, "g", 6); e != nil {
		t.Fatal(e)
	}
	r.DataHash = "changed"
	if _, e = s.AppendDurable(ctx, r); e == nil {
		t.Fatal("conflicting duplicate accepted")
	}
	if v, _ := s.LoadAppliedSeq(ctx, "g"); v != 6 {
		t.Fatal(v)
	}
	if v, _ := s.database.State("bob").LoadAppliedSeq(ctx, "g"); v != 0 {
		t.Fatal("account leak")
	}
}
func TestStoreRestartAndCleanup(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "state.db")
	db, e := OpenDatabase(path)
	if e != nil {
		t.Fatal(e)
	}
	s := db.State("account")
	id, e := s.GetOrCreateClientInstanceID(ctx)
	if e != nil {
		t.Fatal(e)
	}
	_ = s.SaveGroupState(ctx, sdk.GroupState{GroupID: "g", Visible: true})
	_ = s.SaveVisibleGroups(ctx, []sdk.VisibleGroup{{GroupID: "g"}})
	_ = s.SaveOutbound(ctx, sdk.OutboundEnvelope{GroupID: "g", ClientMessageID: "m", DataHash: "one"})
	if e = s.SaveOutbound(ctx, sdk.OutboundEnvelope{GroupID: "g", ClientMessageID: "m", DataHash: "two"}); e == nil {
		t.Fatal("changed outbound accepted")
	}
	if e = db.Close(); e != nil {
		t.Fatal(e)
	}
	db, e = OpenDatabase(path)
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	s = db.State("account")
	next, _ := s.GetOrCreateClientInstanceID(ctx)
	if id != next {
		t.Fatal("identity lost on restart")
	}
	if e = s.CleanupGroup(ctx, "g"); e != nil {
		t.Fatal(e)
	}
	if _, ok, _ := s.LoadGroupState(ctx, "g"); ok {
		t.Fatal("group retained")
	}
	if _, ok, _ := s.LoadOutbound(ctx, "m"); ok {
		t.Fatal("outbound retained")
	}
	g, _ := s.LoadVisibleGroups(ctx)
	if len(g) != 0 {
		t.Fatal("visible group retained")
	}
}

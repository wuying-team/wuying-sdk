package agmessage

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

// 现场 OWNER 有1302个新群；完整目录必须沿第20页的游标继续，不能从头重跑。
func TestVisibleDirectory1302GroupsCompletesBeyond20Pages(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	var calls atomic.Int32
	peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpListVirtualGroups {
			return false
		}
		id, _ := f.text("frameId")
		var req map[string]any
		if err := json.Unmarshal(f.rawField("request"), &req); err != nil {
			t.Error(err)
			return true
		}
		cursor, _ := req["cursor"].(string)
		start, _ := strconv.Atoi(cursor)
		end := min(start+50, 1302)
		rows := []map[string]any{}
		for i := start; i < end; i++ {
			rows = append(rows, recentTestGroup(fmt.Sprintf("agv_large_%04d", i), 1))
		}
		next := ""
		if end < 1302 {
			next = strconv.Itoa(end)
		}
		calls.Add(1)
		fc.send(callResultFrame(id, OpListVirtualGroups, jsonData(map[string]any{"groups": rows, "nextCursor": next})))
		return true
	})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := c.refreshVisibleGroups(ctx); err != nil {
		t.Fatal(err)
	}
	groups, err := store.LoadVisibleGroups(ctx)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	for _, g := range groups {
		ids[g.GroupID] = true
	}
	if len(groups) != 1302 || len(ids) != 1302 || calls.Load() != 27 {
		t.Fatalf("groups=%d unique=%d calls=%d", len(groups), len(ids), calls.Load())
	}
}

// 从Connect启动验证全部1302群历史；第21页换连接也不能提前Ready或混入旧代际目录。
func TestFullColdStart1302GroupsWaitsForLastHistoryAcrossReconnect(t *testing.T) {
	for _, disconnect := range []bool{false, true} {
		t.Run(fmt.Sprint(disconnect), func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			rows := make([]map[string]any, 1302)
			byID := map[string]map[string]any{}
			for i := range rows {
				id := fmt.Sprintf("agv_cold_%04d", i)
				rows[i] = recentTestGroup(id, 1)
				rows[i]["persistedSeq"] = 1
				byID[id] = rows[i]
				peer.setHistory(id, coldRecords(1))
			}
			var dropped atomic.Bool
			var pages atomic.Int32
			peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
				op, _ := f.text("operation")
				id, _ := f.text("frameId")
				var req map[string]any
				if err := json.Unmarshal(f.rawField("request"), &req); err != nil {
					t.Error(err)
					return true
				}
				if op == OpGetVirtualGroup {
					gid, _ := req["groupId"].(string)
					fc.send(callResultFrame(id, op, jsonData(byID[gid])))
					return true
				}
				if op != OpListVirtualGroups {
					return false
				}
				cursor, _ := req["cursor"].(string)
				start, _ := strconv.Atoi(cursor)
				if disconnect && start == 1000 && dropped.CompareAndSwap(false, true) {
					fc.closeNow()
					return true
				}
				end := min(start+50, len(rows))
				next := ""
				if end < len(rows) {
					next = strconv.Itoa(end)
				}
				pages.Add(1)
				fc.send(callResultFrame(id, op, jsonData(map[string]any{"groups": rows[start:end], "nextCursor": next})))
				return true
			})
			lastID := "agv_cold_1301"
			held := make(chan recordedFrame, 1)
			peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
				id, _ := f.text("groupId")
				if id != lastID {
					return false
				}
				select {
				case held <- recordedFrame{conn: fc, f: f}:
				default:
				}
				return true
			})
			c := newTestClient(t, peer, store, nil)
			ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()
			result := make(chan error, 1)
			go func() {
				for {
					err := c.Connect(ctx)
					if err == nil || ctx.Err() != nil {
						result <- err
						return
					}
				}
			}()
			var request recordedFrame
			select {
			case request = <-held:
			case <-ctx.Done():
				t.Fatal("last history not reached", ctx.Err())
			}
			if c.LinkState(LinkGroupMessage) == LinkReady || store.receivedSeq(lastID) != 0 {
				t.Fatal("premature Ready")
			}
			select {
			case err := <-result:
				t.Fatalf("Connect ended before last history: %v", err)
			default:
			}
			frameID, _ := request.f.text("frameId")
			request.conn.send(historyPageFrame(frameID, lastID, 1, 1, false, coldRecords(1)))
			select {
			case err := <-result:
				if err != nil {
					t.Fatal(err)
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			groups, _ := store.LoadVisibleGroups(ctx)
			if len(groups) != 1302 {
				t.Fatal("incomplete directory", len(groups))
			}
			for _, g := range groups {
				if store.receivedSeq(g.GroupID) != 1 || store.inboxCount(g.GroupID) != 1 {
					t.Fatal("missing or duplicate history", g.GroupID)
				}
			}
			expected := int32(27)
			if disconnect {
				expected += 20
				if peer.connCount() < 2 {
					t.Fatal("no reconnect")
				}
			}
			if pages.Load() != expected {
				t.Fatalf("directory pages=%d want=%d", pages.Load(), expected)
			}
		})
	}
}

package business

import (
	"encoding/json"
	"os"
	"reflect"
	"sort"
	"testing"
)

func TestJSProjectionContractFixtures(t *testing.T) {
	raw, e := os.ReadFile("testdata/projection.json")
	if e != nil {
		t.Fatal(e)
	}
	var fixture struct {
		Cases []struct {
			Name     string
			Rows     []Row
			Expected map[string]any
		}
	}
	if e = decode(raw, &fixture); e != nil {
		t.Fatal(e)
	}
	for _, c := range fixture.Cases {
		t.Run(c.Name, func(t *testing.T) {
			rows := []ArchivedRow{}
			for _, r := range c.Rows {
				rows = append(rows, ArchivedRow{Row: r})
			}
			v, e := Project("runtime", rows)
			if e != nil {
				t.Fatal(e)
			}
			reversed := append([]ArchivedRow(nil), rows...)
			for i, j := 0, len(reversed)-1; i < j; i, j = i+1, j-1 {
				reversed[i], reversed[j] = reversed[j], reversed[i]
			}
			reverseView, err := Project("runtime", reversed)
			if err != nil || !reflect.DeepEqual(v.Messages, reverseView.Messages) {
				t.Fatalf("row-order-dependent messages: %v", err)
			}
			conversations := []map[string]any{}
			messages := []map[string]any{}
			turns := []map[string]any{}
			configs := map[string]any{}
			for _, x := range v.Conversations {
				conversations = append(conversations, map[string]any{"conversationId": x.ConversationID, "name": x.Name, "mode": x.Mode, "revision": x.Revision})
			}
			for _, x := range v.Messages {
				messages = append(messages, map[string]any{"conversationId": x.ConversationID, "messageId": x.MessageID, "turnId": x.TurnID, "state": x.State, "position": x.Position, "revision": x.Revision, "blocks": x.Blocks, "actor": x.Sender.Actor, "displayName": x.Sender.DisplayName})
			}
			for _, x := range v.Turns {
				turns = append(turns, map[string]any{"conversationId": x.ConversationID, "turnId": x.TurnID, "state": x.State, "revision": x.Revision})
			}
			for id, x := range v.Configs {
				configs[id] = map[string]any{"desired": x.Desired, "writeVersion": x.WriteVersion, "application": x.Application}
			}
			for _, values := range [][]map[string]any{conversations, messages, turns} {
				sort.Slice(values, func(i, j int) bool {
					a, _ := json.Marshal(values[i])
					b, _ := json.Marshal(values[j])
					return string(a) < string(b)
				})
			}
			actual := map[string]any{"name": c.Name, "conversations": conversations, "messages": messages, "turns": turns, "configs": configs}
			encoded, _ := json.Marshal(actual)
			var normalized map[string]any
			_ = decode(encoded, &normalized)
			if !reflect.DeepEqual(normalized, c.Expected) {
				expected, _ := json.MarshalIndent(c.Expected, "", "  ")
				got, _ := json.MarshalIndent(normalized, "", "  ")
				t.Fatalf("JS contract mismatch\nwant %s\ngot %s", expected, got)
			}
		})
	}
}

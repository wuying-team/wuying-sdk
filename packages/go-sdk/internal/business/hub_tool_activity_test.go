package business

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestHubToolActivitySharedSnapshots(t *testing.T) {
	raw, err := os.ReadFile("../../../../testdata/live-process/execution-activity-tool-snapshots.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Cases []struct {
			Name     string
			Frames   []map[string]any
			Expected struct {
				ExpectedName               *string
				ToolCount                  int
				State                      string
				TextPresent, ResultPresent bool
				FrameCount                 int
				TextJSON                   map[string]any
			}
		}
	}
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, tc := range fixture.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			rows := []entry{}
			before, _ := json.Marshal(tc.Frames)
			for _, f := range tc.Frames {
				rows = append(rows, entry{row: publishedToolRow(t, f), p: f})
			}
			tools := hubActivities("runtime", rows)
			count := 0
			for _, a := range tools {
				if a.Kind != "tool" {
					continue
				}
				count++
				e := tc.Expected
				wantedName := "exec_command"
				if e.ExpectedName != nil {
					wantedName = *e.ExpectedName
				}
				if a.ConversationID != "root" || a.TurnID != "run" || a.ToolCallID != "functions.exec_command:0" || a.Name != wantedName || a.State != e.State || (strings.TrimSpace(a.Text) != "") != e.TextPresent || (strings.TrimSpace(a.Result) != "") != e.ResultPresent || e.FrameCount > 0 && a.FrameCount != e.FrameCount {
					t.Fatal("tool metadata/state differs", a.State, a.Kind, a.FrameCount)
				}
				if e.TextJSON != nil {
					var v map[string]any
					if err := json.Unmarshal([]byte(a.Text), &v); err != nil || text(v["synthetic"]) != "original-input" {
						t.Fatal("input projection changed")
					}
				}
			}
			if count != tc.Expected.ToolCount {
				t.Fatal("tool count", count, "want", tc.Expected.ToolCount)
			}
			after, _ := json.Marshal(tc.Frames)
			if string(before) != string(after) {
				t.Fatal("source frames mutated")
			}
		})
	}
}

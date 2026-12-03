package business

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"os"
	"reflect"
	"strconv"
	"testing"
)

func TestCurrentNodeBehaviorFixtures(t *testing.T) {
	raw, e := os.ReadFile("testdata/node_alignment.json")
	if e != nil {
		t.Fatal(e)
	}
	var fixture struct {
		Cases []struct {
			Name, Kind, Domain, Owner, Primary string
			Input                              any
			Ref                                map[string]any
			Base                               m.Projection
			Facts                              ReadinessFacts
			Replies                            []any
			Steps                              []struct {
				Store  []Row
				Rows   []Row
				Live   bool
				Stream *struct{ ID, Sequence string }
			}
			Expected map[string]any
		}
	}
	if e = decode(raw, &fixture); e != nil {
		t.Fatal(e)
	}
	for _, c := range fixture.Cases {
		t.Run(c.Name, func(t *testing.T) {
			ref, _ := Remarshal[m.ConversationRef](c.Ref)
			var value any
			var e error
			switch c.Kind {
			case "storage":
				value, e = StorageContext(c.Input, ref)
			case "presentation":
				input := obj(c.Input)
				message, _ := Remarshal[m.Message](input["message"])
				value, e = BuildPresentation(message, obj(input["detail"]), input["authoritative"] == true, input["redacted"] == true)
			case "files":
				r, _ := Remarshal[m.MessageFilesQuery](c.Ref)
				value, e = MessageFiles(c.Input, r)
			case "target":
				value, e = AttachmentTarget(c.Input, ref)
			case "attachment":
				r, _ := Remarshal[IMGroupFileRequest](c.Ref)
				value, e = IMGroupResult(c.Input, r)
			case "summary":
				value, e = SummaryConversation(obj(c.Input), ref.RuntimeID, c.Owner)
			case "ready":
				value = ScopedProjection(c.Base, c.Domain, c.Facts)
			case "expert":
				at := 0
				value, e = expertDirectory(ref.RuntimeID, c.Primary, func(string, any) (any, error) { v := c.Replies[at]; at++; return v, nil })
			case "live":
				root := newLiveRoot(nil, ref, m.ConversationReadBinding{})
				for _, step := range c.Steps {
					root.store(step.Store)
					if step.Stream != nil {
						seq, _ := strconv.ParseUint(step.Stream.Sequence, 10, 64)
						prior := root.streams[step.Stream.ID]
						if prior != 0 && seq != prior+1 {
							root.gap("STREAM_GAP")
							delete(root.streams, step.Stream.ID)
							continue
						}
						if prior == 0 && seq != 1 {
							root.gap("MISSING_STREAM_START")
						}
						root.streams[step.Stream.ID] = seq
					}
					for _, row := range step.Rows {
						root.consume(row, step.Live)
					}
				}
				snap := root.snapshot()
				items := []any{}
				for _, i := range snap.Items {
					text := i.Payload.Text
					if i.Kind == "progress_text" {
						text = ""
						for _, b := range i.Payload.Blocks {
							text += b.Text
						}
					}
					items = append(items, map[string]any{"kind": i.Kind, "state": i.State, "sourceConversationId": i.SourceConversationID, "runId": i.RunID, "scope": i.Scope, "text": text, "name": i.Payload.Name, "input": i.Payload.Input, "output": i.Payload.Output})
				}
				value = map[string]any{"items": items, "reason": snap.Coverage.ReasonCode, "diagnostics": snap.Diagnostics}
			default:
				t.Fatal(c.Kind)
			}
			actual := map[string]any{"value": value}
			if e != nil {
				b, ok := e.(*m.BusinessError)
				if !ok {
					t.Fatal(e)
				}
				actual = map[string]any{"error": b.Code}
			}
			a, _ := json.Marshal(actual)
			var decoded any
			_ = decode(a, &decoded)
			if !reflect.DeepEqual(decoded, c.Expected) {
				t.Fatalf("Node/Go mismatch\nGo: %s\nNode: %s", a, mustJSON(c.Expected))
			}
		})
	}
}
func mustJSON(v any) string { b, _ := json.Marshal(v); return string(b) }

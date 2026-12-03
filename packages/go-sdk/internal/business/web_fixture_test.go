package business

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"os"
	"reflect"
	"testing"
)

func TestJSWebContractFixtures(t *testing.T) {
	b, e := os.ReadFile("testdata/web_alignment.json")
	if e != nil {
		t.Fatal(e)
	}
	var data struct {
		Cases []struct {
			Rows       []Row
			Agents     []any
			Name, Kind string
			Input      map[string]any
			Ref        m.ConversationRef
			Expected   any
		}
	}
	if e = decode(b, &data); e != nil {
		t.Fatal(e)
	}
	for _, c := range data.Cases {
		if c.Kind == "groups" || c.Kind == "rows" {
			continue
		}
		t.Run(c.Name, func(t *testing.T) {
			var actual any
			var e error
			switch c.Kind {
			case "hub":
				raw := []entry{}
				for _, r := range c.Rows {
					p, err := payload(r)
					if err != nil {
						t.Fatal(err)
					}
					raw = append(raw, entry{r, p})
				}
				actual = hubActivities("runtime", raw)
			case "native":
				rows := []ArchivedRow{}
				for _, r := range c.Rows {
					rows = append(rows, ArchivedRow{Row: r})
				}
				v, err := Project("runtime", rows)
				if err != nil {
					t.Fatal(err)
				}
				enrichCatalog(&v, "runtime", c.Agents)
				members := []m.Member{}
				for _, xs := range v.Members {
					members = append(members, xs...)
				}
				actual = map[string]any{"conversations": v.Conversations, "members": members, "memberCandidates": v.MemberCandidates}
			case "models":
				actual, e = ModelCatalog(c.Input)
			case "executions":
				actual, e = ExecutionSnapshot(c.Input, c.Ref)
			case "presentation":
				msg, _ := Remarshal[m.Message](c.Input["message"])
				actual, e = BuildPresentation(msg, obj(c.Input["detail"]), c.Input["authoritative"] == true, c.Input["redacted"] == true)
			}
			if e != nil {
				t.Fatal(e)
			}
			b, _ := json.Marshal(actual)
			var got any
			_ = decode(b, &got)
			if !reflect.DeepEqual(got, c.Expected) {
				want, _ := json.MarshalIndent(c.Expected, "", "  ")
				got, _ := json.MarshalIndent(got, "", "  ")
				t.Fatalf("JS mismatch\nwant %s\ngot %s", want, got)
			}
		})
	}
}

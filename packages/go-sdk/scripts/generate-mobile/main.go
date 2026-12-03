// Generate a static, type-checked mobile adapter from the public business Managers.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/printer"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

func main() {
	fs := token.NewFileSet()
	packages, err := parser.ParseDir(fs, "manager", func(f os.FileInfo) bool { return !strings.HasSuffix(f.Name(), "_test.go") }, 0)
	must(err)
	type method struct {
		Name        string `json:"name"`
		GoMethod    string `json:"goMethod"`
		Signature   string `json:"signature"`
		Mode        string `json:"mode"`
		Request     string `json:"request"`
		Options     bool   `json:"options,omitempty"`
		Data        bool   `json:"data,omitempty"`
		Pagination  bool   `json:"pagination,omitempty"`
		ReadOptions bool   `json:"readOptions,omitempty"`
	}
	methods := []method{}
	cases := map[string]string{}
	expr := func(n ast.Node) string { var b bytes.Buffer; must(printer.Fprint(&b, fs, n)); return b.String() }
	for _, file := range packages["manager"].Files {
		for _, d := range file.Decls {
			fn, ok := d.(*ast.FuncDecl)
			if !ok || fn.Recv == nil || !fn.Name.IsExported() {
				continue
			}
			receiver := expr(fn.Recv.List[0].Type)
			prefix, field := "", ""
			switch receiver {
			case "*AgentManager":
				prefix = "agent"
				field = "agents"
			case "*ConversationManager":
				prefix = "conversation"
				field = "conversations"
			case "*SkillManager":
				prefix = "skill"
				field = "skills"
			case "*RuntimeManager":
				prefix = "runtime"
				field = "runtimes"
			case "*CreditManager":
				prefix = "credit"
				field = "credits"
			case "*AttachmentManager":
				prefix = "attachment"
				field = "attachments"
			case "*WorkspaceManager":
				prefix = "workspace"
				field = "workspaces"
			default:
				continue
			}
			// Administrator command observers are not part of the user-mode mobile JSON contract.
			if prefix == "runtime" && (fn.Name.Name == "RunCommand" || fn.Name.Name == "SubscribeCommand") {
				continue
			}
			name := prefix + "." + strings.ToLower(fn.Name.Name[:1]) + fn.Name.Name[1:]
			item := method{Name: name, GoMethod: receiver + "." + fn.Name.Name, Signature: expr(fn.Type), Mode: "call"}
			cloud := prefix == "skill" || prefix == "credit" || (prefix == "runtime" && fn.Name.Name != "ListRuntimes" && fn.Name.Name != "SubscribeRuntimes" && fn.Name.Name != "GetHostCapabilities")
			params := []string{"ctx"}
			body := ""
			for _, f := range fn.Type.Params.List[1:] {
				typ := expr(f.Type)
				if prefix == "runtime" {
					typ = strings.ReplaceAll(typ, "model.", "m.")
				}
				switch {
				case typ == "func(m.GroupSyncState)":
					item.Mode = "subscribe"
					params = append(params, "func(v m.GroupSyncState){h.snapshot(v)}")
				case strings.HasPrefix(typ, "m.SubscriptionListener["):
					item.Mode = "subscribe"
					value := strings.TrimSuffix(strings.TrimPrefix(typ, "m.SubscriptionListener["), "]")
					params = append(params, fmt.Sprintf("m.SubscriptionListener[%s]{OnSnapshot:func(v m.Snapshot[%s]){h.snapshot(v)},OnError:func(e error){h.fail(e);h.stop()}}", value, value))
				case typ == "...m.ReadOptions":
					item.ReadOptions = true
					params = append(params, "readOptions")
				case typ == "...m.ListOptions":
					item.Pagination = true
					params = append(params, "pagination")
				case typ == "...CallOption":
					continue
				case typ == "...m.MutationOptions":
					item.Options = true
					params = append(params, "p.Options...")
				default:
					if cloud && strings.HasPrefix(typ, "*") {
						typ = "*manager." + strings.TrimPrefix(typ, "*")
					}
					item.Request = typ
					decoder := "decodeRequest"
					if cloud {
						decoder = "decodeCloudRequest"
					}
					body += "var request " + typ + "\nif err:=" + decoder + "(p.Request,&request);err!=nil{return nil,err}\n"
					params = append(params, "request")
					if typ == "m.StageAttachmentRequest" || typ == "m.StageDraftAttachmentRequest" {
						item.Data = true
						body += "request.Data=data\n"
					}
				}
			}
			if item.Pagination {
				body = strings.ReplaceAll(body, "(p.Request,", "(listJSON,")
				body = "listJSON,pagination,err:=splitListRequest(p.Request)\nif err!=nil{return nil,err}\n" + body
				if item.Request == "" {
					item.Request = "m.ListOptions"
					body += "if string(listJSON)!=\"{}\" {return nil,invalid()}\n"
				}
			}
			if item.ReadOptions {
				body = strings.ReplaceAll(body, "(p.Request,", "(readJSON,")
				body = "readJSON,readOptions,err:=splitReadRequest(p.Request)\nif err!=nil{return nil,err}\n" + body
			}
			call := "c." + field + "." + fn.Name.Name + "(" + strings.Join(params, ",") + ")"
			if fn.Name.Name == "SendMessageStream" {
				item.Mode = "stream"
				body += "return nil,pumpStream(ctx," + call + ",h)\n"
			} else if item.Mode == "subscribe" {
				body += "sub,err:=" + call + "\nif err!=nil{return nil,err}\nh.subscribed()\ndefer sub.Unsubscribe()\n<-ctx.Done()\nreturn nil,ctx.Err()\n"
			} else if len(fn.Type.Results.List) == 1 {
				if cloud {
					body += "return nil,cloudFailure(" + call + ",true)\n"
				} else {
					body += "return nil," + call + "\n"
				}
			} else {
				if cloud {
					body += "value,err:=" + call + "\nreturn cloudValue(value),cloudFailure(err,cloudWrite(name))\n"
				} else {
					body += "return " + call + "\n"
				}
			}
			if !item.Data {
				body = "if len(data)!=0{return nil,invalid()}\n" + body
			}
			if !item.Options {
				body = "if len(p.Options)!=0{return nil,invalid()}\n" + body
			}
			if item.Request == "" {
				body = "if string(p.Request)!=\"{}\" && string(p.Request)!=\"null\" {return nil,invalid()}\n" + body
			}
			cases[name] = "case " + fmt.Sprintf("%q", name) + ":\n" + body
			methods = append(methods, item)
		}
	}
	sort.Slice(methods, func(i, j int) bool { return methods[i].Name < methods[j].Name })
	var b bytes.Buffer
	b.WriteString("// Code generated by go run ./scripts/generate-mobile; DO NOT EDIT.\npackage mobile\nimport(\"context\";m \"github.com/aliyun/wuying-sdk-go/model\";\"github.com/aliyun/wuying-sdk-go/manager\")\nfunc(c *Client)dispatch(ctx context.Context,name string,p parameters,data []byte,h *Operation)(any,error){switch name{\n")
	for _, m := range methods {
		b.WriteString(cases[m.Name])
	}
	b.WriteString("default:return nil,unsupported()}}\n")
	out, err := format.Source(b.Bytes())
	must(err)
	write("mobile/dispatch_generated.go", out)
	var policies strings.Builder
	policies.WriteString("// Code generated by go run ./scripts/generate-mobile; DO NOT EDIT.\npackage mobile\nfunc methodPolicy(name string)(string,bool,bool){switch name{\n")
	for _, item := range methods {
		fmt.Fprintf(&policies, "case %q:return %q,%t,true\n", item.Name, item.Mode, item.Data)
	}
	policies.WriteString("default:return \"\",false,false}}\n")
	policy, err := format.Source([]byte(policies.String()))
	must(err)
	write("mobile/policy_generated.go", policy)
	manifest, err := json.MarshalIndent(struct {
		SchemaVersion int      `json:"schemaVersion"`
		Methods       []method `json:"methods"`
	}{1, methods}, "", "  ")
	must(err)
	write("mobile/api.json", append(manifest, '\n'))
	var kotlin, swift strings.Builder
	kotlin.WriteString("// Generated by Go scripts/generate-mobile.\npackage com.aliyun.wuying.sdk;\n\npublic final class Methods {\n    private Methods() {}\n")
	swift.WriteString("// Generated by Go scripts/generate-mobile.\npublic enum Methods {\n")
	for _, m := range methods {
		parts := strings.Split(m.Name, ".")
		symbol := parts[0] + strings.ToUpper(parts[1][:1]) + parts[1][1:]
		fmt.Fprintf(&kotlin, "    public static final String %s = %q;\n", symbol, m.Name)
		fmt.Fprintf(&swift, "    public static let %s = %q\n", symbol, m.Name)
	}
	kotlin.WriteString("}\n")
	swift.WriteString("}\n")
	write("../android-sdk/sdk/src/main/java/com/aliyun/wuying/sdk/Methods.java", []byte(kotlin.String()))
	write("../ios-sdk/Sources/WuyingSDK/Methods.swift", []byte(swift.String()))
	fmt.Printf("Generated %d mobile methods\n", len(methods))
}
func must(e error) {
	if e != nil {
		panic(e)
	}
}
func write(p string, b []byte) {
	must(os.MkdirAll(filepath.Dir(p), 0755))
	must(os.WriteFile(p, b, 0644))
}

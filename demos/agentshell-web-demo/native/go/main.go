// Native SDK stdio host. It owns transport resources, never business state or RPC routing.
package main

import (
	"bufio"
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"time"

	wuying "github.com/aliyun/wuying-sdk-go"
	"github.com/aliyun/wuying-sdk-go/config"
	m "github.com/aliyun/wuying-sdk-go/model"
)

const maxFrame = 24 * 1024 * 1024

//go:embed native-api.json
var apiJSON []byte

type method struct {
	Name    string `json:"name"`
	Mode    string `json:"mode"`
	Request bool   `json:"request"`
	Options bool   `json:"options,omitempty"`
	Data    bool   `json:"data,omitempty"`
}
type frame struct {
	Type     string                     `json:"type"`
	ID       string                     `json:"id"`
	Method   string                     `json:"method"`
	Config   map[string]json.RawMessage `json:"config"`
	Envelope json.RawMessage            `json:"envelope"`
	Timeout  int                        `json:"timeoutMillis"`
	Data     string                     `json:"data"`
}
type operation struct {
	cancel  context.CancelFunc
	cleanup func()
}
type host struct {
	mu       sync.Mutex
	write    sync.Mutex
	client   *wuying.Client
	managers map[string]reflect.Value
	methods  map[string]method
	active   map[string]*operation
	life     context.Context
	cancel   context.CancelFunc
}

func (h *host) send(v any) {
	raw, e := json.Marshal(v)
	if e != nil || len(raw) > maxFrame {
		h.cancel()
		return
	}
	h.write.Lock()
	defer h.write.Unlock()
	_, _ = os.Stdout.Write(append(raw, '\n'))
}
func (h *host) event(id, kind string, data any, terminal bool) {
	h.send(map[string]any{"id": id, "event": map[string]any{"kind": kind, "data": wireValue(data), "terminal": terminal}})
}
func (h *host) fail(id string, e error) { h.report(id, e, true) }
func (h *host) report(id string, e error, terminal bool) {
	code, outcome := "SDK_ERROR", "unknown"
	retry := false
	trace := ""
	var b *m.BusinessError
	if errors.As(e, &b) {
		code = b.Code
		outcome = b.Outcome
		retry = b.Retryable
		trace = b.TraceID
	}
	h.send(map[string]any{"id": id, "event": map[string]any{"kind": "error", "terminal": terminal, "error": map[string]any{"code": code, "outcome": outcome, "retryable": retry, "traceId": trace}}})
}
func invalid() error { return m.NewBusinessError("INVALID_ARGUMENT", "not_started") }
func stringValue(v map[string]json.RawMessage, key string) string {
	var s string
	_ = json.Unmarshal(v[key], &s)
	return s
}
func (h *host) initialize(f frame) error {
	if f.ID != "init" || h.client != nil || len(f.Config) > 7 {
		return invalid()
	}
	for k := range f.Config {
		if !strings.Contains("|authCode|loginToken|sessionId|endUserId|loginRegionId|clientId|streamingEnabled|", "|"+k+"|") {
			return invalid()
		}
	}
	dir := os.Getenv("DEMO_DATA_DIR")
	if dir == "" {
		return invalid()
	}
	c, e := wuying.NewClient(wuying.ClientOptions{AuthCode: stringValue(f.Config, "authCode"), LoginToken: stringValue(f.Config, "loginToken"), SessionID: stringValue(f.Config, "sessionId"), EndUserID: stringValue(f.Config, "endUserId"), LoginRegionID: stringValue(f.Config, "loginRegionId")}, &config.UserConfig{ClientID: stringValue(f.Config, "clientId"), DataPath: filepath.Join(dir, "sdk.db"), Logger: config.DiscardLogger, Streaming: &config.StreamingConfig{Enabled: true}, InitialSync: &config.InitialSyncConfig{ReadyGroupLimit: 1}})
	if e != nil {
		return e
	}
	h.client = c
	h.managers = map[string]reflect.Value{}
	h.methods = map[string]method{}
	list := []method{}
	var api struct{ Methods []struct{ Name string } }
	if json.Unmarshal(apiJSON, &api) != nil {
		return invalid()
	}
	allowed := map[string]bool{}
	for _, v := range api.Methods {
		allowed[v.Name] = true
	}
	for _, name := range []string{"Agent", "Conversation", "Resource", "CloudAgent", "Skill", "Model", "Credit"} {
		builder := reflect.ValueOf(c).MethodByName("Build" + name + "Manager")
		if !builder.IsValid() {
			continue
		}
		out := builder.Call([]reflect.Value{reflect.ValueOf(h.life)})
		if len(out) > 1 && !out[1].IsNil() {
			return out[1].Interface().(error)
		}
		manager := out[0]
		prefix := strings.ToLower(name[:1]) + name[1:]
		h.managers[prefix] = manager
		for i := 0; i < manager.Type().NumMethod(); i++ {
			definition := manager.Type().Method(i)
			name := definition.Name
			fn := manager.Method(i)
			t := fn.Type()
			if t.NumIn() < 1 || !t.In(0).Implements(reflect.TypeOf((*context.Context)(nil)).Elem()) {
				continue
			}
			m := method{Name: prefix + "." + strings.ToLower(name[:1]) + name[1:], Mode: "call"}
			if !allowed[m.Name] {
				continue
			}
			if t.NumIn() > 1 {
				m.Request = true
			}
			if t.IsVariadic() {
				m.Options = true
			}
			for j := 1; j < t.NumIn(); j++ {
				if strings.HasPrefix(t.In(j).Name(), "Observer[") {
					m.Mode = "observe"
					m.Request = j > 1
				}
			}
			if name == "SendMessageStream" {
				m.Mode = "stream"
			}
			if name == "StageAttachment" || name == "StageDraftAttachment" {
				m.Data = true
			}
			h.methods[m.Name] = m
			list = append(list, m)
		}
	}
	h.send(map[string]any{"id": "init", "type": "ready", "protocol": "agentshell-native-sdk-v1", "backend": "go", "manifest": map[string]any{"schemaVersion": 1, "methods": list}})
	return nil
}
func (h *host) stop(id string) {
	h.mu.Lock()
	op := h.active[id]
	delete(h.active, id)
	h.mu.Unlock()
	if op != nil {
		op.cancel()
		if op.cleanup != nil {
			op.cleanup()
		}
	}
}
func decode(raw json.RawMessage, t reflect.Type) (reflect.Value, error) {
	var input any
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	if decoder.Decode(&input) != nil {
		return reflect.Value{}, invalid()
	}
	normalized, e := wireInput(input, t, 0)
	if e != nil {
		return reflect.Value{}, e
	}
	raw, e = json.Marshal(normalized)
	if e != nil {
		return reflect.Value{}, invalid()
	}
	v := reflect.New(t)
	d := json.NewDecoder(strings.NewReader(string(raw)))
	d.DisallowUnknownFields()
	if e := d.Decode(v.Interface()); e != nil {
		return reflect.Value{}, invalid()
	}
	return v.Elem(), nil
}
func (h *host) run(f frame) {
	h.mu.Lock()
	descriptor, ok := h.methods[f.Method]
	if !ok || len(h.active) >= 64 || f.ID == "" || len(f.ID) > 128 || h.active[f.ID] != nil {
		h.mu.Unlock()
		h.fail(f.ID, invalid())
		return
	}
	var ctx context.Context
	var cancel context.CancelFunc
	if descriptor.Mode == "observe" {
		ctx, cancel = context.WithCancel(h.life)
	} else {
		timeout := f.Timeout
		if timeout < 1 || timeout > map[bool]int{true: 3600000, false: 600000}[descriptor.Mode == "stream"] {
			h.mu.Unlock()
			h.fail(f.ID, invalid())
			return
		}
		ctx, cancel = context.WithTimeout(h.life, time.Duration(timeout)*time.Millisecond)
	}
	h.active[f.ID] = &operation{cancel: cancel}
	h.mu.Unlock()
	go func() {
		defer h.stop(f.ID)
		defer func() {
			if recover() != nil {
				h.fail(f.ID, m.NewBusinessError("SDK_ERROR", "unknown"))
			}
		}()
		var envelope struct {
			Request json.RawMessage `json:"request"`
			Options json.RawMessage `json:"options"`
		}
		if json.Unmarshal(f.Envelope, &envelope) != nil {
			h.fail(f.ID, invalid())
			return
		}
		if len(envelope.Request) == 0 {
			envelope.Request = json.RawMessage(`{}`)
		}
		split := strings.SplitN(f.Method, ".", 2)
		fn := h.managers[split[0]].MethodByName(strings.ToUpper(split[1][:1]) + split[1][1:])
		t := fn.Type()
		args := []reflect.Value{reflect.ValueOf(ctx)}
		for j := 1; j < t.NumIn(); j++ {
			typ := t.In(j)
			if strings.HasPrefix(typ.Name(), "Observer[") {
				observer := reflect.New(typ).Elem()
				observer.FieldByName("OnSnapshot").Set(reflect.MakeFunc(observer.FieldByName("OnSnapshot").Type(), func(v []reflect.Value) []reflect.Value {
					if ctx.Err() == nil {
						h.event(f.ID, "snapshot", v[0].Interface(), false)
					}
					return nil
				}))
				observer.FieldByName("OnError").Set(reflect.MakeFunc(observer.FieldByName("OnError").Type(), func(v []reflect.Value) []reflect.Value {
					if ctx.Err() == nil {
						h.report(f.ID, v[0].Interface().(error), false)
					}
					return nil
				}))
				args = append(args, observer)
			} else if t.IsVariadic() && j == t.NumIn()-1 {
				raw := envelope.Options
				if len(raw) == 0 {
					raw = []byte(`[]`)
				}
				v, e := decode(raw, typ)
				if e != nil {
					h.fail(f.ID, e)
					return
				}
				args = append(args, v)
			} else {
				v, e := decode(envelope.Request, typ)
				if e != nil {
					h.fail(f.ID, e)
					return
				}
				if descriptor.Data {
					data, e := base64.StdEncoding.DecodeString(f.Data)
					if e != nil || len(data) < 1 || len(data) > 10*1024*1024 {
						h.fail(f.ID, invalid())
						return
					}
					v.FieldByName("Data").SetBytes(data)
				}
				args = append(args, v)
			}
		}
		var results []reflect.Value
		if t.IsVariadic() {
			results = fn.CallSlice(args)
		} else {
			results = fn.Call(args)
		}
		if len(results) > 1 && !results[len(results)-1].IsNil() {
			h.fail(f.ID, results[len(results)-1].Interface().(error))
			return
		}
		if len(results) == 1 && results[0].Type().Implements(reflect.TypeOf((*error)(nil)).Elem()) {
			if !results[0].IsNil() {
				h.fail(f.ID, results[0].Interface().(error))
			} else {
				h.event(f.ID, "result", nil, true)
			}
			return
		}
		value := results[0].Interface()
		if descriptor.Mode == "observe" {
			subscription := value.(m.Subscription)
			defer subscription.Unsubscribe()
			h.send(map[string]any{"id": f.ID, "type": "started"})
			<-ctx.Done()
			return
		}
		if descriptor.Mode == "stream" {
			stream := value.(m.MessageStream)
			defer stream.Close()
			accepted, e := stream.Accepted(ctx)
			if e != nil {
				h.fail(f.ID, e)
				return
			}
			h.event(f.ID, "accepted", accepted, false)
			for {
				chunk, e := stream.Next(ctx)
				if e == io.EOF {
					break
				}
				if e != nil {
					h.fail(f.ID, e)
					return
				}
				h.event(f.ID, "chunk", chunk, false)
			}
			result, e := stream.Result(ctx)
			if e != nil {
				h.fail(f.ID, e)
				return
			}
			h.event(f.ID, "completed", result, true)
			return
		}
		h.event(f.ID, "result", value, true)
	}()
}
func main() {
	ctx, cancel := context.WithCancel(context.Background())
	h := &host{life: ctx, cancel: cancel, active: map[string]*operation{}}
	defer cancel()
	defer func() {
		if h.client != nil {
			_ = h.client.Close()
		}
	}()
	scan := bufio.NewScanner(os.Stdin)
	scan.Buffer(make([]byte, 4096), maxFrame)
	for scan.Scan() {
		var f frame
		if json.Unmarshal(scan.Bytes(), &f) != nil {
			return
		}
		switch f.Type {
		case "init":
			if e := h.initialize(f); e != nil {
				h.fail("init", e)
				return
			}
		case "start":
			if h.client == nil {
				return
			}
			h.run(f)
		case "cancel":
			h.stop(f.ID)
		default:
			return
		}
	}
}

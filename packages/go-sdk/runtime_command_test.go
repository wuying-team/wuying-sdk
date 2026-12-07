package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

func commandRequest() *model.RunCommandRequest {
	return &model.RunCommandRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a", "b"}, Type: "RunPowerShellScript", CommandContent: "write-output private-script", PollIntervalMs: 10}
}
func commandResult(id, status string, exit int64, output string) map[string]any {
	return map[string]any{"DesktopId": id, "InvocationStatus": status, "ExitCode": exit, "Output": output}
}
func invocation(rows ...map[string]any) map[string]any {
	return map[string]any{"Invocations": []map[string]any{{"InvokeId": "invoke", "InvokeDesktops": rows}}}
}

type commandObserver struct {
	events chan model.RuntimeCommandEvent
	errs   chan error
}

func newCommandObserver() *commandObserver {
	return &commandObserver{make(chan model.RuntimeCommandEvent, 128), make(chan error, 1)}
}
func (o *commandObserver) observer() model.RuntimeCommandListener {
	return model.RuntimeCommandListener{OnEvent: func(e model.RuntimeCommandEvent) { o.events <- e }, OnError: func(e error) { o.errs <- e }}
}
func (o *commandObserver) completed(t *testing.T) []model.RuntimeCommandEvent {
	t.Helper()
	events := []model.RuntimeCommandEvent{}
	timer := time.NewTimer(3 * time.Second)
	defer timer.Stop()
	for {
		select {
		case e := <-o.events:
			events = append(events, e)
			if e.Kind == "completed" {
				return events
			}
		case e := <-o.errs:
			t.Fatal(e)
		case <-timer.C:
			t.Fatal("no terminal command event")
		}
	}
}
func (o *commandObserver) error(t *testing.T) *model.BusinessError {
	t.Helper()
	select {
	case err := <-o.errs:
		var e *model.BusinessError
		if !errors.As(err, &e) {
			t.Fatalf("untyped error: %v", err)
		}
		return e
	case <-time.After(3 * time.Second):
		t.Fatal("no observation error")
	}
	return nil
}
func TestRuntimeCommandSignedEvents(t *testing.T) {
	requests := make(chan url.Values, 16)
	var reads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		requests <- r.Form
		var body any = map[string]string{"InvokeId": "invoke", "RequestId": "r"}
		if r.Form.Get("Action") == "DescribeInvocations" {
			if reads.Add(1) == 1 {
				body = invocation(commandResult("a", "Running", -1, "part"), commandResult("b", "Pending", -1, ""))
			} else {
				body = invocation(commandResult("a", "Success", 0, "whole"), commandResult("b", "Failed", 7, "failure"))
			}
		}
		_ = json.NewEncoder(w).Encode(body)
	}))
	defer server.Close()
	c := operationClient(t, true, server.URL)
	manager, err := c.BuildRuntimeManager(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	o := newCommandObserver()
	sub, err := manager.RunCommand(context.Background(), commandRequest(), o.observer())
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()
	events := o.completed(t)
	if len(events) != 6 || events[0].Kind != "accepted" || events[5].AllSucceeded || events[5].Results[1].ExitCode != "7" || events[5].Results[0].Output != "whole" {
		t.Fatalf("incorrect events: %+v", events)
	}
	if sub.Receipt().InvokeID != "invoke" {
		t.Fatal("missing recovery receipt")
	}
	for len(requests) > 0 {
		p := <-requests
		if p.Get("Version") != "2020-09-30" || p.Has("LoginToken") {
			t.Fatal("wrong authentication mode")
		}
		values := map[string]string{}
		for k, v := range p {
			if k != "Signature" {
				values[k] = v[0]
			}
		}
		if p.Get("Signature") != cloudapi.SignRPC("POST", values, "fixture-sk") {
			t.Fatal("invalid POP signature")
		}
		if p.Get("Action") == "DescribeInvocations" && (p.Get("ContentEncoding") != "PlainText" || p.Get("DesktopIds.1") != "a" || p.Get("IncludeOutput") != "true") {
			t.Fatal("incorrect result query")
		}
	}
}
func TestRuntimeCommandUserModeReserved(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer server.Close()
	c := operationClient(t, false, server.URL)
	runtime, err := c.BuildRuntimeManager(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_, err = runtime.RunCommand(context.Background(), commandRequest(), newCommandObserver().observer())
	var e *model.BusinessError
	if !errors.As(err, &e) || e.Code != "UNSUPPORTED" || calls.Load() != 0 {
		t.Fatalf("user mode must not submit: %v", err)
	}
}
func TestRuntimeCommandInvalidAndUnknownNeverWriteAgain(t *testing.T) {
	var writes atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writes.Add(1)
		w.WriteHeader(504)
		_, _ = w.Write([]byte(`{"Code":"Timeout","Message":"private-script fixture-sk"}`))
	}))
	defer server.Close()
	c := operationClient(t, true, server.URL)
	runtime, _ := c.BuildRuntimeManager(context.Background())
	o := newCommandObserver().observer()
	for _, modify := range []func(*model.RunCommandRequest){func(r *model.RunCommandRequest) { r.DesktopIDs = nil }, func(r *model.RunCommandRequest) { r.DesktopIDs = []string{"a", "a"} }, func(r *model.RunCommandRequest) { r.ContentEncoding = "Base64"; r.CommandContent = "bad*" }} {
		r := commandRequest()
		modify(r)
		if _, err := runtime.RunCommand(context.Background(), r, o); err == nil {
			t.Fatal("invalid command accepted")
		}
	}
	_, err := runtime.RunCommand(context.Background(), commandRequest(), o)
	var e *model.BusinessError
	if !errors.As(err, &e) || e.Outcome != "unknown" || writes.Load() != 1 {
		t.Fatalf("unknown write: %v writes=%d", err, writes.Load())
	}
}
func TestRuntimeCommandObserveMissingAndDuplicateTargets(t *testing.T) {
	for _, duplicate := range []bool{false, true} {
		t.Run(map[bool]string{true: "duplicate page", false: "missing target"}[duplicate], func(t *testing.T) {
			var reads atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = r.ParseForm()
				if r.Form.Get("Action") != "DescribeInvocations" {
					t.Error("resume re-executed command")
				}
				body := invocation(commandResult("a", "Success", 0, "done"))
				if duplicate && reads.Add(1) == 1 {
					body["NextToken"] = "cursor"
				}
				_ = json.NewEncoder(w).Encode(body)
			}))
			defer server.Close()
			c := operationClient(t, true, server.URL)
			runtime, _ := c.BuildRuntimeManager(context.Background())
			ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
			defer cancel()
			o := newCommandObserver()
			sub, err := runtime.SubscribeCommand(ctx, &model.SubscribeCommandRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a", "b"}, InvokeID: "invoke", PollIntervalMs: 10}, o.observer())
			if err != nil {
				t.Fatal(err)
			}
			defer sub.Unsubscribe()
			e := o.error(t)
			if duplicate && e.Code != "PROTOCOL_ERROR" || !duplicate && e.Code != "TIMEOUT" {
				t.Fatalf("invalid observation result: %v", e)
			}
			for len(o.events) > 0 {
				if event := <-o.events; event.Kind == "completed" || duplicate {
					t.Fatal("unvalidated result published")
				}
			}
		})
	}
}
func TestRuntimeCommandUnsubscribeAbortsLocalQuery(t *testing.T) {
	reached := make(chan struct{})
	disconnected := make(chan struct{})
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		close(reached)
		select {
		case <-r.Context().Done():
			close(disconnected)
		case <-release:
		}
	}))
	defer server.Close()
	defer close(release)
	c := operationClient(t, true, server.URL)
	runtime, _ := c.BuildRuntimeManager(context.Background())
	o := newCommandObserver()
	sub, err := runtime.SubscribeCommand(context.Background(), &model.SubscribeCommandRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}, InvokeID: "invoke"}, o.observer())
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-reached:
	case <-time.After(3 * time.Second):
		t.Fatal("query did not start")
	}
	sub.Unsubscribe()
	select {
	case <-disconnected:
	case <-time.After(3 * time.Second):
		t.Fatal("query did not cancel")
	}
	select {
	case err := <-o.errs:
		t.Fatalf("unsubscribe unexpectedly delivered error: %v", err)
	case <-time.After(20 * time.Millisecond):
	}
}
func TestRuntimeCommandCloseAfterAcceptanceRetainsReceipt(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]string{"InvokeId": "invoke", "RequestId": "r"})
	}))
	defer server.Close()
	c := operationClient(t, true, server.URL)
	runtime, _ := c.BuildRuntimeManager(context.Background())
	o := newCommandObserver()
	observer := o.observer()
	observer.OnEvent = func(e model.RuntimeCommandEvent) {
		o.events <- e
		if e.Kind == "accepted" {
			_ = c.Close()
		}
	}
	sub, err := runtime.RunCommand(context.Background(), commandRequest(), observer)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()
	if sub.Receipt().InvokeID != "invoke" || o.error(t).Code != "CLIENT_CLOSED" || calls.Load() != 1 {
		t.Fatal("close lost known acceptance or allowed a query")
	}
}

func TestRuntimeCommandQueryRejectionKeepsExecutionUnknown(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.Form.Get("Action") == "RunCommand" {
			_ = json.NewEncoder(w).Encode(map[string]string{"InvokeId": "invoke", "RequestId": "r"})
			return
		}
		w.WriteHeader(403)
		_, _ = w.Write([]byte(`{"Code":"Denied","Message":"private-script fixture-sk"}`))
	}))
	defer server.Close()
	c := operationClient(t, true, server.URL)
	runtime, _ := c.BuildRuntimeManager(context.Background())
	observer := newCommandObserver()
	sub, err := runtime.RunCommand(context.Background(), commandRequest(), observer.observer())
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()
	if observer.error(t).Outcome != "unknown" || sub.Receipt().InvokeID != "invoke" {
		t.Fatal("query rejection was treated as remote failure")
	}
}

func TestRuntimeCommandCloseFromDesktopStopsRemainingEvents(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.Form.Get("Action") == "RunCommand" {
			_ = json.NewEncoder(w).Encode(map[string]string{"InvokeId": "invoke", "RequestId": "r"})
			return
		}
		_ = json.NewEncoder(w).Encode(invocation(commandResult("a", "Success", 0, "a"), commandResult("b", "Success", 0, "b")))
	}))
	defer server.Close()
	c := operationClient(t, true, server.URL)
	runtime, _ := c.BuildRuntimeManager(context.Background())
	observer := newCommandObserver()
	callbacks := observer.observer()
	callbacks.OnEvent = func(e model.RuntimeCommandEvent) {
		observer.events <- e
		if e.Kind == "desktop" {
			_ = c.Close()
		}
	}
	sub, err := runtime.RunCommand(context.Background(), commandRequest(), callbacks)
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()
	if observer.error(t).Code != "CLIENT_CLOSED" {
		t.Fatal("close not observed")
	}
	count := 0
	for len(observer.events) > 0 {
		event := <-observer.events
		if event.Kind == "completed" {
			t.Fatal("late completion after client close")
		}
		if event.Kind == "desktop" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("delivered after close: %d", count)
	}
}

func TestRuntimeManagerAdminDoesNotExposeUserDirectory(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer server.Close()
	c := operationClient(t, true, server.URL)
	runtime, err := c.BuildRuntimeManager(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_, err = runtime.ListRuntimes(context.Background())
	var e *model.BusinessError
	if !errors.As(err, &e) || e.Code != "UNSUPPORTED" {
		t.Fatalf("directory: %v", err)
	}
	_, err = runtime.DescribeCreditUsageInfo(context.Background(), nil)
	if !errors.As(err, &e) || e.Code != "UNSUPPORTED" || calls.Load() != 0 {
		t.Fatalf("user query: %v", err)
	}
}

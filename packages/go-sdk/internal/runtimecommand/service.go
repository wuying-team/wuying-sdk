package runtimecommand

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/aliyun/wuying-sdk-go/model"
)

type RPC func(context.Context, string, string, map[string]string) ([]byte, error)

// Service owns transient observations only; cloud facts and credentials remain with their original owners.
type Service struct {
	mu     sync.Mutex
	active int
	parent context.Context
	rpc    RPC
}

func New(parent context.Context, rpc RPC) *Service { return &Service{parent: parent, rpc: rpc} }
func failure(code, outcome string) error           { return model.NewBusinessError(code, outcome) }
func invalid() error                               { return failure("INVALID_ARGUMENT", "not_started") }
func protocol() error                              { return failure("PROTOCOL_ERROR", "unknown") }
func text(v string) bool                           { return strings.TrimSpace(v) != "" }
func scope(region string, ids []string, ms int64) ([]string, time.Duration, error) {
	if !text(region) || len(region) > 64 || !regexp.MustCompile(`^[a-z0-9-]+$`).MatchString(region) || len(ids) < 1 || len(ids) > 50 {
		return nil, 0, invalid()
	}
	seen := map[string]bool{}
	out := append([]string(nil), ids...)
	for _, id := range out {
		if !text(id) || len(id) > 256 || seen[id] {
			return nil, 0, invalid()
		}
		seen[id] = true
	}
	if ms == 0 {
		ms = 2000
	}
	if ms < 10 || ms > 60000 {
		return nil, 0, invalid()
	}
	return out, time.Duration(ms) * time.Millisecond, nil
}
func parameters(r *model.RunCommandRequest) (map[string]string, []string, time.Duration, error) {
	if r == nil {
		return nil, nil, 0, invalid()
	}
	ids, interval, err := scope(r.RegionID, r.DesktopIDs, r.PollIntervalMs)
	if err != nil {
		return nil, nil, 0, err
	}
	if !text(r.Type) || len(r.Type) > 64 || !text(r.CommandContent) || r.TimeoutSeconds < 0 || r.ContentEncoding != "" && r.ContentEncoding != "PlainText" && r.ContentEncoding != "Base64" || r.EndUserID != "" && (!text(r.EndUserID) || len(r.EndUserID) > 256) || r.CommandRole != "" && (!text(r.CommandRole) || len(r.CommandRole) > 256) {
		return nil, nil, 0, invalid()
	}
	if r.ContentEncoding == "Base64" {
		if len(r.CommandContent) > 16384 {
			return nil, nil, 0, invalid()
		}
		decoded, e := base64.StdEncoding.Strict().DecodeString(r.CommandContent)
		if e != nil || base64.StdEncoding.EncodeToString(decoded) != r.CommandContent {
			return nil, nil, 0, invalid()
		}
	} else if base64.StdEncoding.EncodedLen(len(r.CommandContent)) > 16384 || !utf8.ValidString(r.CommandContent) {
		return nil, nil, 0, invalid()
	}
	p := map[string]string{"RegionId": r.RegionID, "Type": r.Type, "CommandContent": r.CommandContent}
	for i, id := range ids {
		p["DesktopId."+strconv.Itoa(i+1)] = id
	}
	for k, v := range map[string]string{"ContentEncoding": r.ContentEncoding, "EndUserId": r.EndUserID, "CommandRole": r.CommandRole} {
		if v != "" {
			p[k] = v
		}
	}
	if r.TimeoutSeconds != 0 {
		p["Timeout"] = strconv.FormatInt(r.TimeoutSeconds, 10)
	}
	return p, ids, interval, nil
}
func clipped(s string, limit int) (string, bool) {
	if len(s) <= limit {
		return s, false
	}
	s = s[:limit]
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s, true
}
func rows(body []byte, invoke string, ids []string) ([]model.CommandDesktopResult, string, error) {
	var envelope struct {
		Invocations json.RawMessage
		NextToken   string
	}
	if json.Unmarshal(body, &envelope) != nil || len(envelope.Invocations) == 0 || string(envelope.Invocations) == "null" {
		return nil, "", protocol()
	}
	var calls []struct {
		InvokeID string          `json:"InvokeId"`
		Desktops json.RawMessage `json:"InvokeDesktops"`
	}
	if json.Unmarshal(envelope.Invocations, &calls) != nil || len(calls) > 1 {
		return nil, "", protocol()
	}
	allowed := map[string]bool{}
	for _, id := range ids {
		allowed[id] = true
	}
	seen := map[string]bool{}
	out := []model.CommandDesktopResult{}
	for _, call := range calls {
		if call.InvokeID != invoke || len(call.Desktops) == 0 || string(call.Desktops) == "null" {
			return nil, "", protocol()
		}
		var values []struct {
			DesktopID string `json:"DesktopId"`
			Status    string `json:"InvocationStatus"`
			Output    string
			ExitCode  json.RawMessage
			Dropped   int64
			ErrorCode string
			ErrorInfo string
		}
		if json.Unmarshal(call.Desktops, &values) != nil {
			return nil, "", protocol()
		}
		for _, v := range values {
			if !allowed[v.DesktopID] || seen[v.DesktopID] || !text(v.Status) || v.Dropped < 0 {
				return nil, "", protocol()
			}
			seen[v.DesktopID] = true
			lower := strings.ToLower(v.Status)
			terminal := false
			switch lower {
			case "success", "failed", "aborted", "timeout", "cancelled", "terminated", "stopped", "error", "invalid":
				terminal = true
			}
			exit := ""
			if len(v.ExitCode) > 0 && string(v.ExitCode) != "null" {
				value := string(v.ExitCode)
				if value[0] == '"' {
					if json.Unmarshal(v.ExitCode, &value) != nil {
						return nil, "", protocol()
					}
				}
				number, e := strconv.ParseInt(value, 10, 64)
				if e != nil {
					return nil, "", protocol()
				}
				exit = strconv.FormatInt(number, 10)
			}
			if lower == "success" && exit == "" {
				return nil, "", protocol()
			}
			output, cut := clipped(v.Output, 16384)
			info, infoCut := clipped(v.ErrorInfo, 8192)
			code, _ := clipped(v.ErrorCode, 512)
			out = append(out, model.CommandDesktopResult{DesktopID: v.DesktopID, Status: v.Status, Terminal: terminal, Success: lower == "success" && exit == "0", Output: output, OutputTruncated: cut || v.Dropped > 0, Dropped: v.Dropped, ExitCode: exit, ErrorCode: code, ErrorInfo: info, ErrorInfoTruncated: infoCut})
		}
	}
	return out, envelope.NextToken, nil
}

type observation struct {
	receipt model.RuntimeCommandReceipt
	cancel  context.CancelFunc
	once    sync.Once
	done    chan struct{}
}

func (o *observation) Receipt() model.RuntimeCommandReceipt {
	r := o.receipt
	r.DesktopIDs = append([]string(nil), r.DesktopIDs...)
	return r
}
func (o *observation) Unsubscribe() { o.once.Do(func() { close(o.done); o.cancel() }) }
func emit(o *observation, observer model.RuntimeCommandListener, event model.RuntimeCommandEvent) {
	event.Receipt = o.Receipt()
	func() { defer func() { _ = recover() }(); observer.OnEvent(event) }()
}
func report(observer model.RuntimeCommandListener, err error) {
	var original *model.BusinessError
	if errors.As(err, &original) {
		snapshot := *original
		snapshot.Outcome = "unknown"
		snapshot.Retryable = false
		err = &snapshot
	} else {
		err = failure("OUTCOME_UNKNOWN", "unknown")
	}
	func() { defer func() { _ = recover() }(); observer.OnError(err) }()
}
func (s *Service) reserve(ctx context.Context, observer model.RuntimeCommandListener) (context.Context, func(), error) {
	if ctx == nil || observer.OnEvent == nil || observer.OnError == nil {
		return nil, nil, invalid()
	}
	if err := ctx.Err(); err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, nil, failure("TIMEOUT", "not_started")
		}
		return nil, nil, failure("CANCELLED", "not_started")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.parent.Err() != nil {
		return nil, nil, failure("CLIENT_CLOSED", "not_started")
	}
	if s.active >= 32 {
		return nil, nil, failure("CONFLICT", "not_started")
	}
	s.active++
	budget := 10 * time.Minute
	if deadline, ok := ctx.Deadline(); ok {
		budget = time.Until(deadline)
		if budget > time.Hour {
			budget = time.Hour
		}
	}
	call, cancel := context.WithTimeout(ctx, budget)
	stop := context.AfterFunc(s.parent, cancel)
	var once sync.Once
	done := func() { once.Do(func() { stop(); cancel(); s.mu.Lock(); s.active--; s.mu.Unlock() }) }
	return call, done, nil
}
func (s *Service) Run(ctx context.Context, r *model.RunCommandRequest, observer model.RuntimeCommandListener) (model.RuntimeCommandSubscription, error) {
	p, ids, interval, err := parameters(r)
	if err != nil {
		return nil, err
	}
	call, done, err := s.reserve(ctx, observer)
	if err != nil {
		return nil, err
	}
	region := p["RegionId"]
	body, err := s.rpc(call, region, "RunCommand", p)
	if err != nil {
		done()
		return nil, err
	}
	var value struct {
		InvokeID  string `json:"InvokeId"`
		RequestID string `json:"RequestId"`
	}
	if json.Unmarshal(body, &value) != nil || !text(value.InvokeID) || len(value.InvokeID) > 256 || !text(value.RequestID) || len(value.RequestID) > 256 {
		done()
		return nil, protocol()
	}
	o := &observation{receipt: model.RuntimeCommandReceipt{RegionID: region, DesktopIDs: ids, InvokeID: value.InvokeID, RequestID: value.RequestID}, cancel: done, done: make(chan struct{})}
	emit(o, observer, model.RuntimeCommandEvent{Kind: "accepted"})
	go s.watch(call, o, interval, observer, done)
	return o, nil
}
func (s *Service) Observe(ctx context.Context, r *model.SubscribeCommandRequest, observer model.RuntimeCommandListener) (model.RuntimeCommandSubscription, error) {
	if r == nil || !text(r.InvokeID) || len(r.InvokeID) > 256 {
		return nil, invalid()
	}
	ids, interval, err := scope(r.RegionID, r.DesktopIDs, r.PollIntervalMs)
	if err != nil {
		return nil, err
	}
	call, done, err := s.reserve(ctx, observer)
	if err != nil {
		return nil, err
	}
	o := &observation{receipt: model.RuntimeCommandReceipt{RegionID: r.RegionID, DesktopIDs: ids, InvokeID: r.InvokeID}, cancel: done, done: make(chan struct{})}
	go s.watch(call, o, interval, observer, done)
	return o, nil
}
func (s *Service) watch(ctx context.Context, o *observation, interval time.Duration, observer model.RuntimeCommandListener, done func()) {
	defer done()
	defer o.Unsubscribe()
	states := map[string]model.CommandDesktopResult{}
	check := func() error {
		select {
		case <-o.done:
			return nil
		default:
		}
		if s.parent.Err() != nil {
			return failure("CLIENT_CLOSED", "unknown")
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return failure("TIMEOUT", "unknown")
		}
		if ctx.Err() != nil {
			return failure("CANCELLED", "unknown")
		}
		return nil
	}
	for {
		select {
		case <-o.done:
			return
		default:
		}
		if err := check(); err != nil {
			report(observer, err)
			return
		}
		all := []model.CommandDesktopResult{}
		seen := map[string]bool{}
		tokens := map[string]bool{}
		token := ""
		for page := 0; ; page++ {
			if page >= 10 {
				report(observer, protocol())
				return
			}
			p := map[string]string{"RegionId": o.receipt.RegionID, "InvokeId": o.receipt.InvokeID, "IncludeOutput": "true", "IncludeInvokeDesktops": "true", "ContentEncoding": "PlainText", "MaxResults": "50"}
			if token != "" {
				p["NextToken"] = token
			}
			for i, id := range o.receipt.DesktopIDs {
				p["DesktopIds."+strconv.Itoa(i+1)] = id
			}
			body, err := s.rpc(ctx, o.receipt.RegionID, "DescribeInvocations", p)
			if err != nil {
				select {
				case <-o.done:
					return
				default:
				}
				if status := check(); status != nil {
					err = status
				}
				report(observer, err)
				return
			}
			batch, next, err := rows(body, o.receipt.InvokeID, o.receipt.DesktopIDs)
			if err != nil {
				report(observer, err)
				return
			}
			for _, row := range batch {
				if seen[row.DesktopID] {
					report(observer, protocol())
					return
				}
				seen[row.DesktopID] = true
				all = append(all, row)
			}
			if next == "" {
				break
			}
			if tokens[next] {
				report(observer, protocol())
				return
			}
			tokens[next] = true
			token = next
		}
		select {
		case <-o.done:
			return
		default:
		}
		if err := check(); err != nil {
			report(observer, err)
			return
		}
		for _, row := range all {
			if err := check(); err != nil {
				report(observer, err)
				return
			}
			previous, ok := states[row.DesktopID]
			if ok && (previous.Terminal || previous == row) {
				continue
			}
			states[row.DesktopID] = row
			copy := row
			emit(o, observer, model.RuntimeCommandEvent{Kind: "desktop", Result: &copy})
			select {
			case <-o.done:
				return
			default:
			}
			if err := check(); err != nil {
				report(observer, err)
				return
			}
		}
		finished := true
		results := []model.CommandDesktopResult{}
		success := true
		for _, id := range o.receipt.DesktopIDs {
			row, ok := states[id]
			if !ok || !row.Terminal {
				finished = false
			}
			success = success && row.Success
			results = append(results, row)
		}
		if finished {
			emit(o, observer, model.RuntimeCommandEvent{Kind: "completed", Results: results, AllSucceeded: success})
			return
		}
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-o.done:
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

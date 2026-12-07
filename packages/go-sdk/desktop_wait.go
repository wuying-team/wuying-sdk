package wuying

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

type desktopEvent struct{ region, id, status string }

// Client-scoped event center. Only authenticated status adapters publish here.
type desktopEvents struct {
	mu        sync.Mutex
	next      uint64
	listeners map[uint64]func([]desktopEvent)
}

func (e *desktopEvents) subscribe(fn func([]desktopEvent)) (func(), error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.listeners) >= 128 {
		return nil, model.NewBusinessError("CONFLICT", "not_started")
	}
	if e.listeners == nil {
		e.listeners = make(map[uint64]func([]desktopEvent))
	}
	e.next++
	id := e.next
	e.listeners[id] = fn
	return func() { e.mu.Lock(); delete(e.listeners, id); e.mu.Unlock() }, nil
}
func (e *desktopEvents) emit(value []desktopEvent) {
	e.mu.Lock()
	all := make([]func([]desktopEvent), 0, len(e.listeners))
	for _, fn := range e.listeners {
		all = append(all, fn)
	}
	e.mu.Unlock()
	for _, fn := range all {
		fn(value)
	}
}

// Create uses the unified AK/SK Client. Wait=true waits for resource events without resubmitting creation.
func (c *Client) Create(ctx context.Context, r *model.CreateDesktopsRequest, options ...model.DesktopCreateOptions) (*model.CreateDesktopsResponse, error) {
	if len(options) > 1 {
		return nil, adminInvalid()
	}
	var o model.DesktopCreateOptions
	if len(options) == 1 {
		o = options[0]
	}
	if o.PollInterval < 0 || o.PollInterval > time.Minute || o.PollInterval > 0 && o.PollInterval < 10*time.Millisecond {
		return nil, adminInvalid()
	}
	resolved, err := c.resolveCreateRequest(ctx, r)
	if err != nil {
		return nil, err
	}
	region := resolved.RegionID
	out, err := c.createDesktops(ctx, resolved)
	if err != nil {
		return nil, err
	}
	if o.Wait {
		if len(out.DesktopIDs) == 0 {
			return out, model.NewBusinessError("BUSINESS_REJECTED", "confirmed")
		}
		_, err = c.Wait(ctx, &model.WaitDesktopsRequest{RegionID: region, DesktopIDs: out.DesktopIDs, PollInterval: o.PollInterval})
		if err != nil {
			return out, err
		}
		out.Ready = true
	}
	return out, nil
}

// Wait observes only requested resources. Events are produced by signed, bounded DescribeDesktops reads.
func (c *Client) Wait(ctx context.Context, r *model.WaitDesktopsRequest) (*model.WaitDesktopsResponse, error) {
	// Validate identity/lifetime without using the per-HTTP timeout as the entire creation budget.
	a, _, done, err := c.admin(ctx)
	if err != nil {
		return nil, err
	}
	done()
	if r == nil || !regexp.MustCompile(`^[a-z0-9-]+$`).MatchString(r.RegionID) || len(r.DesktopIDs) == 0 || len(r.DesktopIDs) > 300 || r.PollInterval < 0 || r.PollInterval > time.Minute {
		return nil, adminInvalid()
	}
	ids := append([]string(nil), r.DesktopIDs...)
	selected := map[string]bool{}
	for _, id := range ids {
		if strings.TrimSpace(id) == "" || selected[id] {
			return nil, adminInvalid()
		}
		selected[id] = true
	}
	region := r.RegionID
	interval := r.PollInterval
	if interval == 0 {
		interval = 2 * time.Second
	}
	if interval < 10*time.Millisecond {
		return nil, adminInvalid()
	}
	call, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	stop := context.AfterFunc(a.life, cancel)
	defer stop()
	var stateMu sync.Mutex
	states := map[string]string{}
	terminal := make(chan error, 1)
	settled := false
	off, err := a.events.subscribe(func(batch []desktopEvent) {
		stateMu.Lock()
		defer stateMu.Unlock()
		if settled {
			return
		}
		failed := false
		for _, e := range batch {
			if e.region != region || !selected[e.id] {
				continue
			}
			failed = failed || e.status == "Error" || e.status == "Deleted" || e.status == "Expired"
			if states[e.id] != "Running" && states[e.id] != "Stopped" {
				states[e.id] = e.status
			}
		}
		if failed {
			settled = true
			terminal <- model.NewBusinessError("BUSINESS_REJECTED", "confirmed")
			return
		}
		for _, id := range ids {
			if states[id] != "Running" && states[id] != "Stopped" {
				return
			}
		}
		settled = true
		terminal <- nil
	})
	if err != nil {
		return nil, err
	}
	defer off()
	endpoint := a.desktopEndpoint
	u, _ := url.Parse(endpoint)
	if regexp.MustCompile(`^ecd\.[a-z0-9-]+\.aliyuncs\.com$`).MatchString(u.Hostname()) {
		u.Host = "ecd." + region + ".aliyuncs.com"
		endpoint = u.String()
	}
	sourceResult := make(chan error, 1)
	sourceDone := make(chan struct{})
	go func() { defer close(sourceDone); sourceResult <- a.pollDesktops(call, endpoint, region, ids, interval) }()
	defer func() { cancel(); <-sourceDone }()
	stopped := func() error {
		c.mu.Lock()
		closed := c.closed
		c.mu.Unlock()
		code := "TIMEOUT"
		if closed {
			code = "CLIENT_CLOSED"
		} else if ctx.Err() == context.Canceled {
			code = "CANCELLED"
		}
		return model.NewBusinessError(code, "unknown")
	}
	select {
	case err := <-terminal:
		if call.Err() != nil {
			return nil, stopped()
		}
		if err != nil {
			return nil, err
		}
		return &model.WaitDesktopsResponse{DesktopIDs: ids, Ready: true}, nil
	case err := <-sourceResult:
		if call.Err() != nil {
			return nil, stopped()
		}
		return nil, err
	case <-call.Done():
		return nil, stopped()
	}
}

// The status adapter is cancellable independently of event-driven waiter completion.
func (a *administration) pollDesktops(ctx context.Context, endpoint, region string, ids []string, interval time.Duration) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		for start := 0; start < len(ids); start += 100 {
			end := start + 100
			if end > len(ids) {
				end = len(ids)
			}
			p := map[string]string{"RegionId": region, "MaxResults": "100"}
			batch := map[string]bool{}
			for i, id := range ids[start:end] {
				p["DesktopId."+strconv.Itoa(i+1)] = id
				batch[id] = true
			}
			body, err := cloudapi.NewClient(endpoint, a.ak, a.sk, a.timeout).DoAdministrativeRPC(ctx, "DescribeDesktops", "2020-09-30", p)
			if err != nil {
				return err
			}
			var response struct {
				Desktops []struct {
					ID     string `json:"DesktopId"`
					Status string `json:"DesktopStatus"`
				} `json:"Desktops"`
			}
			if json.Unmarshal(body, &response) != nil || response.Desktops == nil {
				return model.NewBusinessError("PROTOCOL_ERROR", "unknown")
			}
			seen := map[string]bool{}
			updates := make([]desktopEvent, 0, len(response.Desktops))
			for _, d := range response.Desktops {
				if !batch[d.ID] || seen[d.ID] || strings.TrimSpace(d.Status) == "" {
					return model.NewBusinessError("PROTOCOL_ERROR", "unknown")
				}
				seen[d.ID] = true
				updates = append(updates, desktopEvent{region: region, id: d.ID, status: d.Status})
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			a.events.emit(updates)
		}
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

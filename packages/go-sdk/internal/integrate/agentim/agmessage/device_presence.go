package agmessage

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// DevicePresence reports IM relay liveness. Unknown never means offline.
type DevicePresence struct {
	UserID      string
	State       string // online, offline, unknown
	CheckedAtMs *int64
}

type deviceMonitor struct {
	c          *Client
	mu         sync.Mutex
	closed     bool
	generation uint64
	next       uint64
	targets    []string
	states     map[string]DevicePresence
	handlers   map[uint64]func(DevicePresence)
	cancel     context.CancelFunc
}

func newDeviceMonitor(c *Client) *deviceMonitor {
	return &deviceMonitor{c: c, states: map[string]DevicePresence{}, handlers: map[uint64]func(DevicePresence){}}
}

func (c *Client) presenceClient() (*relay.Client, error) {
	ctl, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	if c.cfg.ControlRelay.PeerKind != relay.PeerKindHuman {
		return nil, &relay.RelayError{Code: relay.CodeForbidden, Message: "device presence requires human identity"}
	}
	if c.isClosed() {
		return nil, clientClosedError()
	}
	return ctl, nil
}

func (c *Client) queryDevices(ctx context.Context, ids []string) ([]DevicePresence, error) {
	ctl, err := c.presenceClient()
	if err != nil {
		return nil, err
	}
	if err = c.WaitRelayReady(ctx); err != nil {
		return nil, err
	}
	result, err := ctl.GetPresence(ctx, ids)
	if err != nil {
		return nil, err
	}
	byID := map[string]DevicePresence{}
	for _, item := range result.States {
		checked := result.CheckedAtMs
		byID[item.UserID] = DevicePresence{UserID: item.UserID, State: item.State, CheckedAtMs: &checked}
	}
	out := make([]DevicePresence, 0, len(ids))
	for _, id := range ids {
		out = append(out, byID[id])
	}
	return out, nil
}

func (c *Client) GetDevicePresence(ctx context.Context, userID string) (*DevicePresence, error) {
	if len(userID) < 1 || len(userID) > 128 {
		return nil, newError(CodeInvalidArgument, "invalid device ID")
	}
	result, err := c.queryDevices(ctx, []string{userID})
	if err != nil {
		return nil, err
	}
	return &result[0], nil
}

// UpdateDevices atomically replaces the whole monitored list only after IM
// authorizes every target. A failed replacement leaves the previous list intact.
func (c *Client) UpdateDevices(ctx context.Context, ids []string) ([]DevicePresence, error) {
	if _, err := c.presenceClient(); err != nil {
		return nil, err
	}
	if len(ids) > 100 {
		return nil, newError(CodeInvalidArgument, "at most 100 devices")
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if len(id) < 1 || len(id) > 128 || seen[id] {
			return nil, newError(CodeInvalidArgument, "invalid or duplicate device ID")
		}
		seen[id] = true
	}
	ids = append([]string(nil), ids...)
	m := c.devices
	m.mu.Lock()
	m.generation++
	generation := m.generation
	m.mu.Unlock()
	result := []DevicePresence{}
	var err error
	if len(ids) > 0 {
		result, err = c.queryDevices(ctx, ids)
	}
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	if m.closed || m.generation != generation {
		m.mu.Unlock()
		return nil, newError(CodeConflict, "device list changed during update")
	}
	m.targets = ids
	previous := m.states
	m.states = map[string]DevicePresence{}
	changed := []DevicePresence{}
	for _, item := range result {
		m.states[item.UserID] = item
		if previous[item.UserID].State != item.State {
			changed = append(changed, item)
		}
	}
	m.restartLocked()
	m.mu.Unlock()
	for _, item := range changed {
		m.emit(item)
	}
	return result, nil
}

func (c *Client) OnDevicePresence(handler func(DevicePresence)) (func(), error) {
	if handler == nil {
		return nil, newError(CodeInvalidArgument, "nil device presence handler")
	}
	if _, err := c.presenceClient(); err != nil {
		return nil, err
	}
	m := c.devices
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, clientClosedError()
	}
	first := len(m.handlers) == 0
	id := m.next
	m.next++
	m.handlers[id] = handler
	initial := []DevicePresence{}
	for _, target := range m.targets {
		if first {
			m.states[target] = DevicePresence{UserID: target, State: "unknown"}
		}
		initial = append(initial, m.states[target])
	}
	m.restartLocked()
	m.mu.Unlock()
	for _, item := range initial {
		safePresenceCall(handler, item)
	}
	var once sync.Once
	return func() { once.Do(func() { m.mu.Lock(); delete(m.handlers, id); m.restartLocked(); m.mu.Unlock() }) }, nil
}

func safePresenceCall(fn func(DevicePresence), item DevicePresence) {
	defer func() { _ = recover() }()
	if item.CheckedAtMs != nil {
		value := *item.CheckedAtMs
		item.CheckedAtMs = &value
	}
	fn(item)
}

func (m *deviceMonitor) emit(item DevicePresence) {
	m.mu.Lock()
	var handlers []func(DevicePresence)
	if !m.closed {
		for _, fn := range m.handlers {
			handlers = append(handlers, fn)
		}
	}
	m.mu.Unlock()
	for _, fn := range handlers {
		safePresenceCall(fn, item)
	}
}

// Call with mu held. Cancellation fences stale query results by context and
// generation; no polling goroutine exists without targets and observers.
func (m *deviceMonitor) restartLocked() {
	if m.cancel != nil {
		m.cancel()
		m.cancel = nil
	}
	if m.closed || len(m.handlers) == 0 || len(m.targets) == 0 {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	m.cancel = cancel
	go func() {
		m.poll(ctx)
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.poll(ctx)
			}
		}
	}()
}

func (m *deviceMonitor) poll(ctx context.Context) {
	m.mu.Lock()
	ids := append([]string(nil), m.targets...)
	generation := m.generation
	m.mu.Unlock()
	queryCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	result, err := m.c.queryDevices(queryCtx, ids)
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		for _, id := range ids {
			result = append(result, DevicePresence{UserID: id, State: "unknown"})
		}
	}
	m.mu.Lock()
	if m.closed || m.generation != generation || ctx.Err() != nil {
		m.mu.Unlock()
		return
	}
	changed := []DevicePresence{}
	for _, item := range result {
		if m.states[item.UserID].State != item.State {
			changed = append(changed, item)
		}
		m.states[item.UserID] = item
	}
	var re *relay.RelayError
	if errors.As(err, &re) && (re.Code == relay.CodeForbidden || re.Code == relay.CodeUnauthorized) {
		m.generation++
		m.targets = nil
		m.states = map[string]DevicePresence{}
		m.restartLocked()
	}
	m.mu.Unlock()
	for _, item := range changed {
		m.emit(item)
	}
}

func (m *deviceMonitor) onLinkState(state LinkState) {
	if state == LinkReady {
		m.mu.Lock()
		m.restartLocked()
		m.mu.Unlock()
		return
	}
	m.mu.Lock()
	if m.cancel != nil {
		m.cancel()
		m.cancel = nil
	}
	changed := []DevicePresence{}
	for _, id := range m.targets {
		if m.states[id].State != "unknown" {
			item := DevicePresence{UserID: id, State: "unknown"}
			m.states[id] = item
			changed = append(changed, item)
		}
	}
	m.mu.Unlock()
	for _, item := range changed {
		m.emit(item)
	}
}

func (m *deviceMonitor) close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closed = true
	m.generation++
	m.restartLocked()
	m.handlers = map[uint64]func(DevicePresence){}
}

// QueryDevicePresence is a one-shot read; it does not replace the monitored device set.
func (c *Client) QueryDevicePresence(ctx context.Context, ids []string) ([]DevicePresence, error) {
	if len(ids) == 0 || len(ids) > 100 {
		return nil, newError(CodeInvalidArgument, "invalid presence batch")
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if len(id) == 0 || len(id) > 128 || seen[id] {
			return nil, newError(CodeInvalidArgument, "invalid device identity")
		}
		seen[id] = true
	}
	return c.queryDevices(ctx, ids)
}

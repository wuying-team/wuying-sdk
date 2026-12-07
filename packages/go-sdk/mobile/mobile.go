// Package mobile is the single gomobile binding for Android and iOS.
// It owns local request handles only; all business state belongs to the Go SDK.
package mobile

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	wuying "github.com/aliyun/wuying-sdk-go"
	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/manager"
	m "github.com/aliyun/wuying-sdk-go/model"
	"io"
	"path/filepath"
	"sync"
	"time"
)

const maxJSON = 1024 * 1024
const maxData = 16 * 1024 * 1024
const maxDataInFlight = 32 * 1024 * 1024
const maxOperations = 64

// Callback runs on a Go worker. Native wrappers dispatch to their chosen UI queue.
type Callback interface{ OnEvent(eventJSON string) }

// Failure keeps command uncertainty intact across JNI/Objective-C.
type Failure struct {
	Code      string
	Outcome   string
	Retryable bool
	TraceID   string
}
type InitResult struct {
	Client *Client
	Error  *Failure
}

type clientConfig struct {
	ClientID          string `json:"clientId,omitempty"`
	SkillMgmtEndpoint string `json:"skillMgmtEndpoint,omitempty"`
	SalesEndpoint     string `json:"salesEndpoint,omitempty"`
	StreamingEnabled  bool   `json:"streamingEnabled,omitempty"`
	AuthCode          string `json:"authCode"`
	LoginToken        string `json:"loginToken"`
	SessionID         string `json:"sessionId"`
	EndUserID         string `json:"endUserId"`
	LoginRegionID     string `json:"loginRegionId"`
	DataPath          string `json:"dataPath"`
	AppStreamEndpoint string `json:"appStreamEndpoint,omitempty"`
	TimeoutSeconds    int    `json:"timeoutSeconds,omitempty"`
}

// NewClient requires an absolute app-private database path, never a shared temp path.
func NewClient(configJSON string) *InitResult {
	var cfg clientConfig
	if decodeRequest([]byte(configJSON), &cfg) != nil || !filepath.IsAbs(cfg.DataPath) || cfg.TimeoutSeconds < 0 || cfg.TimeoutSeconds > 600 {
		return &InitResult{Error: failure(invalid())}
	}
	base, err := wuying.NewClient(wuying.ClientOptions{AuthCode: cfg.AuthCode, LoginToken: cfg.LoginToken, SessionID: cfg.SessionID, EndUserID: cfg.EndUserID, LoginRegionID: cfg.LoginRegionID}, &config.UserConfig{ClientID: cfg.ClientID, SkillMgmtEndpoint: cfg.SkillMgmtEndpoint, SalesEndpoint: cfg.SalesEndpoint, Streaming: &config.StreamingConfig{Enabled: cfg.StreamingEnabled}, DataPath: cfg.DataPath, AppStreamEndpoint: cfg.AppStreamEndpoint, Timeout: time.Duration(cfg.TimeoutSeconds) * time.Second, Logger: config.DiscardLogger})
	if err != nil {
		return &InitResult{Error: failure(err)}
	}
	ctx, cancel := context.WithCancel(context.Background())
	a, err := base.BuildAgentManager(ctx)
	if err != nil {
		cancel()
		_ = base.Close()
		return &InitResult{Error: failure(err)}
	}
	c, err := base.BuildConversationManager(ctx)
	if err != nil {
		cancel()
		_ = base.Close()
		return &InitResult{Error: failure(err)}
	}
	attachments, err := base.BuildAttachmentManager(ctx)
	if err != nil {
		cancel()
		_ = base.Close()
		return &InitResult{Error: failure(err)}
	}
	workspaces, err := base.BuildWorkspaceManager(ctx)
	if err != nil {
		cancel()
		_ = base.Close()
		return &InitResult{Error: failure(err)}
	}
	skills, err := base.BuildSkillManager(ctx)
	if err != nil {
		cancel()
		_ = base.Close()
		return &InitResult{Error: failure(err)}
	}
	runtimes, err := base.BuildRuntimeManager(ctx)
	if err != nil {
		cancel()
		_ = base.Close()
		return &InitResult{Error: failure(err)}
	}
	credits, err := base.BuildCreditManager(ctx)
	if err != nil {
		cancel()
		_ = base.Close()
		return &InitResult{Error: failure(err)}
	}
	return &InitResult{Client: &Client{runtimes: runtimes, skills: skills, credits: credits, base: base, agents: a, conversations: c, attachments: attachments, workspaces: workspaces, ctx: ctx, cancel: cancel, operations: map[*Operation]int{}}}
}

// Client contains exactly one root SDK instance and one local handle registry.
type Client struct {
	runtimes      *manager.RuntimeManager
	run           func(context.Context, string, parameters, []byte, *Operation) (any, error)
	mu            sync.Mutex
	base          *wuying.Client
	agents        *manager.AgentManager
	conversations *manager.ConversationManager
	attachments   *manager.AttachmentManager
	workspaces    *manager.WorkspaceManager
	skills        *manager.SkillManager
	credits       *manager.CreditManager
	ctx           context.Context
	cancel        context.CancelFunc
	closed        bool
	dataInFlight  int
	operations    map[*Operation]int
}

// Close stops local callbacks and releases the root SDK. It never cancels remote Runs.
func (c *Client) Close() *Failure {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil
	}
	c.closed = true
	handles := make([]*Operation, 0, len(c.operations))
	for h := range c.operations {
		handles = append(handles, h)
	}
	if c.cancel != nil {
		c.cancel()
	}
	c.mu.Unlock()
	for _, h := range handles {
		h.Cancel()
	}
	if c.base == nil {
		return nil
	}
	return failure(c.base.Close())
}

// Start starts a unary call, subscription, or stream. timeoutMillis=0 uses 60s for
// calls, 10min for streams, and no deadline for subscriptions. Cancel is local only.
func (c *Client) Start(method, requestJSON string, timeoutMillis int64, callback Callback) *Operation {
	return c.StartWithData(method, requestJSON, nil, timeoutMillis, callback)
}

// StartWithData copies attachment bytes synchronously before returning. Only the
// two attachment staging methods accept bytes. Maximum 16MiB per call, 32MiB total.
func (c *Client) StartWithData(method, requestJSON string, data []byte, timeoutMillis int64, callback Callback) *Operation {
	h := &Operation{}
	var p parameters
	mode, acceptsData, known := methodPolicy(method)
	if !known {
		h.startError = failure(unsupported())
		return h
	}
	if !acceptsData && len(data) != 0 {
		h.startError = failure(invalid())
		return h
	}
	if callback == nil || timeoutMillis < 0 || timeoutMillis > 600000 || len(data) > maxData || decodeRequest([]byte(requestJSON), &p) != nil {
		h.startError = failure(invalid())
		return h
	}
	if len(p.Request) == 0 {
		p.Request = json.RawMessage(`{}`)
	}
	c.mu.Lock()
	if c.closed || c.ctx == nil {
		c.mu.Unlock()
		h.startError = failure(m.NewBusinessError("CLIENT_CLOSED", "not_started"))
		return h
	}
	if len(c.operations) >= maxOperations || c.dataInFlight+len(data) > maxDataInFlight {
		c.mu.Unlock()
		h.startError = failure(m.NewBusinessError("RESOURCE_EXHAUSTED", "not_started"))
		return h
	}
	duration := time.Duration(timeoutMillis) * time.Millisecond
	if duration == 0 {
		duration = 60 * time.Second
		if mode == "subscribe" {
			duration = 0
		}
		if method == "conversation.sendMessageStream" || method == "conversation.sendMessageAndWait" {
			duration = 10 * time.Minute
		}
	}
	ctx, cancel := context.WithCancel(c.ctx)
	if duration > 0 {
		var deadlineCancel context.CancelFunc
		ctx, deadlineCancel = context.WithTimeout(ctx, duration)
		original := cancel
		cancel = func() { deadlineCancel(); original() }
	}
	h.ctx = ctx
	h.stop = cancel
	h.callback = callback
	c.operations[h] = len(data)
	c.dataInFlight += len(data)
	copied := append([]byte(nil), data...)
	c.mu.Unlock()
	go func() {
		defer func() {
			cancel()
			h.release()
			c.mu.Lock()
			c.dataInFlight -= c.operations[h]
			delete(c.operations, h)
			c.mu.Unlock()
		}()
		run := c.run
		if run == nil {
			run = c.dispatch
		}
		value, err := run(ctx, method, p, copied, h)
		if err != nil {
			h.fail(err)
		} else {
			h.emit("result", value, nil, true)
		}
	}()
	return h
}

// Operation controls one local wait. Cancel does not imply a remote command failed.
type Operation struct {
	mu                 sync.Mutex
	eventMu            sync.Mutex
	ctx                context.Context
	stop               context.CancelFunc
	callback           Callback
	startError         *Failure
	canceled, terminal bool
}

func (h *Operation) StartError() *Failure { return h.startError }
func (h *Operation) Cancel() {
	h.mu.Lock()
	h.canceled = true
	stop := h.stop
	h.mu.Unlock()
	if stop != nil {
		stop()
	}
}
func (h *Operation) IsDone() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.startError != nil || h.canceled || h.terminal
}
func (h *Operation) release() { h.mu.Lock(); h.callback = nil; h.terminal = true; h.mu.Unlock() }

type event struct {
	Kind     string       `json:"kind"`
	Data     any          `json:"data,omitempty"`
	Error    *wireFailure `json:"error,omitempty"`
	Terminal bool         `json:"terminal"`
}
type wireFailure struct {
	Code      string `json:"code"`
	Outcome   string `json:"outcome"`
	Retryable bool   `json:"retryable"`
	TraceID   string `json:"traceId,omitempty"`
}

func (h *Operation) emit(kind string, data any, err *Failure, terminal bool) {
	h.eventMu.Lock()
	defer h.eventMu.Unlock()
	h.mu.Lock()
	if h.canceled || h.terminal || h.callback == nil {
		h.mu.Unlock()
		return
	}
	callback := h.callback
	if terminal {
		h.terminal = true
	}
	h.mu.Unlock()
	e := event{Kind: kind, Data: data, Terminal: terminal}
	if err != nil {
		e.Error = &wireFailure{err.Code, err.Outcome, err.Retryable, err.TraceID}
	}
	b, marshalErr := json.Marshal(e)
	if marshalErr != nil || len(b) > 8*1024*1024 {
		b = []byte(`{"kind":"error","error":{"code":"PROTOCOL_ERROR","outcome":"unknown","retryable":false},"terminal":true}`)
		h.mu.Lock()
		h.terminal = true
		h.mu.Unlock()
		if h.stop != nil {
			h.stop()
		}
	}
	// A native callback must not crash the SDK or be logged with sensitive payloads.
	func() {
		defer func() {
			if recover() != nil {
				h.Cancel()
			}
		}()
		callback.OnEvent(string(b))
	}()
}
func (h *Operation) fail(err error) { h.emit("error", nil, failure(err), true) }
func (h *Operation) snapshot(v any) {
	terminal := false
	switch x := v.(type) {
	case m.Snapshot[m.CommandReceipt]:
		terminal = x.Data.State == "succeeded" || x.Data.State == "failed"
	}
	h.emit("snapshot", v, nil, terminal)
	if terminal {
		h.stop()
	}
}
func failure(err error) *Failure {
	if err == nil {
		return nil
	}
	var b *m.BusinessError
	if errors.As(err, &b) {
		return &Failure{b.Code, b.Outcome, b.Retryable, b.TraceID}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return &Failure{Code: "TIMEOUT", Outcome: "unknown"}
	}
	if errors.Is(err, context.Canceled) {
		return &Failure{Code: "CANCELED", Outcome: "unknown"}
	}
	return &Failure{Code: "SDK_ERROR", Outcome: "unknown"}
}
func invalid() error     { return m.NewBusinessError("INVALID_ARGUMENT", "not_started") }
func unsupported() error { return m.NewBusinessError("UNSUPPORTED", "not_started") }

type parameters struct {
	Request json.RawMessage     `json:"request"`
	Options []m.MutationOptions `json:"options,omitempty"`
}

func decodeRequest(raw []byte, out any) error {
	if len(raw) == 0 || len(raw) > maxJSON {
		return invalid()
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	d.UseNumber()
	if d.Decode(out) != nil {
		return invalid()
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return invalid()
	}
	return nil
}
func pumpStream(ctx context.Context, s m.MessageStream, h *Operation) error {
	defer s.Close()
	accepted, err := s.Accepted(ctx)
	if err != nil {
		return err
	}
	h.emit("accepted", accepted, nil, false)
	for {
		chunk, err := s.Next(ctx)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		h.emit("chunk", chunk, nil, false)
	}
	turn, err := s.Result(ctx)
	if err != nil {
		return err
	}
	h.emit("completed", turn, nil, true)
	return nil
}

// subscriptionCallback is an optional Go-host lifecycle notification. It does not
// change the gomobile Callback ABI or emit an additional Java/Swift event kind.
type subscriptionCallback interface{ OnSubscribed() }

// subscribed runs only after the Manager has successfully installed its observer.
func (h *Operation) subscribed() {
	h.eventMu.Lock()
	defer h.eventMu.Unlock()
	h.mu.Lock()
	if h.canceled || h.terminal {
		h.mu.Unlock()
		return
	}
	callback, ok := h.callback.(subscriptionCallback)
	h.mu.Unlock()
	if !ok {
		return
	}
	defer func() {
		if recover() != nil {
			h.Cancel()
		}
	}()
	callback.OnSubscribed()
}

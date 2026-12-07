package business

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/config"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"log/slog"
	"sort"
	"strconv"
	"sync"
	"time"
)

type Target struct {
	RuntimeID    string
	Machine      string
	Tenant       string
	Name         string
	Installation string
	Session      string
	Agents       []any
}
type Service struct {
	activityPreview     activityPreviewState
	readMu              sync.Mutex
	reads               map[string]*sharedRead
	catalogMu           sync.Mutex
	catalogs            map[string]*runtimeCatalog
	liveMu              sync.Mutex
	live                map[string]*liveRoot
	presenceStarted     bool
	presence            map[string]runtimePresence
	historyTransport    historyAPI
	history             *historyReader
	streamHandlers      map[uint64]sdk.StreamHandler
	streamNext          uint64
	operationRunning    map[string]chan struct{}
	lookupRequest       func(context.Context, string) (*sdk.RelayRequestState, error)
	operationMu         sync.Mutex
	directoryAt         time.Time
	messageVerified     bool
	uploadMu            sync.Mutex
	uploads             map[string]*upload
	interactionMu       sync.Mutex
	interactionReceipts map[string]*interactionReceipt
	mu                  sync.Mutex
	connectMu           sync.Mutex
	runtimeMu           sync.Mutex
	life                context.Context
	cancel              context.CancelFunc
	auth                *Authentication
	db                  *Database
	client              *sdk.Client
	state               *State
	targets             map[string]*Target
	directory           map[string]*Target
	changed             chan struct{}
	closed              bool
	logger              *slog.Logger
	historyDiag         historyReadDiagnosticBudget
	errorReports        int
	request             func(context.Context, *Target, string, any, string) (any, error)
}

func NewService(a *Authentication, db *Database, logger *slog.Logger) *Service {
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{life: ctx, cancel: cancel, auth: a, db: db, targets: map[string]*Target{}, directory: map[string]*Target{}, changed: make(chan struct{}), logger: logger}
}
func (s *Service) Check() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return failure("CLIENT_CLOSED")
	}
	return nil
}
func (s *Service) Context(ctx context.Context) (context.Context, context.CancelFunc, error) {
	if ctx == nil {
		return nil, nil, failure("INVALID_ARGUMENT")
	}
	if err := s.Check(); err != nil {
		return nil, nil, err
	}
	if ctx.Err() != nil {
		return nil, nil, contextError(ctx.Err(), false)
	}
	c, cancel := context.WithTimeout(ctx, 30*time.Second)
	stop := context.AfterFunc(s.life, cancel)
	return c, func() { stop(); cancel() }, nil
}
func contextError(err error, write bool) error {
	code := "CANCELLED"
	if errors.Is(err, context.DeadlineExceeded) {
		code = "TIMEOUT"
	}
	outcome := "not_started"
	if write {
		outcome = "unknown"
	}
	return m.NewBusinessError(code, outcome)
}
func (s *Service) signal() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.closed {
		close(s.changed)
		s.changed = make(chan struct{})
	}
}
func (s *Service) Changed() <-chan struct{} { s.mu.Lock(); defer s.mu.Unlock(); return s.changed }
func (s *Service) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	s.cancel()
	close(s.changed)
	c := s.client
	s.history = nil
	s.catalogs = nil
	s.presence = nil
	s.mu.Unlock()
	s.closeActivityPreviews()
	if c != nil {
		_ = c.Close()
	}
	s.runtimeMu.Lock()
	defer s.runtimeMu.Unlock()
	s.connectMu.Lock()
	defer s.connectMu.Unlock()
	return s.db.Close()
}
func (s *Service) list(ctx context.Context) error {
	s.mu.Lock()
	cached := !s.directoryAt.IsZero() && time.Since(s.directoryAt) < 60*time.Second
	s.mu.Unlock()
	if cached {
		return s.Check()
	}

	entries := map[string]*Target{}
	seen := map[string]bool{}
	next := ""
	tenant := ""
	total := 0
	for page := 1; page <= 100; page++ {
		p := map[string]string{"AgentPlatform": "ENTERPRISE_AGENTIC_COMPUTER", "PageNumber": strconv.Itoa(page), "PageSize": "100"}
		if next != "" {
			p["NextToken"] = next
		}
		body, e := s.auth.call(ctx, "ListAgentInstances", p)
		if e != nil {
			return e
		}
		rows, ok := body["Data"].([]any)
		if !ok {
			return failure("PROTOCOL_ERROR")
		}
		for _, raw := range rows {
			o := obj(raw)
			id := text(o["RuntimeId"])
			tid := text(o["AliUid"])
			if id == "" || len(id) > 64 || tid == "" || !validTenant(tid) || entries[id] != nil {
				return failure("PROTOCOL_ERROR")
			}
			if tenant != "" && tenant != tid {
				return failure("FORBIDDEN")
			}
			tenant = tid
			resource := obj(o["RuntimeResourceInfo"])
			name := text(resource["LocalDeviceName"])
			if name == "" {
				name = text(resource["ResourceName"])
			}
			if name == "" {
				name = text(o["AgentInstanceName"])
			}
			entries[id] = &Target{RuntimeID: id, Machine: text(o["AgentImId"]), Tenant: tid, Name: name}
		}
		total += len(rows)
		next = text(body["NextToken"])
		n, _ := strconv.Atoi(text(body["TotalCount"]))
		if next == "" && (len(rows) < 100 || n > 0 && total >= n) {
			break
		}
		if next != "" && seen[next] {
			return failure("PROTOCOL_ERROR")
		}
		seen[next] = true
		if page == 100 {
			return failure("PROTOCOL_ERROR")
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return failure("CLIENT_CLOSED")
	}
	// 目录更新也唤醒等待目标的接收回调，使撤权无需等待下一次消息或定时重试。
	close(s.changed)
	s.changed = make(chan struct{})
	s.directory = entries
	s.directoryAt = time.Now()
	for id, t := range s.targets {
		d := entries[id]
		if d == nil || d.Machine != t.Machine || d.Tenant != t.Tenant {
			delete(s.targets, id)
		}
	}
	return nil
}
func (s *Service) Runtimes(ctx context.Context) (m.Snapshot[[]m.Runtime], error) {
	var out m.Snapshot[[]m.Runtime]
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	if e = s.list(c); e != nil {
		return out, e
	}
	s.startPresence()
	out.Data = []m.Runtime{}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, t := range s.directory {
		state := "unknown"
		if p := s.presence[t.RuntimeID]; p.machine == t.Machine && p.tenant == t.Tenant && time.Now().Before(p.expires) {
			state = p.state
		}
		out.Data = append(out.Data, m.Runtime{RuntimeRef: m.RuntimeRef{RuntimeID: t.RuntimeID}, Name: t.Name, State: state, Capabilities: m.RuntimeCapabilities{AgentQuery: m.Capability{ReasonCode: "AG_CAPABILITIES_UNKNOWN"}, ConversationCreate: m.Capability{ReasonCode: "AG_CAPABILITIES_UNKNOWN"}}})
	}
	sort.Slice(out.Data, func(i, j int) bool { return out.Data[i].RuntimeID < out.Data[j].RuntimeID })
	out.Projection = m.Projection{Phase: "ready", Coverage: "complete", Generation: "directory", ViewVersion: "1", StatusVersion: "1"}
	return out, nil
}

// messageConfig 接通根 Client 的初始化策略；不重建凭据、账号 Store 或中继连接模型。
func (s *Service) messageConfig(gateway string, state *State) sdk.Config {
	initial := s.auth.cfg.InitialSync()
	cfg := sdk.DefaultConfig()
	cfg.ClientID = s.auth.cfg.ClientID()
	cfg.InitialSync = &sdk.InitialSyncConfig{ReadyGroupLimit: initial.ReadyGroupLimit, WaitForAllGroups: initial.WaitForAllGroups}
	if directory := config.DirectoryPolicy(s.auth.cfg); directory.ReconcileIntervalMs > 0 {
		cfg.DirectoryReconcileInterval = time.Duration(directory.ReconcileIntervalMs) * time.Millisecond
	}
	cfg.GatewayAddr = gateway
	cfg.Role = sdk.RoleHuman
	cfg.RunForm = sdk.RunFormMindCenter
	cfg.Store = state
	if config.StreamingPolicy(s.auth.cfg).Enabled {
		cfg.StreamMode = sdk.StreamModeReplayV1
	}
	cfg.ControlRelay = &sdk.RelayConfig{URL: "wss://" + gateway[len("https://"):] + "/relay/v1/ws", PeerKind: sdk.RelayPeerHuman, MaxDataBytes: s.auth.cfg.RelayMaxDataBytes()}
	// 沿用SDK日志出口；回调在中继有界诊断队列执行，不阻塞写帧。
	cfg.ControlRelay.Diagnostics = func(e sdk.RelayRequestDiagnostic) { s.logger.Debug("relay request timing", "timing", e) }
	return cfg
}

func (s *Service) ensure(ctx context.Context) error {
	s.connectMu.Lock()
	defer s.connectMu.Unlock()
	if err := s.Check(); err != nil {
		return err
	}
	s.mu.Lock()
	exists := s.client != nil
	s.mu.Unlock()
	if exists {
		return nil
	}
	cred, gateway, e := s.auth.gateway(ctx)
	if e != nil {
		return e
	}
	sum := sha256.Sum256([]byte(gateway + "\x00" + cred.UserID))
	state := s.db.State("account/" + hex.EncodeToString(sum[:]))
	cfg := s.messageConfig(gateway, state)
	client, e := sdk.New(cfg, s.auth)
	if e != nil {
		return failure("PROTOCOL_ERROR")
	}
	if _, e = client.OnDurableMessage(s.receive); e != nil {
		_ = client.Close()
		return failure("PROTOCOL_ERROR")
	}
	if config.StreamingPolicy(s.auth.cfg).Enabled {
		if _, e = client.SubscribeStreamEvents(func(ctx context.Context, event sdk.StreamEvent) error { return s.forwardStream(ctx, client, event) }); e != nil {
			_ = client.Close()
			return failure("PROTOCOL_ERROR")
		}
	}
	client.OnError(func(error) {
		s.mu.Lock()
		report := !s.closed && s.errorReports < 20
		if report {
			s.errorReports++
		}
		s.mu.Unlock()
		if report {
			s.logger.Warn("sdk.message", "code", "DELIVERY_OR_TRANSPORT_FAILED")
		}
	})
	client.OnLinkState(sdk.LinkGroupMessage, func(state sdk.LinkState) {
		if state == sdk.LinkReady {
			s.mu.Lock()
			s.messageVerified = true
			s.mu.Unlock()
		}
		s.signal()
	})
	client.OnLinkState(sdk.LinkControlRelay, func(state sdk.LinkState) {
		if state == sdk.LinkDegraded || state == sdk.LinkClosed {
			s.mu.Lock()
			s.targets = map[string]*Target{}
			s.mu.Unlock()
		}
		s.signal()
	})
	client.SubscribeGroupSyncStates(func(sdk.GroupSyncState) { s.signal() })
	client.OnInitialSyncProgress(func(sdk.InitialSyncProgress) { s.signal() })
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		_ = client.Close()
		return failure("CLIENT_CLOSED")
	}
	s.client = client
	s.state = state
	s.mu.Unlock()
	go func() { _ = client.Connect(s.life) }()
	go s.heartbeat()
	return nil
}
func (s *Service) heartbeat() {
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-s.life.Done():
			return
		case <-tick.C:
			s.mu.Lock()
			ts := make([]*Target, 0, len(s.targets))
			for _, t := range s.targets {
				ts = append(ts, t)
			}
			s.mu.Unlock()
			for _, t := range ts {
				ctx, cancel := context.WithTimeout(s.life, 10*time.Second)
				_, e := s.envelope(ctx, t, "ping", map[string]any{}, uuid.NewString())
				cancel()
				if e != nil {
					s.mu.Lock()
					if s.targets[t.RuntimeID] == t {
						delete(s.targets, t.RuntimeID)
					}
					s.mu.Unlock()
					s.signal()
				}
			}
		}
	}
}
func (s *Service) Runtime(ctx context.Context, id string) (*Target, error) {
	if id == "" {
		return nil, failure("INVALID_ARGUMENT")
	}
	s.runtimeMu.Lock()
	defer s.runtimeMu.Unlock()
	if err := s.Check(); err != nil {
		return nil, err
	}
	if e := s.list(ctx); e != nil {
		return nil, e
	}
	s.mu.Lock()
	t := s.targets[id]
	d := s.directory[id]
	s.mu.Unlock()
	if d == nil {
		return nil, failure("FORBIDDEN")
	}
	if t != nil {
		return t, nil
	}
	if d.Machine == "" {
		return nil, failure("UNSUPPORTED")
	}
	if e := s.ensure(ctx); e != nil {
		return nil, e
	}
	t = &Target{RuntimeID: d.RuntimeID, Machine: d.Machine, Tenant: d.Tenant, Name: d.Name, Session: uuid.NewString()}
	reply, e := s.envelope(ctx, t, "open", map[string]any{"protocol": "agui"}, uuid.NewString())
	if e != nil {
		return nil, e
	}
	t.Installation = text(obj(obj(reply["body"])["gatewayCascade"])["instanceId"])
	if t.Installation == "" {
		return nil, failure("PROTOCOL_ERROR")
	}
	catalog, e := s.rpc(ctx, t, "gateway.listAgents", map[string]any{}, uuid.NewString())
	if e != nil {
		return nil, e
	}
	t.Agents = array(catalog)
	if t.Agents == nil {
		t.Agents = array(obj(catalog)["agents"])
	}
	if t.Agents == nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, failure("CLIENT_CLOSED")
	}
	s.targets[id] = t
	s.mu.Unlock()
	if err := s.state.save(ctx, "runtime/"+id, cachedTarget{RuntimeID: t.RuntimeID, Machine: t.Machine, Tenant: t.Tenant, Name: t.Name, Installation: t.Installation, Agents: t.Agents}); err != nil {
		return nil, failure("STORAGE_UNAVAILABLE")
	}
	s.signal()
	return t, nil
}
func (s *Service) envelope(ctx context.Context, t *Target, op string, p any, id string) (map[string]any, error) {
	s.mu.Lock()
	c := s.client
	closed := s.closed
	s.mu.Unlock()
	if closed || c == nil {
		return nil, failure("CLIENT_CLOSED")
	}
	raw, _ := json.Marshal(map[string]any{"protocol": "gateway.cascade.relay.v1", "sessionId": t.Session, "op": op, "payload": p})
	// The business Context already owns the effective call budget (including
	// the ordinary-call cap). Do not introduce an earlier, fixed relay deadline.
	timeout := 15 * time.Second
	if deadline, ok := ctx.Deadline(); ok {
		timeout = time.Until(deadline)
		// Relay's wire range is 1..120 seconds. The original ctx still stops
		// the local wait sooner, without cancelling or replaying remote work.
		if timeout < time.Second {
			timeout = time.Second
		}
		if timeout > 120*time.Second {
			timeout = 120 * time.Second
		}
	}
	reply, e := c.RelayRequest(ctx, sdk.RelayRequestOptions{SendOptions: sdk.RelaySendOptions{RequestID: id, TargetUserID: t.Machine, Data: raw}, Timeout: timeout, TimeoutPolicy: sdk.RelayTimeoutContinue})
	if e != nil {
		return nil, mapRelayError(e)
	}
	if string(reply.Status) != "completed" || reply.SenderUserID != t.Machine {
		return nil, failure("PROTOCOL_ERROR")
	}
	var out map[string]any
	if decode(reply.Data, &out) != nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	return out, nil
}
func mapRelayError(e error) error {
	var r *sdk.RelayError
	if errors.As(e, &r) {
		switch string(r.Code) {
		case "INVALID_ARGUMENT":
			return failure("INVALID_ARGUMENT")
		case "UNAUTHENTICATED":
			return failure("UNAUTHENTICATED")
		case "FORBIDDEN":
			return failure("FORBIDDEN")
		case "REMOTE_HANDLER_NOT_FOUND":
			return m.NewBusinessError("UNSUPPORTED", "confirmed")
		case "REMOTE_ERROR":
			return m.NewBusinessError("BUSINESS_REJECTED", "confirmed")
		}
	}
	return m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
}
func (s *Service) rpc(ctx context.Context, t *Target, method string, p any, id string) (any, error) {
	if s.request != nil {
		return s.request(ctx, t, method, p, id)
	}
	reply, e := s.envelope(ctx, t, "rpc", map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": p}, id)
	if e != nil {
		return nil, e
	}
	if reply["jsonrpc"] != "2.0" || reply["id"] != id {
		return nil, failure("PROTOCOL_ERROR")
	}
	result, has := reply["result"]
	if raw, ok := reply["error"]; ok {
		if has && result != nil {
			return nil, failure("PROTOCOL_ERROR")
		}
		failure := rpcResponseError(raw)
		s.logger.Warn("sdk.rpc_rejected", "request_id", id, "code", failure.Code)
		return nil, failure
	}
	if !has {
		return nil, failure("PROTOCOL_ERROR")
	}
	return result, nil
}

// A completed RPC error confirms a reply, not the mutation's effects. Both
// immediate calls and original-request recovery consume this one classification.
func rpcResponseError(raw any) *m.BusinessError {
	err := obj(raw)
	var numeric float64
	switch n := err["code"].(type) {
	case json.Number:
		numeric, _ = n.Float64()
	case float64:
		numeric = n
	case int:
		numeric = float64(n)
	case int64:
		numeric = float64(n)
	}
	data := obj(err["data"])
	if numeric == -32603 || numeric == -32005 {
		code := "OUTCOME_UNKNOWN"
		if numeric == -32005 || data["code"] == "timeout" {
			code = "TIMEOUT"
		}
		return m.NewBusinessError(code, "unknown")
	}
	return m.NewBusinessError(rpcBusinessCode(data), "confirmed")
}
func (s *Service) Call(ctx context.Context, ref m.ConversationRef, method string, p any) (any, error) {
	return s.call(ctx, ref, method, p, true)
}

// Attachment auto-commit already holds uploadMu and owns its staged binding.
func (s *Service) call(ctx context.Context, ref m.ConversationRef, method string, p any, rememberCommit bool) (any, error) {
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return nil, e
	}
	defer cancel()
	t, e := s.Runtime(c, ref.RuntimeID)
	if e != nil {
		return nil, e
	}
	params, _ := Remarshal[map[string]any](p)
	if e = s.admitCommand(c, t, ref.ConversationID, method, params); e != nil {
		return nil, e
	}
	id := uuid.NewString()
	result, e := s.rpc(c, t, method, p, id)
	if !s.targetCurrent(t) {
		if rememberCommit && method == "gateway.commitDraftAttachments" {
			b := m.NewBusinessError("CONNECTION_LOST", "unknown")
			b.TraceID = id
			return nil, b
		}
		return nil, failure("FORBIDDEN")
	}
	if e != nil {
		var b *m.BusinessError
		if !errors.As(e, &b) {
			return nil, contextError(e, true)
		}
		b.TraceID = id
		return nil, b
	}
	if e = s.Check(); e != nil {
		if rememberCommit && method == "gateway.commitDraftAttachments" {
			b := m.NewBusinessError("CLIENT_CLOSED", "unknown")
			b.TraceID = id
			return nil, b
		}
		return nil, e
	}
	if rememberCommit && method == "gateway.commitDraftAttachments" {
		if c.Err() != nil {
			b := contextError(c.Err(), true).(*m.BusinessError)
			b.TraceID = id
			return nil, b
		}
		if e = s.rememberDraftCommit(c, t, ref, params, result); e != nil {
			if b, ok := e.(*m.BusinessError); ok {
				b.TraceID = id
			}
			return nil, e
		}
	}
	return result, nil
}
func (s *Service) Scope(t *Target) *State {
	s.mu.Lock()
	state := s.state
	s.mu.Unlock()
	return s.db.State(fmt.Sprintf("%s/business/%s/%s", state.scope, t.RuntimeID, t.Installation))
}

func validTenant(s string) bool {
	if s == "" || s[0] == '0' {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

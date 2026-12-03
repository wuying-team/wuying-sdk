package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/aliyun/wuying-sdk-go/mobile"
	"nhooyr.io/websocket"
)

const maxFrame = 24 * 1024 * 1024
const maxQueuedBytes = 8 * 1024 * 1024

type localOperation interface {
	StartError() *mobile.Failure
	Cancel()
}
type sdkClient interface {
	start(string, string, []byte, int64, mobile.Callback) localOperation
	close() *mobile.Failure
}
type nativeClient struct{ *mobile.Client }

func (c nativeClient) start(m, p string, b []byte, t int64, cb mobile.Callback) localOperation {
	return c.StartWithData(m, p, b, t, cb)
}
func (c nativeClient) close() *mobile.Failure { return c.Close() }

type clientFactory func(string) (sdkClient, *mobile.Failure)

type bridge struct {
	origin, token, dataDir string
	manifest               json.RawMessage
	cloudEndpoint          string
	factory                clientFactory
	mu                     sync.Mutex
	sessions               map[*session]struct{}
	closed                 bool
}

func newBridge(origin, token, dataDir string, manifest json.RawMessage, cloudEndpoint string) (*bridge, error) {
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, err
	}
	b := &bridge{origin: origin, token: token, dataDir: dataDir, manifest: manifest, cloudEndpoint: cloudEndpoint, sessions: map[*session]struct{}{}}
	b.factory = func(cfg string) (sdkClient, *mobile.Failure) {
		v := mobile.NewClient(cfg)
		if v.Error != nil {
			return nil, v.Error
		}
		return nativeClient{v.Client}, nil
	}
	return b, nil
}
func (b *bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// The Node server injects the secret; browsers cannot supply it via WebSocket.
	expected := "Bearer " + b.token
	if r.URL.Path != "/ws" || r.Method != "GET" || r.Header.Get("Origin") != b.origin || len(r.Header.Get("Authorization")) != len(expected) || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte(expected)) != 1 {
		http.Error(w, "Forbidden", 403)
		return
	}
	u, _ := url.Parse(b.origin)
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: []string{u.Host}, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	conn.SetReadLimit(maxFrame)
	ctx, cancel := context.WithCancel(r.Context())
	s := &session{bridge: b, conn: conn, ctx: ctx, cancel: cancel, queue: make(chan []byte, 64), ops: map[string]*operation{}}
	b.mu.Lock()
	if b.closed || len(b.sessions) >= 4 {
		b.mu.Unlock()
		cancel()
		_ = conn.Close(websocket.StatusTryAgainLater, "capacity")
		return
	}
	b.sessions[s] = struct{}{}
	b.mu.Unlock()
	defer func() { s.shutdown(); b.mu.Lock(); delete(b.sessions, s); b.mu.Unlock() }()
	go s.write()
	handshake := time.AfterFunc(15*time.Second, cancel)
	defer handshake.Stop()
	for {
		kind, raw, e := conn.Read(ctx)
		if e != nil {
			return
		}
		if kind != websocket.MessageText || !s.read(raw) {
			return
		}
		if s.client != nil {
			handshake.Stop()
		}
	}
}
func (b *bridge) close() {
	b.mu.Lock()
	b.closed = true
	sessions := make([]*session, 0, len(b.sessions))
	for s := range b.sessions {
		sessions = append(sessions, s)
	}
	b.mu.Unlock()
	for _, s := range sessions {
		s.cancel()
		_ = s.conn.Close(websocket.StatusGoingAway, "shutdown")
	}
}

type initConfig struct {
	AuthCode         string `json:"authCode,omitempty"`
	LoginToken       string `json:"loginToken,omitempty"`
	SessionID        string `json:"sessionId,omitempty"`
	EndUserID        string `json:"endUserId,omitempty"`
	LoginRegionID    string `json:"loginRegionId,omitempty"`
	ClientID         string `json:"clientId,omitempty"`
	StreamingEnabled bool   `json:"streamingEnabled,omitempty"`
}
type message struct {
	Type     string          `json:"type"`
	ID       string          `json:"id"`
	Config   *initConfig     `json:"config,omitempty"`
	Method   string          `json:"method,omitempty"`
	Envelope json.RawMessage `json:"envelope,omitempty"`
	Timeout  int64           `json:"timeoutMillis,omitempty"`
	Data     []byte          `json:"data,omitempty"`
}
type operation struct {
	handle localOperation
	done   bool
}
type session struct {
	bridge      *bridge
	conn        *websocket.Conn
	ctx         context.Context
	cancel      context.CancelFunc
	queue       chan []byte
	mu          sync.Mutex
	queuedBytes int
	client      sdkClient
	dataPath    string
	ops         map[string]*operation
}

func (s *session) send(value any) {
	raw, e := json.Marshal(value)
	if e != nil || len(raw) > maxQueuedBytes {
		s.cancel()
		return
	}
	s.mu.Lock()
	if s.queuedBytes+len(raw) > maxQueuedBytes {
		s.mu.Unlock()
		s.cancel()
		return
	}
	s.queuedBytes += len(raw)
	select {
	case s.queue <- raw:
		s.mu.Unlock()
	default:
		s.queuedBytes -= len(raw)
		s.mu.Unlock()
		s.cancel()
	}
}
func (s *session) write() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case raw := <-s.queue:
			ctx, cancel := context.WithTimeout(s.ctx, 5*time.Second)
			err := s.conn.Write(ctx, websocket.MessageText, raw)
			cancel()
			s.mu.Lock()
			s.queuedBytes -= len(raw)
			s.mu.Unlock()
			if err != nil {
				s.cancel()
				return
			}
		}
	}
}
func (s *session) failure(id string, f *mobile.Failure) {
	s.send(map[string]any{"id": id, "event": map[string]any{"kind": "error", "terminal": true, "error": map[string]any{"code": f.Code, "outcome": f.Outcome, "retryable": f.Retryable, "traceId": f.TraceID}}})
}
func invalidFailure() *mobile.Failure {
	return &mobile.Failure{Code: "INVALID_ARGUMENT", Outcome: "not_started"}
}
func (s *session) read(raw []byte) bool {
	var m message
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(&m) != nil || !validID(m.ID) {
		_ = s.conn.Close(websocket.StatusPolicyViolation, "invalid frame")
		return false
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return false
	}
	switch m.Type {
	case "init":
		if s.client != nil || m.Config == nil || len(raw) > 1024*1024 {
			s.failure(m.ID, invalidFailure())
			return true
		}
		dir, e := os.MkdirTemp(s.bridge.dataDir, "client-")
		if e != nil {
			s.failure(m.ID, &mobile.Failure{Code: "STORAGE_UNAVAILABLE", Outcome: "not_started"})
			return true
		}
		s.dataPath = dir
		cfgRaw, _ := json.Marshal(m.Config)
		var cfg map[string]any
		_ = json.Unmarshal(cfgRaw, &cfg)
		cfg["dataPath"] = filepath.Join(dir, "business.db")
		if s.bridge.cloudEndpoint != "" {
			for _, key := range []string{"appStreamEndpoint", "skillMgmtEndpoint", "salesEndpoint"} {
				cfg[key] = s.bridge.cloudEndpoint
			}
		}
		encoded, _ := json.Marshal(cfg)
		c, f := s.bridge.factory(string(encoded))
		if f != nil {
			s.failure(m.ID, f)
			_ = os.RemoveAll(dir)
			s.dataPath = ""
			return true
		}
		s.client = c
		s.send(map[string]any{"id": m.ID, "type": "ready", "protocol": "wuying-demo-go-v1", "manifest": s.bridge.manifest})
	case "start":
		if s.client == nil || len(m.Data) > 16*1024*1024 || len(m.Envelope) > 1024*1024 {
			s.failure(m.ID, invalidFailure())
			return true
		}
		op := &operation{}
		s.mu.Lock()
		_, exists := s.ops[m.ID]
		if exists || len(s.ops) >= 64 {
			s.mu.Unlock()
			s.failure(m.ID, &mobile.Failure{Code: "RESOURCE_EXHAUSTED", Outcome: "not_started"})
			return true
		}
		s.ops[m.ID] = op
		s.mu.Unlock()
		handle := s.client.start(m.Method, string(m.Envelope), m.Data, m.Timeout, operationCallback{event: func(raw string) {
			var event struct {
				Terminal bool `json:"terminal"`
			}
			if json.Unmarshal([]byte(raw), &event) != nil {
				s.cancel()
				return
			}
			s.mu.Lock()
			if op.done {
				s.mu.Unlock()
				return
			}
			if event.Terminal {
				op.done = true
				delete(s.ops, m.ID)
			}
			s.mu.Unlock()
			s.send(map[string]any{"id": m.ID, "event": json.RawMessage(raw)})
		}, ready: func() {
			s.mu.Lock()
			done := op.done
			s.mu.Unlock()
			if !done {
				s.send(map[string]any{"id": m.ID, "type": "started"})
			}
		}})
		s.mu.Lock()
		op.handle = handle
		done := op.done
		s.mu.Unlock()
		if done {
			handle.Cancel()
		}
		if f := handle.StartError(); f != nil {
			s.mu.Lock()
			op.done = true
			delete(s.ops, m.ID)
			s.mu.Unlock()
			s.failure(m.ID, f)

		}
	case "cancel":
		s.mu.Lock()
		op := s.ops[m.ID]
		if op != nil {
			op.done = true
			delete(s.ops, m.ID)
		}
		s.mu.Unlock()
		if op != nil && op.handle != nil {
			op.handle.Cancel()
		}
	default:
		s.failure(m.ID, invalidFailure())
	}
	return true
}
func (s *session) shutdown() {
	s.cancel()
	_ = s.conn.Close(websocket.StatusNormalClosure, "closed")
	if s.client != nil {
		_ = s.client.close()
	}
	if s.dataPath != "" {
		_ = os.RemoveAll(s.dataPath)
	}
}

type operationCallback struct {
	event func(string)
	ready func()
}

func (f operationCallback) OnEvent(raw string) { f.event(raw) }
func (f operationCallback) OnSubscribed()      { f.ready() }

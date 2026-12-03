package business

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"log/slog"
	"sync"
	"time"
)

const historyReadDiagnosticEvent = "wuying.history.read.meta.v1"
const conversationSyncDiagnosticEvent = "wuying.conversation.sync.meta.v1"

type historyReadDiagnosticKey struct{}

// Diagnostic-only bounded cooldown. It never participates in readiness, retry or publication.
type historyReadDiagnosticBudget struct {
	mu    sync.Mutex
	total int
	seen  map[string]time.Time
}

func (b *historyReadDiagnosticBudget) allow(key string, now time.Time) (int, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.total >= 64 {
		return 0, false
	}
	if prior, ok := b.seen[key]; ok && now.Sub(prior) < 30*time.Second {
		return 0, false
	}
	if b.seen == nil {
		b.seen = map[string]time.Time{}
	}
	b.seen[key] = now
	b.total++
	return b.total, true
}

type historyReadDiagnostic struct {
	phase, transportCode, runtimeHash, conversationHash, scopeHash, groupHash string
	event                                                                     string
	hasBinding                                                                bool
	resolveStep                                                               string
	lookupCalls                                                               int
	page                                                                      int
	started                                                                   time.Time
}

func historyDiagnosticHash(s string) string {
	if s == "" {
		return ""
	}
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}
func (s *Service) beginHistoryReadDiagnostic(ctx context.Context, q m.ConversationHistoryQuery) (context.Context, *historyReadDiagnostic) {
	return s.beginReadDiagnostic(ctx, q, historyReadDiagnosticEvent)
}
func (s *Service) beginConversationSyncDiagnostic(ctx context.Context, ref m.ConversationRef) (context.Context, *historyReadDiagnostic) {
	return s.beginReadDiagnostic(ctx, m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{RuntimeID: ref.RuntimeID, ConversationID: ref.ConversationID}}, conversationSyncDiagnosticEvent)
}
func (s *Service) beginReadDiagnostic(ctx context.Context, q m.ConversationHistoryQuery, event string) (context.Context, *historyReadDiagnostic) {
	if !historyDiagnosticEnabled(s.logger, ctx) {
		return ctx, nil
	}
	d := &historyReadDiagnostic{event: event, resolveStep: "resource_list", phase: "resolve", transportCode: "NONE", runtimeHash: historyDiagnosticHash(q.RuntimeID), conversationHash: historyDiagnosticHash(q.ConversationID), scopeHash: historyDiagnosticHash(q.RuntimeID + "\x00" + q.ConversationID), page: -1, started: time.Now()}
	return context.WithValue(ctx, historyReadDiagnosticKey{}, d), d
}
func historyDiagnosticEnabled(logger *slog.Logger, ctx context.Context) (enabled bool) {
	defer func() {
		if recover() != nil {
			enabled = false
		}
	}()
	return logger != nil && logger.Enabled(ctx, slog.LevelDebug)
}
func historyDiagnosticResolveStep(ctx context.Context, step string) {
	if d, ok := ctx.Value(historyReadDiagnosticKey{}).(*historyReadDiagnostic); ok {
		d.resolveStep = step
	}
}
func historyDiagnosticLookup(ctx context.Context) {
	if d, ok := ctx.Value(historyReadDiagnosticKey{}).(*historyReadDiagnostic); ok {
		d.lookupCalls++
		if d.lookupCalls > 1 {
			d.lookupCalls = 1
		}
	}
}
func historyDiagnosticStage(ctx context.Context, phase string, page int) {
	if d, ok := ctx.Value(historyReadDiagnosticKey{}).(*historyReadDiagnostic); ok {
		d.phase = phase
		d.resolveStep = "none"
		d.page = page
		d.transportCode = "NONE"
	}
}
func historyDiagnosticBinding(ctx context.Context, b m.ConversationReadBinding) {
	if d, ok := ctx.Value(historyReadDiagnosticKey{}).(*historyReadDiagnostic); ok {
		d.hasBinding = true
		d.groupHash = historyDiagnosticHash(b.GroupID)
	}
}
func closedHistoryTransportCode(err error) string {
	var value *sdk.AGMessageError
	if !errors.As(err, &value) {
		return "NONE"
	}
	switch value.Code {
	case sdk.CodeInvalidArgument, sdk.CodeDataTooLarge, sdk.CodeNotVirtualGroupMember, sdk.CodeVirtualGroupClosed, sdk.CodeMessageConflict, sdk.CodeStaleMemberRevision, sdk.CodePersistenceUnknown, sdk.CodeNotFound, sdk.CodeUnauthorized, sdk.CodeConflict, sdk.CodeUnsupportedVersion, sdk.CodeOverloaded, sdk.CodeInternal:
		return string(value.Code)
	}
	return "OTHER"
}

// The exact original error mapping stays authoritative. Raw error text/body is never inspected for metadata.
func historyGroupSyncError(ctx context.Context, phase string, err error) error {
	if d, ok := ctx.Value(historyReadDiagnosticKey{}).(*historyReadDiagnostic); ok {
		d.phase = phase
		if phase != "history_get" {
			d.page = -1
		}
		d.transportCode = closedHistoryTransportCode(err)
	}
	return groupSyncError(err)
}
func closedHistoryBusinessCode(err error) string {
	var b *m.BusinessError
	if errors.As(err, &b) {
		switch b.Code {
		case "SYNC_NOT_READY", "FORBIDDEN", "INVALID_ARGUMENT", "CONFLICT", "NOT_FOUND", "PROTOCOL_ERROR", "TIMEOUT", "CANCELLED", "CLIENT_CLOSED", "UNSUPPORTED":
			return b.Code
		}
	}
	return "OTHER"
}
func (s *Service) finishHistoryReadDiagnostic(ctx context.Context, d *historyReadDiagnostic, err error) {
	if err == nil || d == nil {
		return
	}
	defer func() { _ = recover() }()
	if s.logger == nil || !s.logger.Enabled(ctx, slog.LevelDebug) {
		return
	}
	switch d.phase {
	case "resolve", "verify", "history_get", "chunk_completion":
	case "sync_group", "runtime_activation":
		if d.event != conversationSyncDiagnosticEvent {
			return
		}
	default:
		return
	}
	switch d.resolveStep {
	case "none", "resource_list", "client", "directory_auth", "lookup", "binding":
	default:
		return
	}
	lookupOperation := "none"
	if d.lookupCalls > 0 {
		lookupOperation = "resolve_virtual_group_v1"
	}
	businessCode := closedHistoryBusinessCode(err)
	elapsed := time.Since(d.started).Milliseconds()
	if elapsed < 0 {
		elapsed = 0
	}
	// Hash all arbitrary request references, including pre-resolution input; never pretend they are verified IDs.
	fields := map[string]any{"phase": d.phase, "transportCode": d.transportCode, "businessCode": businessCode, "runtimeSHA256": d.runtimeHash, "conversationSHA256": d.conversationHash, "scopeSHA256": d.scopeHash, "groupSHA256": d.groupHash, "hasBinding": d.hasBinding, "pageIndex": d.page, "elapsedMs": elapsed, "resolveStep": d.resolveStep, "lookupCalls": d.lookupCalls, "lookupOperation": lookupOperation}
	raw, e := json.Marshal(fields)
	if e != nil || len(raw) > 1024 {
		return
	}
	event := d.event
	if event == "" {
		event = historyReadDiagnosticEvent
	}
	if event != historyReadDiagnosticEvent && event != conversationSyncDiagnosticEvent {
		return
	}
	ordinal, allowed := s.historyDiag.allow(event+"\x00"+d.phase+"\x00"+d.transportCode+"\x00"+d.scopeHash, time.Now())
	if !allowed {
		return
	}
	s.logger.DebugContext(ctx, event, "phase", d.phase, "transportCode", d.transportCode, "businessCode", businessCode, "runtimeSHA256", d.runtimeHash, "conversationSHA256", d.conversationHash, "scopeSHA256", d.scopeHash, "groupSHA256", d.groupHash, "hasBinding", d.hasBinding, "pageIndex", d.page, "elapsedMs", elapsed, "ordinal", ordinal, "resolveStep", d.resolveStep, "lookupCalls", d.lookupCalls, "lookupOperation", lookupOperation)
}

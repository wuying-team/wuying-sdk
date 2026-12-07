package business

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"log/slog"
	"testing"
)

type diagnosticHistoryFailure struct {
	*historyFixture
	stage string
	err   error
	calls int
}

func (f *diagnosticHistoryFailure) ResolveVirtualGroupV1(c context.Context, cid, controller string) (*sdk.VirtualGroup, error) {
	if f.stage == "resolve" {
		f.calls++
		return nil, f.err
	}
	return f.historyFixture.ResolveVirtualGroupV1(c, cid, controller)
}
func (f *diagnosticHistoryFailure) GetVirtualGroupsV1(c context.Context, g []string) (*sdk.VirtualGroupBatch, error) {
	if f.stage == "verify" {
		f.calls++
		return nil, f.err
	}
	return f.historyFixture.GetVirtualGroupsV1(c, g)
}
func (f *diagnosticHistoryFailure) ReadHistoryPage(c context.Context, g string, a uint64, l int) (sdk.ReadHistoryPage, error) {
	if f.stage == "history_get" {
		f.calls++
		return sdk.ReadHistoryPage{}, f.err
	}
	return f.historyFixture.ReadHistoryPage(c, g, a, l)
}
func TestHistoryDiagnosticRealOriginalServiceFailuresKeepErrorAndCalls(t *testing.T) {
	for _, phase := range []string{"resolve", "verify", "history_get"} {
		t.Run(phase, func(t *testing.T) {
			s, _, h := historyService(t)
			var log bytes.Buffer
			s.logger = slog.New(slog.NewJSONHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))
			raw := &sdk.AGMessageError{Code: sdk.CodePersistenceUnknown, Message: "PRIVATE_TRANSPORT_BODY_AND_CREDENTIAL", Retryable: true}
			f := &diagnosticHistoryFailure{historyFixture: h, stage: phase, err: raw}
			s.historyTransport = f
			q := m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}}
			_, err := s.ListConversationHistory(context.Background(), q)
			expectBusinessCode(t, err, "SYNC_NOT_READY")
			var b *m.BusinessError
			if !errors.As(err, &b) || b.Outcome != "not_started" || b.Retryable || f.calls != 1 {
				t.Fatalf("original classification/calls changed: %#v calls=%d", b, f.calls)
			}
			var v map[string]any
			if json.Unmarshal(log.Bytes(), &v) != nil || v["msg"] != "wuying.history.read.meta.v1" || v["phase"] != phase || v["transportCode"] != "PERSISTENCE_UNKNOWN" || v["businessCode"] != "SYNC_NOT_READY" {
				t.Fatalf("closed typed diagnostic missing: %s", log.Bytes())
			}

			wantStep := "none"
			if phase == "resolve" {
				wantStep = "lookup"
			}
			if v["resolveStep"] != wantStep || v["lookupCalls"] != float64(1) || v["lookupOperation"] != "resolve_virtual_group_v1" {
				t.Fatalf("resolve substage missing: %s", log.Bytes())
			}

			if bytes.Contains(log.Bytes(), []byte("PRIVATE_")) || v["conversationSHA256"] == "root" {
				t.Fatal("raw error/reference leaked")
			}
			log.Reset()
			_, _ = s.ListConversationHistory(context.Background(), q)
			if log.Len() != 0 || f.calls != 2 {
				t.Fatal("cooldown changed business calls or emitted duplicate")
			}
		})
	}
}
func TestHistoryDiagnosticDefaultLoggerAndSuccessDoNotEmit(t *testing.T) {
	s, _, h := historyService(t)
	var log bytes.Buffer
	s.logger = slog.New(slog.NewJSONHandler(&log, nil))
	h.records = []sdk.DurableMessage{historyRecord(1, conversationRow("1", "name"))}
	_, e := s.ListConversationHistory(context.Background(), m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}})
	if e != nil || log.Len() != 0 || h.reads != 1 {
		t.Fatal("successful original history changed")
	}
}

func TestHistoryDiagnosticChunkAssemblyHasNoInventedTransportCode(t *testing.T) {
	s, _, h := historyService(t)
	var log bytes.Buffer
	s.logger = slog.New(slog.NewJSONHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))
	h.records = []sdk.DurableMessage{historyRecord(1, conversationRow("1", "name"))}
	h.records[0].SenderUserID = "foreign"
	_, e := s.ListConversationHistory(context.Background(), m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}})
	expectBusinessCode(t, e, "FORBIDDEN")
	var v map[string]any
	if json.Unmarshal(log.Bytes(), &v) != nil || v["phase"] != "chunk_completion" || v["transportCode"] != "NONE" || v["hasBinding"] != true || h.reads != 1 {
		t.Fatalf("assembly stage not isolated: %s", log.Bytes())
	}
}

func TestHistoryDiagnosticResolveSubstepsRemainClosedAndDistinguishable(t *testing.T) {
	for _, step := range []string{"resource_list", "client", "directory_auth", "lookup", "binding"} {
		t.Run(step, func(t *testing.T) {
			s, _, _ := historyService(t)
			var log bytes.Buffer
			s.logger = slog.New(slog.NewJSONHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))
			ctx, d := s.beginHistoryReadDiagnostic(context.Background(), historyQueryForDiagnostic())
			historyDiagnosticResolveStep(ctx, step)
			if step == "lookup" || step == "binding" {
				historyDiagnosticLookup(ctx)
			}
			raw := &sdk.AGMessageError{Code: sdk.CodeInternal, Message: "PRIVATE_BODY"}
			e := historyGroupSyncError(ctx, "resolve", raw)
			s.finishHistoryReadDiagnostic(ctx, d, e)
			var v map[string]any
			if json.Unmarshal(log.Bytes(), &v) != nil || v["resolveStep"] != step || v["transportCode"] != "INTERNAL" {
				t.Fatalf("substage missing: %s", log.Bytes())
			}
			want := float64(0)
			operation := "none"
			if step == "lookup" || step == "binding" {
				want = 1
				operation = "resolve_virtual_group_v1"
			}
			if v["lookupCalls"] != want || v["lookupOperation"] != operation || bytes.Contains(log.Bytes(), []byte("PRIVATE")) {
				t.Fatal("invocation metadata invalid")
			}
		})
	}
}
func TestHistoryDiagnosticBindingFailureAndUnsupportedDoNotLoseScope(t *testing.T) {
	for _, kind := range []string{"foreign-binding", "unsupported"} {
		t.Run(kind, func(t *testing.T) {
			s, target, f := historyService(t)
			var log bytes.Buffer
			s.logger = slog.New(slog.NewJSONHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))
			h := &ownerResolverHistory{resolveScanFixture: &resolveScanFixture{historyFixture: f}}
			s.historyTransport = h
			code := "FORBIDDEN"
			step := "binding"
			transport := "NONE"
			if kind == "foreign-binding" {
				h.group.ControllerUserID = "foreign"
			} else {
				h.err = &sdk.AGMessageError{Code: sdk.CodeUnsupportedVersion, Message: "PRIVATE_BODY"}
				code = "UNSUPPORTED"
				step = "lookup"
				transport = "UNSUPPORTED_VERSION"
			}
			_, e := s.ListConversationHistory(context.Background(), m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{RuntimeID: target.RuntimeID, ConversationID: "root"}})
			expectBusinessCode(t, e, code)
			var v map[string]any
			if json.Unmarshal(log.Bytes(), &v) != nil || v["resolveStep"] != step || v["transportCode"] != transport || v["hasBinding"] != false || h.resolves != 1 || h.pages != 0 {
				t.Fatalf("wrong original failure boundary: %s", log.Bytes())
			}
		})
	}
}

package business

import (
	"context"
	"errors"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"log/slog"
	"testing"
	"time"
)

func TestHistoryDiagnosticBudgetIsBoundedAndCoolsSameScope(t *testing.T) {
	var b historyReadDiagnosticBudget
	now := time.Now()
	if _, ok := b.allow("same", now); !ok {
		t.Fatal("first")
	}
	if _, ok := b.allow("same", now.Add(29*time.Second)); ok {
		t.Fatal("duplicate")
	}
	if _, ok := b.allow("same", now.Add(30*time.Second)); !ok {
		t.Fatal("cooldown")
	}
	for i := 2; i < 64; i++ {
		if _, ok := b.allow(string(rune(i)), now); !ok {
			t.Fatal("budget early")
		}
	}
	if _, ok := b.allow("extra", now.Add(time.Hour)); ok || len(b.seen) > 64 {
		t.Fatal("budget unbounded")
	}
}

type panicHistoryLogger struct{}

func (panicHistoryLogger) Enabled(context.Context, slog.Level) bool { return true }
func (panicHistoryLogger) Handle(context.Context, slog.Record) error {
	panic("PRIVATE_LOGGER_SENTINEL")
}
func (h panicHistoryLogger) WithAttrs([]slog.Attr) slog.Handler { return h }
func (h panicHistoryLogger) WithGroup(string) slog.Handler      { return h }
func TestHistoryDiagnosticLoggerPanicCannotReplaceBusinessError(t *testing.T) {
	s, _, h := historyService(t)
	s.logger = slog.New(panicHistoryLogger{})
	raw := &sdk.AGMessageError{Code: sdk.CodeInternal, Message: "PRIVATE_BODY"}
	s.historyTransport = &diagnosticHistoryFailure{historyFixture: h, stage: "history_get", err: raw}
	q := historyQueryForDiagnostic()
	_, e := s.ListConversationHistory(context.Background(), q)
	if e == nil {
		t.Fatal("error lost")
	}
	want := groupSyncError(raw)
	if e.Error() != want.Error() {
		t.Fatal("classification replaced by logger")
	}
}
func TestHistoryDiagnosticUnknownCodeIsNotTextMatched(t *testing.T) {
	raw := &sdk.AGMessageError{Code: sdk.ErrorCode("PRIVATE_CREDENTIAL"), Message: "PERSISTENCE_UNKNOWN"}
	if closedHistoryTransportCode(raw) != "OTHER" || closedHistoryTransportCode(errors.New("PERSISTENCE_UNKNOWN")) != "NONE" {
		t.Fatal("free text admitted")
	}
}

func historyQueryForDiagnostic() m.ConversationHistoryQuery {
	return m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}}
}

func TestConversationSyncDiagnosticUsesOriginalSharedBudget(t *testing.T) {
	s, _, _ := historyService(t)
	s.logger = slog.New(panicHistoryLogger{})
	ctx, d := s.beginConversationSyncDiagnostic(context.Background(), m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "root"})
	if d == nil || d.event != conversationSyncDiagnosticEvent {
		t.Fatal("missing sync diagnostic")
	}
	historyDiagnosticStage(ctx, "sync_group", -1)
	// Handler panic remains isolated; this consumes the same original Service budget.
	s.finishHistoryReadDiagnostic(ctx, d, failure("SYNC_NOT_READY"))
	if s.historyDiag.total != 1 {
		t.Fatal("separate diagnostic budget created")
	}
	_, old := s.beginHistoryReadDiagnostic(context.Background(), historyQueryForDiagnostic())
	if old.event != historyReadDiagnosticEvent {
		t.Fatal("history event changed")
	}
	for i := 1; i < 64; i++ {
		if _, ok := s.historyDiag.allow(string(rune(i)), time.Now()); !ok {
			t.Fatal("shared budget early")
		}
	}
	if _, ok := s.historyDiag.allow("extra", time.Now()); ok {
		t.Fatal("more than64 across event families")
	}
}

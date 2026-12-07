package model

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestOperationTaskWaitErrorPreservesAcceptedCoordinatesWithoutFreeText(t *testing.T) {
	ids := []string{"original-A", "original-B"}
	cause := errors.New("FIXTURE-PRIVATE-RAW")
	e := NewOperationTaskWaitError(ids, cause)
	ids[0] = "changed"
	var b *BusinessError
	var p *OperationTaskWaitError
	if !errors.As(e, &b) || b.Outcome != "unknown" || b.Code != "OUTCOME_UNKNOWN" || b.Retryable || !errors.As(e, &p) || !errors.Is(e, cause) || p.AcceptedTaskIDs()[0] != "original-A" {
		t.Fatal("accepted scope/cause/outcome lost")
	}
	copyIDs := e.AcceptedTaskIDs()
	copyIDs[0] = "tampered"
	if e.AcceptedTaskIDs()[0] != "original-A" {
		t.Fatal("getter exposed mutable accepted coordinates")
	}
	raw, _ := json.Marshal(e)
	if strings.Contains(e.Error(), "FIXTURE-PRIVATE") || strings.Contains(string(raw), "FIXTURE-PRIVATE") {
		t.Fatal("underlying response escaped safe error info")
	}
	if !strings.Contains(string(raw), `"taskIds":["original-A","original-B"]`) {
		t.Fatal("typed recovery IDs missing")
	}
}

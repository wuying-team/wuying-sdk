package business

import (
	"context"
	"fmt"
	"testing"

	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
)

type ownerResolverHistory struct {
	*resolveScanFixture
	resolves                int
	err                     error
	lastCID, lastController string
}

func (h *ownerResolverHistory) ResolveVirtualGroupV1(_ context.Context, cid, controller string) (*sdk.VirtualGroup, error) {
	h.resolves++
	h.lastCID, h.lastController = cid, controller
	if h.err != nil {
		return nil, h.err
	}
	g := h.group
	return &g, nil
}

func TestConversationReadUsesOwnerCIDResolverInsteadOfPagedDirectory(t *testing.T) {
	for _, withRuntime := range []bool{false, true} {
		s, target, f := historyService(t)
		h := &ownerResolverHistory{resolveScanFixture: &resolveScanFixture{historyFixture: f}}
		s.historyTransport = h
		q := m.ConversationReadQuery{ConversationID: "root"}
		if withRuntime {
			q.RuntimeID = target.RuntimeID
		}
		actual, err := s.ResolveConversationRead(context.Background(), q)
		if err != nil {
			t.Fatal(err)
		}
		if actual.GroupID != f.group.GroupID || actual.RuntimeID != target.RuntimeID || h.resolves != 1 || h.pages != 0 || f.reads != 0 || len(s.targets) != 0 {
			t.Fatalf("owner resolver binding/call boundary changed: binding=%#v resolves=%d listPages=%d historyReads=%d", actual, h.resolves, h.pages, f.reads)
		}
		if h.lastCID != q.ConversationID || withRuntime && h.lastController != target.Machine || !withRuntime && h.lastController != "" {
			t.Fatal("original locator scope changed")
		}
	}
}

func TestConversationReadOwnerResolverRejectsForeignBindingWithoutFallback(t *testing.T) {
	for _, bad := range []string{"cid", "controller", "membership", "status", "empty-group"} {
		t.Run(bad, func(t *testing.T) {
			s, target, f := historyService(t)
			h := &ownerResolverHistory{resolveScanFixture: &resolveScanFixture{historyFixture: f}}
			s.historyTransport = h
			switch bad {
			case "cid":
				h.group.ConversationID = "foreign"
			case "controller":
				h.group.ControllerUserID = "foreign"
			case "membership":
				h.group.MembershipGeneration = 0
			case "status":
				h.group.Status = "closed"
			case "empty-group":
				h.group.GroupID = ""
			}
			_, err := s.ResolveConversationRead(context.Background(), m.ConversationReadQuery{RuntimeID: target.RuntimeID, ConversationID: "root"})
			expectBusinessCode(t, err, "FORBIDDEN")
			if h.resolves != 1 || h.pages != 0 || f.reads != 0 {
				t.Fatal("owner failure fell back to a directory or history scan")
			}
		})
	}
}

type resolveScanFixture struct {
	*historyFixture
	pages int
}

func (f *resolveScanFixture) ListVirtualGroupsV1(_ context.Context, controller, instance, cid, cursor string, limit int) (*sdk.VirtualGroupPageV1, error) {
	f.pages++
	if cid != "root" || instance != "" || limit != 50 {
		return nil, fmt.Errorf("unexpected original scoped history query")
	}
	if cursor != "" && cursor != fmt.Sprintf("opaque-%d", f.pages-1) {
		return nil, fmt.Errorf("original cursor not forwarded")
	}
	// The directory contract explicitly permits empty scan pages with More=true.
	return &sdk.VirtualGroupPageV1{Groups: []sdk.VirtualGroup{}, More: true, NextCursor: fmt.Sprintf("opaque-%d", f.pages)}, nil
}

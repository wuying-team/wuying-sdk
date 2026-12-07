package business

import (
	"context"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strconv"
)

type ReadinessFacts struct {
	Control     bool               `json:"control"`
	Catalog     bool               `json:"catalog"`
	Models      bool               `json:"models"`
	Groups      []m.GroupSyncState `json:"groups"`
	Binding     *ReadinessBinding  `json:"binding"`
	MessageLink string             `json:"messageLink"`
}
type ReadinessBinding struct {
	GroupID              string `json:"groupId"`
	MembershipGeneration uint64 `json:"membershipGeneration"`
}

// ScopedProjection never borrows another group's readiness or invents complete coverage.
func ScopedProjection(base m.Projection, domain string, f ReadinessFacts) m.Projection {
	ready := f.Control && (domain == "conversation" || f.Catalog) && (domain != "models" || f.Models)
	if domain == "conversation" {
		ready = false
		if len(f.Groups) == 1 && f.Binding != nil && f.Control {
			g, b := f.Groups[0], f.Binding
			target, e := strconv.ParseUint(g.TargetSeq, 10, 64)
			received, er := strconv.ParseUint(g.ReceivedSeq, 10, 64)
			applied, ea := strconv.ParseUint(g.AppliedSeq, 10, 64)
			ready = e == nil && er == nil && ea == nil && g.GroupID == b.GroupID && g.MembershipGeneration == b.MembershipGeneration && g.MembershipGeneration > 0 && g.State == "ready" && received >= target && applied >= target && (f.MessageLink == "syncing" || f.MessageLink == "ready")
		}
	}
	base.ControlReady = &f.Control
	base.ReadinessDomain = domain
	base.Phase = "initializing"
	base.Coverage = "partial"
	if ready {
		base.Phase = "ready"
		base.Coverage = "complete"
	}
	return base
}
func (s *Service) scopedProjection(t *Target, conversation, domain string, base m.Projection) m.Projection {
	s.mu.Lock()
	c := s.client
	current := !s.closed && s.targets[t.RuntimeID] == t
	d := s.directory[t.RuntimeID]
	catalog := s.catalogs[t.RuntimeID]
	s.mu.Unlock()
	f := ReadinessFacts{Catalog: catalog != nil && catalog.target == t && catalog.routesReady && catalog.agentsReady, Models: catalog != nil && catalog.target == t && catalog.modelsReady}
	f.Control = current && d != nil && d.Machine == t.Machine && d.Tenant == t.Tenant && c != nil && c.LinkState(sdk.LinkControlRelay) == sdk.LinkReady
	if domain == "conversation" && c != nil {
		for _, g := range c.ListGroupSyncStates() {
			if g.ControllerUserID == t.Machine && g.ConversationID == conversation {
				f.Groups = append(f.Groups, groupSyncModel(g))
			}
		}
		f.MessageLink = string(c.LinkState(sdk.LinkGroupMessage))
		if len(f.Groups) == 1 {
			g := f.Groups[0]
			f.Binding = &ReadinessBinding{g.GroupID, g.MembershipGeneration}
		}
	}
	return ScopedProjection(base, domain, f)
}

func (s *Service) admitConversation(t *Target, conversation string) error {
	// A nil transport exists only in internal injected service fixtures; normal Runtime always initializes it.
	s.mu.Lock()
	client := s.client
	s.mu.Unlock()
	if client == nil {
		return s.Check()
	}
	domain := "conversation"
	if conversation == "" {
		domain = "agents"
	}
	if s.scopedProjection(t, conversation, domain, m.Projection{}).Phase != "ready" {
		return failure("SYNC_NOT_READY")
	}
	return nil
}

// activateConversation keeps cold-history admission inside the existing transport owner.
// Offline cache reads and full-history preload retain their existing behavior.
func (s *Service) activateConversation(ctx context.Context, t *Target, conversation string) error {
	if conversation == "" {
		return nil
	}
	s.mu.Lock()
	client := s.client
	s.mu.Unlock()
	if client == nil {
		return s.Check()
	}
	if link := client.LinkState(sdk.LinkGroupMessage); link == sdk.LinkDegraded || link == sdk.LinkClosed {
		return s.Check()
	}
	if s.auth != nil && s.auth.cfg.InitialSync().WaitForAllGroups {
		return s.Check()
	}
	matches := 0
	ready := false
	for _, state := range client.ListGroupSyncStates() {
		if state.ControllerUserID == t.Machine && state.ConversationID == conversation {
			matches++
			ready = state.State == "ready" && !state.HasUpdates
		}
	}
	if matches == 1 && ready {
		return s.Check()
	}
	if !s.targetCurrent(t) {
		rows, err := s.rowsForConversation(ctx, t, conversation)
		if err != nil {
			return err
		}
		if len(rows) > 0 {
			return s.Check()
		}
	}
	if matches != 1 || !ready {
		_, err := s.SyncConversation(ctx, m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: t.RuntimeID}, ConversationID: conversation})
		if err != nil {
			return err
		}
	}
	if !s.targetCurrent(t) {
		s.mu.Lock()
		current := s.targets[t.RuntimeID]
		s.mu.Unlock()
		if current == nil || current.Machine != t.Machine || current.Tenant != t.Tenant || current.Installation != t.Installation {
			return failure("FORBIDDEN")
		}
	}
	return nil
}

func (s *Service) admitCommand(ctx context.Context, t *Target, conversation, method string, params map[string]any) error {
	s.mu.Lock()
	client := s.client
	s.mu.Unlock()
	if client == nil {
		return s.Check()
	}
	needsCatalog := method == "gateway.newSession" || method == "gateway.addConversationMember"
	needsModels := params["model"] != nil || params["modelId"] != nil || params["thinkingLevel"] != nil || params["optionId"] == "model" || params["optionId"] == "runtime.thinkingLevel"
	for _, raw := range array(params["members"]) {
		m := obj(raw)
		needsModels = needsModels || m["model"] != nil || m["modelId"] != nil
	}
	if conversation == "" || needsCatalog || needsModels {
		if _, e := s.loadCatalog(ctx, t); e != nil {
			return e
		}
	}
	if method == "gateway.newSession" {
		conversation = ""
	}
	if e := s.activateConversation(ctx, t, conversation); e != nil {
		return e
	}
	if e := s.admitConversation(t, conversation); e != nil {
		return e
	}
	if needsCatalog && s.scopedProjection(t, "", "agents", m.Projection{}).Phase != "ready" {
		return failure("SYNC_NOT_READY")
	}
	if needsModels && s.scopedProjection(t, "", "models", m.Projection{}).Phase != "ready" {
		return failure("SYNC_NOT_READY")
	}
	return nil
}

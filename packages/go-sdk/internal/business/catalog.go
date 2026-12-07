package business

import (
	"context"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	bolt "go.etcd.io/bbolt"
	"sort"
	"strings"
)

func (s *Service) Agents(ctx context.Context, runtime string) (m.Snapshot[[]m.Agent], error) {
	out := m.Snapshot[[]m.Agent]{Data: []m.Agent{}}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	t, e := s.Runtime(c, runtime)
	if e != nil {
		return out, e
	}
	catalog, e := s.loadCatalog(c, t)
	if e != nil {
		return out, e
	}
	for _, raw := range catalog.agents {
		a := obj(raw)
		if env := text(a["envType"]); env != "" && env != "local" && text(a["envId"]) != "" && a["envId"] != runtime {
			continue
		}
		id := text(a["id"])
		if id == "" {
			return out, failure("PROTOCOL_ERROR")
		}
		primary := obj(a["routing"])["role"] == "primary"
		if a["type"] == "gateway" || a["type"] == "hook" || text(a["subAgentId"]) != "" || a["bizType"] == "builtin" && !primary {
			continue
		}
		availability := "unknown"
		if a["available"] == true && (text(a["probeStatus"]) == "" || a["probeStatus"] == "available") {
			availability = "available"
		} else if a["available"] == false || text(a["probeStatus"]) != "" && a["probeStatus"] != "unknown" {
			availability = "unavailable"
		}
		category := "agent"
		if primary {
			category = "primary"
		}
		out.Data = append(out.Data, m.Agent{AgentRef: m.AgentRef{RuntimeRef: m.RuntimeRef{RuntimeID: runtime}, AgentID: id}, Name: str(a["displayName"], str(a["name"], id)), Enabled: a["enabled"] == true, Availability: availability, Category: category, ProbeStatus: text(a["probeStatus"]), Revision: catalog.agentVersion, Capabilities: m.AgentCapabilities{Cancel: yes(), ModelConfig: m.Capability{ReasonCode: "AG_CONTRACT_PENDING"}, Group: m.Capability{Supported: primary && a["enabled"] == true && availability == "available"}}})
	}
	for i := range out.Data {
		a := &out.Data[i]
		if !a.Capabilities.Group.Supported {
			a.Capabilities.Group.ReasonCode = "GROUP_COORDINATOR_UNAVAILABLE"
		}
		for _, raw := range catalog.agents {
			v := obj(raw)
			if v["id"] == a.AgentID {
				a.Presentation = &m.AgentPresentation{ProductID: str(v["productId"], text(v["slug"])), InstanceLabel: str(v["name"], a.AgentID), Source: "instance"}
			}
		}
	}
	out.Projection = s.scopedProjection(t, "", "agents", m.Projection{Generation: t.Installation, ViewVersion: catalog.agentVersion, StatusVersion: "0"})
	return out, nil
}
func (s *Service) Models(ctx context.Context, ref m.AgentRef) (m.Snapshot[[]m.Model], error) {
	out := m.Snapshot[[]m.Model]{Data: []m.Model{}}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	t, e := s.Runtime(c, ref.RuntimeID)
	if e != nil {
		return out, e
	}
	catalog, e := s.loadCatalog(c, t)
	if e != nil {
		return out, e
	}
	models := catalog.models
	if models == nil {
		return out, failure("SYNC_NOT_READY")
	}
	revision := catalog.modelVersion
	seen := map[string]bool{}
	for _, raw := range models {
		o := obj(raw)
		if o["agentId"] != ref.AgentID {
			continue
		}
		id := text(o["modelId"])
		provider := text(o["provider"])
		if id == "" {
			return out, failure("PROTOCOL_ERROR")
		}
		if provider != "" && !(strings.HasPrefix(id, provider+"/")) {
			id = provider + "/" + id
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		item := m.Model{ModelID: id, Name: str(o["name"], id), Available: o["enabled"] == true, Revision: revision, ProviderName: provider}
		if b, ok := o["isPrimary"].(bool); ok {
			item.IsDefault = &b
		}
		out.Data = append(out.Data, item)
	}
	out.Projection = s.scopedProjection(t, "", "models", m.Projection{Generation: t.Installation, ViewVersion: revision, StatusVersion: "0"})
	return out, nil
}
func Remarshal[T any](value any) (out T, err error) {
	raw, e := json.Marshal(value)
	if e != nil {
		return out, e
	}
	err = decode(raw, &out)
	return
}

type cachedTarget struct {
	Agents       []any
	RuntimeID    string
	Machine      string
	Tenant       string
	Name         string
	Installation string
}

func (s *Service) AccountViews(ctx context.Context) ([]View, error) {
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return nil, e
	}
	defer cancel()
	if e = s.list(c); e != nil {
		return nil, e
	}
	if e = s.ensure(c); e != nil {
		return nil, e
	}
	s.mu.Lock()
	state := s.state
	verified := s.messageVerified
	client := s.client
	s.mu.Unlock()
	// Do not expose cached membership on an unverified cold connection.
	if !verified && client.LinkState(sdk.LinkGroupMessage) != sdk.LinkReady {
		return []View{}, nil
	}
	targets := []cachedTarget{}
	e = state.view(c, func(b *bolt.Bucket) error {
		if b == nil {
			return nil
		}
		return b.ForEach(func(k, v []byte) error {
			if !strings.HasPrefix(string(k), "runtime/") {
				return nil
			}
			var t cachedTarget
			if decode(v, &t) != nil {
				return failure("STORAGE_UNAVAILABLE")
			}
			targets = append(targets, t)
			return nil
		})
	})
	if e != nil {
		return nil, e
	}
	sort.Slice(targets, func(i, j int) bool { return targets[i].RuntimeID < targets[j].RuntimeID })
	out := []View{}
	for _, cached := range targets {
		s.mu.Lock()
		current := s.directory[cached.RuntimeID]
		s.mu.Unlock()
		if current == nil || current.Machine != cached.Machine || current.Tenant != cached.Tenant {
			continue
		}
		t := &Target{RuntimeID: cached.RuntimeID, Machine: cached.Machine, Tenant: cached.Tenant, Installation: cached.Installation}
		rows, e := s.rows(c, t)
		if e != nil {
			return nil, e
		}
		v, e := Project(t.RuntimeID, rows)
		if e != nil {
			return nil, e
		}
		enrichCatalog(&v, t.RuntimeID, t.Agents)
		version := replicaVersion(rows)
		v.Projection = m.Projection{Phase: "stale", Coverage: "partial", Generation: t.Installation, ViewVersion: version, StatusVersion: "0"}
		out = append(out, v)
	}
	return out, nil
}

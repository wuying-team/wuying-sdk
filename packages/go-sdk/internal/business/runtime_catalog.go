package business

import (
	"context"
	"github.com/google/uuid"
	"time"
)

type runtimeCatalog struct {
	routesReady, agentsReady, modelsReady bool
	target                                *Target
	at                                    time.Time
	agents, inventory, models             []any
	agentVersion, modelVersion            string
}

func (s *Service) targetAgents(t *Target) []any {
	s.mu.Lock()
	defer s.mu.Unlock()
	if v := s.catalogs[t.RuntimeID]; v != nil && v.target == t {
		return v.agents
	}
	return t.Agents
}
func (s *Service) loadCatalog(ctx context.Context, t *Target) (*runtimeCatalog, error) {
	s.catalogMu.Lock()
	defer s.catalogMu.Unlock()
	s.mu.Lock()
	prior := s.catalogs[t.RuntimeID]
	s.mu.Unlock()
	if prior != nil && prior.target == t && time.Since(prior.at) < 30*time.Second {
		return prior, nil
	}

	next := &runtimeCatalog{target: t, agents: t.Agents}
	if prior != nil && prior.target == t {
		next.agents = prior.agents
		next.inventory = prior.inventory
		next.models = prior.models
		next.agentVersion = prior.agentVersion
		next.modelVersion = prior.modelVersion
	}
	raw, e := s.rpc(ctx, t, "gateway.listAgents", map[string]any{}, uuid.NewString())
	routes := array(raw)
	if routes == nil {
		routes = array(obj(raw)["agents"])
	}
	if e == nil && routes != nil {
		next.agents = routes
		next.routesReady = true
	} else {
		routes = next.agents
	}
	for _, kind := range []string{"agent.list", "agent.models"} {
		raw, e := s.auth.call(ctx, "GetRuntimeData", map[string]string{"RuntimeId": t.RuntimeID, "DataType": kind, "MaxSchemaVersion": "1"})
		if e != nil {
			continue
		}
		body, version, e := runtimeCatalogData(raw, t.RuntimeID, kind)
		if e != nil {
			continue
		}
		if prior != nil && prior.target == t {
			old, oldRows, field := prior.agentVersion, prior.inventory, "agents"
			if kind == "agent.models" {
				old, oldRows, field = prior.modelVersion, prior.models, "models"
			}
			if old != "" && compare(version, old) < 0 {
				continue
			}
			if version == old {
				a, _ := CanonicalJSON(oldRows)
				b, _ := CanonicalJSON(body[field])
				if string(a) != string(b) {
					continue
				}
			}
		}
		if kind == "agent.list" {
			next.inventory = array(body["agents"])
			next.agentVersion = version
			next.agentsReady = true
		} else {
			next.models = array(body["models"])
			next.modelVersion = version
			next.modelsReady = true
		}
	}
	if ctx.Err() != nil {
		return nil, contextError(ctx.Err(), false)
	}
	// Merge only matching instance metadata. The Gateway product directory alone owns membership.
	next.agents = append([]any{}, routes...)
	for i, raw := range routes {
		a := obj(raw)
		copy := map[string]any{}
		for k, v := range a {
			copy[k] = v
		}
		for _, raw := range next.inventory {
			inventory := obj(raw)
			if inventory["agentInstanceId"] == a["id"] {
				for _, key := range []string{"probeStatus", "slug", "adapterType", "subAgentId", "bizType"} {
					if copy[key] == nil {
						copy[key] = inventory[key]
					}
				}
				break
			}
		}
		next.agents[i] = copy
	}
	if !s.targetCurrent(t) {
		return nil, failure("FORBIDDEN")
	}
	next.at = time.Now()
	s.mu.Lock()
	if s.catalogs == nil {
		s.catalogs = map[string]*runtimeCatalog{}
	}
	s.catalogs[t.RuntimeID] = next
	s.mu.Unlock()
	return next, nil
}
func runtimeCatalogData(raw map[string]any, runtime, kind string) (map[string]any, string, error) {
	data := obj(raw["Data"])
	if data["RuntimeId"] != runtime || data["DataType"] != kind || text(data["SchemaVersion"]) != "1" {
		return nil, "", failure("PROTOCOL_ERROR")
	}
	body := obj(data["Payload"])
	if encoded, ok := data["Payload"].(string); ok {
		if decode([]byte(encoded), &body) != nil {
			return nil, "", failure("PROTOCOL_ERROR")
		}
	}
	field := "agents"
	if kind == "agent.models" {
		field = "models"
	}
	if text(body["schemaVersion"]) != "1" || body["dataType"] != kind || array(body[field]) == nil {
		return nil, "", failure("PROTOCOL_ERROR")
	}
	version, e := uintText(data["DataVersion"])
	return body, version, e
}

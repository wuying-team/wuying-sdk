package business

import (
	"context"
	"time"
)

type runtimePresence struct {
	state           string
	expires         time.Time
	machine, tenant string
}

func (s *Service) startPresence() {
	s.mu.Lock()
	if s.presenceStarted || s.closed || s.auth == nil {
		s.mu.Unlock()
		return
	}
	s.presenceStarted = true
	s.mu.Unlock()
	go func() {
		tick := time.NewTicker(5 * time.Second)
		defer tick.Stop()
		for {
			s.pollPresence()
			select {
			case <-s.life.Done():
				return
			case <-tick.C:
			}
		}
	}()
}
func (s *Service) pollPresence() {
	ctx, cancel := context.WithTimeout(s.life, 4*time.Second)
	defer cancel()
	if s.ensure(ctx) != nil {
		return
	}
	s.mu.Lock()
	client := s.client
	routes := map[string]Target{}
	counts := map[string]int{}
	for id, t := range s.directory {
		routes[id] = *t
		counts[t.Machine]++
	}
	s.mu.Unlock()
	if client == nil {
		return
	}
	ids := []string{}
	for _, r := range routes {
		if r.Machine != "" && len(r.Machine) <= 128 && counts[r.Machine] == 1 {
			ids = append(ids, r.Machine)
		}
	}
	if len(ids) > 1000 {
		ids = ids[:1000]
	}
	states := map[string]runtimePresence{}
	for len(ids) > 0 {
		n := min(100, len(ids))
		started := time.Now()
		result, e := client.QueryDevicePresence(ctx, ids[:n])
		ids = ids[n:]
		if e != nil {
			break
		}
		for _, item := range result {
			if item.State != "online" && item.State != "offline" && item.State != "unknown" {
				continue
			}
			for id, r := range routes {
				if r.Machine == item.UserID {
					states[id] = runtimePresence{state: item.State, expires: started.Add(12 * time.Second), machine: r.Machine, tenant: r.Tenant}
				}
			}
		}
	}
	if ctx.Err() != nil {
		return
	}
	s.mu.Lock()
	if s.closed || s.client != client {
		s.mu.Unlock()
		return
	}
	s.presence = states
	s.mu.Unlock()
	s.signal()
}

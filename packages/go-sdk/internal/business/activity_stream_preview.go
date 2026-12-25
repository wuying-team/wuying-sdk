package business

import (
	"context"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sync"
	"time"
)

const activityPreviewTTL = 120 * time.Second
const activityPreviewRowBytes = 262144
const activityPreviewMaxRows = 2048
const activityPreviewMaxBytes = 8 * 1024 * 1024

type activityPreviewRow struct {
	row ArchivedRow
	at  time.Time
}
type activityPreviewGroup struct {
	target   *Target
	account  *State
	client   *sdk.Client
	binding  m.ConversationReadBinding
	buffer   *historySnapshot
	chunksAt time.Time
	rows     map[string]activityPreviewRow
}

// Derived display rows belong to the same Service as the durable replica. They
// never enter Database, AppliedSeq, command receipts or the transport inbox.
type activityPreviewState struct {
	mu     sync.Mutex
	groups map[string]*activityPreviewGroup
	timer  *time.Timer
	serial uint64
}

func (s *Service) previewStream(ctx context.Context, client *sdk.Client, event sdk.StreamEvent) bool {
	if ctx == nil || ctx.Err() != nil {
		return false
	}
	s.mu.Lock()
	if s.closed || s.client != client || !s.messageVerified || s.state == nil {
		s.mu.Unlock()
		return false
	}
	account := s.state
	var target *Target
	for _, candidate := range s.targets {
		if candidate.Machine == event.SenderUserID {
			if target != nil {
				s.mu.Unlock()
				return false
			}
			target = candidate
		}
	}
	s.mu.Unlock()
	if target == nil {
		return false
	}
	group, ok := client.GetGroupSyncState(event.GroupID)
	if !ok || group.State != "ready" || group.ControllerUserID != target.Machine || group.ConversationID == "" || group.MembershipGeneration == 0 {
		return false
	}
	stored, visible, err := account.LoadGroupState(ctx, event.GroupID)
	if err != nil || !visible || !stored.Visible || stored.Status != "ready" || stored.ConversationID != group.ConversationID || stored.MembershipGeneration != group.MembershipGeneration {
		return false
	}
	key := liveKey(target.RuntimeID, event.GroupID)
	p := &s.activityPreview
	p.mu.Lock()
	defer p.mu.Unlock()
	// Close/identity changes can retire the owner during the member-state read.
	// Recheck the original owner under the cache lock before creating display state.
	s.mu.Lock()
	current := !s.closed && s.client == client && s.state == account && s.targets[target.RuntimeID] == target
	s.mu.Unlock()
	if !current {
		return false
	}
	if p.groups == nil {
		p.groups = map[string]*activityPreviewGroup{}
	}
	now := time.Now()
	s.trimActivityPreviewsLocked(now)
	prior := p.groups[key]
	if prior != nil && (prior.target != target || prior.account != account || prior.client != client || prior.binding.MembershipGeneration != group.MembershipGeneration || prior.binding.ConversationID != group.ConversationID) {
		delete(p.groups, key)
		prior = nil
	}
	if event.Type != "packet" {
		if prior != nil {
			prior.buffer = nil
			prior.chunksAt = time.Time{}
		}
		return false
	}
	var envelope Envelope
	if decode(event.Data, &envelope) != nil || envelope.Root != group.ConversationID || envelope.Machine != target.Machine {
		return false
	}
	if envelope.Type != outboxType && envelope.Type != outboxType+".batch" && envelope.Type != outboxType+".chunk" {
		return false
	}
	if envelope.Type == outboxType+".chunk" && envelope.Source != "hub" {
		return false
	}
	if prior == nil {
		if len(p.groups) >= 16 {
			return false
		}
		prior = &activityPreviewGroup{target: target, account: account, client: client, binding: m.ConversationReadBinding{ConversationReadQuery: m.ConversationReadQuery{ConversationID: group.ConversationID, RuntimeID: target.RuntimeID}, GroupID: group.GroupID, ControllerUserID: group.ControllerUserID, MembershipGeneration: group.MembershipGeneration}, rows: map[string]activityPreviewRow{}}
		p.groups[key] = prior
	}
	if prior.buffer == nil {
		prior.buffer = &historySnapshot{binding: prior.binding, rows: map[string]ArchivedRow{}, chunks: map[string]map[int]Envelope{}}
	}
	if err := prior.buffer.consume(sdk.DurableMessage{GroupID: event.GroupID, SenderUserID: event.SenderUserID, Data: event.Data}); err != nil {
		prior.buffer = nil
		prior.chunksAt = time.Time{}
		return false
	}
	if len(prior.buffer.chunks) > 0 && prior.chunksAt.IsZero() {
		prior.chunksAt = now
	}
	chunkBytes := 0
	for _, entry := range p.groups {
		if entry.buffer != nil {
			for _, parts := range entry.buffer.chunks {
				for _, part := range parts {
					chunkBytes += len(part.Data)
				}
			}
		}
	}
	if chunkBytes > 4*1024*1024 {
		prior.buffer = nil
		prior.chunksAt = time.Time{}
		return false
	}
	changed := false
	for rowKey, row := range prior.buffer.rows {
		r := row.Row
		if r.Source != "hub" || r.DataType != "hub_frame" || r.RootConversationID != group.ConversationID || len(r.Payload) > activityPreviewRowBytes {
			continue
		}
		payload, err := payload(r)
		if err != nil || payload["visibility"] != "public" {
			continue
		}
		// The original immutable row identity is admitted once; duplicates do not refresh TTL.
		if _, exists := prior.rows[rowKey]; exists {
			continue
		}
		prior.rows[rowKey] = activityPreviewRow{row: row, at: now}
		changed = true
	}
	prior.buffer.rows = map[string]ArchivedRow{}
	prior.buffer.bytes = 0
	if len(prior.buffer.chunks) == 0 {
		prior.chunksAt = time.Time{}
	}
	s.trimActivityPreviewsLocked(now)
	s.scheduleActivityPreviewExpiryLocked(now)
	return changed
}
func (s *Service) trimActivityPreviewsLocked(now time.Time) bool {
	p := &s.activityPreview
	changed := false
	count, bytes := 0, 0
	for key, group := range p.groups {
		if !group.chunksAt.IsZero() && now.Sub(group.chunksAt) >= 30*time.Second {
			group.buffer = nil
			group.chunksAt = time.Time{}
		}
		for id, row := range group.rows {
			if now.Sub(row.at) >= activityPreviewTTL {
				delete(group.rows, id)
				changed = true
			} else {
				count++
				bytes += len(row.row.Row.Payload)
			}
		}
		if len(group.rows) == 0 && (group.buffer == nil || len(group.buffer.chunks) == 0) {
			delete(p.groups, key)
		}
	}
	for count > activityPreviewMaxRows || bytes > activityPreviewMaxBytes {
		var owner *activityPreviewGroup
		id := ""
		var oldest time.Time
		for _, group := range p.groups {
			for key, row := range group.rows {
				if owner == nil || row.at.Before(oldest) {
					owner = group
					id = key
					oldest = row.at
				}
			}
		}
		if owner == nil {
			break
		}
		bytes -= len(owner.rows[id].row.Row.Payload)
		delete(owner.rows, id)
		count--
		changed = true
	}
	return changed
}
func (s *Service) scheduleActivityPreviewExpiryLocked(now time.Time) {
	p := &s.activityPreview
	if p.timer != nil {
		p.timer.Stop()
		p.timer = nil
	}
	p.serial++
	serial := p.serial
	var next time.Time
	for _, group := range p.groups {
		for _, row := range group.rows {
			at := row.at.Add(activityPreviewTTL)
			if next.IsZero() || at.Before(next) {
				next = at
			}
		}
		if !group.chunksAt.IsZero() {
			at := group.chunksAt.Add(30 * time.Second)
			if next.IsZero() || at.Before(next) {
				next = at
			}
		}
	}
	if next.IsZero() {
		return
	}
	p.timer = time.AfterFunc(max(time.Millisecond, next.Sub(now)), func() {
		p.mu.Lock()
		if p.serial != serial {
			p.mu.Unlock()
			return
		}
		changed := s.trimActivityPreviewsLocked(time.Now())
		s.scheduleActivityPreviewExpiryLocked(time.Now())
		p.mu.Unlock()
		if changed {
			s.signal()
		}
	})
}
func (s *Service) withActivityPreviews(ctx context.Context, t *Target, conversation string, durable []ArchivedRow) []ArchivedRow {
	s.mu.Lock()
	client, account := s.client, s.state
	current := !s.closed && s.targets[t.RuntimeID] == t && client != nil && s.messageVerified
	s.mu.Unlock()
	if !current {
		return durable
	}
	p := &s.activityPreview
	p.mu.Lock()
	defer p.mu.Unlock()
	s.trimActivityPreviewsLocked(time.Now())
	seen := map[string]bool{}
	for _, row := range durable {
		seen[rowKey(row.Row)] = true
	}
	out := durable
	for key, entry := range p.groups {
		s.mu.Lock()
		ownerCurrent := !s.closed && s.targets[entry.target.RuntimeID] == entry.target && s.client == entry.client && s.state == entry.account
		s.mu.Unlock()
		if !ownerCurrent {
			delete(p.groups, key)
			continue
		}
		if entry.target != t {
			continue
		}
		group, ok := client.GetGroupSyncState(entry.binding.GroupID)
		if entry.account != account || entry.client != client || !ok || group.State != "ready" || group.ControllerUserID != t.Machine || group.MembershipGeneration != entry.binding.MembershipGeneration || group.ConversationID != entry.binding.ConversationID {
			delete(p.groups, key)
			continue
		}
		stored, visible, err := account.LoadGroupState(ctx, entry.binding.GroupID)
		if err != nil || !visible || !stored.Visible || stored.Status != "ready" || stored.ConversationID != entry.binding.ConversationID || stored.MembershipGeneration != entry.binding.MembershipGeneration {
			delete(p.groups, key)
			continue
		}
		if conversation != "" && conversation != entry.binding.ConversationID {
			continue
		}
		for id, row := range entry.rows {
			if seen[id] {
				delete(entry.rows, id)
				continue
			}
			out = append(out, row.row)
		}
	}
	s.mu.Lock()
	valid := !s.closed && s.client == client && s.state == account && s.targets[t.RuntimeID] == t
	s.mu.Unlock()
	if !valid {
		return durable
	}
	return out
}
func (s *Service) closeActivityPreviews() {
	p := &s.activityPreview
	p.mu.Lock()
	defer p.mu.Unlock()
	p.serial++
	if p.timer != nil {
		p.timer.Stop()
		p.timer = nil
	}
	p.groups = nil
}

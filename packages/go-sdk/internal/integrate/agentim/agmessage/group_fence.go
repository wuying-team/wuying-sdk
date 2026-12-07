package agmessage

import (
	"context"
	"sync"
)

// 成员代际变更与游标提交共用本地互斥门。业务handler本身不持锁，避免用户逻辑阻塞退群。
func (d *onDemandSync) gate(id string) *sync.Mutex {
	d.mu.Lock()
	defer d.mu.Unlock()
	gate := d.gates[id]
	if gate == nil {
		gate = &sync.Mutex{}
		d.gates[id] = gate
	}
	return gate
}
func (d *onDemandSync) memberGeneration(id string) uint64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.states[id].MembershipGeneration
}
func (d *onDemandSync) markApplied(ctx context.Context, id string, seq, memberGeneration uint64) error {
	gate := d.gate(id)
	gate.Lock()
	defer gate.Unlock()
	d.mu.Lock()
	valid := d.active[id] && d.states[id].MembershipGeneration == memberGeneration
	d.mu.Unlock()
	if !valid {
		return newError(CodeStaleMemberRevision, "membership changed before application commit")
	}
	if err := d.c.store.MarkApplied(ctx, id, seq); err != nil {
		return err
	}
	d.appliedAdvanced(id, seq)
	return nil
}

func (c *Client) markAppliedForGroup(ctx context.Context, id string, seq, memberGeneration uint64) error {
	if c.demand != nil {
		return c.demand.markApplied(ctx, id, seq, memberGeneration)
	}
	return c.store.MarkApplied(ctx, id, seq)
}

// 历史和Push入箱也经过代际门，避免外部Store忽略取消时旧任务在清理后写回旧记录。
func (c *Client) appendForGroup(ctx context.Context, rec DurableRecord, memberGeneration uint64) (AppendResult, error) {
	if c.demand == nil {
		return c.store.AppendDurable(ctx, rec)
	}
	d := c.demand
	gate := d.gate(rec.GroupID)
	gate.Lock()
	defer gate.Unlock()
	if err := ctx.Err(); err != nil {
		return AppendResult{}, err
	}
	d.mu.Lock()
	valid := d.active[rec.GroupID] && d.states[rec.GroupID].MembershipGeneration == memberGeneration
	floor := d.floors[rec.GroupID]
	d.mu.Unlock()
	if !valid {
		return AppendResult{}, newError(CodeStaleMemberRevision, "membership changed before inbox commit")
	}
	if rec.Seq <= floor {
		return AppendResult{Duplicate: true, ReceivedSeq: floor}, nil
	}
	return c.store.AppendDurable(ctx, rec)
}

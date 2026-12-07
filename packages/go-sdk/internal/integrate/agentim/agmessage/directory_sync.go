package agmessage

import (
	"context"
	"errors"
	"sort"
	"time"
)

// 本文件只承载群目录变化与低频元数据对账，不参与消息发布、seq或热点索引维护。
const (
	// 后台固定小页50；公开目录API仍允许调用方按协议上限分页。
	directoryPageSize = 50
	// 后台每轮只推进一小片，给消息发送/补拉和用户主动目录查询让行。
	directoryScanPageBudget        = 1
	directoryCatchupPageBudget     = 1
	directoryIncrementalPageBudget = 1
	// 后台目录RPC在上一次完成后至少间隔250ms；业务publish/history在途时
	// 继续让行，但最多等待5秒，避免持续业务流量永久饿死后台。
	directoryBackgroundGap        = 250 * time.Millisecond
	directoryBusinessYieldLimit   = 5 * time.Second
	directoryBusinessPollInterval = 25 * time.Millisecond
)

// lockDirectory 保持唯一目录所有权；排队调用可独立取消，不创建等待协程。
// 门闩惰性初始化，兼容未经过newOnDemand构造的零值夹具。
func (d *onDemandSync) lockDirectory(ctx context.Context, gen *activeConn) (func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	d.mu.Lock()
	if d.directoryMu == nil {
		d.directoryMu = make(chan struct{}, 1)
	}
	gate := d.directoryMu
	d.mu.Unlock()
	select {
	case gate <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-gen.ctx.Done():
		return nil, context.Canceled
	}
	unlock := func() { <-gate }
	// token可用与取消可能同时就绪；取消获准的调用也必须归还所有权。
	if err := ctx.Err(); err != nil {
		unlock()
		return nil, err
	}
	if !d.valid(gen) {
		unlock()
		return nil, context.Canceled
	}
	return unlock, nil
}

// directoryLoop 是每个连接唯一的目录后台任务：先建立/消费增量，再按低频
// 计划执行完整元数据对账。它不占用消息补拉 worker，也不阻塞首个群 Ready。
// 失败按指数退避重试，扫描按检查点分片续跑。
func (d *onDemandSync) directoryLoop(gen *activeConn, wake <-chan struct{}) {
	for {
		if gen.ctx.Err() != nil {
			return
		}
		// 首群Ready前不抢同一WS的管理RPC队列；鉴权/热点路径完全不等待此任务。
		d.mu.Lock()
		ready := d.ready && d.gen == gen
		d.mu.Unlock()
		if !ready {
			select {
			case <-gen.ctx.Done():
				return
			case <-wake:
			}
			continue
		}
		if delay := d.directoryRetryDelay(); delay > 0 {
			timer := d.c.cfg.Clock.NewTimer(delay)
			select {
			case <-gen.ctx.Done():
				timer.Stop()
				return
			case <-wake:
				timer.Stop()
				continue
			case <-timer.C():
			}
		}
		metadataDue := d.fullReconcileDue()
		failed := false
		if err := d.incremental(gen.ctx, gen); err != nil && gen.ctx.Err() == nil {
			failed = true
			d.noteDirectoryFailure()
			d.c.reportError(err)
		}
		// 全量元数据扫描等全部热点任务结束；空热点视为已完成，
		// 避免空账户或WaitForAllGroups路径被热点门槛永久阻塞。
		if (metadataDue || d.fullReconcileDue()) && d.directoryPrioritySettled() {
			if err := d.fullReconcile(gen.ctx, gen, false); err != nil && gen.ctx.Err() == nil {
				failed = true
				d.noteDirectoryFailure()
				d.c.reportError(err)
			}
		}
		if !failed {
			d.noteDirectorySuccess()
		}
		// 失败后必须先退避，即使检查点还在（否则网络故障会变成无间隔重试）。
		if delay := d.directoryRetryDelay(); delay > 0 {
			timer := d.c.cfg.Clock.NewTimer(delay)
			select {
			case <-gen.ctx.Done():
				timer.Stop()
				return
			case <-wake:
				timer.Stop()
			case <-timer.C():
			}
			continue
		}
		if d.scanActive() && d.directoryPrioritySettled() {
			// 检查点已落盘；下一片的RPC门闩仍会保证至少250ms间隔。
			continue
		}
		select {
		case <-gen.ctx.Done():
			return
		case <-wake:
		}
	}
}

func (d *onDemandSync) wakeDirectory() {
	d.mu.Lock()
	wake := d.directoryWake
	d.mu.Unlock()
	if wake != nil {
		select {
		case wake <- struct{}{}:
		default:
		}
	}
}

// directoryPrioritySettled 判断启动时的热点任务是否都已结束。
// 空热点必须视为已完成：空账户和WaitForAllGroups都不能等待一个不存在的群。
func (d *onDemandSync) directoryPrioritySettled() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.directoryPrioritySettledLocked()
}

func (d *onDemandSync) directoryPrioritySettledLocked() bool {
	for id := range d.priority {
		switch d.states[id].State {
		case "ready", "revoked":
		default:
			return false
		}
	}
	return true
}

// beginBackgroundDirectoryCall 串行化后台目录RPC：同一连接最多1个在途，
// 上一次完成后至少间隔250ms。业务publish/history在途时让行，但等待有上限，
// 连续业务流量只能推迟而不能永久阻塞后台对账。
func (d *onDemandSync) beginBackgroundDirectoryCall(ctx context.Context, gen *activeConn) (func(), error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if !d.valid(gen) {
		return nil, context.Canceled
	}
	select {
	case d.directoryCalls <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-gen.ctx.Done():
		return nil, context.Canceled
	}
	abort := func() { <-d.directoryCalls }
	d.mu.Lock()
	last := d.directoryLastCall
	d.mu.Unlock()
	if !last.IsZero() {
		gap := directoryBackgroundGap - d.c.cfg.Clock.Now().Sub(last)
		if gap > 0 {
			if err := d.waitBackgroundDelay(ctx, gen, gap); err != nil {
				abort()
				return nil, err
			}
		}
	}
	deadline := d.c.cfg.Clock.Now().Add(directoryBusinessYieldLimit)
	for d.c.directoryBusinessPending() {
		remaining := deadline.Sub(d.c.cfg.Clock.Now())
		if remaining <= 0 {
			// 有限让行后放行一片；下一次后台请求会重新让行。
			break
		}
		if remaining > directoryBusinessPollInterval {
			remaining = directoryBusinessPollInterval
		}
		if err := d.waitBackgroundDelay(ctx, gen, remaining); err != nil {
			abort()
			return nil, err
		}
	}
	if ctx.Err() != nil || !d.valid(gen) {
		abort()
		return nil, context.Canceled
	}
	return func() {
		d.mu.Lock()
		d.directoryLastCall = d.c.cfg.Clock.Now()
		d.mu.Unlock()
		<-d.directoryCalls
	}, nil
}

func (d *onDemandSync) waitBackgroundDelay(ctx context.Context, gen *activeConn, delay time.Duration) error {
	timer := d.c.cfg.Clock.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-timer.C():
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-gen.ctx.Done():
		return context.Canceled
	}
}

// 后台向所有前台在途请求让行，包含流式call/主动翻页，不修改它们的协议与顺序。
func (c *Client) directoryBusinessPending() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ex := range c.pending {
		if ex.kind != "directory" {
			return true
		}
	}
	return false
}

// 只由后台目录包装器携带；managementCall据此关联代际并标记内部调度类型。
type backgroundDirectoryContextKey struct{}

func (d *onDemandSync) backgroundListGroupChanges(ctx context.Context, gen *activeConn, cursor string) (*GroupChangePage, error) {
	finish, err := d.beginBackgroundDirectoryCall(ctx, gen)
	if err != nil {
		return nil, err
	}
	defer finish()
	return d.c.ListGroupChangesV1(context.WithValue(ctx, backgroundDirectoryContextKey{}, gen), cursor, directoryPageSize)
}

func (d *onDemandSync) backgroundListVirtualGroups(ctx context.Context, gen *activeConn, cursor string) (*VirtualGroupPageV1, error) {
	finish, err := d.beginBackgroundDirectoryCall(ctx, gen)
	if err != nil {
		return nil, err
	}
	defer finish()
	return d.c.ListVirtualGroupsV1(context.WithValue(ctx, backgroundDirectoryContextKey{}, gen), "", "", "", cursor, directoryPageSize)
}

func (d *onDemandSync) backgroundGetVirtualGroups(ctx context.Context, gen *activeConn, ids []string) (*VirtualGroupBatch, error) {
	finish, err := d.beginBackgroundDirectoryCall(ctx, gen)
	if err != nil {
		return nil, err
	}
	defer finish()
	return d.c.GetVirtualGroupsV1(context.WithValue(ctx, backgroundDirectoryContextKey{}, gen), ids)
}

func (d *onDemandSync) noteDirectoryFailure() {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.directoryFailures++
	shift := d.directoryFailures - 1
	if shift > 5 {
		shift = 5
	}
	delay := 30 * time.Second << shift
	if delay > 10*time.Minute {
		delay = 10 * time.Minute
	}
	d.directoryRetryAt = d.c.cfg.Clock.Now().Add(delay)
}

func (d *onDemandSync) noteDirectorySuccess() {
	d.mu.Lock()
	d.directoryFailures = 0
	d.directoryRetryAt = time.Time{}
	d.mu.Unlock()
}

func (d *onDemandSync) directoryRetryDelay() time.Duration {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.directoryRetryAt.IsZero() {
		return 0
	}
	delay := d.directoryRetryAt.Sub(d.c.cfg.Clock.Now())
	if delay < 0 {
		return 0
	}
	return delay
}

func (d *onDemandSync) scanActive() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.directoryState.Scan != nil
}

// fullReconcileDue 不依赖增量流是否已经 bootstrap：Redis/变化流长期不可用时
// 低频元数据扫描仍须执行，只是不能宣称目录完整。
func (d *onDemandSync) fullReconcileDue() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.c.cfg.Clock.Now()
	if d.directoryState.Scan != nil {
		return true
	}
	if !d.directoryRetryAt.IsZero() && now.Before(d.directoryRetryAt) {
		return false
	}
	if d.directoryState.ResetPending {
		return true
	}
	if d.c.cfg.InitialSync.WaitForAllGroups && !d.directoryComplete {
		return true
	}
	if d.directoryState.LastFullReconcileMs == 0 {
		return false
	}
	interval := d.c.cfg.DirectoryReconcileInterval
	if interval <= 0 {
		return false
	}
	return now.UnixMilli()-d.directoryState.LastFullReconcileMs >= (interval + d.directoryStagger).Milliseconds()
}

func (d *onDemandSync) stateSnapshot() DirectoryState {
	d.mu.Lock()
	defer d.mu.Unlock()
	return cloneDirectoryState(d.directoryState)
}

// 检查点中的切片不能与并发的任务登记/清理共享底层数组。
func cloneDirectoryState(state DirectoryState) DirectoryState {
	state.PendingChanges = append([]GroupChange(nil), state.PendingChanges...)
	state.PendingSyncs = append([]DirectoryPendingSync(nil), state.PendingSyncs...)
	known := make(map[string]uint64, len(state.KnownMemberships))
	for id, member := range state.KnownMemberships {
		known[id] = member
	}
	state.KnownMemberships = known
	if state.Scan != nil {
		scan := cloneScanState(state.Scan)
		state.Scan = &scan
	}
	return state
}

// updateDirectoryState 串行化所有目录状态持久化，并在写盘前后校验连接代际；
// 旧连接迟到的 Store 写不能覆盖新连接的 state。所有修改都基于最新快照，
// 避免 cursor 保存覆盖并发登记的 pendingSyncs。
func (d *onDemandSync) updateDirectoryState(ctx context.Context, gen *activeConn, mutate func(*DirectoryState) error) error {
	d.directoryPersistMu.Lock()
	defer d.directoryPersistMu.Unlock()
	d.mu.Lock()
	if gen != nil && d.gen != gen {
		d.mu.Unlock()
		return context.Canceled
	}
	state := cloneDirectoryState(d.directoryState)
	persist := d.directoryPersist
	d.mu.Unlock()
	if mutate != nil {
		if err := mutate(&state); err != nil {
			return err
		}
	}
	if persist {
		if storage, ok := d.c.store.(DirectoryStateStore); ok {
			if err := storage.SaveDirectoryState(ctx, state); err != nil {
				return err
			}
		}
	}
	d.mu.Lock()
	if gen == nil || d.gen == gen {
		d.directoryState = state
	}
	d.mu.Unlock()
	return nil
}

func (d *onDemandSync) markChangeResync(ctx context.Context, gen *activeConn) error {
	return d.updateDirectoryState(ctx, gen, func(state *DirectoryState) error {
		state.NeedsChangeResync = true
		return nil
	})
}

func (d *onDemandSync) registerPendingSyncs(ctx context.Context, gen *activeConn, items []DirectoryPendingSync) error {
	if len(items) == 0 {
		return nil
	}
	return d.updateDirectoryState(ctx, gen, func(state *DirectoryState) error {
		for _, item := range items {
			if item.GroupID == "" {
				continue
			}
			found := false
			for i := range state.PendingSyncs {
				if state.PendingSyncs[i].GroupID == item.GroupID {
					if item.MembershipGeneration >= state.PendingSyncs[i].MembershipGeneration {
						state.PendingSyncs[i] = item
					}
					found = true
					break
				}
			}
			if !found {
				state.PendingSyncs = append(state.PendingSyncs, item)
			}
		}
		return nil
	})
}

func (d *onDemandSync) restorePendingSyncs(ctx context.Context, gen *activeConn) error {
	state := d.stateSnapshot()
	for _, pending := range state.PendingSyncs {
		if pending.GroupID == "" {
			continue
		}
		if known, ok := d.state(pending.GroupID); ok && known.MembershipGeneration >= pending.MembershipGeneration && (known.State == "ready" || known.State == "revoked") {
			if err := d.clearPendingSync(ctx, gen, pending.GroupID, known.MembershipGeneration); err != nil {
				return err
			}
			continue
		}
		// 持久恢复的旧待办使用后台 worker，保留前台槽位给手动同步和实时新入群。
		if _, err := d.enqueue(gen, pending.GroupID, false); err != nil {
			return err
		}
	}
	return nil
}

func (d *onDemandSync) clearPendingSync(ctx context.Context, gen *activeConn, id string, generation uint64) error {
	return d.updateDirectoryState(ctx, gen, func(state *DirectoryState) error {
		if generation > 0 {
			if state.KnownMemberships == nil {
				state.KnownMemberships = map[string]uint64{}
			}
			state.KnownMemberships[id] = max(state.KnownMemberships[id], generation)
		}
		out := state.PendingSyncs[:0]
		for _, pending := range state.PendingSyncs {
			keep := pending.GroupID != id
			if !keep && generation != 0 && pending.MembershipGeneration > generation {
				// 更新的代际仍需同步，不能因旧任务完成而清理。
				keep = true
			}
			if keep {
				out = append(out, pending)
			}
		}
		state.PendingSyncs = out
		return nil
	})
}

// incremental 消费一页或多页变化。每页在应用前先把该页与下一游标写入
// PendingChanges，应用成功后才推进游标；重启重放按 groupId 去重。
// RESET 只持久恢复意图，绝不在失败后伪装成连续游标。
func (d *onDemandSync) incremental(ctx context.Context, gen *activeConn) error {
	unlockDirectory, err := d.lockDirectory(ctx, gen)
	if err != nil {
		return err
	}
	defer unlockDirectory()
	if !d.valid(gen) {
		return context.Canceled
	}
	state := d.stateSnapshot()
	if state.ResetPending {
		return nil
	}
	if !state.Bootstrapped {
		page, err := d.backgroundListGroupChanges(ctx, gen, "")
		if err != nil {
			if perr := d.markChangeResync(ctx, gen); perr != nil {
				return perr
			}
			return err
		}
		return d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
			cur.UserID = gen.userID
			if cur.NeedsChangeResync {
				cur.ResetPending = true
			}
			cur.Bootstrapped = true
			cur.ChangesCursor = page.NextCursor
			if cur.InitialServerTimeMs == 0 && gen.serverTimeMs > 0 {
				cur.InitialServerTimeMs = gen.serverTimeMs
			}
			if cur.LastFullReconcileMs == 0 {
				cur.LastFullReconcileMs = d.c.cfg.Clock.Now().UnixMilli()
			}
			return nil
		})
	}
	if len(state.PendingChanges) > 0 {
		if err := d.applyChanges(ctx, gen, state.PendingChanges); err != nil {
			return err
		}
		if err := d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
			cur.ChangesCursor = cur.PendingNextCursor
			cur.PendingChanges = nil
			cur.PendingNextCursor = ""
			return nil
		}); err != nil {
			return err
		}
	}
	for page := 0; page < directoryIncrementalPageBudget; page++ {
		state = d.stateSnapshot()
		result, err := d.backgroundListGroupChanges(ctx, gen, state.ChangesCursor)
		if err != nil {
			// 变化流不可用不能悄悄停摆：登记待重新衔接，低频元数据扫描仍会运行。
			if perr := d.markChangeResync(ctx, gen); perr != nil {
				return perr
			}
			return err
		}
		if result.ResetRequired {
			// 保留旧基线与旧游标，登记持久 RESET 意图；由低频完整对账重建。
			return d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
				cur.ResetPending = true
				return nil
			})
		}
		changes := mergeGroupChanges(result.Changes)
		if len(changes) > 0 {
			if err := d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
				cur.PendingChanges = changes
				cur.PendingNextCursor = result.NextCursor
				return nil
			}); err != nil {
				return err
			}
			if err := d.applyChanges(ctx, gen, changes); err != nil {
				return err
			}
			if err := d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
				cur.ChangesCursor = cur.PendingNextCursor
				cur.PendingChanges = nil
				cur.PendingNextCursor = ""
				return nil
			}); err != nil {
				return err
			}
		} else if result.NextCursor != "" && result.NextCursor != state.ChangesCursor {
			if err := d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
				cur.ChangesCursor = result.NextCursor
				return nil
			}); err != nil {
				return err
			}
		}
		if !result.More {
			break
		}
	}
	return nil
}

func mergeGroupChanges(in []GroupChange) []GroupChange {
	latest := map[string]GroupChange{}
	for _, ch := range in {
		old, ok := latest[ch.GroupID]
		if !ok || ch.MembershipGeneration > old.MembershipGeneration ||
			(ch.MembershipGeneration == old.MembershipGeneration && changeRank(ch.Event) >= changeRank(old.Event)) {
			latest[ch.GroupID] = ch
		}
	}
	out := make([]GroupChange, 0, len(latest))
	for _, ch := range latest {
		out = append(out, ch)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].GroupID < out[j].GroupID })
	return out
}

func changeRank(event string) int {
	if event == "removed" || event == "closed" {
		return 2
	}
	return 1
}

// applyChanges 对所有变化类型（含 removed/closed）先批量权威复核，绝不按提示
// 本身撤销或激活。joined 是否为新群取决于持久首次发现边界和已知成员代际。
func (d *onDemandSync) applyChanges(ctx context.Context, gen *activeConn, changes []GroupChange) error {
	return d.applyChangesWithBackground(ctx, gen, changes, true)
}

func (d *onDemandSync) applyChangesWithBackground(ctx context.Context, gen *activeConn, changes []GroupChange, background bool) error {
	return d.applyChangesWithPriority(ctx, gen, changes, background, !background)
}

// RPC 让行和任务优先级独立：显式目录刷新可绕过让行，但批量发现的任务仍走后台。
func (d *onDemandSync) applyChangesWithPriority(ctx context.Context, gen *activeConn, changes []GroupChange, background, foreground bool) error {
	if !d.valid(gen) {
		return context.Canceled
	}
	merged := mergeGroupChanges(changes)
	if len(merged) == 0 {
		return nil
	}
	for start := 0; start < len(merged); start += directoryPageSize {
		end := start + directoryPageSize
		if end > len(merged) {
			end = len(merged)
		}
		ids := make([]string, 0, end-start)
		expected := make(map[string]GroupChange, end-start)
		for _, ch := range merged[start:end] {
			if _, seen := expected[ch.GroupID]; seen {
				continue
			}
			ids = append(ids, ch.GroupID)
			expected[ch.GroupID] = ch
		}
		var (
			batch *VirtualGroupBatch
			err   error
		)
		if background {
			batch, err = d.backgroundGetVirtualGroups(ctx, gen, ids)
		} else {
			batch, err = d.c.GetVirtualGroupsV1(ctx, ids)
		}
		if err != nil {
			return err
		}
		groups := make(map[string]VirtualGroup, len(batch.Groups))
		for _, g := range batch.Groups {
			groups[g.GroupID] = g
		}
		unavailable := make(map[string]string, len(batch.Unavailable))
		for _, item := range batch.Unavailable {
			unavailable[item.GroupID] = item.Code
		}
		for _, id := range ids {
			ch := expected[id]
			if g, ok := groups[id]; ok {
				if err := d.applyAuthoritativeGroup(ctx, gen, ch, g, foreground); err != nil {
					return err
				}
				continue
			}
			code, ok := unavailable[id]
			if !ok {
				return newError(CodeInternal, "authoritative group verification omitted")
			}
			switch code {
			case string(CodeNotFound), string(CodeNotVirtualGroupMember), string(CodeVirtualGroupClosed):
				// 权威结果证明当前不可用；仍按已知更高代际防止本地新任务被旧读撤销。
				if err := d.revokeIfGeneration(ctx, gen, id, ch.MembershipGeneration); err != nil {
					return err
				}
			default:
				return newError(CodeInternal, "authoritative group verification failed: "+code)
			}
		}
	}
	return nil
}

func (d *onDemandSync) applyAuthoritativeGroup(ctx context.Context, gen *activeConn, ch GroupChange, g VirtualGroup, foreground bool) error {
	d.mu.Lock()
	known, hasKnown := d.states[g.GroupID]
	baseline, hasBaseline := d.baseline[g.GroupID]
	active := d.active[g.GroupID]
	initial := d.directoryState.InitialServerTimeMs
	completed := d.directoryState.KnownMemberships[g.GroupID]
	recoveryGeneration, recovered := d.recovery[g.GroupID]
	task := d.tasks[g.GroupID]
	queued := task != nil && !task.running && known.State != "ready"
	pending := false
	var pendingGeneration uint64
	for _, item := range d.directoryState.PendingSyncs {
		if item.GroupID == g.GroupID {
			pending = true
			pendingGeneration = max(pendingGeneration, item.MembershipGeneration)
		}
	}
	d.mu.Unlock()
	// 权威投影更旧时不能用来撤销或覆盖本地更新代际。
	if ch.MembershipGeneration != 0 && g.MembershipGeneration < ch.MembershipGeneration {
		return nil
	}
	if g.Status != GroupStatusReady || g.MembershipGeneration == 0 {
		if ch.MembershipGeneration != 0 && known.MembershipGeneration > ch.MembershipGeneration {
			return nil
		}
		if hasKnown || hasBaseline || active {
			return d.revokeIfGeneration(ctx, gen, g.GroupID, max(ch.MembershipGeneration, known.MembershipGeneration))
		}
		return nil
	}
	if err := d.c.cacheGroupContext(ctx, &g); err != nil {
		var e *AGMessageError
		if !errors.As(err, &e) || (e.Code != CodeStaleMemberRevision && e.Code != CodeNotVirtualGroupMember && e.Code != CodeVirtualGroupClosed) {
			return err
		}
		if e.Code != CodeStaleMemberRevision {
			return d.revokeIfGeneration(ctx, gen, g.GroupID, max(ch.MembershipGeneration, known.MembershipGeneration))
		}
		return nil
	}
	d.metadata(gen, visibleGroup(&g))
	d.mergeBaseline(g.GroupID, visibleGroup(&g))
	fresh := active || pending
	if hasBaseline && g.MembershipGeneration > baseline.MembershipGeneration {
		fresh = true
	}
	if hasKnown && g.MembershipGeneration > known.MembershipGeneration && known.State == "revoked" {
		fresh = true
	}
	// 本地从未见过的群只有落在持久首次发现边界之后才视为新加入；
	// 无边界或更早的 joined 是后台延迟历史提示，不得自动下载。
	if !hasBaseline && !hasKnown && initial > 0 && g.JoinedAtMs >= initial {
		fresh = true
	}
	if completed >= g.MembershipGeneration && !active && !pending {
		fresh = false
	}
	if !fresh {
		return nil
	}
	item := DirectoryPendingSync{GroupID: g.GroupID, MembershipGeneration: g.MembershipGeneration, JoinedAtMs: g.JoinedAtMs}
	if err := d.registerPendingSyncs(ctx, gen, []DirectoryPendingSync{item}); err != nil {
		return err
	}
	// active/pending 保证旧任务可恢复；只有首次加载的旧代际抑制实时重复提示。
	// 当前连接新发现的排队任务可由匹配 joined 提升，旧低代提示不能借较新投影抢前台。
	priorGeneration := max(known.MembershipGeneration, baseline.MembershipGeneration, pendingGeneration, completed)
	newMembership := (priorGeneration > 0 && g.MembershipGeneration > priorGeneration) ||
		(!hasBaseline && !hasKnown && !pending && initial > 0 && g.JoinedAtMs >= initial)
	recoverySameGeneration := recovered && (recoveryGeneration == 0 || g.MembershipGeneration <= recoveryGeneration)
	liveJoin := foreground && ch.Event == "joined" && ch.MembershipGeneration == g.MembershipGeneration
	urgent := d.c.cfg.InitialSync.WaitForAllGroups || (liveJoin && !recoverySameGeneration && (newMembership || queued))
	_, err := d.enqueue(gen, g.GroupID, urgent)
	return err
}

// revokeIfGeneration 先校验已知代际再删除基线，旧提示不能删掉更新代际。
func (d *onDemandSync) revokeIfGeneration(ctx context.Context, gen *activeConn, id string, generation uint64) error {
	return d.revokeScoped(ctx, gen, id, &generation)
}

func (d *onDemandSync) mergeBaseline(id string, g VisibleGroup) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.baseline == nil {
		d.baseline = map[string]VisibleGroup{}
	}
	if old, ok := d.baseline[id]; !ok || g.MembershipGeneration >= old.MembershipGeneration {
		d.baseline[id] = g
	}
}

// fullReconcile 执行低频完整对账。分片扫描并持久检查点；explicit 调用持续
// 续跑直到本轮结束，后台调用每轮只消耗固定页预算，不伪装完整。
func (d *onDemandSync) fullReconcile(ctx context.Context, gen *activeConn, explicit bool) error {
	// 显式刷新持续持有本轮目录所有权，避免每页之间重新排到后台RPC的
	// 五秒业务让行之后；后台仍只执行一片，消息worker和实时通知不持此锁。
	unlockDirectory, err := d.lockDirectory(ctx, gen)
	if err != nil {
		return err
	}
	defer unlockDirectory()
	for {
		err := d.fullReconcileLocked(ctx, gen, explicit)
		pending := d.scanActive()
		if err != nil {
			return err
		}
		if !pending || !explicit {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
	}
}

func cloneScanState(scan *DirectoryScanState) DirectoryScanState {
	if scan == nil {
		return DirectoryScanState{}
	}
	clone := *scan
	clone.Groups = append([]VisibleGroup(nil), scan.Groups...)
	return clone
}

func (d *onDemandSync) persistScan(ctx context.Context, gen *activeConn, scan *DirectoryScanState) error {
	return d.updateDirectoryState(ctx, gen, func(state *DirectoryState) error {
		clone := *scan
		clone.Groups = append([]VisibleGroup(nil), scan.Groups...)
		state.Scan = &clone
		return nil
	})
}

func mergeScannedGroup(rows []VisibleGroup, g VisibleGroup) []VisibleGroup {
	for i := range rows {
		if rows[i].GroupID == g.GroupID {
			if g.MembershipGeneration >= rows[i].MembershipGeneration {
				rows[i] = g
			}
			return rows
		}
	}
	return append(rows, g)
}

func (d *onDemandSync) fullReconcileLocked(ctx context.Context, gen *activeConn, explicit bool) error {
	if !d.valid(gen) {
		return context.Canceled
	}
	// explicit（用户主动刷新）不受后台节流影响；后台路径的所有目录RPC
	// 都必须经过同一门闩，包括扫描、补读和权威复核。
	listChanges := func(cursor string) (*GroupChangePage, error) {
		if explicit {
			return d.c.ListGroupChangesV1(ctx, cursor, directoryPageSize)
		}
		return d.backgroundListGroupChanges(ctx, gen, cursor)
	}
	listGroups := func(cursor string) (*VirtualGroupPageV1, error) {
		if explicit {
			return d.c.ListVirtualGroupsV1(ctx, "", "", "", cursor, directoryPageSize)
		}
		return d.backgroundListVirtualGroups(ctx, gen, cursor)
	}
	getGroups := func(ids []string) (*VirtualGroupBatch, error) {
		if explicit {
			return d.c.GetVirtualGroupsV1(ctx, ids)
		}
		return d.backgroundGetVirtualGroups(ctx, gen, ids)
	}
	state := d.stateSnapshot()
	if state.UserID != "" && state.UserID != gen.userID {
		return newError(CodeInternal, "directory reconciliation identity mismatch")
	}
	scan := cloneScanState(state.Scan)
	if state.Scan == nil {
		c0, cerr := listChanges("")
		if cerr == nil {
			scan.C0Valid = true
			scan.C0Cursor = c0.NextCursor
			scan.C0ServerTimeMs = c0.ServerTimeMs
		}
		// C0 失败仍继续元数据扫描；只标记变化流待重新衔接，绝不伪造 cursor。
		if err := d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
			clone := scan
			clone.Groups = append([]VisibleGroup(nil), scan.Groups...)
			cur.Scan = &clone
			if !scan.C0Valid {
				cur.NeedsChangeResync = true
			}
			if cur.InitialServerTimeMs == 0 && gen.serverTimeMs > 0 {
				cur.InitialServerTimeMs = gen.serverTimeMs
			}
			return nil
		}); err != nil {
			return err
		}
	}
	for page := 0; page < directoryScanPageBudget && !scan.Scanned; page++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		result, err := listGroups(scan.Cursor)
		if err != nil {
			return err
		}
		for i := range result.Groups {
			g := result.Groups[i]
			if g.Status == GroupStatusClosing || g.Status == GroupStatusClosed {
				continue
			}
			if err := d.c.cacheGroupContext(ctx, &g); err != nil {
				var e *AGMessageError
				if !errors.As(err, &e) || (e.Code != CodeStaleMemberRevision && e.Code != CodeNotVirtualGroupMember && e.Code != CodeVirtualGroupClosed) {
					return err
				}
				continue
			}
			scan.Groups = mergeScannedGroup(scan.Groups, visibleGroup(&g))
		}
		if !result.More {
			scan.Scanned = true
			scan.Cursor = ""
			break
		}
		if result.NextCursor == "" || result.NextCursor == scan.Cursor {
			return newError(CodeInternal, "directory reconciliation made no progress")
		}
		scan.Cursor = result.NextCursor
		if err := d.persistScan(ctx, gen, &scan); err != nil {
			return err
		}
	}
	if !scan.Scanned {
		return d.persistScan(ctx, gen, &scan)
	}
	// 扫描期间的变化必须从 C0 补齐；补读同样分片续跑，避免无界任务。
	changedDuringScan := map[string]bool{}
	if scan.C0Valid && !scan.CaughtUp {
		cursor := scan.C0Cursor
		if scan.CatchupCursor != "" {
			cursor = scan.CatchupCursor
		}
		for page := 0; page < directoryCatchupPageBudget; page++ {
			if err := ctx.Err(); err != nil {
				return err
			}
			result, err := listChanges(cursor)
			if err != nil {
				// 检查点保留；变化流不可用时元数据扫描仍可完成，但不能宣称目录连续。
				if perr := d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
					cur.NeedsChangeResync = true
					return nil
				}); perr != nil {
					return perr
				}
				return err
			}
			if result.ResetRequired {
				if err := d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
					cur.Scan = nil
					cur.ResetPending = true
					cur.NeedsChangeResync = true
					return nil
				}); err != nil {
					return err
				}
				return newError(CodeInternal, "group change cursor reset during reconciliation")
			}
			changes := mergeGroupChanges(result.Changes)
			if len(changes) > 0 {
				if err := d.applyChangesWithPriority(ctx, gen, changes, !explicit, false); err != nil {
					return err
				}
				for _, ch := range changes {
					changedDuringScan[ch.GroupID] = true
				}
			}
			cursor = result.NextCursor
			scan.CatchupCursor = cursor
			if !result.More {
				scan.CaughtUp = true
				break
			}
		}
		if err := d.persistScan(ctx, gen, &scan); err != nil {
			return err
		}
		if !scan.CaughtUp {
			return nil
		}
	}
	// 构建权威元数据快照；在线更新的更高代际优先，扫描旧值不能覆盖。
	rowsMap := make(map[string]VisibleGroup, len(scan.Groups))
	for _, g := range scan.Groups {
		rowsMap[g.GroupID] = g
	}
	d.mu.Lock()
	for id, cur := range d.baseline {
		old, ok := rowsMap[id]
		if ok && cur.MembershipGeneration > old.MembershipGeneration {
			rowsMap[id] = cur
		}
	}
	previous := make(map[string]VisibleGroup, len(d.baseline))
	for id, g := range d.baseline {
		previous[id] = g
	}
	initial := d.directoryState.InitialServerTimeMs
	knownCompleted := make(map[string]uint64, len(d.directoryState.KnownMemberships))
	for id, member := range d.directoryState.KnownMemberships {
		knownCompleted[id] = member
	}
	pendingSync := map[string]bool{}
	for _, item := range d.directoryState.PendingSyncs {
		pendingSync[item.GroupID] = true
	}
	waitAll := d.c.cfg.InitialSync.WaitForAllGroups
	verifyIDs := map[string]bool{}
	for id := range previous {
		if _, found := rowsMap[id]; !found {
			verifyIDs[id] = true
		}
	}
	for id := range changedDuringScan {
		verifyIDs[id] = true
	}
	for id := range d.active {
		if _, ok := rowsMap[id]; !ok {
			verifyIDs[id] = true
		}
	}
	d.mu.Unlock()
	verify := make([]string, 0, len(verifyIDs))
	for id := range verifyIDs {
		verify = append(verify, id)
	}
	sort.Strings(verify)
	// 缺失/变化群批量权威复核；基础设施失败整体中止，不能当作撤销。
	for start := 0; start < len(verify); start += directoryPageSize {
		end := start + directoryPageSize
		if end > len(verify) {
			end = len(verify)
		}
		chunk := verify[start:end]
		expected := map[string]uint64{}
		d.mu.Lock()
		for _, id := range chunk {
			expected[id] = max(d.states[id].MembershipGeneration, d.baseline[id].MembershipGeneration)
		}
		d.mu.Unlock()
		batch, err := getGroups(chunk)
		if err != nil {
			return err
		}
		seen := make(map[string]bool, len(chunk))
		for i := range batch.Groups {
			g := batch.Groups[i]
			seen[g.GroupID] = true
			if g.Status == GroupStatusReady && g.MembershipGeneration > 0 {
				rowsMap[g.GroupID] = visibleGroup(&g)
			} else {
				delete(rowsMap, g.GroupID)
				if err := d.revokeIfGeneration(ctx, gen, g.GroupID, expected[g.GroupID]); err != nil {
					return err
				}
			}
		}
		for _, item := range batch.Unavailable {
			seen[item.GroupID] = true
			switch item.Code {
			case string(CodeNotFound), string(CodeNotVirtualGroupMember), string(CodeVirtualGroupClosed):
				delete(rowsMap, item.GroupID)
				if err := d.revokeIfGeneration(ctx, gen, item.GroupID, expected[item.GroupID]); err != nil {
					return err
				}
			default:
				return newError(CodeInternal, "authoritative group verification failed: "+item.Code)
			}
		}
		for _, id := range chunk {
			if !seen[id] {
				return newError(CodeInternal, "authoritative group verification omitted")
			}
		}
	}
	rows := make([]VisibleGroup, 0, len(rowsMap))
	for _, g := range rowsMap {
		rows = append(rows, g)
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].GroupID < rows[j].GroupID })
	var activate []DirectoryPendingSync
	for _, g := range rows {
		old, found := previous[g.GroupID]
		fresh := waitAll || pendingSync[g.GroupID]
		if found && g.MembershipGeneration > old.MembershipGeneration {
			fresh = true
		}
		if !found && initial > 0 && g.JoinedAtMs >= initial {
			fresh = true
		}
		if knownCompleted[g.GroupID] >= g.MembershipGeneration && !pendingSync[g.GroupID] && !waitAll {
			fresh = false
		}
		if fresh {
			activate = append(activate, DirectoryPendingSync{GroupID: g.GroupID, MembershipGeneration: g.MembershipGeneration, JoinedAtMs: g.JoinedAtMs})
		}
	}
	// 在扫描游标/完整基线推进之前持久登记本轮发现的任务，崩溃后可重复恢复。
	if err := d.registerPendingSyncs(ctx, gen, activate); err != nil {
		return err
	}
	if store, ok := d.c.store.(DirectoryBaselineStore); ok {
		if err := store.SaveDirectoryBaseline(ctx, rows); err != nil {
			return err
		}
	}
	if err := d.c.store.SaveVisibleGroups(ctx, rows); err != nil {
		return err
	}
	complete := scan.C0Valid && scan.CaughtUp
	now := d.c.cfg.Clock.Now().UnixMilli()
	if err := d.updateDirectoryState(ctx, gen, func(cur *DirectoryState) error {
		cur.Scan = nil
		cur.LastFullReconcileMs = now
		if complete {
			cur.ChangesCursor = scan.CatchupCursor
			cur.Bootstrapped = true
			cur.ResetPending = false
			cur.NeedsChangeResync = false
			cur.PendingChanges = nil
			cur.PendingNextCursor = ""
		} else {
			cur.NeedsChangeResync = true
		}
		return nil
	}); err != nil {
		return err
	}
	d.mu.Lock()
	if d.gen == gen {
		d.baseline = rowsMap
		if complete {
			d.directoryComplete = true
		}
		if waitAll {
			d.priority = map[string]bool{}
			for _, g := range rows {
				d.priority[g.GroupID] = true
			}
			d.priorityReady = true
		}
	}
	empty := len(rows) == 0 && len(d.active) == 0
	d.mu.Unlock()
	// 完整目录扫描发现/恢复任务在按需模式走后台，显式旧全量等待模式保留原调度语义。
	for _, item := range activate {
		if _, err := d.enqueue(gen, item.GroupID, waitAll); err != nil {
			return err
		}
	}
	if empty && complete {
		d.markReady(gen)
	}
	d.progress(gen)
	if !complete {
		return newError(CodeInternal, "group change stream unavailable during reconciliation")
	}
	return nil
}

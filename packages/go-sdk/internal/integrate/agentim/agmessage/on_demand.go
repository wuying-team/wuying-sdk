package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"sort"
	"sync"
	"time"
)

// GroupSyncState是客户端同步状态，不是服务端群生命周期。Ready必须同时覆盖接收和应用目标。
type GroupSyncState struct {
	ControllerUserID, GroupName        string
	GroupID, ConversationID            string
	MembershipGeneration               uint64
	State                              string // deferred|syncing|ready|failed|revoked
	TargetSeq, ReceivedSeq, AppliedSeq uint64
	HasUpdates                         bool
	ErrorCode                          ErrorCode
}

// DirectoryBaselineStore是可选持久能力，不扩展旧MessageStateStore必选接口。
// 基线仅在完整列群成功后保存，绝不能将热点子集当作完整基线。
type DirectoryBaselineStore interface {
	LoadDirectoryBaseline(context.Context) ([]VisibleGroup, bool, error)
	SaveDirectoryBaseline(context.Context, []VisibleGroup) error
}

// DirectoryStateStore 是可选持久能力，不扩展旧 MessageStateStore 必选接口。
// 未实现时目录仅支持当前进程恢复；宿主可用接口断言核实，不承诺跨重启完整性。
type DirectoryStateStore interface {
	LoadDirectoryState(context.Context) (DirectoryState, bool, error)
	SaveDirectoryState(context.Context, DirectoryState) error
}

// DirectoryState 保存增量游标、首次服务端时间边界、低频对账时间以及写前
// 待处理变化页。PendingChanges 必须在游标推进前落盘，重启后重放并按群去重。
type DirectoryState struct {
	UserID              string                 `json:"userId"`
	ChangesCursor       string                 `json:"changesCursor"`
	Bootstrapped        bool                   `json:"bootstrapped"`
	InitialServerTimeMs int64                  `json:"initialServerTimeMs"`
	LastFullReconcileMs int64                  `json:"lastFullReconcileMs"`
	PendingChanges      []GroupChange          `json:"pendingChanges,omitempty"`
	PendingNextCursor   string                 `json:"pendingNextCursor,omitempty"`
	PendingSyncs        []DirectoryPendingSync `json:"pendingSyncs,omitempty"`
	KnownMemberships    map[string]uint64      `json:"knownMemberships,omitempty"` // 已完整应用的成员代际，不把完成后的旧群再次当新群。
	// ResetPending 表示服务端要求重建变化基线但完整对账尚未成功；必须持久保留。
	ResetPending bool `json:"resetPending,omitempty"`
	// NeedsChangeResync 表示低频全量元数据扫描成功但变化流暂时不可用，恢复后需重新衔接。
	NeedsChangeResync bool                `json:"needsChangeResync,omitempty"`
	Scan              *DirectoryScanState `json:"scan,omitempty"`
}

// DirectoryPendingSync 是写前登记的待同步群；只有该群 Ready 或权威撤销后才能清理。
type DirectoryPendingSync struct {
	GroupID              string `json:"groupId"`
	MembershipGeneration uint64 `json:"membershipGeneration"`
	JoinedAtMs           int64  `json:"joinedAtMs"`
}

// DirectoryScanState 是一次完整扫描的持久检查点；每轮只处理固定页预算，
// 未到真实末尾时 Scan 保留，绝不伪装成完整基线。
type DirectoryScanState struct {
	Cursor          string         `json:"cursor"`
	Groups          []VisibleGroup `json:"groups,omitempty"`
	C0Cursor        string         `json:"c0Cursor,omitempty"`
	C0Valid         bool           `json:"c0Valid,omitempty"`
	C0ServerTimeMs  int64          `json:"c0ServerTimeMs,omitempty"`
	Scanned         bool           `json:"scanned,omitempty"`
	CatchupCursor   string         `json:"catchupCursor,omitempty"`
	CaughtUp        bool           `json:"caughtUp,omitempty"`
	MissingVerified bool           `json:"missingVerified,omitempty"`
}

type groupChange = GroupChange

type groupSyncTask struct {
	previousReceived uint64
	urgent           bool
	running          bool
	ctx              context.Context
	cancel           context.CancelFunc
	memberGeneration uint64
	id               string
	gen              *activeConn
	done             chan struct{}
	applied          chan struct{}
	target           uint64
	hasTarget        bool
	err              error
	once             sync.Once
}

func (t *groupSyncTask) finish(err error) { t.once.Do(func() { t.err = err; close(t.done) }) }

// onDemandSync每连接固定两个下载worker和一个成员通知worker，任务队列只含群ID。
// 消息数据仍使用原Store，断线保留激活集合但旧连接任务不能报告新连接Ready。
type onDemandSync struct {
	frozen             map[string]uint64
	catchup            map[string]uint64
	floors             map[string]uint64
	gates              map[string]*sync.Mutex
	c                  *Client
	mu                 sync.Mutex
	directoryMu        chan struct{} // 在mu保护下惰性初始化；目录所有权只由此门闩串行化。
	directoryPersistMu sync.Mutex
	directoryRetryAt   time.Time
	directoryFailures  int
	directoryStagger   time.Duration
	gen                *activeConn
	wake               chan struct{}
	urgentWake         chan struct{}
	changes            chan groupChange
	active             map[string]bool
	states             map[string]GroupSyncState
	tasks              map[string]*groupSyncTask
	recovery           map[string]uint64 // 只记录首次持久加载的旧待办代际，不混入本进程新任务。
	queue              []string
	baseline           map[string]VisibleGroup
	baselineLoaded     bool
	directoryComplete  bool
	emptyProbeCursor   string
	emptyProbePending  bool
	emptyProbeMu       sync.Mutex
	directoryState     DirectoryState
	directoryLoaded    bool
	directoryPersist   bool
	directoryWake      chan struct{}
	// directoryCalls 串行化后台目录RPC，保证每连接最多1个后台目录请求在途；
	// directoryLastCall 记录上一次后台请求完成时间，用于250ms让行间隔。
	directoryCalls    chan struct{}
	directoryLastCall time.Time
	priority          map[string]bool
	priorityReady     bool
	applied           map[string]uint64
	ready             bool
	nextSub           uint64
	subs              map[uint64]func(GroupSyncState)
}

func newOnDemand(c *Client) *onDemandSync {
	stagger := time.Duration(rand.Int64N(int64(max(time.Millisecond, min(time.Minute, c.cfg.DirectoryReconcileInterval/10)))))
	return &onDemandSync{c: c, directoryStagger: stagger, directoryCalls: make(chan struct{}, 1), gates: map[string]*sync.Mutex{}, active: map[string]bool{}, states: map[string]GroupSyncState{}, tasks: map[string]*groupSyncTask{}, priority: map[string]bool{}, applied: map[string]uint64{}, subs: map[uint64]func(GroupSyncState){}}
}
func (d *onDemandSync) valid(gen *activeConn) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.gen == gen && gen.ctx.Err() == nil
}
func (d *onDemandSync) isActive(id string) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.active[id]
}
func (d *onDemandSync) state(id string) (GroupSyncState, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	s, ok := d.states[id]
	return s, ok
}

// GetGroupSyncState返回副本，不泄漏内部锁或可变状态。
func (c *Client) GetGroupSyncState(id string) (GroupSyncState, bool) {
	if c.demand == nil {
		return GroupSyncState{}, false
	}
	return c.demand.state(id)
}
func (c *Client) ListGroupSyncStates() []GroupSyncState {
	if c.demand == nil {
		return nil
	}
	d := c.demand
	d.mu.Lock()
	out := make([]GroupSyncState, 0, len(d.states))
	for _, s := range d.states {
		out = append(out, s)
	}
	d.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].GroupID < out[j].GroupID })
	return out
}

// SubscribeGroupSyncStates 注册时立即重放当前状态；回调应保持短小，不在回调内同步等待另一个任务。
func (c *Client) SubscribeGroupSyncStates(fn func(GroupSyncState)) func() {
	if c.demand == nil || fn == nil {
		return func() {}
	}
	d := c.demand
	d.mu.Lock()
	d.nextSub++
	id := d.nextSub
	d.subs[id] = fn
	states := make([]GroupSyncState, 0, len(d.states))
	for _, s := range d.states {
		states = append(states, s)
	}
	d.mu.Unlock()
	for _, s := range states {
		invokeGroupSync(fn, s)
	}
	return func() { d.mu.Lock(); delete(d.subs, id); d.mu.Unlock() }
}

// OnGroupSyncState is a backward-compatible alias for SubscribeGroupSyncStates
// kept for hosts that probe sync-state capability via runtime interface assertions.
//
// Deprecated: Use SubscribeGroupSyncStates.
func (c *Client) OnGroupSyncState(fn func(GroupSyncState)) func() {
	return c.SubscribeGroupSyncStates(fn)
}
func invokeGroupSync(fn func(GroupSyncState), s GroupSyncState) {
	defer func() { _ = recover() }()
	fn(s)
}
func (d *onDemandSync) update(gen *activeConn, id string, change func(*GroupSyncState), beforeNotify ...func()) {
	d.mu.Lock()
	if gen != nil && (d.gen != gen || gen.ctx.Err() != nil) {
		d.mu.Unlock()
		return
	}
	s, ok := d.states[id]
	if !ok {
		s = GroupSyncState{GroupID: id, State: "deferred"}
	}
	old := s
	change(&s)
	d.states[id] = s
	callbacks := make([]func(GroupSyncState), 0, len(d.subs))
	if !ok || old != s {
		for _, fn := range d.subs {
			callbacks = append(callbacks, fn)
		}
	}
	d.mu.Unlock()
	for _, fn := range beforeNotify {
		fn()
	}
	for _, fn := range callbacks {
		invokeGroupSync(fn, s)
	}
}
func (d *onDemandSync) metadata(gen *activeConn, g VisibleGroup) {
	d.update(gen, g.GroupID, func(s *GroupSyncState) {
		if g.MembershipGeneration < s.MembershipGeneration {
			return
		}
		s.ConversationID = g.ConversationID
		s.ControllerUserID = g.ControllerUserID
		s.GroupName = g.GroupName
		s.MembershipGeneration = g.MembershipGeneration
	})
}
func visibleGroup(g *VirtualGroup) VisibleGroup {
	return VisibleGroup{ControllerUserID: g.ControllerUserID, GroupID: g.GroupID, ConversationID: g.ConversationID, ConversationIDIm: g.ConversationIDIm, Status: g.Status, MemberRevision: g.MemberRevision, MembershipGeneration: g.MembershipGeneration, JoinedAfterSeq: g.JoinedAfterSeq, PersistedSeq: g.PersistedSeq, GroupName: g.GroupName, FaceURL: g.FaceURL, CreatedAtMs: g.CreatedAtMs, LastMessageAtMs: g.LastMessageAtMs, ActivityAtMs: g.ActivityAtMs, JoinedAtMs: g.JoinedAtMs}
}

// RefreshGroupDirectory只等待鉴权和目录，不等待全局Ready或其他群历史。
func (c *Client) RefreshGroupDirectory(ctx context.Context) error {
	if err := c.requireReception(); err != nil {
		return err
	}
	wake := make(chan struct{}, 1)
	stop := c.OnLinkState(LinkGroupMessage, func(LinkState) {
		select {
		case wake <- struct{}{}:
		default:
		}
	})
	defer stop()
	for {
		c.mu.Lock()
		gen := c.groupLink
		state := c.groupState
		closed := c.closed
		c.mu.Unlock()
		if closed {
			return newError(CodeInternal, "client is closed")
		}
		if gen != nil && (state == LinkAuthenticated || state == LinkSyncing || state == LinkReady) {
			if c.demand == nil {
				return c.refreshVisibleGroups(ctx)
			}
			if c.demand.valid(gen) {
				err := c.demand.fullReconcile(ctx, gen, true)
				if err != nil && ctx.Err() == nil {
					// 后台 loop 可能正睡在唤醒上；显式对账失败需要它按退避继续重试。
					c.demand.wakeDirectory()
				}
				return err
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-wake:
		}
	}
}

// WaitGroupDirectory 只等待群消息链路完成鉴权，不触发目录扫描，也不等待
// 首个群的消息 Ready。业务目录查询可据此独立于消息初始化。
func (c *Client) WaitGroupDirectory(ctx context.Context) error {
	if err := c.requireReception(); err != nil {
		return err
	}
	wake := make(chan struct{}, 1)
	stop := c.OnLinkState(LinkGroupMessage, func(LinkState) {
		select {
		case wake <- struct{}{}:
		default:
		}
	})
	defer stop()
	for {
		c.mu.Lock()
		gen := c.groupLink
		state := c.groupState
		closed := c.closed
		c.mu.Unlock()
		if closed {
			return newError(CodeInternal, "client is closed")
		}
		if gen != nil && (state == LinkAuthenticated || state == LinkSyncing || state == LinkReady) &&
			(c.demand == nil || c.demand.valid(gen)) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-wake:
		}
	}
}

func (d *onDemandSync) start(ctx context.Context, gen *activeConn) error {
	d.mu.Lock()
	for _, t := range d.tasks {
		t.cancel()
		t.finish(context.Canceled)
	}
	d.gen = gen
	d.ready = false
	d.priorityReady = false
	d.frozen = map[string]uint64{}
	d.directoryComplete = false
	d.emptyProbeCursor = ""
	d.emptyProbePending = false
	d.tasks = map[string]*groupSyncTask{}
	d.queue = nil
	d.wake = make(chan struct{}, 2)
	d.urgentWake = make(chan struct{}, 1)
	d.changes = make(chan groupChange, 256)
	wake, changes := d.wake, d.changes
	d.directoryWake = make(chan struct{}, 1)
	urgentWake := d.urgentWake
	activeIDs := make([]string, 0, len(d.active))
	for id := range d.active {
		activeIDs = append(activeIDs, id)
	}
	d.mu.Unlock()
	for _, id := range activeIDs {
		d.update(gen, id, func(s *GroupSyncState) { s.State = "syncing" })
	}
	d.c.setGroupState(LinkSyncing)
	unlockDirectory, err := d.lockDirectory(ctx, gen)
	if err != nil {
		return err
	}
	// 与旧代际的目录持久化串行，避免读到被旧连接写了一半的状态。
	d.directoryPersistMu.Lock()
	if !d.baselineLoaded {
		if storage, ok := d.c.store.(DirectoryBaselineStore); ok {
			rows, found, err := storage.LoadDirectoryBaseline(ctx)
			if err != nil {
				d.directoryPersistMu.Unlock()
				unlockDirectory()
				return err
			}
			if found {
				d.mu.Lock()
				d.baseline = map[string]VisibleGroup{}
				for _, g := range rows {
					d.baseline[g.GroupID] = g
				}
				if d.directoryState.UserID == "" || d.directoryState.UserID == gen.userID {
					d.directoryComplete = true
				}
				d.mu.Unlock()
			}
		}
		d.baselineLoaded = true
	}
	if !d.directoryLoaded {
		if storage, ok := d.c.store.(DirectoryStateStore); ok {
			state, found, err := storage.LoadDirectoryState(ctx)
			if err != nil {
				d.directoryPersistMu.Unlock()
				unlockDirectory()
				return err
			}
			d.mu.Lock()
			d.directoryPersist = true
			if found && (state.UserID == "" || state.UserID == gen.userID) {
				state.UserID = gen.userID
				d.directoryState = state
				d.recovery = map[string]uint64{}
				for _, pending := range state.PendingSyncs {
					if pending.GroupID != "" {
						d.recovery[pending.GroupID] = max(d.recovery[pending.GroupID], pending.MembershipGeneration)
					}
				}
				for _, change := range state.PendingChanges {
					if change.GroupID != "" {
						d.recovery[change.GroupID] = max(d.recovery[change.GroupID], change.MembershipGeneration)
					}
				}
			} else if found {
				// 身份切换必须丢弃旧用户的游标与待处理页，重新建立基线。
				d.directoryState = DirectoryState{UserID: gen.userID}
				d.baseline = nil
				d.directoryComplete = false
			}
			d.directoryState.UserID = gen.userID
			d.directoryLoaded = true
			d.mu.Unlock()
		} else {
			d.mu.Lock()
			d.directoryState.UserID = gen.userID
			d.directoryLoaded = true
			d.mu.Unlock()
		}
	}
	d.mu.Lock()
	if d.directoryState.UserID != "" && d.directoryState.UserID != gen.userID {
		d.baseline = nil
		d.directoryComplete = false
		d.directoryState = DirectoryState{UserID: gen.userID}
		d.recovery = nil
	}
	// 首次发现边界只能来自本连接 welcome 的服务端时间，并在任何目录/增量
	// 请求之前持久化；重连保留原值，不能用后续页面时间刷新。
	if d.directoryState.InitialServerTimeMs == 0 && gen.serverTimeMs > 0 {
		d.directoryState.InitialServerTimeMs = gen.serverTimeMs
	}
	state := d.directoryState
	persist := d.directoryPersist
	d.mu.Unlock()
	if persist {
		if storage, ok := d.c.store.(DirectoryStateStore); ok {
			if err := storage.SaveDirectoryState(ctx, state); err != nil {
				d.directoryPersistMu.Unlock()
				unlockDirectory()
				return err
			}
		}
	}
	d.directoryPersistMu.Unlock()
	unlockDirectory()
	// 目录状态就绪后才启动会写目录的 worker，避免启动期覆盖已加载的检查点。
	for range 2 {
		go d.worker(gen, wake, false)
	}
	// 独立的前台槽位，不让两个大热点群占满后阻塞新入群或显式同步。
	go d.worker(gen, urgentWake, true)
	go d.changeWorker(gen, changes)
	priority, err := d.c.recentGroups(ctx, gen)
	if err != nil {
		return err
	}
	if !d.valid(gen) {
		return context.Canceled
	}
	d.mu.Lock()
	d.priority = map[string]bool{}
	for _, g := range priority {
		d.priority[g.GroupID] = true
	}
	// WaitForAllGroups 在 on-demand 构造时已被排除，仍按保守处理保留旧语义。
	d.priorityReady = !d.c.cfg.InitialSync.WaitForAllGroups
	d.mu.Unlock()
	for i := range priority {
		if err := d.c.cacheGroupContext(ctx, &priority[i]); err != nil {
			var e *AGMessageError
			if !errors.As(err, &e) || (e.Code != CodeStaleMemberRevision && e.Code != CodeNotVirtualGroupMember && e.Code != CodeVirtualGroupClosed) {
				return err
			}
			d.c.reportError(err)
		}
		d.metadata(gen, visibleGroup(&priority[i]))
		g := priority[i]
		// 热点每次启动重新选取，不登记为跨重启的新入群任务，避免恢复任务抢占首群槽位。
		if _, err := d.enqueue(gen, g.GroupID, false); err != nil {
			return err
		}
	}
	d.mu.Lock()
	ids := make([]string, 0, len(d.active))
	for id := range d.active {
		ids = append(ids, id)
	}
	directoryWake := d.directoryWake
	d.mu.Unlock()
	sort.Strings(ids)
	for _, id := range ids {
		_, _ = d.enqueue(gen, id, false)
	}
	// 热点为空时，只有用 v1 有界分页证明账户确实为空（或发现首个群）才能
	// 解除 Connect 等待；查询失败必须让启动失败，不能伪装成空账户。
	if len(priority) == 0 {
		d.mu.Lock()
		d.emptyProbePending = true
		d.mu.Unlock()
		if err := d.probeEmpty(ctx, gen); err != nil {
			return err
		}
	} else if err := d.updateDirectoryState(ctx, gen, func(state *DirectoryState) error {
		if state.LastFullReconcileMs == 0 {
			// 首次完整对账按配置间隔排期，不在默认启动时自动全量扫描。
			state.LastFullReconcileMs = d.c.cfg.Clock.Now().UnixMilli()
		}
		return nil
	}); err != nil {
		return err
	}
	// 重启或重连后恢复写前登记的待同步群；只有 Ready 或权威撤销才会清理。
	if err := d.restorePendingSyncs(ctx, gen); err != nil {
		return err
	}
	go d.directoryLoop(gen, directoryWake)
	select {
	case directoryWake <- struct{}{}:
	default:
	}
	return nil
}

// probeEmpty 在热点为空时使用 v1 分页进行有界探查。它只取首页发现的第一个
// 群激活，不把这一页当作完整目录；只有真实末尾的空结果才证明空账户。
func (d *onDemandSync) probeEmpty(ctx context.Context, gen *activeConn) error {
	if !d.emptyProbeMu.TryLock() {
		return nil
	}
	defer d.emptyProbeMu.Unlock()
	const maxProbePages = 20
	d.mu.Lock()
	cursor := d.emptyProbeCursor
	d.mu.Unlock()
	for page := 0; page < maxProbePages; page++ {
		result, err := d.c.ListVirtualGroupsV1(ctx, "", "", "", cursor, MemberListDefaultLimit)
		if err != nil {
			return err
		}
		if !d.valid(gen) {
			return context.Canceled
		}
		if len(result.Groups) > 0 {
			g := result.Groups[0]
			if err := d.c.cacheGroupContext(ctx, &g); err != nil {
				return err
			}
			d.metadata(gen, visibleGroup(&g))
			if err := d.registerPendingSyncs(ctx, gen, []DirectoryPendingSync{{GroupID: g.GroupID, MembershipGeneration: g.MembershipGeneration, JoinedAtMs: g.JoinedAtMs}}); err != nil {
				return err
			}
			_, err = d.enqueue(gen, g.GroupID, true)
			if err == nil {
				d.mu.Lock()
				if d.gen == gen {
					d.emptyProbePending = false
				}
				d.mu.Unlock()
			}
			return err
		}
		if !result.More {
			rows := []VisibleGroup{}
			if store, ok := d.c.store.(DirectoryBaselineStore); ok {
				if err := store.SaveDirectoryBaseline(ctx, rows); err != nil {
					return err
				}
			}
			if err := d.updateDirectoryState(ctx, gen, func(state *DirectoryState) error {
				state.LastFullReconcileMs = d.c.cfg.Clock.Now().UnixMilli()
				return nil
			}); err != nil {
				return err
			}
			d.mu.Lock()
			d.baseline = map[string]VisibleGroup{}
			d.directoryComplete = true
			d.emptyProbePending = false
			d.mu.Unlock()
			d.markReady(gen)
			d.progress(gen)
			return nil
		}
		if result.NextCursor == "" || result.NextCursor == cursor {
			return newError(CodeInternal, "empty directory probe made no progress")
		}
		cursor = result.NextCursor
		d.mu.Lock()
		if d.gen == gen {
			d.emptyProbeCursor = cursor
		}
		d.mu.Unlock()
	}
	return nil
}

func (d *onDemandSync) enqueue(gen *activeConn, id string, urgent bool) (*groupSyncTask, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.gen != gen || gen.ctx.Err() != nil {
		return nil, context.Canceled
	}
	if t := d.tasks[id]; t != nil {
		if t.memberGeneration == 0 || t.memberGeneration == d.states[id].MembershipGeneration {
			if urgent && !t.running {
				t.urgent = true
				select {
				case d.urgentWake <- struct{}{}:
				default:
				}
			}
			return t, nil
		}
		t.cancel()
		t.finish(newError(CodeStaleMemberRevision, "membership changed during synchronization"))
		delete(d.tasks, id)
	}
	if len(d.tasks) >= 4096 {
		return nil, newError(CodeOverloaded, "group synchronization queue is full")
	}
	d.active[id] = true
	ctx, cancel := context.WithCancel(gen.ctx)
	t := &groupSyncTask{id: id, gen: gen, urgent: urgent, ctx: ctx, cancel: cancel, done: make(chan struct{}), applied: make(chan struct{}, 1)}
	d.tasks[id] = t
	// 清理被撤销/替换任务留下的同ID队列项，队列长度跟随有界任务集合。
	filtered := d.queue[:0]
	for _, queued := range d.queue {
		if queued != id {
			filtered = append(filtered, queued)
		}
	}
	d.queue = filtered
	if urgent {
		d.queue = append([]string{id}, d.queue...)
	} else {
		d.queue = append(d.queue, id)
	}
	for range 2 {
		select {
		case d.wake <- struct{}{}:
		default:
		}
	}
	if urgent {
		select {
		case d.urgentWake <- struct{}{}:
		default:
		}
	}
	return t, nil
}

func (d *onDemandSync) worker(gen *activeConn, wake <-chan struct{}, urgentOnly bool) {
	for {
		select {
		case <-gen.ctx.Done():
			return
		case <-wake:
		}
		for {
			d.mu.Lock()
			if d.gen != gen || len(d.queue) == 0 {
				d.mu.Unlock()
				break
			}
			index := 0
			if urgentOnly {
				index = -1
				for i, id := range d.queue {
					if task := d.tasks[id]; task != nil && task.urgent {
						index = i
						break
					}
				}
				if index < 0 {
					d.mu.Unlock()
					break
				}
			}
			id := d.queue[index]
			d.queue = append(d.queue[:index], d.queue[index+1:]...)
			task := d.tasks[id]
			if task != nil && task.running {
				d.mu.Unlock()
				continue
			}
			if task != nil {
				task.running = true
				task.previousReceived = d.states[id].ReceivedSeq
			}
			d.mu.Unlock()
			if task == nil {
				continue
			}
			err := d.run(task)
			task.cancel()
			d.mu.Lock()
			current := d.tasks[id] == task
			if current {
				delete(d.tasks, id)
			}
			valid := current && d.active[id] && d.gen == gen && gen.ctx.Err() == nil && (task.memberGeneration == 0 || task.memberGeneration == d.states[id].MembershipGeneration)
			d.mu.Unlock()
			if valid && err != nil {
				var e *AGMessageError
				if errors.As(err, &e) && (e.Code == CodeNotVirtualGroupMember || e.Code == CodeVirtualGroupClosed || e.Code == CodeNotFound) {
					d.revoke(gen, id)
				} else {
					d.update(gen, id, func(s *GroupSyncState) {
						s.State = "failed"
						s.ErrorCode = CodeInternal
						if errors.As(err, &e) {
							s.ErrorCode = e.Code
						}
					})
					d.c.reportError(err)
				}
			}
			task.finish(err)
			if valid && err == nil {
				d.mu.Lock()
				goal := d.catchup[id]
				received := d.states[id].ReceivedSeq
				again := goal > received && received > task.previousReceived
				if goal <= received {
					delete(d.catchup, id)
				}
				d.mu.Unlock()
				if again {
					_, _ = d.enqueue(gen, id, false)
				}
			}
			if valid {
				d.progress(gen)
			}
		}
	}
}

func (d *onDemandSync) run(task *groupSyncTask) error {
	gen, id := task.gen, task.id
	ctx := task.ctx
	if !d.valid(gen) {
		return context.Canceled
	}
	d.update(gen, id, func(s *GroupSyncState) {
		if s.State != "ready" {
			s.State = "syncing"
		}
		s.ErrorCode = ""
	})
	g, err := d.c.GetVirtualGroup(ctx, id, "")
	if err != nil {
		return err
	}
	if g.Status != GroupStatusReady {
		return newError(CodeVirtualGroupClosed, "group unavailable")
	}
	if g.MembershipGeneration == 0 {
		return newError(CodeNotVirtualGroupMember, "group projection does not prove membership")
	}
	d.metadata(gen, visibleGroup(g))
	d.mu.Lock()
	task.memberGeneration = g.MembershipGeneration
	d.mu.Unlock()
	if err = d.c.backfillGroup(ctx, id); err != nil {
		return err
	}
	d.mu.Lock()
	target, hasTarget := task.target, task.hasTarget
	d.mu.Unlock()
	if !hasTarget {
		return newError(CodeInternal, "missing frozen group target")
	}
	received, err := d.c.store.LoadReceivedSeq(ctx, id)
	if err != nil {
		return err
	}
	applied, err := d.c.store.LoadAppliedSeq(ctx, id)
	if err != nil {
		return err
	}
	d.update(gen, id, func(s *GroupSyncState) { s.TargetSeq = target; s.ReceivedSeq = received; s.AppliedSeq = applied })
	if received < target {
		return newError(CodeInternal, "group history is incomplete")
	}
	if applied < target && d.c.durableHandlerFn() == nil {
		return newError(CodeInvalidArgument, "register durable handler before waiting for group readiness")
	}
	timer := d.c.cfg.Clock.NewTimer(d.c.cfg.SyncTimeout)
	defer timer.Stop()
	for applied < target {
		d.mu.Lock()
		if n := d.applied[id]; n > applied {
			applied = n
		}
		d.mu.Unlock()
		if applied >= target {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C():
			return newError(CodeInternal, "group business application is not complete")
		case <-task.applied:
		}
	}
	if !d.valid(gen) || !d.isActive(id) || ctx.Err() != nil || d.memberGeneration(id) != task.memberGeneration {
		return context.Canceled
	}
	d.update(gen, id, func(s *GroupSyncState) {
		if d.tasks[id] != task || s.MembershipGeneration != task.memberGeneration || ctx.Err() != nil {
			return
		}
		delete(d.frozen, id)
		delete(d.recovery, id)
		s.State = "ready"
		s.TargetSeq = target
		s.ReceivedSeq = received
		s.AppliedSeq = applied
		s.HasUpdates = d.catchup[id] > received
		s.ErrorCode = ""
	}, func() { d.markReady(gen) }, func() {
		// Ready 后才清理写前登记；失败或断线必须保留以便重启恢复。
		if err := d.clearPendingSync(gen.ctx, gen, id, task.memberGeneration); err != nil && gen.ctx.Err() == nil {
			d.c.reportError(err)
		}
	})
	d.progress(gen)
	return nil
}

func (d *onDemandSync) captureTarget(gen *activeConn, id string, target, memberGeneration uint64) uint64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.gen == gen {
		if t := d.tasks[id]; t != nil && t.memberGeneration == memberGeneration {
			if old, ok := d.frozen[id]; ok {
				target = old
			} else {
				if d.frozen == nil {
					d.frozen = map[string]uint64{}
				}
				d.frozen[id] = target
			}
			t.target = target
			t.hasTarget = true
		}
	}
	return target
}
func (d *onDemandSync) appliedAdvanced(id string, seq uint64) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if seq > d.applied[id] {
		d.applied[id] = seq
	}
	if t := d.tasks[id]; t != nil {
		select {
		case t.applied <- struct{}{}:
		default:
		}
	}
}
func (d *onDemandSync) markReady(gen *activeConn) {
	d.mu.Lock()
	eligible := len(d.active) == 0 && d.directoryComplete && len(d.baseline) == 0
	for id := range d.active {
		if d.states[id].State == "ready" {
			eligible = true
			break
		}
	}
	ok := d.gen == gen && gen.ctx.Err() == nil && !d.ready && eligible
	if ok {
		d.ready = true
	}
	d.mu.Unlock()
	if ok {
		// 验证连接代际与更新Ready原子完成，旧任务不能唤醒新连接的Connect等待者。
		c := d.c
		c.mu.Lock()
		if c.closed || c.groupLink != gen || gen.ctx.Err() != nil {
			c.mu.Unlock()
			return
		}
		changed := c.groupState != LinkReady
		c.groupState = LinkReady
		c.everUp = true
		waiters := c.connectWaiters
		c.connectWaiters = nil
		c.mu.Unlock()
		if changed {
			c.emitLinkState(LinkGroupMessage, LinkReady)
		}
		for _, waiter := range waiters {
			select {
			case waiter <- nil:
			default:
			}
		}
		d.wakeDirectory()
	}
}

func (d *onDemandSync) reconcile(ctx context.Context, gen *activeConn) error {
	// 消息补拉优先入队；目录增量/低频对账在独立后台任务进行，不阻塞补洞。
	d.mu.Lock()
	probe := d.emptyProbePending && len(d.active) == 0
	ids := make([]string, 0, len(d.active))
	for id := range d.active {
		ids = append(ids, id)
	}
	wake := d.directoryWake
	d.mu.Unlock()
	for _, id := range ids {
		_, _ = d.enqueue(gen, id, false)
	}
	if probe {
		if err := d.probeEmpty(ctx, gen); err != nil {
			return err
		}
	}
	if wake != nil {
		select {
		case wake <- struct{}{}:
		default:
		}
	}
	return nil
}

func (d *onDemandSync) revoke(gen *activeConn, id string) {
	if err := d.revokeScoped(gen.ctx, gen, id, nil); err != nil {
		d.c.reportError(err)
	}
}

// 与cacheGroupContext共用每群gate，检查代际和清理不能被并发重入插入。
func (d *onDemandSync) revokeScoped(ctx context.Context, gen *activeConn, id string, expected *uint64) error {
	if !d.valid(gen) {
		return context.Canceled
	}
	gate := d.gate(id)
	gate.Lock()
	defer gate.Unlock()
	d.mu.Lock()
	if d.gen != gen {
		d.mu.Unlock()
		return context.Canceled
	}
	if expected != nil && max(d.states[id].MembershipGeneration, d.baseline[id].MembershipGeneration) > *expected {
		d.mu.Unlock()
		return nil
	}
	delete(d.active, id)
	delete(d.priority, id)
	if d.baseline != nil {
		delete(d.baseline, id)
	}
	filtered := d.queue[:0]
	for _, queued := range d.queue {
		if queued != id {
			filtered = append(filtered, queued)
		}
	}
	d.queue = filtered
	delete(d.applied, id)
	delete(d.catchup, id)
	delete(d.frozen, id)
	delete(d.recovery, id)
	if task := d.tasks[id]; task != nil {
		task.cancel()
		task.finish(newError(CodeNotVirtualGroupMember, "membership revoked"))
		delete(d.tasks, id)
	}
	d.mu.Unlock()
	// active已撤销且仍持每群代际门，先回收运行态，不能等Client.Close才停两个worker。
	if d.c.inbound != nil {
		d.c.inbound.retire(id)
	}
	if expected != nil {
		d.update(gen, id, func(s *GroupSyncState) { s.State = "revoked"; s.ErrorCode = CodeNotVirtualGroupMember })
	}
	if err := d.c.store.CleanupGroup(ctx, id); err != nil {
		return err
	}
	d.update(gen, id, func(s *GroupSyncState) { s.State = "revoked"; s.ErrorCode = CodeNotVirtualGroupMember })
	return d.clearPendingSync(ctx, gen, id, 0)
}

// 新Push的缺口与当前固定快照分开记录；完成当前目标后立即追下一轮，不无限延长Ready目标。
func (d *onDemandSync) needCatchup(gen *activeConn, id string, seq uint64) {
	d.mu.Lock()
	if d.gen != gen || !d.active[id] {
		d.mu.Unlock()
		return
	}
	if d.catchup == nil {
		d.catchup = map[string]uint64{}
	}
	if seq > d.catchup[id] {
		d.catchup[id] = seq
	}
	d.mu.Unlock()
	d.update(gen, id, func(s *GroupSyncState) { s.HasUpdates = true })
	_, _ = d.enqueue(gen, id, false)
}

func (d *onDemandSync) changed(gen *activeConn, f *frame) {
	var event groupChange
	if json.Unmarshal(f.raw, &event) != nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.gen != gen {
		return
	}
	select {
	case d.changes <- event:
	default:
	}
}
func (d *onDemandSync) changeWorker(gen *activeConn, events <-chan groupChange) {
	// 实时成员通知与低频对账分开调度，仍复用每连接唯一的通知worker。
	// 最多保留50条当前批次+既有256条通知队列，不为每条通知创建协程。
	var pending []groupChange
	retryDelay := 100 * time.Millisecond
	for {
		if gen.ctx.Err() != nil {
			return
		}
		if len(pending) == 0 {
			select {
			case <-gen.ctx.Done():
				return
			case event := <-events:
				pending = append(pending, event)
			}
		}
		// 重试前合并更新通知，旧加入/移除不得覆盖更高的成员代际。
		for len(pending) < 50 {
			select {
			case next := <-events:
				pending = append(pending, next)
			default:
				goto apply
			}
		}
	apply:
		pending = mergeGroupChanges(pending)
		// false只跳过SDK后台让行，不绕过服务端成员鉴权、批量上限或网关限额。
		// 慢消息补拉在途时，新入群核验仍应立即发送，不等待后台的5秒让行。
		err := d.applyChangesWithBackground(gen.ctx, gen, pending, false)
		if err == nil {
			pending = nil
			retryDelay = 100 * time.Millisecond
			continue
		}
		if !d.valid(gen) {
			return
		}
		d.c.reportError(err)
		// OVERLOADED/网络/本地登记失败均保留当前批次，退避后重新权威核验；
		// 消息worker与Ready不等待此重试。断线取消后由目录增量/对账补发现。
		if err := d.waitBackgroundDelay(gen.ctx, gen, retryDelay); err != nil {
			return
		}
		retryDelay = min(5*time.Second, retryDelay*2)
	}
}

func (d *onDemandSync) progress(gen *activeConn) {
	d.mu.Lock()
	p := InitialSyncProgress{Phase: "priority", PriorityTotal: len(d.priority), DiscoveredGroups: len(d.states), DiscoveryComplete: d.directoryComplete}
	for id := range d.active {
		s := d.states[id]
		if s.State == "ready" {
			p.SyncedGroups++
			if d.priority[id] {
				p.PriorityCompleted++
			}
		}
		if s.State == "failed" {
			p.FailedGroups = append(p.FailedGroups, id)
		}
	}
	// 热点完成不等待完整目录；否则旧热点断言会退化成目录全扫完成。
	complete := d.priorityReady && p.PriorityCompleted >= p.PriorityTotal
	if d.c.cfg.InitialSync.WaitForAllGroups {
		complete = complete && d.directoryComplete
	}
	if complete {
		p.Phase = "complete"
	}
	hotspotsSettled := d.directoryPrioritySettledLocked()
	d.mu.Unlock()
	d.c.reportSyncProgress(gen, p)
	if hotspotsSettled {
		// 最后一个热点完成（或初始空热点）时唤醒后台目录，全量扫描无需轮询等待。
		d.wakeDirectory()
	}
}

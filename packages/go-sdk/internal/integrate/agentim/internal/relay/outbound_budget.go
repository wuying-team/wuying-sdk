package relay

// 回包预算不参与发送窗口计数。数量限制小对象/定时器，字节限制原始重试正文；
// 接收合法的大消息仍需预留空间，不能靠淘汰已经发出的请求腾出名额。
const (
	MaxReplyWaitersPerTarget = 1024
	MaxReplyWaitersPerClient = 4096
	MaxReplyBytesPerTarget   = 32 << 20
	MaxReplyBytesPerClient   = 64 << 20
	outboundMetadataBytes    = 1024
)

type replyUsage struct{ count, bytes int }
type outboundBudgets struct {
	count, bytes int
	targets      map[string]replyUsage
}

// 调用方必须持有 Client.mu。所有预算先检查后一次占用，失败不产生部分预留。
func (c *Client) reserveOutboundLocked(gen *activeConn, o *outbound) *RelayError {
	if (o.mode == ModeSync && gen.admissionSync >= MaxOutstandingPerConn) ||
		(o.mode == ModeAsync && gen.admissionAsync >= MaxOutstandingPerConn) {
		return newRelayError(CodeBusy, "too many unacknowledged requests")
	}
	cost := cap(o.envelope.Data) + outboundMetadataBytes
	u := c.budgets.targets[o.envelope.TargetUserID]
	if u.count >= MaxReplyWaitersPerTarget {
		return newRelayError(CodeBusy, "target reply waiter budget exhausted")
	}
	if cost > MaxReplyBytesPerTarget-u.bytes {
		return newRelayError(CodeBusy, "target reply memory budget exhausted")
	}
	if c.budgets.count >= MaxReplyWaitersPerClient {
		return newRelayError(CodeBusy, "client reply waiter budget exhausted")
	}
	if cost > MaxReplyBytesPerClient-c.budgets.bytes {
		return newRelayError(CodeBusy, "client reply memory budget exhausted")
	}
	if c.budgets.targets == nil {
		c.budgets.targets = make(map[string]replyUsage)
	}
	u.count++
	u.bytes += cost
	c.budgets.targets[o.envelope.TargetUserID] = u
	c.budgets.count++
	c.budgets.bytes += cost
	o.admission = gen
	o.budgetHeld = true
	o.retainedBytes = cost
	if o.mode == ModeSync {
		gen.admissionSync++
	} else {
		gen.admissionAsync++
	}
	return nil
}

// ACK、结果先到、错误与关闭可以竞争，置空归属后才归还，旧连接不会归还新代额度。
func (c *Client) releaseAdmissionLocked(o *outbound) {
	if o.admission == nil {
		return
	}
	if o.mode == ModeSync {
		o.admission.admissionSync--
	} else {
		o.admission.admissionAsync--
	}
	o.admission = nil
}
func (c *Client) releaseReplyBudgetLocked(o *outbound) {
	if !o.budgetHeld {
		return
	}
	o.budgetHeld = false
	u := c.budgets.targets[o.envelope.TargetUserID]
	u.count--
	u.bytes -= o.retainedBytes
	if u.count == 0 {
		delete(c.budgets.targets, o.envelope.TargetUserID)
	} else {
		c.budgets.targets[o.envelope.TargetUserID] = u
	}
	c.budgets.count--
	c.budgets.bytes -= o.retainedBytes
}

// OutboundSnapshot 是纯本地观测，包含异步待受理记录，不包含调用方已经取走的结果。
// 字节是 SDK 保留的重试正文容量加每项保守元数据预算，不是进程 RSS。
type OutboundSnapshot struct {
	PendingSyncAdmission  int
	PendingAsyncAdmission int
	ReplyWaiters          int
	RetainedReplyBytes    int
	ObserverDropped       uint64
}

func (c *Client) OutboundSnapshot() OutboundSnapshot {
	c.mu.Lock()
	s := OutboundSnapshot{ReplyWaiters: c.budgets.count, RetainedReplyBytes: c.budgets.bytes}
	if c.conn != nil {
		s.PendingSyncAdmission = c.conn.admissionSync
		s.PendingAsyncAdmission = c.conn.admissionAsync
	}
	c.mu.Unlock()
	s.ObserverDropped = c.observers.dropped.Load()
	return s
}

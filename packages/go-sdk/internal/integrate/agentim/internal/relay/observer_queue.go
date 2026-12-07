package relay

import (
	"sync"
	"sync/atomic"
)

const observerQueueCount = 256
const observerQueueBytes = 32 << 20

type observerNotice struct {
	cost int
	call func()
}

// 仅用于晚回包观察通知。正常 Request 结果在 reader 中直接结算，绝不丢弃。
// 单 Client 一个惰性工作协程；慢业务回调不占 reader。溢出显式计入快照。
type observerQueue struct {
	mu              sync.Mutex
	queue           []observerNotice
	count, bytes    int
	started, closed bool
	wake            chan struct{}
	done            chan struct{}
	dropped         atomic.Uint64
}

func (q *observerQueue) enqueue(cost int, call func()) {
	q.mu.Lock()
	if q.closed {
		q.mu.Unlock()
		return
	}
	if q.count >= observerQueueCount || cost > observerQueueBytes-q.bytes {
		q.dropped.Add(1)
		q.mu.Unlock()
		return
	}
	if !q.started {
		q.started = true
		q.wake = make(chan struct{}, 1)
		q.done = make(chan struct{})
		go q.run()
	}
	q.queue = append(q.queue, observerNotice{cost, call})
	q.count++
	q.bytes += cost
	select {
	case q.wake <- struct{}{}:
	default:
	}
	q.mu.Unlock()
}
func (q *observerQueue) run() {
	for {
		q.mu.Lock()
		if q.closed {
			q.mu.Unlock()
			return
		}
		if len(q.queue) == 0 {
			q.mu.Unlock()
			select {
			case <-q.wake:
			case <-q.done:
				return
			}
			continue
		}
		n := q.queue[0]
		q.queue[0] = observerNotice{}
		q.queue = q.queue[1:]
		q.mu.Unlock()
		func() { defer func() { _ = recover() }(); n.call() }()
		q.mu.Lock()
		q.count--
		q.bytes -= n.cost
		q.mu.Unlock()
	}
}
func (q *observerQueue) close() {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return
	}
	q.closed = true
	for _, n := range q.queue {
		q.count--
		q.bytes -= n.cost
	}
	q.queue = nil
	if q.started {
		close(q.done)
	}
	// 已在执行的用户回调不能强制终止；Close 不等待它，也不继续执行排队通知。
}

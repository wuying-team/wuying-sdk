package relay

import (
	"sync"
	"sync/atomic"
	"time"
)

// RequestDiagnostic 仅包含中继发送的关联元数据，不含正文、Token、URL或错误文本。
// AtMs为本机墙钟；ElapsedUs为本机单调时钟。Write返回不等于IM收到或受理。
type RequestDiagnostic struct {
	Stage            string `json:"stage"`
	RequestID        string `json:"requestId"`
	SessionID        string `json:"sessionId"`
	ClientInstanceID string `json:"clientInstanceId"`
	Attempt          uint64 `json:"attempt"`
	AtMs             int64  `json:"atMs"`
	CreatedAtMs      int64  `json:"createdAtMs"`
	IssuedAtMs       int64  `json:"issuedAtMs"`
	ElapsedUs        int64  `json:"elapsedUs"`
	FrameBytes       int    `json:"frameBytes"`
	WriteBoundary    string `json:"writeBoundary"`
	Failed           bool   `json:"failed"`
	DroppedEvents    uint64 `json:"droppedEvents"`
}

// 每个Client最多一个惰性诊断协程、128条缓冲；满时丢日志，不阻塞发送。
// 回调应及时返回；永久阻塞的用户回调无法被Go强制终止，Close不会等待它。
type requestDiagnosticSink struct {
	queue            chan RequestDiagnostic
	done             chan struct{}
	once, closeOnce  sync.Once
	write            func(RequestDiagnostic)
	dropped, attempt atomic.Uint64
}

func newRequestDiagnosticSink(write func(RequestDiagnostic)) *requestDiagnosticSink {
	if write == nil {
		return nil
	}
	return &requestDiagnosticSink{queue: make(chan RequestDiagnostic, 128), done: make(chan struct{}), write: write}
}
func (s *requestDiagnosticSink) emit(e RequestDiagnostic) {
	if s == nil {
		return
	}
	select {
	case <-s.done:
		return
	default:
	}
	s.once.Do(func() {
		go func() {
			for {
				select {
				case <-s.done:
					return
				default:
				}
				select {
				case <-s.done:
					return
				case e := <-s.queue:
					e.DroppedEvents = s.dropped.Load()
					func() { defer func() { _ = recover() }(); s.write(e) }()
				}
			}
		}()
	})
	select {
	case s.queue <- e:
	default:
		s.dropped.Add(1)
	}
}
func (s *requestDiagnosticSink) close() {
	if s != nil {
		s.closeOnce.Do(func() { close(s.done) })
	}
}

// trace由请求和写队列携带，不进入协议；每次显式Retry保留requestId但取得新attempt。
type requestWriteTrace struct {
	sink    *requestDiagnosticSink
	event   RequestDiagnostic
	created time.Time
}

func (t *requestWriteTrace) emit(stage string, failed bool) {
	if t == nil {
		return
	}
	e := t.event
	e.Stage, e.Failed = stage, failed
	now := time.Now()
	e.AtMs, e.ElapsedUs = now.UnixMilli(), now.Sub(t.created).Microseconds()
	if stage == "created" {
		e.AtMs = e.CreatedAtMs
		e.ElapsedUs = 0
	}
	t.sink.emit(e)
}

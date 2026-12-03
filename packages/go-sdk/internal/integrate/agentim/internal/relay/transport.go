package relay

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"nhooyr.io/websocket"
)

// readLimit is set one comfortable margin above MaxFrameBytes so that an
// oversized frame is reported as DATA_TOO_LARGE by the local decoder rather
// than as an opaque transport reset.
const readLimit = MaxFrameBytes + (64 << 10)

// producerConn wraps nhooyr.io/websocket with the control-frame surface the
// relay link needs (control ping and close with a status code) that the
// shared internal/wstransport Conn does not expose.
type producerConn struct {
	conn         *websocket.Conn
	writeTimeout time.Duration
}

func (c *producerConn) Read(ctx context.Context) ([]byte, error) {
	msgType, data, err := c.conn.Read(ctx)
	if err != nil {
		return nil, err
	}
	if msgType != websocket.MessageText {
		return nil, errors.New("relay: received a non-text WebSocket message")
	}
	return data, nil
}

func (c *producerConn) Write(ctx context.Context, data []byte) error {
	if c.writeTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, c.writeTimeout)
		defer cancel()
	}
	return c.conn.Write(ctx, websocket.MessageText, data)
}

func (c *producerConn) Ping(ctx context.Context) error {
	if c.writeTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, c.writeTimeout)
		defer cancel()
	}
	return c.conn.Ping(ctx)
}

func (c *producerConn) CloseWithCode(code int, reason string) error {
	return c.conn.Close(websocket.StatusCode(code), reason)
}

// productionDialer is the default TransportDialer. The credential never
// travels in headers or the URL: it is sent only inside the hello frame.
type productionDialer struct {
	httpClient   *http.Client
	writeTimeout time.Duration
}

func (d *productionDialer) DialTransport(ctx context.Context, rawURL string, header http.Header) (TransportConn, error) {
	opts := &websocket.DialOptions{}
	if len(header) > 0 {
		opts.HTTPHeader = header
	}
	if d.httpClient != nil {
		opts.HTTPClient = d.httpClient
	}
	conn, _, err := websocket.Dial(ctx, rawURL, opts)
	if err != nil {
		return nil, err
	}
	conn.SetReadLimit(readLimit)
	return &producerConn{conn: conn, writeTimeout: d.writeTimeout}, nil
}

// outboundFrame is one queued frame plus the result of its write.
type outboundFrame struct {
	data           []byte
	requestContext context.Context
	done           chan error
	trace          *requestWriteTrace
}

// frameWriter serializes all outbound frames through one goroutine with a
// bounded queue: at most OutboundQueueFrames frames and OutboundQueueBytes
// total, split into a small priority lane for control frames
// (pong/delivery_release/cancel_result) and the business lane. Enqueue never
// blocks; a full queue is an explicit BUSY error rather than silent loss.
type frameWriter struct {
	conn         TransportConn
	writeTimeout time.Duration

	mu     sync.Mutex
	high   []*outboundFrame
	low    []*outboundFrame
	frames int
	bytes  int
	closed bool
	failed error

	notify chan struct{}
	done   chan struct{}
	once   sync.Once
}

var (
	errWriterFull   = errors.New("relay: outbound queue is full")
	errWriterClosed = errors.New("relay: outbound queue is closed")
)

func newFrameWriter(conn TransportConn, writeTimeout time.Duration) *frameWriter {
	return &frameWriter{
		conn:         conn,
		writeTimeout: writeTimeout,
		notify:       make(chan struct{}, 1),
		done:         make(chan struct{}),
	}
}

// enqueue adds one frame. The returned channel receives nil after the frame
// was written, or the write error. A nil channel is returned for frames whose
// write result is not observed (control replies).
func (w *frameWriter) enqueue(data []byte, control bool, observe bool) (<-chan error, error) {
	return w.enqueueTraced(data, control, observe, nil)
}

// 诊断信息只挂在本地队列元素；控制帧与其它调用仍走原路径。
func (w *frameWriter) enqueueTraced(data []byte, control bool, observe bool, trace *requestWriteTrace) (<-chan error, error) {
	return w.enqueueWithContext(data, control, observe, trace, nil)
}

func (w *frameWriter) enqueueRequest(ctx context.Context, data []byte, trace *requestWriteTrace) (<-chan error, error) {
	return w.enqueueWithContext(data, false, true, trace, ctx)
}

func (w *frameWriter) enqueueWithContext(data []byte, control, observe bool, trace *requestWriteTrace, requestContext context.Context) (<-chan error, error) {
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return nil, errWriterClosed
	}
	if w.frames >= OutboundQueueFrames || w.bytes+len(data) > OutboundQueueBytes ||
		(control && len(w.high) >= ControlQueueFrames) {
		w.mu.Unlock()
		return nil, errWriterFull
	}
	f := &outboundFrame{data: data, trace: trace, requestContext: requestContext}
	if observe {
		f.done = make(chan error, 1)
	}
	if control {
		w.high = append(w.high, f)
	} else {
		w.low = append(w.low, f)
	}
	w.frames++
	w.bytes += len(data)
	trace.emit("enqueued", false)
	w.mu.Unlock()
	select {
	case w.notify <- struct{}{}:
	default:
	}
	return f.done, nil
}

// enqueueAndWait adds a frame and waits until it was written, the writer
// stopped or ctx ended. It reports BUSY when the queue is saturated.
func (w *frameWriter) enqueueAndWait(ctx context.Context, data []byte) *RelayError {
	return w.enqueueAndWaitTraced(ctx, data, nil)
}

func (w *frameWriter) enqueueAndWaitTraced(ctx context.Context, data []byte, trace *requestWriteTrace) *RelayError {
	res, err := w.enqueueTraced(data, false, true, trace)
	if err != nil {
		trace.emit("not_enqueued", true)
		return w.mapEnqueueError(err)
	}
	return w.waitEnqueued(ctx, res)
}

// 等待必须位于发送分序锁之外，避免退回逐条等待网络/回执的模型。
func (w *frameWriter) waitEnqueued(ctx context.Context, res <-chan error) *RelayError {
	if res == nil {
		return nil
	}
	select {
	case werr := <-res:
		if werr != nil {
			return newRelayError(CodeConnectionLost, "writing the frame failed").WithCause(werr)
		}
		return nil
	case <-w.done:
		if w.err() != nil {
			return newRelayError(CodeConnectionLost, "connection is closed").WithCause(w.err())
		}
		return newRelayError(CodeClientClosed, "connection is closed")
	case <-ctx.Done():
		return newRelayError(CodeConnectionLost, "connection ended while writing").WithCause(ctx.Err())
	}
}

func (w *frameWriter) mapEnqueueError(err error) *RelayError {
	switch {
	case errors.Is(err, errWriterFull):
		return newRelayError(CodeBusy, "outbound queue is full")
	case errors.Is(err, errWriterClosed):
		return newRelayError(CodeConnectionLost, "connection is closed")
	default:
		return newRelayError(CodeInternalError, "outbound queue error").WithCause(err)
	}
}

func (w *frameWriter) err() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.failed
}

// run drains the queue until Close, a write failure, or ctx end.
func (w *frameWriter) run(ctx context.Context) {
	for {
		w.mu.Lock()
		var f *outboundFrame
		if len(w.high) > 0 {
			f = w.high[0]
			w.high = w.high[1:]
		} else if len(w.low) > 0 {
			f = w.low[0]
			w.low = w.low[1:]
		}
		w.mu.Unlock()
		if f == nil {
			select {
			case <-w.notify:
				continue
			case <-w.done:
				return
			case <-ctx.Done():
				w.close(ctx.Err())
				return
			}
		}
		// 本地取消且尚未交给 socket 的请求不再写出；调用方仍保留保守的未知受理语义。
		if f.requestContext != nil && f.requestContext.Err() != nil {
			f.trace.emit("dropped_before_write", true)
			w.finishFrame(f)
			if f.done != nil {
				f.done <- f.requestContext.Err()
			}
			continue
		}
		writeCtx := ctx
		var cancel context.CancelFunc
		if w.writeTimeout > 0 {
			writeCtx, cancel = context.WithTimeout(ctx, w.writeTimeout)
		}
		f.trace.emit("write_started", false)
		err := w.conn.Write(writeCtx, f.data)
		f.trace.emit("write_finished", err != nil)
		if cancel != nil {
			cancel()
		}
		w.finishFrame(f)
		if f.done != nil {
			f.done <- err
		}
		if err != nil {
			w.close(err)
			return
		}
	}
}

// close stops accepting frames, fails the queue once and unblocks the writer.
func (w *frameWriter) close(cause error) {
	w.once.Do(func() {
		w.mu.Lock()
		w.closed = true
		w.failed = cause
		pending := append(w.high, w.low...)
		w.high, w.low = nil, nil
		for _, f := range pending {
			w.frames--
			w.bytes -= len(f.data)
		}
		w.mu.Unlock()
		for _, f := range pending {
			f.trace.emit("dropped_before_write", true)
			if f.done != nil {
				f.done <- errWriterClosed
			}
		}
		close(w.done)
	})
}

// 每帧仅由出队写循环或 close 排空的一方归还，正在写的帧不在排空列表内。
func (w *frameWriter) finishFrame(f *outboundFrame) {
	w.mu.Lock()
	w.frames--
	w.bytes -= len(f.data)
	w.mu.Unlock()
}

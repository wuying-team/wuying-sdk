package relay

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"math"
	mrand "math/rand"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/sdkinfo"
)

// Protocol limits frozen by schema/relay-defaults.json. They are constants of
// the contract, not tuning knobs.
const (
	// MaxDataBytes is the canonical-JSON UTF-8 byte limit of one business
	// data value (10 MiB).
	MaxDataBytes = 10 << 20
	// MaxPersistDataBytes 是落库消息的业务数据硬上限，不允许客户端调高。
	MaxPersistDataBytes = 1 << 20
	// 完整帧为数据、错误载荷和元数据保留独立余量；不等于允许业务数据发送这么大。
	MaxFrameBytes = 2*MaxDataBytes + (256 << 10)
	// MaxJSONDepth is the maximum container nesting including the frame
	// object itself.
	MaxJSONDepth = 64
	// RequestIDMaxBytes is the maximum requestId length.
	RequestIDMaxBytes = 128

	// MinSyncTimeout is the smallest legal sync timeoutMs.
	MinSyncTimeout = 1000 * time.Millisecond
	// DefaultSyncTimeout is the default sync timeoutMs.
	DefaultSyncTimeout = 30000 * time.Millisecond
	// MaxSyncTimeout is the largest legal sync timeoutMs.
	MaxSyncTimeout = 120000 * time.Millisecond
	// DefaultAcceptTimeout is the default wait for local admission evidence.
	DefaultAcceptTimeout = 10000 * time.Millisecond

	// HelloWait bounds waiting for the welcome frame after hello.
	HelloWait = 5 * time.Second
	// HeartbeatInterval is the ping period.
	HeartbeatInterval = 15 * time.Second
	// PresenceLease is the maximum inbound silence before the connection is
	// considered dead.
	PresenceLease = 45 * time.Second
	// WriteTimeout bounds one frame write.
	WriteTimeout = 5 * time.Second

	// OutboundQueueFrames bounds the single writer queue.
	OutboundQueueFrames = 128
	// OutboundQueueBytes bounds the single writer queue in bytes.
	OutboundQueueBytes = 2 * MaxFrameBytes
	// ControlQueueFrames bounds the priority lane of the writer queue.
	ControlQueueFrames = 32

	// MaxOutstandingPerConn 分别限制同步/异步尚未获 IM 受理确认的请求。
	// 同步 ACK 后只保留独立回包关联，不继续占用该窗口。
	MaxOutstandingPerConn = 64

	// DefaultHandlerConcurrency is the default inbound worker count.
	DefaultHandlerConcurrency = 8
	// MaxHandlerConcurrency is the largest inbound worker count.
	MaxHandlerConcurrency = 64
	// DefaultInboundCapacity is the default inbound delivery capacity.
	DefaultInboundCapacity = 64
	// MaxInboundCapacity is the largest declared inbound capacity.
	MaxInboundCapacity = 256

	// DefaultPageLimit is the history page size when the query omits Limit.
	DefaultPageLimit = 20
	// MaxPageLimit is the largest legal history page size.
	MaxPageLimit = 100
	// MaxCursorBytes is the maximum accepted cursor size.
	MaxCursorBytes = 2048
	// MaxHistoryPages bounds the automatic cursor-following loop so a
	// broken server can never spin forever.
	MaxHistoryPages = 10000

	// DefaultResponseAckWait bounds waiting for response_ack after the
	// target SDK sent a business response.
	DefaultResponseAckWait = 5 * time.Second
	// DefaultDedupTTL 是旧协议内存防重与既有持久登记的默认保留期。
	// 已协商 server_once_v1 且无持久登记的连接，完成记录不再按此时间累计。
	DefaultDedupTTL = 24 * time.Hour
	// DefaultResponseAckRetries is the bounded retransmission budget for an
	// identical response (transmission retry only, never re-execution).
	DefaultResponseAckRetries = 2

	// reconnectInitialBackoff / reconnectMaxBackoff implement 500ms -> 30s
	// full jitter.
	reconnectInitialBackoff = 500 * time.Millisecond
	reconnectMaxBackoff     = 30000 * time.Millisecond

	// connectShutdownWait bounds Close waiting for the run loop to stop.
	connectShutdownWait = 3 * time.Second
)

// Timer is the minimal timer abstraction, structurally compatible with
// internal/backoff.Timer.
type Timer interface {
	C() <-chan time.Time
	Stop()
}

// Clock is the injectable time source used by the client (tests can replace
// it with a fake clock).
type Clock interface {
	Now() time.Time
	NewTimer(d time.Duration) Timer
}

// IDSource is the injectable id generator. IDs are never used as secrets.
type IDSource interface {
	NewID() string
}

// TransportConn is one established WebSocket connection. The relay link
// needs WebSocket control pings and a close with a status code, which the
// shared internal/wstransport Conn does not expose, so the relay package
// wraps nhooyr.io/websocket with this thin surface instead.
type TransportConn interface {
	// Read returns the next text message payload.
	Read(ctx context.Context) ([]byte, error)
	// Write sends one text message.
	Write(ctx context.Context, data []byte) error
	// Ping performs a WebSocket control ping.
	Ping(ctx context.Context) error
	// CloseWithCode closes the connection with a WebSocket status code.
	CloseWithCode(code int, reason string) error
}

// TransportDialer opens one TransportConn. The credential never goes into
// headers or the URL; it travels only inside the hello frame.
type TransportDialer interface {
	DialTransport(ctx context.Context, rawURL string, header http.Header) (TransportConn, error)
}

// Rand is the injectable non-cryptographic randomness source used for
// reconnect jitter. It matches the method set of *math/rand.Rand.
type Rand interface {
	Int63n(n int64) int64
}

// Config mirrors the Node RelayOptions and adds production/test injection
// points. The zero value is not usable directly: build it from DefaultConfig
// or set the fields explicitly. A false boolean is never re-interpreted as
// "unset".
type Config struct {
	// Diagnostics 为可选异步诊断回调，不改变协议与发送机制；默认关闭。
	Diagnostics func(RequestDiagnostic) `json:"-" yaml:"-"`
	// MaxDataBytes 限制本 Client 发出的请求及 handler 结果；0 默认 10 MiB，只允许调小。
	MaxDataBytes int
	// ClientID 只标识接入方，不是用户、设备实例或授权凭据。
	ClientID string
	// URL is the relay WebSocket endpoint, for example
	// wss://relay.example/relay/v1/ws. ws:// is only accepted for loopback
	// hosts and only with AllowInsecureLoopback.
	URL string
	// PeerKind is "human" or "desktop".
	PeerKind PeerKind
	// AdvertiseHandlerCapabilities negotiates whether this session can handle
	// synchronous requests. Legacy clients omit the capability.
	AdvertiseHandlerCapabilities bool
	// DisableMemoryDelivery disables negotiating deliveryMode="memory_wait_v1"
	// (enabled by default when ClientInstanceID is non-empty).
	DisableMemoryDelivery bool
	// CredentialProvider may be set here or passed to New; the New argument
	// wins when both are present.
	CredentialProvider CredentialProvider
	// ClientInstanceID defaults to one generated id per client instance and
	// is stable across reconnects.
	ClientInstanceID string
	// AcceptTimeout bounds waiting for local admission evidence. 0 uses the
	// 10s default.
	AcceptTimeout time.Duration
	// HandlerConcurrency bounds inbound sync handler workers (default 8,
	// maximum 64).
	HandlerConcurrency int
	// AllowInsecureLoopback permits ws:// on loopback hosts. Defaults to
	// false, matching the Node option.
	AllowInsecureLoopback bool

	// InboundCapacity is declared in hello (default 64, maximum 256).
	InboundCapacity int
	// DedupTTL is how long a completed inbound delivery stays in the local
	// dedup cache, mirroring the server-side request dedup retention. The cache
	// never evicts a delivery inside this window: doing so would let a replay
	// re-enter the handler. Defaults to 24h.
	DedupTTL time.Duration
	// DedupStore keeps business delivery claims outside the bounded hot map.
	// Nil preserves legacy in-memory retention/refusal behavior.
	DedupStore DedupStore
	// EphemeralRequest optionally identifies side-effect-free, non-persisted
	// synchronous probes. Such deliveries are deduplicated only while executing.
	// The callback is local policy, never a caller-selected wire flag. It must
	// be pure, bounded and must never classify writes or asynchronous messages.
	EphemeralRequest func(RelayRequest) bool
	// Heartbeat is the ping period (default 15s).
	Heartbeat time.Duration
	// Lease is the maximum inbound silence before the connection is
	// considered dead (default 45s).
	Lease time.Duration
	// WriteTimeout bounds one frame write (default 5s).
	WriteTimeout time.Duration
	// ResponseAckWait bounds waiting for response_ack after sending a
	// business response (default 5s).
	ResponseAckWait time.Duration
	// ResponseAckRetries is the bounded identical-response retransmission
	// budget (default 2).
	ResponseAckRetries int

	// Dialer, Clock, IDs and Rand are injection points for tests; nil
	// selects the production implementation.
	Dialer TransportDialer
	Clock  Clock
	IDs    IDSource
	Rand   Rand
	// HTTPClient is used for the WebSocket handshake only.
	HTTPClient *http.Client
}

// DefaultConfig returns the documented defaults. URL, PeerKind and the
// credential provider still have to be supplied by the caller.
func DefaultConfig() Config {
	return Config{
		AcceptTimeout:      DefaultAcceptTimeout,
		HandlerConcurrency: DefaultHandlerConcurrency,
		InboundCapacity:    DefaultInboundCapacity,
		Heartbeat:          HeartbeatInterval,
		Lease:              PresenceLease,
		WriteTimeout:       WriteTimeout,
		ResponseAckWait:    DefaultResponseAckWait,
		DedupTTL:           DefaultDedupTTL,
		ResponseAckRetries: DefaultResponseAckRetries,
	}
}

// withDefaults validates the configuration and fills the unspecified
// defaults. Boolean options are used exactly as given.
func (c Config) withDefaults() (Config, error) {
	if c.MaxDataBytes == 0 {
		c.MaxDataBytes = MaxDataBytes
	}
	if c.MaxDataBytes < 1 || c.MaxDataBytes > MaxDataBytes {
		return c, fmt.Errorf("relay: Config.MaxDataBytes must be within [1,%d]", MaxDataBytes)
	}
	clientID, clientErr := sdkinfo.ClientID(c.ClientID)
	if clientErr != nil {
		return c, clientErr
	}
	c.ClientID = clientID
	if strings.TrimSpace(c.URL) == "" {
		return c, fmt.Errorf("relay: Config.URL is required")
	}
	u, err := url.Parse(c.URL)
	if err != nil {
		return c, fmt.Errorf("relay: Config.URL is not a valid URL: %w", err)
	}
	switch u.Scheme {
	case "wss":
		if u.Host == "" {
			return c, fmt.Errorf("relay: Config.URL has no host")
		}
	case "ws":
		if !c.AllowInsecureLoopback {
			return c, fmt.Errorf("relay: ws:// requires AllowInsecureLoopback")
		}
		if u.Host == "" || !isLoopbackHost(u.Hostname()) {
			return c, fmt.Errorf("relay: ws:// is only allowed for loopback hosts")
		}
	default:
		return c, fmt.Errorf("relay: Config.URL scheme must be ws or wss, got %q", u.Scheme)
	}
	switch c.PeerKind {
	case PeerKindHuman, PeerKindDesktop:
	case "":
		return c, fmt.Errorf("relay: Config.PeerKind is required (human or desktop)")
	default:
		return c, fmt.Errorf("relay: Config.PeerKind %q is not human or desktop", c.PeerKind)
	}
	if c.AcceptTimeout == 0 {
		c.AcceptTimeout = DefaultAcceptTimeout
	}
	if c.AcceptTimeout < 0 {
		return c, fmt.Errorf("relay: Config.AcceptTimeout must not be negative")
	}
	if c.HandlerConcurrency == 0 {
		c.HandlerConcurrency = DefaultHandlerConcurrency
	}
	if c.HandlerConcurrency < 1 || c.HandlerConcurrency > MaxHandlerConcurrency {
		return c, fmt.Errorf("relay: Config.HandlerConcurrency must be within [1,%d]", MaxHandlerConcurrency)
	}
	if c.InboundCapacity == 0 {
		c.InboundCapacity = DefaultInboundCapacity
	}
	if c.InboundCapacity < 1 || c.InboundCapacity > MaxInboundCapacity {
		return c, fmt.Errorf("relay: Config.InboundCapacity must be within [1,%d]", MaxInboundCapacity)
	}
	if c.Heartbeat == 0 {
		c.Heartbeat = HeartbeatInterval
	}
	if c.Heartbeat < 0 {
		return c, fmt.Errorf("relay: Config.Heartbeat must not be negative")
	}
	if c.Lease == 0 {
		c.Lease = PresenceLease
	}
	if c.Lease < 0 {
		return c, fmt.Errorf("relay: Config.Lease must not be negative")
	}
	if c.WriteTimeout == 0 {
		c.WriteTimeout = WriteTimeout
	}
	if c.WriteTimeout < 0 {
		return c, fmt.Errorf("relay: Config.WriteTimeout must not be negative")
	}
	if c.ResponseAckWait == 0 {
		c.ResponseAckWait = DefaultResponseAckWait
	}
	if c.ResponseAckRetries == 0 {
		c.ResponseAckRetries = DefaultResponseAckRetries
	}
	if c.ResponseAckRetries < 0 {
		return c, fmt.Errorf("relay: Config.ResponseAckRetries must not be negative")
	}
	if c.Clock == nil {
		c.Clock = realClock{}
	}
	if c.IDs == nil {
		c.IDs = uuidSource{}
	}
	if c.Rand == nil {
		c.Rand = mrand.New(mrand.NewSource(time.Now().UnixNano()))
	}
	if c.Dialer == nil {
		c.Dialer = &productionDialer{httpClient: c.HTTPClient, writeTimeout: c.WriteTimeout}
	}
	return c, nil
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// realClock is the production Clock.
type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }

func (realClock) NewTimer(d time.Duration) Timer { return &realTimer{t: time.NewTimer(d)} }

type realTimer struct{ t *time.Timer }

func (r *realTimer) C() <-chan time.Time { return r.t.C }
func (r *realTimer) Stop()               { r.t.Stop() }

// uuidSource produces random UUID v4 strings for frameId/requestId/session
// correlation. The values are identifiers, never secrets.
type uuidSource struct{}

func (uuidSource) NewID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		// crypto/rand does not fail on supported platforms; fall back to a
		// clearly-shaped random value rather than panicking.
		return fmt.Sprintf("relay-%d", time.Now().UnixNano())
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

// maxSafeMillis is 2^53-1, the largest safe Unix-millisecond value on the
// wire.
const maxSafeMillis = int64(1)<<53 - 1

// clampDurationToMillis renders a duration as a millisecond count.
func clampDurationToMillis(d time.Duration) int64 {
	ms := d.Milliseconds()
	if ms < 0 {
		return 0
	}
	if ms > math.MaxInt64/2 {
		return maxSafeMillis
	}
	return ms
}

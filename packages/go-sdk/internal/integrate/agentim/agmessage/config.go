package agmessage

import (
	"context"
	crand "crypto/rand"
	"encoding/hex"
	"fmt"
	mrand "math/rand"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
	"github.com/aliyun/wuying-sdk-go/internal/sdkinfo"
)

// Defaults for tunable client behavior. Protocol limits (frame size, data
// size, heartbeat, lease) are constants of the contract, not tuning knobs.
const (
	// DefaultAcceptTimeout bounds one request/response exchange.
	DefaultAcceptTimeout = 10 * time.Second
	// DefaultSyncTimeout bounds a periodic reconciliation pass, not cold start.
	DefaultSyncTimeout = 10 * time.Second
	// DefaultApplyRetryMin is the first handler-retry delay.
	DefaultApplyRetryMin = 200 * time.Millisecond
	// DefaultApplyRetryMax caps the handler-retry delay.
	DefaultApplyRetryMax = 5 * time.Second
	// DefaultReconcileInterval is the periodic watermark reconciliation period.
	DefaultReconcileInterval = 30 * time.Second
	// DefaultDirectoryReconcileInterval 是目录低频全量元数据对账的默认周期。
	DefaultDirectoryReconcileInterval = 30 * time.Minute

	// reconnectInitialBackoff / reconnectMaxBackoff implement 500ms -> 30s
	// full jitter.
	reconnectInitialBackoff = 500 * time.Millisecond
	reconnectMaxBackoff     = 30 * time.Second

	// shutdownWait bounds Close waiting for the run loop to stop.
	shutdownWait = 3 * time.Second

	// maxTransientDedup bounds one group's transient replay cache.
	maxTransientDedup = 1024
)

// Timer is the minimal timer abstraction used by the client.
type Timer interface {
	C() <-chan time.Time
	Stop()
}

// Clock is the injectable time source used by the client.
type Clock interface {
	Now() time.Time
	NewTimer(d time.Duration) Timer
}

// IDSource is the injectable id generator. IDs are never used as secrets.
type IDSource interface {
	NewID() string
}

// Rand is the injectable non-cryptographic randomness source used for
// reconnect jitter. It matches the method set of *math/rand.Rand.
type Rand interface {
	Int63n(n int64) int64
}

// TransportConn is one established agmsg WebSocket connection.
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
// headers or the URL; it travels only inside the hello auth object.
type TransportDialer interface {
	DialTransport(ctx context.Context, rawURL string, header http.Header) (TransportConn, error)
}

// ControllerProof is the trusted controller proof attached to management call
// frames (CONTRACT.md §2.6).
type ControllerProof struct {
	Controller string `json:"controller"`
	IssuedAtMs int64  `json:"issuedAtMs"`
	Nonce      string `json:"nonce"`
	Signature  string `json:"signature"`
}

// ControllerProofProvider is reserved for a future operation that explicitly
// requires an additional proof. Current agmessage/v1 operations do not use it:
// IM authorizes from the verified token and server-side owner/controller data.
type ControllerProofProvider interface {
	ControllerProof(ctx context.Context, operation string) (ControllerProof, error)
}

// Config is the agmessage client configuration. The zero value is not usable
// directly: build it from DefaultConfig or set the fields explicitly. A false
// boolean is never re-interpreted as "unset".
type Config struct {
	// ClientID 为可选接入产品标识，缺失为 unknown；不替代持久化 ClientInstanceID。
	ClientID string
	// InitialSync控制最近群优先的Ready边界；nil/0默认5群，WaitForAllGroups显式沿用旧全量等待。
	InitialSync *InitialSyncConfig
	// Role is explicit for new human/machine clients. Empty preserves legacy
	// full-sync machine integrations.
	Role IdentityRole
	// ReceiveMode defaults to full. Publish-only retains group publication and
	// control relay, but never syncs or applies the group inbox.
	ReceiveMode MessageReceiveMode
	// GatewayAddr is the MsgGateway address, for example
	// "gateway.example.com" or "https://gateway.example.com". The SDK derives
	// the WebSocket URL from it, appending the frozen /agmsg/v1/ws path.
	GatewayAddr string
	// URL optionally overrides the derived URL with a complete WebSocket URL.
	URL string
	// CredentialProvider returns the current IM token; it is the only identity
	// source. It may also be passed to New, in which case the New argument
	// wins.
	CredentialProvider CredentialProvider
	// RunForm is web (RoleHuman), agent_gateway or mindcenter. It is declared by the business
	// side and is not an authority proof.
	RunForm string
	// Store is the business-injected durable state store. The SDK ships no
	// default disk database. It must also implement AtomicInstanceIDStore.
	Store MessageStateStore
	// ClientInstanceID is an optional legacy install-id override. When set it
	// MUST equal the id returned by the store; a mismatch fails closed.
	ClientInstanceID string
	// ControllerProofProvider is a compatibility hook for a future operation.
	// Current management calls do not require it or consult it.
	ControllerProofProvider ControllerProofProvider
	// ControlRelay, when set, enables the independent control relay link. Its
	// state is observable separately and never gates the group message link.
	ControlRelay *RelayConfig
	// DisableControlRelay is only for message-only integrations/tests. By
	// default the unified Client derives a role-matching relay link from GatewayAddr
	// (desktop for a legacy client without explicit Role).
	DisableControlRelay bool
	// DisableGroupMessage runs only the control relay within this Client. It is
	// intended for a human cascade controller or a machine with message sync off.
	DisableGroupMessage bool
	// StreamMode optionally enables the transient stream replay feature
	// (streamMode=replay_v1). Empty keeps the legacy handshake unchanged; when
	// set, the value must be StreamModeReplayV1 and the connection refuses to
	// become ready unless the server echoed the mode in welcome.
	StreamMode string
	// DurableBatch未设置时，显式RoleMachine且消息链路开启的客户端默认合批。
	// &DurableBatchConfig{Enabled:false}显式关闭；人端、旧Role空值、纯中继不自动启用。
	// 开启时Store必须提供原子持久队列事务，不支持时明确拒绝而非静默降级。
	DurableBatch *DurableBatchConfig

	// AcceptTimeout bounds one request/response exchange (default 10s).
	AcceptTimeout time.Duration
	// SyncTimeout bounds periodic reconciliation (default 10s). Initial full
	// synchronization runs until complete or the connection/context ends.
	SyncTimeout time.Duration
	// Heartbeat is the ping period (default 15s).
	Heartbeat time.Duration
	// Lease is the maximum inbound silence before the link is dead (default
	// 45s).
	Lease time.Duration
	// WriteTimeout bounds one frame write (default 5s).
	WriteTimeout time.Duration
	// ApplyRetryMin/Max bound the durable handler retry backoff.
	ApplyRetryMin time.Duration
	ApplyRetryMax time.Duration
	// ReconcileInterval is the periodic watermark reconciliation period
	// (default 30s; a negative value disables the periodic pass).
	ReconcileInterval time.Duration
	// DirectoryReconcileInterval 是目录低频全量元数据对账间隔（默认30分钟，
	// 必须为正数）。增量变化检查复用 ReconcileInterval 的轻量周期，二者独立。
	DirectoryReconcileInterval time.Duration
	// HistoryPageLimit is the page size for history fetches (default 20).
	HistoryPageLimit int
	// BackfillPageMaxRecords caps automatic byte-adaptive history pages
	// (default 500). HistoryPageLimit remains the initial/manual page size.
	BackfillPageMaxRecords int
	// AllowInsecureLoopback permits ws:// on loopback hosts for tests.
	AllowInsecureLoopback bool

	// Dialer, Clock, IDs and Rand are injection points for tests; nil selects
	// the production implementation.
	Dialer TransportDialer
	Clock  Clock
	IDs    IDSource
	Rand   Rand
	// HTTPClient is used for the WebSocket handshake only.
	HTTPClient *http.Client
}

// DefaultConfig returns the documented defaults. GatewayAddr (or URL), the
// credential provider, RunForm and Store still have to be supplied.
func DefaultConfig() Config {
	return Config{
		AcceptTimeout:              DefaultAcceptTimeout,
		SyncTimeout:                DefaultSyncTimeout,
		Heartbeat:                  HeartbeatInterval,
		Lease:                      PresenceLease,
		WriteTimeout:               WriteTimeout,
		ApplyRetryMin:              DefaultApplyRetryMin,
		ApplyRetryMax:              DefaultApplyRetryMax,
		ReconcileInterval:          DefaultReconcileInterval,
		DirectoryReconcileInterval: DefaultDirectoryReconcileInterval,
		HistoryPageLimit:           HistoryPageDefaultLimit,
		BackfillPageMaxRecords:     HistoryPageMaxLimit,
	}
}

// withDefaults validates the configuration and fills the unspecified
// defaults.
func (c Config) withDefaults() (Config, error) {
	clientID, err := sdkinfo.ClientID(c.ClientID)
	if err != nil {
		return c, err
	}
	c.ClientID = clientID
	// 复制配置而非持有调用方指针，避免连接运行中被外部修改优先同步策略。
	initial := InitialSyncConfig{ReadyGroupLimit: 5}
	if c.InitialSync != nil {
		initial = *c.InitialSync
	}
	if initial.ReadyGroupLimit == 0 {
		initial.ReadyGroupLimit = 5
	}
	if initial.ReadyGroupLimit < 1 || initial.ReadyGroupLimit > 100 {
		return c, fmt.Errorf("agmessage: InitialSync.ReadyGroupLimit must be within [1,100]")
	}
	c.InitialSync = &initial
	if c.Role != "" && c.Role != RoleHuman && c.Role != RoleMachine {
		return c, fmt.Errorf("agmessage: invalid Role")
	}
	if c.StreamMode != "" && c.StreamMode != StreamModeReplayV1 {
		return c, fmt.Errorf("agmessage: invalid StreamMode")
	}
	if c.ReceiveMode == "" {
		c.ReceiveMode = ReceiveFull
	}
	if c.ReceiveMode != ReceiveFull && c.ReceiveMode != ReceivePublishOnly {
		return c, fmt.Errorf("agmessage: invalid ReceiveMode")
	}
	if c.ReceiveMode == ReceivePublishOnly && (c.Role == "" || c.DisableGroupMessage) {
		return c, fmt.Errorf("agmessage: publish-only requires explicit Role and the group link")
	}
	if c.RunForm == "" {
		if c.Role == RoleHuman {
			c.RunForm = RunFormWeb
		}
		if c.Role == RoleMachine {
			c.RunForm = RunFormAgentGateway
		}
	}
	if strings.TrimSpace(c.URL) == "" && strings.TrimSpace(c.GatewayAddr) == "" {
		return c, fmt.Errorf("agmessage: Config.GatewayAddr or Config.URL is required")
	}
	wsURL, err := c.resolveURL()
	if err != nil {
		return c, err
	}
	c.URL = wsURL
	if c.DisableControlRelay && c.ControlRelay != nil {
		return c, fmt.Errorf("agmessage: ControlRelay and DisableControlRelay conflict")
	}
	if c.DisableGroupMessage && c.DisableControlRelay {
		return c, fmt.Errorf("agmessage: at least one link must be enabled")
	}
	if !c.DisableControlRelay && c.ControlRelay == nil {
		u, err := url.Parse(wsURL)
		if err != nil {
			return c, fmt.Errorf("agmessage: derive relay URL: %w", err)
		}
		u.Path = "/relay/v1/ws"
		u.RawPath = ""
		rc := relay.DefaultConfig()
		rc.URL = u.String()
		rc.PeerKind = relay.PeerKindDesktop
		if c.Role == RoleHuman {
			rc.PeerKind = relay.PeerKindHuman
		}
		rc.AllowInsecureLoopback = c.AllowInsecureLoopback
		c.ControlRelay = &rc
	}
	if c.ControlRelay != nil && c.Role != "" {
		rc := *c.ControlRelay // do not mutate the caller's reusable config pointer
		if string(rc.PeerKind) != c.identityKind() {
			return c, fmt.Errorf("agmessage: Role and ControlRelay.PeerKind differ")
		}
		rc.AdvertiseHandlerCapabilities = true
		c.ControlRelay = &rc
	}
	if c.ControlRelay != nil {
		// 允许只在一个配置入口声明接入方；两条连接不能静默宣称属于不同产品。
		rc := *c.ControlRelay
		relayClientID, err := sdkinfo.ClientID(rc.ClientID)
		if err != nil {
			return c, err
		}
		if c.ClientID == "unknown" {
			c.ClientID = relayClientID
		}
		if relayClientID != "unknown" && relayClientID != c.ClientID {
			return c, fmt.Errorf("agmessage: group and relay ClientID differ")
		}
		rc.ClientID = c.ClientID
		c.ControlRelay = &rc
	}
	switch c.RunForm {
	case RunFormAgentGateway, RunFormMindCenter:
	case RunFormWeb:
		if c.Role != RoleHuman {
			return c, fmt.Errorf("agmessage: web RunForm requires RoleHuman")
		}
	case "":
		return c, fmt.Errorf("agmessage: Config.RunForm is required (%s or %s)", RunFormAgentGateway, RunFormMindCenter)
	default:
		return c, fmt.Errorf("agmessage: Config.RunForm %q is not %s or %s", c.RunForm, RunFormAgentGateway, RunFormMindCenter)
	}
	if c.Store == nil {
		return c, fmt.Errorf("agmessage: Config.Store is required")
	}
	// 只解释新机器发送端的缺省值，不修改调用方复用的配置指针或旧角色语义。
	if c.DurableBatch == nil {
		if c.Role == RoleMachine && !c.DisableGroupMessage {
			c.DurableBatch = &DurableBatchConfig{Enabled: true, MaxDelay: 2 * time.Millisecond}
		}
	} else {
		batch := *c.DurableBatch
		c.DurableBatch = &batch
	}
	if c.AcceptTimeout == 0 {
		c.AcceptTimeout = DefaultAcceptTimeout
	}
	if c.AcceptTimeout < 0 {
		return c, fmt.Errorf("agmessage: Config.AcceptTimeout must not be negative")
	}
	if c.SyncTimeout == 0 {
		c.SyncTimeout = DefaultSyncTimeout
	}
	if c.SyncTimeout < 0 {
		return c, fmt.Errorf("agmessage: Config.SyncTimeout must not be negative")
	}
	if c.Heartbeat == 0 {
		c.Heartbeat = HeartbeatInterval
	}
	if c.Heartbeat < 0 {
		return c, fmt.Errorf("agmessage: Config.Heartbeat must not be negative")
	}
	if c.Lease == 0 {
		c.Lease = PresenceLease
	}
	if c.Lease < 0 {
		return c, fmt.Errorf("agmessage: Config.Lease must not be negative")
	}
	if c.WriteTimeout == 0 {
		c.WriteTimeout = WriteTimeout
	}
	if c.WriteTimeout < 0 {
		return c, fmt.Errorf("agmessage: Config.WriteTimeout must not be negative")
	}
	if c.ApplyRetryMin == 0 {
		c.ApplyRetryMin = DefaultApplyRetryMin
	}
	if c.ApplyRetryMin < 0 {
		return c, fmt.Errorf("agmessage: Config.ApplyRetryMin must not be negative")
	}
	if c.ApplyRetryMax == 0 {
		c.ApplyRetryMax = DefaultApplyRetryMax
	}
	if c.ApplyRetryMax < c.ApplyRetryMin {
		return c, fmt.Errorf("agmessage: Config.ApplyRetryMax must be >= ApplyRetryMin")
	}
	if c.ReconcileInterval == 0 {
		c.ReconcileInterval = DefaultReconcileInterval
	}
	if c.DirectoryReconcileInterval == 0 {
		c.DirectoryReconcileInterval = DefaultDirectoryReconcileInterval
	}
	if c.DirectoryReconcileInterval < 0 {
		return c, fmt.Errorf("agmessage: Config.DirectoryReconcileInterval must be positive")
	}
	if c.HistoryPageLimit == 0 {
		c.HistoryPageLimit = HistoryPageDefaultLimit
	}
	if c.HistoryPageLimit < 1 || c.HistoryPageLimit > HistoryPageMaxLimit {
		return c, fmt.Errorf("agmessage: Config.HistoryPageLimit must be within [1,%d]", HistoryPageMaxLimit)
	}
	if c.BackfillPageMaxRecords == 0 {
		c.BackfillPageMaxRecords = HistoryPageMaxLimit
	}
	if c.BackfillPageMaxRecords < 1 || c.BackfillPageMaxRecords > HistoryPageMaxLimit {
		return c, fmt.Errorf("agmessage: Config.BackfillPageMaxRecords must be within [1,%d]", HistoryPageMaxLimit)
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

// resolveURL derives the WebSocket URL from URL or GatewayAddr. The token is
// never part of a URL.
func (c Config) resolveURL() (string, error) {
	if strings.TrimSpace(c.URL) != "" {
		return validateWSURL(c.URL, c.AllowInsecureLoopback)
	}
	addr := strings.TrimSpace(c.GatewayAddr)
	if strings.Contains(addr, "://") {
		u, err := url.Parse(addr)
		if err != nil {
			return "", fmt.Errorf("agmessage: Config.GatewayAddr is not a valid URL: %w", err)
		}
		switch u.Scheme {
		case "http":
			u.Scheme = "ws"
		case "https":
			u.Scheme = "wss"
		case "ws", "wss":
		default:
			return "", fmt.Errorf("agmessage: Config.GatewayAddr scheme must be http(s) or ws(s), got %q", u.Scheme)
		}
		if u.Host == "" {
			return "", fmt.Errorf("agmessage: Config.GatewayAddr has no host")
		}
		if u.Path == "" || u.Path == "/" {
			u.Path = WSPath
		}
		return validateWSURL(u.String(), c.AllowInsecureLoopback)
	}
	scheme := "wss"
	if c.AllowInsecureLoopback && isLoopbackHost(hostOnly(addr)) {
		scheme = "ws"
	}
	u := url.URL{Scheme: scheme, Host: addr, Path: WSPath}
	return validateWSURL(u.String(), c.AllowInsecureLoopback)
}

func validateWSURL(raw string, allowInsecure bool) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("agmessage: URL is invalid: %w", err)
	}
	switch u.Scheme {
	case "wss":
		if u.Host == "" {
			return "", fmt.Errorf("agmessage: URL has no host")
		}
	case "ws":
		if !allowInsecure {
			return "", fmt.Errorf("agmessage: ws:// requires AllowInsecureLoopback")
		}
		if u.Host == "" || !isLoopbackHost(u.Hostname()) {
			return "", fmt.Errorf("agmessage: ws:// is only allowed for loopback hosts")
		}
	default:
		return "", fmt.Errorf("agmessage: URL scheme must be ws or wss, got %q", u.Scheme)
	}
	return u.String(), nil
}

// hostOnly strips a trailing port when the host is a bare hostname.
func hostOnly(addr string) string {
	if h, _, err := net.SplitHostPort(addr); err == nil {
		return h
	}
	return addr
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

// uuidSource produces random UUID v4 strings for frameId/clientMessageId.
// The values are identifiers, never secrets.
type uuidSource struct{}

func (uuidSource) NewID() string {
	var b [16]byte
	if _, err := crand.Read(b[:]); err != nil {
		return fmt.Sprintf("agm-%d", time.Now().UnixNano())
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

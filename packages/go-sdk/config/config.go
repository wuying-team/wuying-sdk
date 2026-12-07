package config

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

// DiscardLogger is a shared no-op logger that discards all output.
var DiscardLogger = slog.New(slog.NewTextHandler(io.Discard, nil))

// --- UserConfig: Public API ---

// InitialSyncConfig 只改变新虚拟群消息的 Ready 边界，不减少单群历史同步。
type InitialSyncConfig struct {
	ReadyGroupLimit  int  // 未传/0 默认5；允许1–100。
	WaitForAllGroups bool // true 等待全部群完整补齐后 Ready。
}

// DirectoryConfig 控制群目录低频全量元数据对账；增量变化不受该周期影响。
type DirectoryConfig struct {
	// ReconcileIntervalMs 是完整目录对账间隔，单位毫秒；0 默认1800000（30分钟），
	// 必须为正数。它不是消息补拉周期，也不影响首个群 Ready。
	ReconcileIntervalMs int64
}

// UserConfig holds user-facing SDK configuration.
// Pass nil to NewClient to use all defaults.
type UserConfig struct {
	// Streaming enables business stream updates consumed internally by the SDK.
	Streaming *StreamingConfig
	// RelayMaxDataBytes 为中继请求/响应的本地发送上限；0 默认 10 MiB，只可调小。落库仍限 1 MiB。
	RelayMaxDataBytes int
	// InitialSync 为 nil 时最近5群优先，其余群按需同步。
	InitialSync *InitialSyncConfig
	// Directory 为 nil 时使用默认低频目录全量对账周期。
	Directory *DirectoryConfig
	// DataPath is an SDK-owned bbolt file; it is never the legacy OpenIM directory.
	DataPath string
	// AppStreamEndpoint selects the management environment. HTTPS is required outside loopback tests.
	AppStreamEndpoint string

	// Timeout is the HTTP request timeout.
	// Default: 30s.
	Timeout time.Duration

	// MaxRetries is the maximum number of retry attempts.
	// Default: 3. Leave as 0 (zero value) to use the default.
	MaxRetries int

	// Logger is the structured logger for SDK output.
	// Default: stdout text logger.
	Logger *slog.Logger

	// ClientID is the client identifier used in API requests.
	// Default: "sdk-client".
	ClientID string

	// IMDataDir is the local data directory for the IM SDK.
	// Default: /tmp/wuying-im-data.
	IMDataDir string

	// IMPlatformID is the platform identifier for the IM SDK.
	// 1=Linux, 2=Windows, 3=MacOS, 4=iOS, 5=Android, 6=Web.
	// Default: 1.
	IMPlatformID int32

	// SkillMgmtEndpoint is the endpoint for Skill Management APIs.
	// Default: "https://ecd.cn-shanghai.aliyuncs.com".
	SkillMgmtEndpoint string

	// SalesEndpoint is the endpoint for Sales/Credit APIs.
	// Default: "https://ecd.cn-shanghai.aliyuncs.com".
	SalesEndpoint string

	// AccessKeyID is the Alibaba Cloud access key ID for AK/SK signed API calls.
	AccessKeyID string

	// AccessKeySecret is the Alibaba Cloud access key secret for AK/SK signed API calls.
	AccessKeySecret string
}

// --- Config Interface: Internal API ---

// Config is the internal configuration interface consumed by SDK internals.
type Config interface {
	// Core
	Timeout() time.Duration
	MaxRetries() int
	RetryBaseDelay() time.Duration
	RetryMaxDelay() time.Duration
	Logger() *slog.Logger
	ClientID() string
	RelayMaxDataBytes() int
	InitialSync() InitialSyncConfig

	// IM
	IMDataDir() string
	IMPlatformID() int32
	IMLogLevel() uint32
	IMLogFilePath() string

	// Auth
	AuthCodeRefreshInterval() time.Duration
	LoginTokenDefaultExpiry() time.Duration

	// Cloud API
	AppStreamEndpoint() string
	SkillMgmtEndpoint() string
	SalesEndpoint() string

	// AK/SK for signed API calls
	AccessKeyID() string
	AccessKeySecret() string
}

// --- internalConfig: Implementation ---

type internalConfig struct {
	streaming               StreamingConfig
	relayMaxDataBytes       int
	initialSync             InitialSyncConfig
	directory               DirectoryConfig
	timeout                 time.Duration
	maxRetries              int
	retryBaseDelay          time.Duration
	retryMaxDelay           time.Duration
	logger                  *slog.Logger
	clientID                string
	imDataDir               string
	imPlatformID            int32
	imLogLevel              uint32
	imLogFilePath           string
	authCodeRefreshInterval time.Duration
	loginTokenDefaultExpiry time.Duration
	appStreamEndpoint       string
	skillMgmtEndpoint       string
	salesEndpoint           string
	accessKeyID             string
	accessKeySecret         string
}

func (c *internalConfig) Timeout() time.Duration        { return c.timeout }
func (c *internalConfig) MaxRetries() int               { return c.maxRetries }
func (c *internalConfig) RetryBaseDelay() time.Duration { return c.retryBaseDelay }
func (c *internalConfig) RetryMaxDelay() time.Duration  { return c.retryMaxDelay }
func (c *internalConfig) Logger() *slog.Logger          { return c.logger }
func (c *internalConfig) ClientID() string              { return c.clientID }
func (c *internalConfig) RelayMaxDataBytes() int        { return c.relayMaxDataBytes }

// 返回值副本，防止外部改写影响重连后的同步策略。
func (c *internalConfig) InitialSync() InitialSyncConfig         { return c.initialSync }
func (c *internalConfig) Directory() DirectoryConfig             { return c.directory }
func (c *internalConfig) IMDataDir() string                      { return c.imDataDir }
func (c *internalConfig) IMPlatformID() int32                    { return c.imPlatformID }
func (c *internalConfig) IMLogLevel() uint32                     { return c.imLogLevel }
func (c *internalConfig) IMLogFilePath() string                  { return c.imLogFilePath }
func (c *internalConfig) AuthCodeRefreshInterval() time.Duration { return c.authCodeRefreshInterval }
func (c *internalConfig) LoginTokenDefaultExpiry() time.Duration { return c.loginTokenDefaultExpiry }
func (c *internalConfig) AppStreamEndpoint() string              { return c.appStreamEndpoint }
func (c *internalConfig) SkillMgmtEndpoint() string              { return c.skillMgmtEndpoint }
func (c *internalConfig) SalesEndpoint() string                  { return c.salesEndpoint }
func (c *internalConfig) AccessKeyID() string                    { return c.accessKeyID }
func (c *internalConfig) AccessKeySecret() string                { return c.accessKeySecret }

// MergeToInternal merges UserConfig with internal defaults and returns a Config.
// Pass nil to use all defaults.
func MergeToInternal(user *UserConfig) (Config, error) {
	initial := InitialSyncConfig{ReadyGroupLimit: 5}
	if user != nil && user.InitialSync != nil {
		initial = *user.InitialSync
	}
	if initial.ReadyGroupLimit == 0 {
		initial.ReadyGroupLimit = 5
	}
	if initial.ReadyGroupLimit < 1 || initial.ReadyGroupLimit > 100 {
		return nil, errors.New("config: InitialSync.ReadyGroupLimit must be within [1,100]")
	}
	if user != nil && user.AppStreamEndpoint != "" {
		u, e := url.Parse(user.AppStreamEndpoint)
		if e != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")) {
			return nil, errors.New("management endpoint requires HTTPS")
		}
	}
	if user != nil && (user.IMDataDir != "" || user.IMPlatformID != 0) {
		return nil, errors.New("retired SDK configuration: IMDataDir/IMPlatformID")
	}
	cfg := &internalConfig{
		relayMaxDataBytes: 10 << 20,
		initialSync:       initial,
		directory:         DirectoryConfig{ReconcileIntervalMs: 1800000},
		// Core defaults
		timeout:        30 * time.Second,
		maxRetries:     3,
		retryBaseDelay: 200 * time.Millisecond,
		retryMaxDelay:  5 * time.Second,
		logger:         slog.New(slog.NewTextHandler(os.Stdout, nil)),
		clientID:       "sdk-client",

		// IM defaults
		imDataDir:    filepath.Join(os.TempDir(), "wuying-im-data"),
		imPlatformID: 1,
		imLogLevel:   5,

		// Auth defaults
		authCodeRefreshInterval: 30 * time.Minute,
		loginTokenDefaultExpiry: 2 * time.Hour,

		// Cloud API defaults (cn-shanghai)
		appStreamEndpoint: "https://appstream-center.cn-shanghai.aliyuncs.com",
		skillMgmtEndpoint: "https://ecd.cn-shanghai.aliyuncs.com",
		salesEndpoint:     "https://ecd.cn-shanghai.aliyuncs.com",
	}

	// Apply user overrides
	if user != nil {
		if user.Streaming != nil {
			cfg.streaming = *user.Streaming
		}
		if user.RelayMaxDataBytes < 0 || user.RelayMaxDataBytes > 10<<20 {
			return nil, errors.New("config: RelayMaxDataBytes must be within [1,10485760], or 0 for default")
		}
		if user.RelayMaxDataBytes != 0 {
			cfg.relayMaxDataBytes = user.RelayMaxDataBytes
		}
		if user.Directory != nil {
			if user.Directory.ReconcileIntervalMs < 0 {
				return nil, errors.New("config: Directory.ReconcileIntervalMs must be positive")
			}
			if user.Directory.ReconcileIntervalMs > 0 {
				cfg.directory.ReconcileIntervalMs = user.Directory.ReconcileIntervalMs
			}
		}
		if user.AppStreamEndpoint != "" {
			cfg.appStreamEndpoint = user.AppStreamEndpoint
		}
		if user.Timeout > 0 {
			cfg.timeout = user.Timeout
		}
		if user.MaxRetries > 0 {
			cfg.maxRetries = user.MaxRetries
		}
		if user.Logger != nil {
			cfg.logger = user.Logger
		}
		if user.ClientID != "" {
			cfg.clientID = user.ClientID
		}
		if user.IMDataDir != "" {
			cfg.imDataDir = user.IMDataDir
		}
		if user.IMPlatformID != 0 {
			cfg.imPlatformID = user.IMPlatformID
		}
		if user.SkillMgmtEndpoint != "" {
			cfg.skillMgmtEndpoint = user.SkillMgmtEndpoint
		}
		if user.SalesEndpoint != "" {
			cfg.salesEndpoint = user.SalesEndpoint
		}
		if user.AccessKeyID != "" {
			cfg.accessKeyID = user.AccessKeyID
		}
		if user.AccessKeySecret != "" {
			cfg.accessKeySecret = user.AccessKeySecret
		}
	}

	// Derive IMLogFilePath from IMDataDir
	cfg.imLogFilePath = filepath.Join(cfg.imDataDir, "im.log")

	// Validate
	if cfg.timeout <= 0 {
		return nil, errors.New("config: timeout must be positive")
	}
	if cfg.maxRetries < 0 {
		return nil, errors.New("config: max retries must be non-negative")
	}
	if cfg.imDataDir == "" {
		return nil, errors.New("config: IMDataDir must not be empty")
	}
	if cfg.imPlatformID <= 0 {
		return nil, fmt.Errorf("config: IMPlatformID must be positive, got %d", cfg.imPlatformID)
	}

	return cfg, nil
}

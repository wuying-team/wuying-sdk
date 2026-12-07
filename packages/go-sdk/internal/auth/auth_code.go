package internalauth

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/aliyun/wuying-sdk-go/config"
	sdkerr "github.com/aliyun/wuying-sdk-go/internal/errors"
	"github.com/aliyun/wuying-sdk-go/model"
)

// LoginTokenRefresher is a function that exchanges an AuthCode for a LoginToken.
// It returns the SessionId, EndUserId, LoginToken, and expiration time.
type LoginTokenRefresher func(ctx context.Context, authCode string) (sessionId, endUserId, loginToken string, expiresAt time.Time, err error)

// LoginTokenRefresherFunc is a function that refreshes a LoginToken.
type LoginTokenRefresherFunc func(ctx context.Context, sessionId, endUserId, loginToken string) (newLoginToken string, expiresAt time.Time, err error)

// AuthCodeCredential authenticates using an auth code.
// It automatically exchanges the AuthCode for a LoginToken and refreshes it periodically.
type AuthCodeCredential struct {
	authCode        string
	sessionId       string
	endUserId       string
	loginToken      string
	loginRegionID   string
	tokenExpiresAt  time.Time
	tokenRefresher  LoginTokenRefresher
	refreshFunc     LoginTokenRefresherFunc
	mu              sync.RWMutex
	stopCh          chan struct{}
	refreshInterval time.Duration
	logger          *slog.Logger
}

// NewAuthCodeCredential creates a new AuthCode credential.
// The actual token exchange happens when Refresh() is called or during the first SignRequest().
// NOTE: Kept public for internal SDK access, not for external use.
func NewAuthCodeCredential(authCode string) *AuthCodeCredential {
	return &AuthCodeCredential{
		authCode:        authCode,
		stopCh:          make(chan struct{}),
		refreshInterval: 30 * time.Minute, // Default refresh interval
		logger:          config.DiscardLogger,
	}
}

// SetLogger injects a structured logger into the credential.
func (c *AuthCodeCredential) SetLogger(logger *slog.Logger) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.logger = logger
}

// SetTokenRefresher injects the function that exchanges AuthCode for LoginToken.
// This is called by the Client layer during initialization.
func (c *AuthCodeCredential) SetTokenRefresher(fn LoginTokenRefresher) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.tokenRefresher = fn
}

// SetLoginTokenRefresher injects the function that refreshes the LoginToken.
func (c *AuthCodeCredential) SetLoginTokenRefresher(fn LoginTokenRefresherFunc) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.refreshFunc = fn
}

// SetRefreshInterval sets the token refresh interval.
// Call this before StartAutoRefresh() to customize the refresh frequency.
func (c *AuthCodeCredential) SetRefreshInterval(interval time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.refreshInterval = interval
}

// LoginToken returns the complete LoginToken string (for use with other APIs).
func (c *AuthCodeCredential) LoginToken() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.loginToken
}

// SessionID returns the complete SessionId string.
func (c *AuthCodeCredential) SessionID() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.sessionId
}

// EndUserID returns the end user ID associated with this credential.
func (c *AuthCodeCredential) EndUserID() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.endUserId
}

func (c *AuthCodeCredential) Type() model.AuthType                   { return model.AuthTypeAuthCode }
func (c *AuthCodeCredential) PermissionLevel() model.PermissionLevel { return model.PermissionUser }

func (c *AuthCodeCredential) IsExpired() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.loginToken == "" {
		return true
	}
	return time.Now().After(c.tokenExpiresAt)
}

// Refresh exchanges the AuthCode for a new LoginToken or refreshes the existing one.
func (c *AuthCodeCredential) Refresh(ctx context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	var (
		sessionId, endUserId, loginToken string
		expiresAt                        time.Time
		err                              error
	)

	if c.sessionId == "" || c.loginToken == "" {
		// First time: exchange AuthCode for LoginToken
		if c.tokenRefresher == nil {
			return &authError{
				code:    int(sdkerr.ErrCodeCredentialError),
				codeStr: sdkerr.ErrCodeCredentialError.Message(),
				message: "token refresher not configured",
			}
		}
		c.logger.Info("exchanging auth code for login token")
		sessionId, endUserId, loginToken, expiresAt, err = c.tokenRefresher(ctx, c.authCode)
		if err != nil {
			if _, ok := err.(*model.BusinessError); ok {
				return err
			}
			return &model.SDKError{
				Code:    sdkerr.ErrCodeAuthFailed.Code(),
				CodeStr: sdkerr.ErrCodeAuthFailed.Message(),
				Message: "auth: exchange auth code failed: " + err.Error(),
			}
		}
		c.sessionId = sessionId
		c.endUserId = endUserId
		c.logger.Info("token exchange success",
			"end_user_id", endUserId,
			"expires_at", expiresAt.Format("15:04:05"))
	} else {
		// Refresh existing LoginToken
		if c.refreshFunc == nil {
			return &authError{
				code:    int(sdkerr.ErrCodeCredentialError),
				codeStr: sdkerr.ErrCodeCredentialError.Message(),
				message: "login token refresh function not configured",
			}
		}
		c.logger.Debug("refreshing login token")
		loginToken, expiresAt, err = c.refreshFunc(ctx, c.sessionId, c.endUserId, c.loginToken)
		if err != nil {
			return &model.SDKError{
				Code:    sdkerr.ErrCodeAuthFailed.Code(),
				CodeStr: sdkerr.ErrCodeAuthFailed.Message(),
				Message: "auth: refresh login token failed: " + err.Error(),
			}
		}
		c.logger.Info("login token refreshed",
			"expires_at", expiresAt.Format("15:04:05"))
	}

	c.loginToken = loginToken
	c.tokenExpiresAt = expiresAt
	return nil
}

// StartAutoRefresh starts a background goroutine to periodically refresh the LoginToken.
// Call StopAutoRefresh() to stop the refresh loop.
func (c *AuthCodeCredential) StartAutoRefresh(ctx context.Context) error {
	// Initial refresh
	if err := c.Refresh(ctx); err != nil {
		return err
	}

	// Start background refresh
	go c.autoRefreshLoop(ctx)
	return nil
}

// StopAutoRefresh stops the automatic token refresh.
func (c *AuthCodeCredential) StopAutoRefresh() {
	close(c.stopCh)
}

func (c *AuthCodeCredential) autoRefreshLoop(ctx context.Context) {
	ticker := time.NewTicker(c.refreshInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ticker.C:
			if err := c.Refresh(ctx); err != nil {
				c.logger.Error("auto-refresh failed", "error", err)
			}
		case <-c.stopCh:
			return
		case <-ctx.Done():
			return
		}
	}
}

func (c *AuthCodeCredential) SignRequest(req *http.Request) error {
	c.mu.RLock()
	token := c.loginToken
	expired := c.loginToken == "" || time.Now().After(c.tokenExpiresAt)
	c.mu.RUnlock()

	if expired {
		if err := c.Refresh(req.Context()); err != nil {
			return err
		}
		c.mu.RLock()
		token = c.loginToken
		c.mu.RUnlock()
	}

	req.Header.Set("Authorization", "Bearer "+token)
	return nil
}

// truncate returns s truncated to maxLen characters with "..." appended.
func truncate(s string, maxLen int) string {
	if len(s) > maxLen {
		return s[:maxLen] + "..."
	}
	return s
}

// --- AuthCode credential setup ---

// TokenAPI is the minimal interface for token exchange APIs.
// This avoids importing cloudapi and breaking the import cycle.
type TokenAPI interface {
	GetStsToken(ctx context.Context, authCode string) (sessionId, endUserId, loginToken string, err error)
	RefreshLoginToken(ctx context.Context, clientId, sessionId, endUserId, loginToken string) (newLoginToken string, err error)
}

// AuthCodeSetupConfig is the minimal config needed for credential setup.
type AuthCodeSetupConfig interface {
	Logger() *slog.Logger
	ClientID() string
	AuthCodeRefreshInterval() time.Duration
	LoginTokenDefaultExpiry() time.Duration
}

// SetupAuthCodeCredential configures an AuthCodeCredential with token refreshers
// and starts automatic token refresh.
//
// This function is called by ServiceContainer during initialization.
// It lives in the auth package because it's purely AuthCode-related logic.
func SetupAuthCodeCredential(
	cred *AuthCodeCredential,
	cfg AuthCodeSetupConfig,
	api TokenAPI,
) error {
	// Inject logger
	cred.SetLogger(cfg.Logger())

	// Set refresh interval from config if provided
	if cfg.AuthCodeRefreshInterval() > 0 {
		cred.SetRefreshInterval(cfg.AuthCodeRefreshInterval())
	}

	// Exchange AuthCode for LoginToken
	var stagedSession, stagedUser, stagedToken string
	cred.SetTokenRefresher(func(ctx context.Context, authCode string) (sessionId, endUserId, loginToken string, expiresAt time.Time, err error) {
		if stagedToken == "" {
			stagedSession, stagedUser, stagedToken, err = api.GetStsToken(ctx, authCode)
		}
		sessionId, endUserId, loginToken = stagedSession, stagedUser, stagedToken
		if err != nil {
			return "", "", "", time.Time{}, fmt.Errorf("get sts token: %w", err)
		}

		newLoginToken, err := api.RefreshLoginToken(ctx, cfg.ClientID(), sessionId, endUserId, loginToken)
		if err != nil {
			return "", "", "", time.Time{}, fmt.Errorf("refresh login token: %w", err)
		}

		stagedSession, stagedUser, stagedToken = "", "", ""
		expiresAt = time.Now().Add(cfg.LoginTokenDefaultExpiry())

		return sessionId, endUserId, newLoginToken, expiresAt, nil
	})

	// Refresh existing LoginToken
	cred.SetLoginTokenRefresher(func(ctx context.Context, sessionId, endUserId, loginToken string) (string, time.Time, error) {
		newLoginToken, err := api.RefreshLoginToken(ctx, cfg.ClientID(), sessionId, endUserId, loginToken)
		if err != nil {
			return "", time.Time{}, &model.SDKError{
				Code:    sdkerr.ErrCodeAuthFailed.Code(),
				CodeStr: sdkerr.ErrCodeAuthFailed.Message(),
				Message: "refresh login token: " + err.Error(),
			}
		}

		expiresAt := time.Now().Add(cfg.LoginTokenDefaultExpiry())
		return newLoginToken, expiresAt, nil
	})

	return nil
}

type authError struct {
	code    int
	codeStr string
	message string
}

func (e *authError) Error() string {
	return fmt.Sprintf("wuying: [%d] %s: %s", e.code, e.codeStr, e.message)
}

// GetCode returns the numeric error code.
func (e *authError) GetCode() int {
	return e.code
}

// SeedLogin imports an existing login tuple. No network or persistence is performed.
func (c *AuthCodeCredential) SeedLogin(session, user, token string, expires time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sessionId = session
	c.endUserId = user
	c.loginToken = token
	c.tokenExpiresAt = expires
}

// LoginRegionID is owned by this credential and shared by cloud and IM authentication.
func (c *AuthCodeCredential) LoginRegionID() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.loginRegionID
}
func (c *AuthCodeCredential) SetLoginRegionID(region string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.loginRegionID = region
}

package wuying

import (
	"context"
	"errors"
	"github.com/aliyun/wuying-sdk-go/config"
	auth "github.com/aliyun/wuying-sdk-go/internal/auth"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	"github.com/aliyun/wuying-sdk-go/internal/container"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/internal/runtimecommand"
	"github.com/aliyun/wuying-sdk-go/manager"
	m "github.com/aliyun/wuying-sdk-go/model"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type ClientOptions struct {
	OrganizationID  string
	Username        string
	Password        string
	AccessKeyID     string
	AccessKeySecret string
	AuthCode        string
	LoginToken      string
	SessionID       string
	EndUserID       string
	LoginRegionID   string
}

// Client owns exactly one login lifetime. It is independent of other Client instances.
type Client struct {
	mu             sync.Mutex
	service        *business.Service
	cloud          *container.ServiceContainer
	closed         bool
	administration *administration
	commands       *runtimecommand.Service
}

// BuildRuntimeManager permits a reserved user-mode entry; execution remains administrator-only.
func (c *Client) BuildRuntimeManager(ctx context.Context) (*manager.RuntimeManager, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, m.NewBusinessError("CLIENT_CLOSED", "not_started")
	}
	if ctx == nil {
		return nil, adminInvalid()
	}
	if c.administration != nil && c.commands == nil {
		c.commands = runtimecommand.New(c.administration.life, func(call context.Context, region, action string, params map[string]string) ([]byte, error) {
			a, request, done, err := c.admin(call)
			if err != nil {
				if errors.Is(err, context.DeadlineExceeded) {
					return nil, m.NewBusinessError("TIMEOUT", "not_started")
				}
				if errors.Is(err, context.Canceled) {
					return nil, m.NewBusinessError("CANCELLED", "not_started")
				}
				return nil, err
			}
			defer done()
			endpoint, err := desktopOperationEndpoint(a.desktopEndpoint, region)
			if err != nil {
				return nil, err
			}
			return cloudapi.NewClient(endpoint, a.ak, a.sk, a.timeout).DoAdministrativeRPC(request, action, "2020-09-30", params)
		})
	}
	return manager.NewRuntimeManager(c.cloud, c.service, c.commands, func() error {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.closed {
			return m.NewBusinessError("CLIENT_CLOSED", "not_started")
		}
		return nil
	}), nil
}

func NewClient(opts ClientOptions, cfg *config.UserConfig) (*Client, error) {
	passwordMode := opts.OrganizationID != "" || opts.Username != "" || opts.Password != ""
	if passwordMode && (strings.TrimSpace(opts.OrganizationID) == "" || strings.TrimSpace(opts.Username) == "" || strings.TrimSpace(opts.Password) == "" || opts.AccessKeyID != "" || opts.AccessKeySecret != "" || opts.AuthCode != "" || opts.LoginToken != "" || opts.SessionID != "" || opts.EndUserID != "") {
		return nil, m.NewBusinessError("INVALID_ARGUMENT", "not_started")
	}
	if opts.AccessKeyID != "" || opts.AccessKeySecret != "" {
		if strings.TrimSpace(opts.AccessKeyID) == "" || strings.TrimSpace(opts.AccessKeySecret) == "" || opts.AuthCode != "" || opts.LoginToken != "" || opts.SessionID != "" || opts.EndUserID != "" || opts.LoginRegionID != "" {
			return nil, m.NewBusinessError("INVALID_ARGUMENT", "not_started")
		}
		c, err := config.MergeToInternal(cfg)
		if err != nil {
			return nil, err
		}
		a, err := newAdministration(opts, c)
		if err != nil {
			return nil, err
		}
		return &Client{administration: a}, nil
	}
	if strings.TrimSpace(opts.LoginToken) != "" {
		if strings.TrimSpace(opts.SessionID) == "" || strings.TrimSpace(opts.EndUserID) == "" {
			return nil, m.NewBusinessError("INVALID_ARGUMENT", "not_started")
		}
	} else if !passwordMode && strings.TrimSpace(opts.AuthCode) == "" {
		return nil, m.NewBusinessError("INVALID_ARGUMENT", "not_started")
	}
	c, e := config.MergeToInternal(cfg)
	if e != nil {
		return nil, e
	}
	cred := auth.NewAuthCodeCredential(opts.AuthCode)
	cred.SetLogger(config.DiscardLogger)
	cred.SetLoginRegionID(opts.LoginRegionID)
	if strings.TrimSpace(opts.LoginToken) != "" {
		cred.SeedLogin(opts.SessionID, opts.EndUserID, opts.LoginToken, time.Now().Add(c.LoginTokenDefaultExpiry()))
	}
	cloud, e := container.New(c, cred)
	if e != nil {
		return nil, e
	}
	if passwordMode {
		if !validAdminEndpoint(c.AppStreamEndpoint()) || !strings.HasPrefix(c.AppStreamEndpoint(), "https://") {
			_ = cloud.Close()
			return nil, adminInvalid()
		}
		cred.SetTokenRefresher(passwordBootstrap(opts, c))
	}
	path := ""
	if cfg != nil {
		path = cfg.DataPath
	}
	if path == "" {
		base, e := os.UserCacheDir()
		if e != nil {
			return nil, e
		}
		path = filepath.Join(base, "wuying-sdk", "business.db")
	}
	db, e := business.OpenDatabase(path)
	if e != nil {
		_ = cloud.Close()
		return nil, m.NewBusinessError("STORAGE_UNAVAILABLE", "not_started")
	}
	a := business.NewAuthentication(cred, c)
	svc := business.NewService(a, db, c.Logger())
	return &Client{service: svc, cloud: cloud}, nil
}
func (c *Client) check(ctx context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return m.NewBusinessError("CLIENT_CLOSED", "not_started")
	}
	if ctx == nil {
		return m.NewBusinessError("INVALID_ARGUMENT", "not_started")
	}
	if c.administration != nil {
		return m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return c.service.Check()
}
func (c *Client) BuildAgentManager(ctx context.Context) (*manager.AgentManager, error) {
	if e := c.check(ctx); e != nil {
		return nil, e
	}
	return manager.NewAgentManager(c.service), nil
}
func (c *Client) BuildConversationManager(ctx context.Context) (*manager.ConversationManager, error) {
	if e := c.check(ctx); e != nil {
		return nil, e
	}
	return manager.NewConversationManager(c.service), nil
}
func (c *Client) BuildAttachmentManager(ctx context.Context) (*manager.AttachmentManager, error) {
	if e := c.check(ctx); e != nil {
		return nil, e
	}
	return manager.NewAttachmentManager(c.service), nil
}

func (c *Client) BuildWorkspaceManager(ctx context.Context) (*manager.WorkspaceManager, error) {
	if e := c.check(ctx); e != nil {
		return nil, e
	}
	return manager.NewWorkspaceManager(c.service), nil
}
func (c *Client) BuildSkillManager(ctx context.Context) (*manager.SkillManager, error) {
	if e := c.check(ctx); e != nil {
		return nil, e
	}
	return manager.NewSkillManager(c.cloud), nil
}
func (c *Client) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil
	}
	c.closed = true
	if c.administration != nil {
		c.administration.cancel()
		return nil
	}
	e := c.service.Close()
	if err := c.cloud.Close(); e == nil {
		e = err
	}
	return e
}

func (c *Client) BuildCreditManager(ctx context.Context) (*manager.CreditManager, error) {
	if e := c.check(ctx); e != nil {
		return nil, e
	}
	return manager.NewCreditManager(c.cloud), nil
}

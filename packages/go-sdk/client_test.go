package wuying

import (
	"context"
	"errors"
	"github.com/aliyun/wuying-sdk-go/config"
	m "github.com/aliyun/wuying-sdk-go/model"
	"path/filepath"
	"testing"
)

func testClient(t *testing.T) *Client {
	t.Helper()
	c, e := NewClient(ClientOptions{LoginToken: "fixture-login", SessionID: "fixture-session", EndUserID: "fixture-user"}, &config.UserConfig{DataPath: filepath.Join(t.TempDir(), "sdk.db"), Logger: config.DiscardLogger})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}
func TestRootUnifiedSurfaceAndCloseFence(t *testing.T) {
	c := testClient(t)
	ctx := context.Background()
	agents, e := c.BuildRuntimeManager(ctx)
	if e != nil {
		t.Fatal(e)
	}
	conversations, e := c.BuildConversationManager(ctx)
	if e != nil {
		t.Fatal(e)
	}
	resources, e := c.BuildAttachmentManager(ctx)
	if e != nil {
		t.Fatal(e)
	}
	skill, e := c.BuildSkillManager(ctx)
	if e != nil {
		t.Fatal(e)
	}
	cloud, e := c.BuildRuntimeManager(ctx)
	if e != nil {
		t.Fatal(e)
	}
	if e = c.Close(); e != nil {
		t.Fatal(e)
	}
	if e = c.Close(); e != nil {
		t.Fatal(e)
	}
	_, e = agents.ListRuntimes(ctx)
	var b *m.BusinessError
	if !errors.As(e, &b) || b.Code != "CLIENT_CLOSED" {
		t.Fatalf("old agents: %v", e)
	}
	if _, e = conversations.ListConversations(ctx, m.ConversationQuery{}); e == nil {
		t.Fatal("old conversation manager remains active")
	}
	if _, e = resources.GetAttachmentAccess(ctx, m.AttachmentAccessRequest{}); e == nil {
		t.Fatal("old resource manager remains active")
	}
	if _, e = skill.ListCategories(ctx, nil); e == nil {
		t.Fatal("old skill manager remains active")
	}
	if _, e = cloud.ListRuntimes(ctx); e == nil {
		t.Fatal("old cloud manager remains active")
	}
	if _, e = c.BuildAgentManager(ctx); e == nil {
		t.Fatal("closed root can build")
	}
}
func TestClientConstructionDoesNotAuthenticateAndCanReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.db")
	cfg := &config.UserConfig{DataPath: path, Logger: config.DiscardLogger}
	c, e := NewClient(ClientOptions{AuthCode: "one-shot-not-sent"}, cfg)
	if e != nil {
		t.Fatal(e)
	}
	if e = c.Close(); e != nil {
		t.Fatal(e)
	}
	other, e := NewClient(ClientOptions{LoginToken: "new", SessionID: "new-session", EndUserID: "bob"}, cfg)
	if e != nil {
		t.Fatal(e)
	}
	defer other.Close()
	if _, e = other.BuildConversationManager(context.Background()); e != nil {
		t.Fatal(e)
	}
}
func TestRetiredAndIncompleteConfigurationFails(t *testing.T) {
	for _, opts := range []ClientOptions{{}, {LoginToken: "t"}, {LoginToken: "t", SessionID: "s"}} {
		if c, e := NewClient(opts, &config.UserConfig{DataPath: filepath.Join(t.TempDir(), "state")}); e == nil {
			c.Close()
			t.Fatal("incomplete credentials accepted")
		}
	}
	if _, e := NewClient(ClientOptions{AuthCode: "code"}, &config.UserConfig{IMPlatformID: 7}); e == nil {
		t.Fatal("retired config accepted")
	}
	if _, e := NewClient(ClientOptions{AuthCode: "code"}, &config.UserConfig{AppStreamEndpoint: "http://untrusted.example"}); e == nil {
		t.Fatal("cleartext credential endpoint accepted")
	}
}

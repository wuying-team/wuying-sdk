package internalauth

import (
	"context"
	"errors"
	"github.com/aliyun/wuying-sdk-go/config"
	"testing"
)

type onceTokenAPI struct{ exchanges, refreshes int }

func (a *onceTokenAPI) GetStsToken(context.Context, string) (string, string, string, error) {
	a.exchanges++
	if a.exchanges > 1 {
		return "", "", "", errors.New("one-shot code reused")
	}
	return "session", "user", "staged", nil
}
func (a *onceTokenAPI) RefreshLoginToken(context.Context, string, string, string, string) (string, error) {
	a.refreshes++
	if a.refreshes == 1 {
		return "", errors.New("temporary refresh error")
	}
	return "refreshed", nil
}
func TestOneShotAuthCodeSurvivesRefreshFailure(t *testing.T) {
	cfg, _ := config.MergeToInternal(&config.UserConfig{Logger: config.DiscardLogger})
	api := &onceTokenAPI{}
	cred := NewAuthCodeCredential("once")
	if e := SetupAuthCodeCredential(cred, cfg, api); e != nil {
		t.Fatal(e)
	}
	if e := cred.Refresh(context.Background()); e == nil {
		t.Fatal("expected first refresh failure")
	}
	if e := cred.Refresh(context.Background()); e != nil {
		t.Fatal(e)
	}
	if api.exchanges != 1 || cred.LoginToken() != "refreshed" {
		t.Fatal("authCode re-exchanged or staged credential published")
	}
}

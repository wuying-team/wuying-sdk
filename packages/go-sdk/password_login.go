package wuying

import (
	"context"
	"time"

	"github.com/aliyun/wuying-sdk-go/config"
	auth "github.com/aliyun/wuying-sdk-go/internal/auth"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

// Called only under the existing credential owner's refresh lock. No second login state.
func passwordBootstrap(opts ClientOptions, cfg config.Config) auth.LoginTokenRefresher {
	organization, username, password, region := opts.OrganizationID, opts.Username, opts.Password, opts.LoginRegionID
	attempted := false
	return func(ctx context.Context, _ string) (string, string, string, time.Time, error) {
		if attempted {
			return "", "", "", time.Time{}, model.NewBusinessError("UNAUTHENTICATED", "not_started")
		}
		attempted = true
		secret := password
		password = ""
		reply, err := cloudapi.NewAnonymousClient(cfg.AppStreamEndpoint(), cfg.Timeout()).PasswordLogin(ctx, cfg.ClientID(), organization, username, secret, region)
		if err != nil {
			return "", "", "", time.Time{}, err
		}
		return reply.SessionID, reply.EndUserID, reply.LoginToken, time.Now().Add(cfg.LoginTokenDefaultExpiry()), nil
	}
}

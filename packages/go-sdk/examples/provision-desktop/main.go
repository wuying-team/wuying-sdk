// Run on a trusted server with go run ./examples/provision-desktop. Creates billable resources.
package main

import (
	"context"
	"fmt"
	"os"
	"time"

	wuying "github.com/aliyun/wuying-sdk-go"
	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/model"
)

func required(name string) string {
	v := os.Getenv(name)
	if v == "" {
		panic("Missing " + name)
	}
	return v
}
func run() error {
	region, userID := os.Getenv("WUYING_REGION_ID"), required("WUYING_END_USER_ID")
	if region == "" {
		region = "cn-shanghai"
	}
	admin, err := wuying.NewClient(wuying.ClientOptions{AccessKeyID: required("ALIBABA_CLOUD_ACCESS_KEY_ID"), AccessKeySecret: required("ALIBABA_CLOUD_ACCESS_KEY_SECRET")}, nil)
	if err != nil {
		return err
	}
	defer admin.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	created, err := admin.Create(ctx, &model.CreateDesktopsRequest{RegionID: region, OfficeSiteID: os.Getenv("WUYING_OFFICE_SITE_ID"), BundleID: os.Getenv("WUYING_BUNDLE_ID"), EndUserIDs: []string{userID}, Amount: 1, ChargeType: "PostPaid"})
	if err != nil {
		return err
	}
	// Persist recovery coordinates before waiting; never repeat Create to resume.
	fmt.Printf("desktopIds=%v requestId=%s orderId=%s\n", created.DesktopIDs, created.RequestID, created.OrderID)
	if _, err = admin.Wait(ctx, &model.WaitDesktopsRequest{RegionID: region, DesktopIDs: created.DesktopIDs}); err != nil {
		return err
	}
	ticket, err := admin.GetAuthCode(ctx, &model.GetAuthCodeRequest{EndUserID: userID})
	if err != nil {
		return err
	}
	// LoginRegionID belongs to the authentication service; never infer it from the desktop region.
	user, err := wuying.NewClient(wuying.ClientOptions{AuthCode: ticket.AuthCode}, &config.UserConfig{Logger: config.DiscardLogger})
	if err != nil {
		return err
	}
	defer user.Close()
	cloud, err := user.BuildRuntimeManager(ctx)
	if err != nil {
		return err
	}
	runtimes, err := cloud.ListRuntimes(ctx)
	if err != nil {
		return err
	}
	fmt.Printf("runtimeCount=%d\n", len(runtimes.Items))
	// Continue with the user Agent/Conversation managers for an authorized online Runtime.
	return nil
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "Provisioning stopped. Reconcile saved desktop/order IDs before retrying.")
		os.Exit(1)
	}
}

package runtimecommand

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/model"
	"testing"
)

func TestObservationCapacityReservedBeforeWriteAndReleased(t *testing.T) {
	service := New(context.Background(), func(ctx context.Context, _ string, action string, _ map[string]string) ([]byte, error) {
		if action != "DescribeInvocations" {
			t.Error("capacity failure submitted a mutation")
		}
		<-ctx.Done()
		return nil, ctx.Err()
	})
	observer := model.RuntimeCommandListener{OnEvent: func(model.RuntimeCommandEvent) {}, OnError: func(error) {}}
	subscriptions := []model.RuntimeCommandSubscription{}
	for i := 0; i < 32; i++ {
		s, e := service.Observe(context.Background(), &model.SubscribeCommandRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}, InvokeID: "invoke"}, observer)
		if e != nil {
			t.Fatal(e)
		}
		subscriptions = append(subscriptions, s)
	}
	_, err := service.Run(context.Background(), &model.RunCommandRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}, Type: "RunPowerShellScript", CommandContent: "write-output hello"}, observer)
	if err == nil {
		t.Fatal("capacity was checked after submission")
	}
	for _, s := range subscriptions {
		s.Unsubscribe()
	}
	service.mu.Lock()
	active := service.active
	service.mu.Unlock()
	if active != 0 {
		t.Fatalf("observation slots leaked: %d", active)
	}
}

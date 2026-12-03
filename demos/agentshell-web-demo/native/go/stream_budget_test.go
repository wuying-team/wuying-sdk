package manager

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
	"testing"
	"time"
)

func TestNativeStreamHonorsHourAndShorterParentBudget(t *testing.T) {
	a := &ConversationManager{service: fake()}
	parent, cancel := context.WithTimeout(context.Background(), time.Hour)
	defer cancel()
	stream := a.SendMessageStream(parent, m.SendRequest{}).(*messageStream)
	defer stream.Close()
	deadline, ok := stream.ctx.Deadline()
	if !ok || time.Until(deadline) < 59*time.Minute {
		t.Fatal("hour clamped")
	}
	short, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	s := a.SendMessageStream(short, m.SendRequest{}).(*messageStream)
	defer s.Close()
	d, ok := s.ctx.Deadline()
	if !ok || time.Until(d) > 5*time.Second {
		t.Fatal("parent deadline widened")
	}
	stop()
	select {
	case <-s.ctx.Done():
	case <-time.After(time.Second):
		t.Fatal("parent cancellation lost")
	}
}

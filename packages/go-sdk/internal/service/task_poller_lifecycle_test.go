package service

import (
	"context"
	"errors"
	"github.com/aliyun/wuying-sdk-go/internal/interfaces"
	"github.com/aliyun/wuying-sdk-go/model"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"
)

type cancellableTaskRouter struct {
	interfaces.SkillRouter
	query func(context.Context, []string) ([]*model.OperationTask, error)
}

func (r *cancellableTaskRouter) BatchGetOperationTask(ctx context.Context, ids []string) ([]*model.OperationTask, error) {
	return r.query(ctx, ids)
}
func testPoller(r interfaces.SkillRouter) *TaskPoller {
	p := NewTaskPoller(r, slog.New(slog.NewTextHandler(io.Discard, nil)))
	p.pollInterval = time.Millisecond
	p.initialDelay = time.Millisecond
	p.queryTimeout = 30 * time.Millisecond
	return p
}
func TestTaskPollerStopCancelsReadAndWaiters(t *testing.T) {
	started := make(chan struct{})
	cancelled := make(chan struct{})
	var once sync.Once
	var cancelOnce sync.Once
	r := &cancellableTaskRouter{query: func(ctx context.Context, ids []string) ([]*model.OperationTask, error) {
		if len(ids) != 1 || ids[0] != "original" {
			t.Error("scope changed")
		}
		once.Do(func() { close(started) })
		<-ctx.Done()
		cancelOnce.Do(func() { close(cancelled) })
		return nil, ctx.Err()
	}}
	p := testPoller(r)
	done := make(chan error, 1)
	go func() { _, e := p.WatchTasks(context.Background(), []string{"original"}, time.Second); done <- e }()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("poll did not start")
	}
	stopped := make(chan struct{})
	go func() { p.Stop(); close(stopped) }()
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("Stop did not cancel active original read")
	}
	select {
	case <-cancelled:
	default:
		t.Fatal("query context not cancelled")
	}
	select {
	case e := <-done:
		if e == nil {
			t.Fatal("stopped wait became success")
		}
	case <-time.After(time.Second):
		t.Fatal("waiter retained after Stop")
	}
	if _, e := p.WatchTasks(context.Background(), []string{"original"}, time.Second); e == nil {
		t.Fatal("closed poller restarted")
	}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); p.Stop() }()
	}
	wg.Wait()
}
func TestTaskPollerBatchBudgetAndAcceptedErrorCoordinates(t *testing.T) {
	started := make(chan struct{})
	var once sync.Once
	r := &cancellableTaskRouter{query: func(ctx context.Context, ids []string) ([]*model.OperationTask, error) {
		once.Do(func() { close(started) })
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Second):
			return nil, errors.New("budget not installed")
		}
	}}
	p := testPoller(r)
	defer p.Stop()
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	s := &SkillService{taskPoller: p}
	_, err := s.waitAcceptedTasks(ctx, []string{"original-A", "original-B"})
	var pending *model.OperationTaskWaitError
	var business *model.BusinessError
	if !errors.As(err, &pending) || !errors.As(err, &business) || business.Outcome != "unknown" || business.Retryable || len(pending.AcceptedTaskIDs()) != 2 || pending.AcceptedTaskIDs()[0] != "original-A" || pending.AcceptedTaskIDs()[1] != "original-B" || !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("accepted wait error lost outcome/IDs/cause")
	}
	select {
	case <-started:
	default:
		t.Fatal("did not actually observe original task")
	}
}

func TestTaskPollerLaterSuccessfulReadClearsOlderReadFailure(t *testing.T) {
	var mu sync.Mutex
	calls := 0
	r := &cancellableTaskRouter{query: func(ctx context.Context, ids []string) ([]*model.OperationTask, error) {
		mu.Lock()
		defer mu.Unlock()
		calls++
		if calls == 1 {
			return nil, &model.APIError{StatusCode: 400, Code: "Forbidden", Action: "BatchGetOperationTask", RequestID: "old-read"}
		}
		return []*model.OperationTask{{TaskId: ids[0], OperationStatus: "RUNNING"}}, nil
	}}
	p := testPoller(r)
	defer p.Stop()
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	s := &SkillService{taskPoller: p}
	_, err := s.waitAcceptedTasks(ctx, []string{"original"})
	var api *model.APIError
	var pending *model.OperationTaskWaitError
	if !errors.As(err, &pending) || errors.As(err, &api) || !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("outdated read rejection masked later successful observation")
	}
	mu.Lock()
	defer mu.Unlock()
	if calls < 2 {
		t.Fatal("did not exercise distinct read epochs")
	}
}

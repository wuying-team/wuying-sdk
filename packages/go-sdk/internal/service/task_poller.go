package service

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/interfaces"
	"github.com/aliyun/wuying-sdk-go/model"
)

// TaskPoller manages centralized polling for async operation tasks.
// Instead of each SetSkillEnabled call running its own polling loop,
// TaskPoller uses a single background goroutine to batch-query all
// pending task IDs, improving efficiency and reducing resource usage.
type TaskPoller struct {
	skillRouter interfaces.SkillRouter
	logger      *slog.Logger

	mu       sync.Mutex
	watchers map[string][]*taskWatcher // taskID → list of watchers

	pollInterval time.Duration
	maxBatchSize int
	initialDelay time.Duration

	startOnce    sync.Once
	stopCh       chan struct{}
	pollCtx      context.Context
	cancelPoll   context.CancelFunc
	queryTimeout time.Duration
	wg           sync.WaitGroup
}

// taskWatcher represents a single caller waiting for a specific task result.
type taskWatcher struct {
	resultCh      chan *model.OperationTask
	ctx           context.Context
	lastReadError error
}

// NewTaskPoller creates a new TaskPoller instance.
func NewTaskPoller(skillRouter interfaces.SkillRouter, logger *slog.Logger) *TaskPoller {
	pollCtx, cancelPoll := context.WithCancel(context.Background())
	return &TaskPoller{
		skillRouter:  skillRouter,
		logger:       logger,
		watchers:     make(map[string][]*taskWatcher),
		pollInterval: 2 * time.Second,
		maxBatchSize: 100,
		initialDelay: 500 * time.Millisecond,
		stopCh:       make(chan struct{}),
		pollCtx:      pollCtx,
		cancelPoll:   cancelPoll,
		queryTimeout: 30 * time.Second,
	}
}

// taskEntry holds the task ID and its result channel for waiting.
type taskEntry struct {
	taskID   string
	resultCh chan *model.OperationTask
	watcher  *taskWatcher
}

// WatchTasks registers the given taskIDs for polling and blocks until all tasks
// reach a terminal state (success/failed) or the timeout/context is exceeded.
// Returns the final operation task results.
func (tp *TaskPoller) WatchTasks(ctx context.Context, taskIDs []string, timeout time.Duration) ([]*model.OperationTask, error) {
	if len(taskIDs) == 0 {
		return []*model.OperationTask{}, nil
	}

	// Create channels for each task and register watchers
	entries := make([]taskEntry, 0, len(taskIDs))

	tp.mu.Lock()
	select {
	case <-tp.stopCh:
		tp.mu.Unlock()
		return nil, fmt.Errorf("wuying: task poller stopped")
	default:
	}
	for _, taskID := range taskIDs {
		ch := make(chan *model.OperationTask, 1)
		w := &taskWatcher{
			resultCh: ch,
			ctx:      ctx,
		}
		tp.watchers[taskID] = append(tp.watchers[taskID], w)
		entries = append(entries, taskEntry{taskID: taskID, resultCh: ch, watcher: w})
	}
	// Start and Stop share the lifecycle lock so Wait cannot precede Add.
	// Lazily start the poll loop on first use
	tp.startOnce.Do(func() {
		tp.wg.Add(1)
		go tp.pollLoop()
	})
	tp.mu.Unlock()

	// Wait initial delay to allow tasks to be created on server
	select {
	case <-ctx.Done():
		return nil, tp.observationError(ctx.Err(), entries)
	case <-tp.stopCh:
		return nil, tp.observationError(fmt.Errorf("wuying: task poller stopped"), entries)
	case <-time.After(tp.initialDelay):
	}

	// Collect results with timeout
	deadline := time.After(timeout)
	results := make([]*model.OperationTask, 0, len(entries))

	for i, entry := range entries {
		select {
		case result := <-entry.resultCh:
			results = append(results, result)
		case <-tp.stopCh:
			return tp.collectPartialResults(results, entries[i:]), tp.observationError(fmt.Errorf("wuying: task poller stopped"), entries)
		case <-ctx.Done():
			// Context cancelled, collect any already-available results
			return tp.collectPartialResults(results, entries[i:]), tp.observationError(ctx.Err(), entries)
		case <-deadline:
			// Timeout reached, collect partial results
			partial := tp.collectPartialResults(results, entries[i:])
			return partial, tp.observationError(fmt.Errorf("wuying: skill operation wait timeout after %v, %d/%d tasks completed", timeout, countTerminal(partial), len(taskIDs)), entries)
		}
	}

	return results, nil
}

// collectPartialResults tries to collect any already-available results from remaining channels
// without blocking. This is used when timeout or cancellation occurs.
func (tp *TaskPoller) collectPartialResults(collected []*model.OperationTask, remaining []taskEntry) []*model.OperationTask {
	for _, entry := range remaining {
		select {
		case r := <-entry.resultCh:
			collected = append(collected, r)
		default:
			// No result yet for this task, skip
		}
	}
	return collected
}

// Stop gracefully shuts down the TaskPoller background goroutine.
func (tp *TaskPoller) Stop() {
	tp.mu.Lock()
	select {
	case <-tp.stopCh:
	default:
		close(tp.stopCh)
		tp.cancelPoll()
		tp.watchers = make(map[string][]*taskWatcher)
	}
	tp.mu.Unlock()
	tp.wg.Wait()
}

// pollLoop is the background goroutine that periodically queries task status.
func (tp *TaskPoller) pollLoop() {
	defer tp.wg.Done()

	ticker := time.NewTicker(tp.pollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-tp.stopCh:
			tp.logger.Debug("task poller shutting down")
			return
		case <-ticker.C:
			tp.poll()
		}
	}
}

// poll collects all pending task IDs, queries them in batches, and dispatches results.
func (tp *TaskPoller) poll() {
	tp.mu.Lock()

	// Clean up watchers with cancelled contexts
	for taskID, ws := range tp.watchers {
		active := ws[:0]
		for _, w := range ws {
			select {
			case <-w.ctx.Done():
				// Context cancelled, skip this watcher
			default:
				active = append(active, w)
			}
		}
		if len(active) == 0 {
			delete(tp.watchers, taskID)
		} else {
			tp.watchers[taskID] = active
		}
	}

	// Collect all unique pending task IDs
	taskIDs := make([]string, 0, len(tp.watchers))
	for taskID := range tp.watchers {
		taskIDs = append(taskIDs, taskID)
	}
	tp.mu.Unlock()

	if len(taskIDs) == 0 {
		return
	}

	tp.logger.Debug("polling operation tasks", "count", len(taskIDs))

	// Split into batches and query
	for i := 0; i < len(taskIDs); i += tp.maxBatchSize {
		end := i + tp.maxBatchSize
		if end > len(taskIDs) {
			end = len(taskIDs)
		}
		batch := taskIDs[i:end]

		// Independent of any one watcher, but bounded across the entire batch
		// (including single-read compatibility) and cancelled when this owner stops.
		if tp.pollCtx.Err() != nil {
			return
		}
		queryCtx, cancel := context.WithTimeout(tp.pollCtx, tp.queryTimeout)
		tasks, err := tp.skillRouter.BatchGetOperationTask(queryCtx, batch)
		cancel()
		if err != nil {
			tp.mu.Lock()
			for _, id := range batch {
				for _, w := range tp.watchers[id] {
					w.lastReadError = err
				}
			}
			tp.mu.Unlock()
			tp.logger.Debug("batch query failed, will retry next cycle", "error", err, "batchSize", len(batch))
			continue
		}
		tp.mu.Lock()
		for _, id := range batch {
			for _, w := range tp.watchers[id] {
				w.lastReadError = nil
			}
		}
		tp.mu.Unlock()

		// Dispatch results for terminal tasks
		tp.mu.Lock()
		for _, task := range tasks {
			if isTerminalStatus(task.OperationStatus) {
				if ws, ok := tp.watchers[task.TaskId]; ok {
					for _, w := range ws {
						select {
						case w.resultCh <- task:
						default:
							// Channel already has a result (shouldn't happen with cap=1, but be safe)
						}
					}
					delete(tp.watchers, task.TaskId)
				}
			}
		}
		tp.mu.Unlock()
	}
}

// isTerminalStatus checks if an operation status is terminal (success or failed).
func isTerminalStatus(status string) bool {
	return strings.EqualFold(status, "success") || strings.EqualFold(status, "failed")
}

// countTerminal counts the number of tasks in terminal state.
func countTerminal(tasks []*model.OperationTask) int {
	count := 0
	for _, t := range tasks {
		if t != nil && isTerminalStatus(t.OperationStatus) {
			count++
		}
	}
	return count
}

// countCompleted is an alias for countTerminal for backward compatibility.
func countCompleted(tasks []*model.OperationTask) int {
	return countTerminal(tasks)
}

// Preserve a real failed read only while it is the latest observation; a later
// successful batch clears it. Callers still receive the original local wait cause.
func (tp *TaskPoller) observationError(cause error, entries []taskEntry) error {
	tp.mu.Lock()
	defer tp.mu.Unlock()
	for _, entry := range entries {
		if entry.watcher != nil && entry.watcher.lastReadError != nil {
			return fmt.Errorf("task result observation failed: %w; %w", cause, entry.watcher.lastReadError)
		}
	}
	return cause
}

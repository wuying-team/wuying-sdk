# TaskPoller 逻辑文档

## 文件概述

`task_poller.go` 实现了全局任务轮询器 `TaskPoller`，用于统一管理 `SetSkillEnabled` 异步操作任务的状态查询。该组件解决了每次调用独立轮询的问题，改为全局统一轮询，显著提升效率和资源利用率。

文件路径：`wuying-sdk-go/internal/service/task_poller.go`

## 设计背景

### 问题

在旧版本中，`SetSkillEnabledAndWait` 使用独立的 for 循环进行轮询：

```go
// 旧实现：每次调用创建独立的轮询逻辑
for {
    tasks, err := batchQuery(taskIDs)
    if allTerminal(tasks) { return tasks }
    time.Sleep(pollInterval)
}
```

这种设计存在以下问题：
1. **资源浪费**：每个调用都维护自己的轮询 goroutine
2. **API 调用冗余**：并发调用时，相同任务可能被多次查询
3. **难以扩展**：无法支持批量查询优化

### 解决方案

`TaskPoller` 采用**全局统一轮询**架构：

1. **单后台 goroutine**：所有调用共享一个 pollLoop
2. **批量查询**：每次轮询批量查询所有 pending 任务
3. **观察者模式**：每个调用注册 watcher，通过 channel 接收结果
4. **懒加载**：首次使用时才启动后台 goroutine

## 架构图

```
┌─────────────────────────────────────────────────────────────────┐
│                        TaskPoller                               │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  ┌─────────────────┐         ┌─────────────────────────────┐   │
│  │   Watchers      │         │      pollLoop (后台)         │   │
│  │   (map)         │◄───────►│                             │   │
│  │                 │         │  ┌─────────────────────┐    │   │
│  │ taskID ──► []   │         │  │ ticker (2s)         │    │   │
│  │   *taskWatcher  │         │  └──────────┬──────────┘    │   │
│  └─────────────────┘         │             │               │   │
│           ▲                  │             ▼               │   │
│           │                  │      ┌─────────────┐        │   │
│           │                  │      │   poll()    │        │   │
│  ┌────────┴────────┐         │      └──────┬──────┘        │   │
│  │                 │         │             │               │   │
│  ▼                 ▼         │             ▼               │   │
│ ┌──────┐      ┌──────┐      │    ┌─────────────────┐      │   │
│ │Call 1│      │Call 2│      │    │ 1. 收集所有      │      │   │
│ │(ch)  │      │(ch)  │      │    │    pending IDs  │      │   │
│ └──┬───┘      └──┬───┘      │    │                 │      │   │
│    │             │          │    │ 2. 批量查询      │      │   │
│    │             │          │    │    BatchGet()   │      │   │
│    ▼             ▼          │    │                 │      │   │
│ ┌─────────────────────┐     │    │ 3. 分发结果      │      │   │
│ │   resultCh (buffer=1)│◄────┘    │    给 watchers  │      │   │
│ └─────────────────────┘          └─────────────────┘      │   │
│                                                            │   │
└────────────────────────────────────────────────────────────┘   │

调用方流程：
┌──────────┐
│ 调用方    │
└────┬─────┘
     │ WatchTasks(taskIDs, timeout)
     ▼
┌────────────────────────────────┐
│ 1. 为每个 taskID 创建 watcher  │
│ 2. 注册到 watchers map          │
│ 3. 首次调用时启动 pollLoop      │
│ 4. 阻塞等待结果或超时           │
└────────────────────────────────┘
```

## 核心数据结构

### TaskPoller

```go
type TaskPoller struct {
    skillRouter interfaces.SkillRouter
    logger      *slog.Logger

    mu           sync.Mutex
    watchers     map[string][]*taskWatcher // taskID → list of watchers

    pollInterval time.Duration
    maxBatchSize int
    initialDelay time.Duration

    startOnce sync.Once
    stopCh    chan struct{}
    wg        sync.WaitGroup
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `skillRouter` | `interfaces.SkillRouter` | 路由层接口，用于批量查询任务状态 |
| `logger` | `*slog.Logger` | 结构化日志记录器 |
| `mu` | `sync.Mutex` | 保护 watchers map 的互斥锁 |
| `watchers` | `map[string][]*taskWatcher` | taskID 到 watcher 列表的映射，支持多调用方等待同一任务 |
| `pollInterval` | `time.Duration` | 轮询间隔（默认 2s） |
| `maxBatchSize` | `int` | 每批最大查询任务数（默认 100） |
| `initialDelay` | `time.Duration` | 初始延迟（默认 500ms） |
| `startOnce` | `sync.Once` | 确保 pollLoop 只启动一次 |
| `stopCh` | `chan struct{}` | 停止信号通道 |
| `wg` | `sync.WaitGroup` | 等待 pollLoop 退出 |

### taskWatcher

```go
type taskWatcher struct {
    resultCh chan *model.OperationTask
    ctx      context.Context
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `resultCh` | `chan *model.OperationTask` | 结果通道（buffer=1），用于接收任务结果 |
| `ctx` | `context.Context` | 调用方的上下文，用于检测取消 |

### taskEntry

```go
type taskEntry struct {
    taskID   string
    resultCh chan *model.OperationTask
}
```

内部使用的临时结构，用于在 `WatchTasks` 中跟踪每个任务的结果通道。

## 主要方法

### NewTaskPoller

```go
func NewTaskPoller(skillRouter interfaces.SkillRouter, logger *slog.Logger) *TaskPoller
```

创建新的 TaskPoller 实例，使用默认配置：

| 配置项 | 默认值 | 说明 |
|--------|--------|------|
| `pollInterval` | 2s | 轮询间隔 |
| `maxBatchSize` | 100 | 每批最大任务数 |
| `initialDelay` | 500ms | 初始延迟 |

### WatchTasks

```go
func (tp *TaskPoller) WatchTasks(ctx context.Context, taskIDs []string, timeout time.Duration) ([]*model.OperationTask, error)
```

注册给定的 taskIDs 进行轮询，并阻塞直到所有任务达到终态或超时/上下文取消。

**参数：**

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文，用于取消控制 |
| `taskIDs` | `[]string` | 要监视的任务 ID 列表 |
| `timeout` | `time.Duration` | 最大等待时间 |

**返回值：**

| 返回值 | 类型 | 说明 |
|--------|------|------|
| `tasks` | `[]*model.OperationTask` | 任务结果列表（可能为部分结果） |
| `err` | `error` | 错误信息（超时或上下文取消） |

**执行流程：**

```
WatchTasks(ctx, taskIDs, timeout)
    │
    ├── 1. 参数检查（空 taskIDs 直接返回）
    │
    ├── 2. 创建 watcher 并注册
    │      为每个 taskID 创建 channel
    │      添加到 watchers map
    │
    ├── 3. 懒启动 pollLoop（首次调用）
    │      startOnce.Do(...) 启动后台 goroutine
    │
    ├── 4. 等待 initialDelay
    │
    └── 5. 收集结果
           for each task:
               select {
               case result := <-ch:      // 收到结果
               case <-ctx.Done():        // 上下文取消
               case <-timeout:           // 超时
               }
```

### Stop

```go
func (tp *TaskPoller) Stop()
```

优雅关闭 TaskPoller 的后台 goroutine。

**实现细节：**
- 发送关闭信号到 `stopCh`
- 等待 `pollLoop` 通过 `wg.Wait()` 退出
- 幂等设计：多次调用安全

### pollLoop

```go
func (tp *TaskPoller) pollLoop()
```

后台轮询循环，使用 `time.Ticker` 定期执行 `poll()`。

**流程：**
```
pollLoop()
    │
    ├── ticker := time.NewTicker(pollInterval)
    │
    └── for {
            select {
            case <-stopCh:     // 收到停止信号 → 退出
            case <-ticker.C:   // 定时触发 → 执行 poll()
            }
        }
```

### poll

```go
func (tp *TaskPoller) poll()
```

执行一次轮询操作，包括：

1. **清理已取消的 watchers**
   ```go
   for each taskID, watchers:
       filter out watchers with cancelled ctx
       if no active watchers: delete from map
   ```

2. **收集所有 pending task IDs**
   ```go
   taskIDs := make([]string, 0, len(watchers))
   for taskID := range watchers:
       taskIDs = append(taskIDs, taskID)
   ```

3. **批量查询**
   ```go
   for batch in split(taskIDs, maxBatchSize):
       tasks, err := skillRouter.BatchGetOperationTask(ctx, batch)
       if err != nil: log and continue
   ```

4. **分发结果**
   ```go
   for each task in tasks:
       if isTerminalStatus(task.OperationStatus):
           for each watcher of this taskID:
               send result to watcher.resultCh
           delete watchers[taskID]
   ```

## 关键配置参数

| 参数 | 默认值 | 说明 | 调优建议 |
|------|--------|------|----------|
| `pollInterval` | 2s | 轮询间隔 | 任务状态变化快时可减小，API 压力大时可增大 |
| `maxBatchSize` | 100 | 每批最大任务数 | 受限于后端 API 限制，通常无需调整 |
| `initialDelay` | 500ms | 初始延迟 | 给服务端足够时间创建任务记录 |
| `defaultTimeout` | 60s | 默认超时 | 根据业务 SLA 调整 |

## 并发安全设计

### 互斥锁策略

```go
// 1. watchers map 访问（加锁）
tp.mu.Lock()
tp.watchers[taskID] = append(tp.watchers[taskID], watcher)
tp.mu.Unlock()

// 2. poll 中的清理和分发（加锁）
tp.mu.Lock()
// 清理、收集 IDs、分发结果
tp.mu.Unlock()

// 3. 查询时释放锁（避免阻塞）
tp.mu.Unlock()  // 先释放锁
tasks, err := tp.skillRouter.BatchGetOperationTask(ctx, batch)  // 再查询
```

### 关键设计点

1. **最小临界区**：只在访问 `watchers` map 时持有锁，网络查询时释放
2. **Channel 缓冲**：`resultCh` 使用 buffer=1，避免发送方阻塞
3. **Context 感知**：每个 watcher 保存调用方的 ctx，poll 中检查取消状态
4. **幂等关闭**：`Stop()` 使用 `select` 检查 `stopCh` 是否已关闭

## 优雅关闭机制

```
Close() 调用流程：

┌─────────────┐
│ 调用 Stop() │
└──────┬──────┘
       │
       ▼
┌─────────────────────┐
│ close(stopCh)       │  // 发送关闭信号
└──────────┬──────────┘
           │
           ▼
┌─────────────────────┐
│ pollLoop 收到信号    │
│ ticker.Stop()       │
│ return              │
└──────────┬──────────┘
           │
           ▼
┌─────────────────────┐
│ wg.Done()           │
└──────────┬──────────┘
           │
           ▼
┌─────────────────────┐
│ wg.Wait() 返回      │  // Stop() 完成
└─────────────────────┘
```

## 使用示例

```go
// 创建 TaskPoller（通常在 SkillService 初始化时）
poller := service.NewTaskPoller(skillRouter, logger)

// 监视任务（并发安全，可多 goroutine 同时调用）
tasks, err := poller.WatchTasks(ctx, []string{"task-1", "task-2"}, 60*time.Second)
if err != nil {
    // 可能是超时或上下文取消
    // tasks 可能包含部分结果
}

// 优雅关闭（通常在 SkillService.Close 中调用）
poller.Stop()
```

## 性能特征

| 场景 | 性能表现 |
|------|----------|
| 单任务查询 | 与独立轮询相当，略有 channel 开销 |
| 并发多任务 | 显著优于独立轮询，共享 pollLoop |
| 大量任务 | 批量查询减少 API 调用次数，maxBatchSize=100 |
| 内存占用 | O(n)，n 为 pending 任务数，任务完成后自动释放 |

## 注意事项

1. **生命周期管理**：`TaskPoller` 需要在 `SkillService.Close()` 中调用 `Stop()` 以释放资源

2. **超时处理**：`WatchTasks` 超时时会尝试收集已可用的部分结果，不会丢失已完成任务的数据

3. **Context 取消**：调用方取消 context 后，对应的 watcher 会在下一次 poll 时被清理

4. **重复任务 ID**：同一 taskID 可被多个调用方同时监视，每个调用方会收到相同的结果

5. **pollLoop 生命周期**：`pollLoop` 在首次调用 `WatchTasks` 时启动，在 `Stop()` 时停止，中间不会重启

6. **错误处理**：批量查询失败时记录日志并继续，不会中断 pollLoop，下次 tick 会重试

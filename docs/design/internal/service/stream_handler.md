# StreamHandler 逻辑文档

## 文件概述

`stream_handler.go` 实现了流式消息的聚合与输出管理。当服务端以流式方式推送消息（如 AI 助手逐字输出）时，该组件负责：

1. **识别流式消息**：通过解析消息的 `ex` 扩展字段中的流式元数据来区分流式消息和普通消息
2. **增量内容提取**：维护每个流的状态，只输出新增的文本内容（已展示过的内容不重复输出）
3. **最长内容保留**：在乱序到达的场景下，只保留累计长度最长的内容，最小化内存占用
4. **自动清理**：流式完成后自动清理状态，避免内存泄漏

文件路径：`wuying-sdk-go/internal/service/stream_handler.go`

---

## 类型定义

### streamMessageInfo

流式消息的元数据结构，对应消息 `ex` 字段中的 JSON 数据。

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| `StreamGroupID` | `string` | `stream_group_id` | 流分组 ID，用于标识同一流式会话 |
| `ChunkIndex` | `int` | `chunk_index` | 当前分块索引 |
| `IsAppend` | `bool` | `is_append` | 是否为追加模式 |
| `IsStreaming` | `bool` | `is_streaming` | 是否为流式消息（关键标识） |
| `CumulativeLength` | `int` | `cumulative_length` | 累积长度 |
| `IsRunFinal` | `bool` | `is_run_final` | 是否为流式最终分块 |

---

### streamState

单个流的状态追踪结构。仅保留已收到的最长内容以最小化内存。

| 字段 | 类型 | 说明 |
|------|------|------|
| `LongestContent` | `string` | 已收到的最长（最完整）内容 |
| `ShownUpToLength` | `int` | 已展示（已输出）的内容长度 |
| `Completed` | `bool` | 流是否已完成 |

---

### streamHandler

流处理器，管理所有活动流的状态。

| 字段 | 类型 | 说明 |
|------|------|------|
| `mu` | `sync.Mutex` | 互斥锁，保证并发安全 |
| `streams` | `map[string]*streamState` | 流 ID 到流状态的映射 |

---

## 方法签名与说明

### newStreamHandler

```go
func newStreamHandler() *streamHandler
```

**返回值：** `*streamHandler` — 新创建的流处理器实例

**功能描述：** 创建一个空的流处理器，初始化 `streams` 映射。这是一个**包级私有函数**（小写开头），仅供 `AgentService` 内部使用。

---

### ProcessMessage

```go
func (h *streamHandler) ProcessMessage(msgJSON string) (incrementalText string, isStreaming bool, isFinal bool, err error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `msgJSON` | `string` | 原始消息 JSON 字符串 |

**返回值：**

| 返回值 | 类型 | 说明 |
|--------|------|------|
| `incrementalText` | `string` | 自上次调用以来新增的内容（空字符串表示无新内容） |
| `isStreaming` | `bool` | 是否为流式消息 |
| `isFinal` | `bool` | 是否为最终分块（流式完成） |
| `err` | `error` | 解析错误 |

**功能描述：** 核心处理方法。解析消息 JSON，区分流式消息和普通消息，对于流式消息进行增量内容提取。

**处理逻辑分支：**

1. **JSON 解析失败** → 返回错误
2. **用户消息**（senderNickname 为 "user" 或 "user_\*"）→ 跳过处理，返回空结果
3. **无 ex 字段或 ex 解析失败** → 作为普通消息处理
4. **IsStreaming == false** → 作为普通消息处理
5. **流式消息** → 进入流式处理逻辑

---

### processNormalMessage

```go
func (h *streamHandler) processNormalMessage(msg map[string]interface{}) (string, bool, bool, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `msg` | `map[string]interface{}` | 已解析的消息映射 |

**返回值：**
- `string` — 完整内容（如果有）
- `bool` — `false`（非流式）
- `bool` — `true`（普通消息即最终消息）
- `error` — 无

**功能描述：** 处理非流式消息。直接提取 `textElem.content` 作为完整内容返回。

---

### hasActiveStreams

```go
func (h *streamHandler) hasActiveStreams() bool
```

**返回值：** `bool` — 是否存在未完成的流

**功能描述：** 检查是否还有活动中的流式消息。可用于判断是否需要继续等待流式输出完成。

---

## 业务流程图

### ProcessMessage 处理流程

```
输入: msgJSON (string)
  │
  ▼
json.Unmarshal(msgJSON)
  │
  ├── 解析失败 ──► 返回 ("", false, false, err)
  │
  ▼
提取 senderNickname
  │
  ├── sender == "user" 或 "user_*" ──► 返回 ("", false, false, nil) [跳过用户消息]
  │
  ▼
提取 ex 字段
  │
  ├── ex 为空 ──┐
  │             │
  ▼             │
json.Unmarshal(ex)                  │
  │             │
  ├── 解析失败 ─┤
  │             ▼
  ▼      processNormalMessage(msg)
IsStreaming?                        │
  │             │                   ▼
  ├── false ────┤            返回 (content, false, true, nil)
  │             │
  ▼             │
StreamGroupID 为空?                │
  │             │
  ├── true ────► 返回 ("", true, false, nil) [无流 ID，跳过]
  │
  ▼
提取 textElem.content
  │
  ▼
[加锁 mu.Lock()]
  │
  ▼
获取或创建 streamState:
  streams[streamID]
  │
  ├── 不存在 ──► 创建新的 streamState{}
  │
  ▼
更新最长内容:
  if len(content) > len(LongestContent):
      LongestContent = content
  │
  ▼
标记完成:
  if IsRunFinal:
      Completed = true
  │
  ▼
计算增量文本:
  if len(LongestContent) > ShownUpToLength:
      incremental = LongestContent[ShownUpToLength:]
      ShownUpToLength = len(LongestContent)
  │
  ▼
清理已完成的流:
  if Completed:
      delete(streams, streamID)
  │
  ▼
[解锁 mu.Unlock()]
  │
  ▼
返回 (incremental, true, Completed, nil)
```

### 普通消息处理流程

```
processNormalMessage(msg)
  │
  ▼
提取 textElem (map[string]interface{})
  │
  ├── 不存在 ──► 返回 ("", false, false, nil)
  │
  ▼
提取 content (string)
  │
  ├── 为空 ──► 返回 ("", false, false, nil)
  │
  ▼
返回 (content, false, true, nil)
```

---

## 流式消息处理机制

### 核心设计思想

流式消息的处理采用**最长内容保留 + 增量输出**的策略：

```
时间线:
  ───────────────────────────────────────────────►

  分块1: "你好"          (LongestContent="你好", ShownUpToLength=0)
         → 增量输出: "你好" (ShownUpToLength 更新为 2)

  分块2: "你好，"        (LongestContent="你好，", ShownUpToLength=2)
         → 增量输出: "，" (ShownUpToLength 更新为 3)

  分块3: "你好，我是"    (LongestContent="你好，我是", ShownUpToLength=3)
         → 增量输出: "我是" (ShownUpToLength 更新为 5)

  分块4: "你好，我是助手" (IsRunFinal=true, LongestContent="你好，我是助手")
         → 增量输出: "助手" (Completed=true, 清理状态)
```

### 为什么选择最长内容策略？

1. **乱序容忍**：网络传输可能导致分块乱序到达。如果分块 3 先于分块 2 到达，最长内容策略仍能正确处理。
2. **内存优化**：不保存所有历史分块，只保留当前最长的内容和已展示长度。
3. **简单可靠**：不需要复杂的分块重组逻辑。

### 流式元数据字段说明

服务端通过消息的 `ex` 扩展字段传递流式元数据，JSON 格式如下：

```json
{
  "stream_group_id": "stream_12345",
  "chunk_index": 3,
  "is_append": true,
  "is_streaming": true,
  "cumulative_length": 15,
  "is_run_final": false
}
```

| 字段 | 说明 |
|------|------|
| `stream_group_id` | 流分组 ID，标识属于同一次流式输出的所有分块 |
| `chunk_index` | 当前分块的序号（当前未使用，保留字段） |
| `is_append` | 是否为追加模式（当前未使用，保留字段） |
| `is_streaming` | **关键字段**：为 `true` 表示这是流式消息分块 |
| `cumulative_length` | 累积长度（当前未使用，保留字段） |
| `is_run_final` | **关键字段**：为 `true` 表示这是最后一个分块，流式输出完成 |

---

## 伪代码示例

### 基本使用（通过 AgentService）

```go
// streamHandler 由 AgentService 内部创建，不直接暴露
// 以下是模拟其行为的伪代码

handler := newStreamHandler()

// 模拟服务端推送的流式分块
chunks := []string{
    `{"senderNickname":"assistant","ex":"{\"stream_group_id\":\"s1\",\"is_streaming\":true,\"is_run_final\":false}","textElem":{"content":"你好"}}`,
    `{"senderNickname":"assistant","ex":"{\"stream_group_id\":\"s1\",\"is_streaming\":true,\"is_run_final\":false}","textElem":{"content":"你好，"}}`,
    `{"senderNickname":"assistant","ex":"{\"stream_group_id\":\"s1\",\"is_streaming\":true,\"is_run_final\":false}","textElem":{"content":"你好，我是"}}`,
    `{"senderNickname":"assistant","ex":"{\"stream_group_id\":\"s1\",\"is_streaming\":true,\"is_run_final\":true}","textElem":{"content":"你好，我是AI助手"}}`,
}

for _, chunk := range chunks {
    incremental, isStreaming, isFinal, err := handler.ProcessMessage(chunk)
    if err != nil {
        log.Println("处理失败:", err)
        continue
    }
    if incremental == "" && !isStreaming {
        continue
    }
    fmt.Print(incremental) // 实时输出增量文本
    if isFinal {
        fmt.Println() // 流式完成，换行
    }
}
// 输出: 你好，我是AI助手
```

### 普通消息处理

```go
handler := newStreamHandler()

// 普通消息（无 ex 字段）
normalMsg := `{"senderNickname":"assistant","textElem":{"content":"这是一条普通消息"}}`

incremental, isStreaming, isFinal, err := handler.ProcessMessage(normalMsg)
// incremental = "这是一条普通消息"
// isStreaming = false
// isFinal = true
// err = nil
```

### 用户消息被自动过滤

```go
handler := newStreamHandler()

// 用户消息会被自动跳过
userMsg := `{"senderNickname":"user","textElem":{"content":"你好"}}`

incremental, isStreaming, isFinal, err := handler.ProcessMessage(userMsg)
// incremental = ""
// isStreaming = false
// isFinal = false
// err = nil (不是错误，是主动跳过)
```

### 检查活动流

```go
handler := newStreamHandler()

// 处理一个流式分块
handler.ProcessMessage(streamingChunk)

if handler.hasActiveStreams() {
    fmt.Println("还有流式消息未完成")
}
```

---

## 注意事项

1. **包级可见性**：`streamHandler`、`newStreamHandler`、`streamState`、`streamMessageInfo` 均为包级私有（小写开头），不对外暴露。仅 `AgentService.SubscribeEvent` 内部使用。

2. **并发安全**：`ProcessMessage` 使用 `sync.Mutex` 保证线程安全。多个 goroutine 可以同时调用该方法处理不同流的消息。

3. **内存管理**：
   - 每个活动流仅占用 `streamState` 结构（一个字符串 + 两个字段）
   - 流式完成后立即从 `streams` map 中删除，避免内存泄漏
   - 不保存历史分块，只保留最长内容

4. **用户消息过滤**：`senderNickname` 为 `"user"` 或以 `"user_"` 开头的消息会被静默跳过，不会进入流式处理逻辑。

5. **流 ID 缺失处理**：当 `stream_group_id` 为空时，返回 `("", true, false, nil)`，表示是流式但无有效内容。这种情况通常发生在流式初始连接建立时。

6. **增量输出语义**：`incremental` 始终是自上次调用 `ProcessMessage`（同一 streamID）以来**新增**的内容，不会重复输出已展示过的文本。

7. **普通消息的 isFinal 始终为 true**：非流式消息被视为即时完成的，因此 `isFinal` 返回 `true`。

8. **ex 字段解析容错**：如果 `ex` 字段不存在或 JSON 解析失败，会自动降级为普通消息处理，不会抛出错误。

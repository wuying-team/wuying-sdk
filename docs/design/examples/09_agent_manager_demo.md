# 09_agent_manager_demo - AgentManager 全功能测试

## 文件概述

**对应源码**: `wuying-sdk-go/examples/09_agent_manager_demo/main.go`

本示例演示了 `AgentManager` 的所有功能，包括多 Agent 查询、多会话管理、各种消息类型发送、事件订阅和交互式聊天。是一个完整的测试和参考实现。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- wuying.NewClient（SDK 客户端创建）
- BuildAgentManager（构建多 Agent 管理器）
- ListAgents（查询 Agent 列表，支持分页和关键词搜索）
- ListSessions（查询 Session 列表，支持分页、Agent 过滤和关键词搜索）
- CreateSession（创建 Session，指定 Agent）
- SubscribeEvent（订阅消息和流式事件）
- GetSessionHistory（查询历史消息，游标分页）
- SendTextMessage（发送文本消息）
- SendImageMessage（发送图片消息）
- SendFileMessage（发送文件消息）
- SendMergerMessage（发送聚合消息）
- SendCompositeMessage（发送复合消息）
- 交互式聊天（实时对话，支持流式展示）

**适用场景**:
- 测试 AgentManager 的所有接口
- 学习多 Agent 和多会话管理的使用方式
- 验证各种消息类型的发送和接收
- 作为生产环境多 Agent 应用的基础模板

## 依赖说明

### 环境变量
```bash
ALIBABA_CLOUD_ACCESS_KEY_ID="your-access-key-id"
ALIBABA_CLOUD_ACCESS_KEY_SECRET="your-access-key-secret"
END_USER_ID="test-user"              # 可选，默认 test-user
TEST_IMAGE_PATH="./test.png"         # 可选，测试图片路径
TEST_FILE_PATH="./test.txt"          # 可选，测试文件路径
```

### 配置文件
```
examples/09_agent_manager_demo/.env    # 可选，包含环境变量
.env                                   # 备选位置
```

### 测试文件
```
examples/09_agent_manager_demo/test.txt    # 默认包含，文本文件
examples/09_agent_manager_demo/test.png    # 可选，需要自行创建
```

### 前置条件
- 有效的阿里云 AK/SK
- 网络可达 appstream-center.cn-shanghai.aliyuncs.com
- 网络可达 IM WebSocket 端点
- Go 运行环境（1.21+）
- SDK 依赖已安装（`go mod tidy`）
- `github.com/joho/godotenv` 依赖（用于加载 .env 文件）

## 执行流程

```
开始
  ↓
[步骤 0] 加载 .env 文件（可选）
  ├─ 尝试加载 examples/09_agent_manager_demo/.env
  ├─ 尝试加载 .env
  └─ 如果都失败，使用系统环境变量
  ↓
[步骤 1] 读取 AK/SK 和 END_USER_ID
  ↓
[步骤 2] 调用 GetAuthCode
  ├─ 输入: EndUserId=END_USER_ID, TokenType="LoginToken", AutoCreateUser=true
  └─ 输出: AuthCode
  ↓
[步骤 3] 创建 SDK 客户端
  ├─ 输入: ClientOptions{AuthCode: authCode}
  ├─ 配置: UserConfig{IMDataDir: "./.wuying-im-data-agent-manager"}
  └─ 输出: wuying.Client 实例
  ↓
[步骤 4] 构建 AgentManager
  ├─ 输入: context
  └─ 输出: manager.AgentManager 实例
  ↓
[步骤 5] 测试 ListAgents
  ├─ 4.1: 分页查询 Agent 列表（page=1, size=5）
  ├─ 4.2: 带关键词搜索的 Agent 查询
  └─ 输出: Agent 列表和总数
  ↓
[步骤 6] 测试 ListSessions
  ├─ 5.1: 查询所有会话列表（offset=0, count=20）
  ├─ 5.2: 按 AgentID 过滤会话
  └─ 输出: Session 列表和总数
  ↓
[步骤 7] 测试 CreateSession
  ├─ 输入: CreateSessionRequest{AgentID: firstAgentID}
  └─ 输出: 创建的 Session 信息
  ↓
[步骤 8] 设置事件订阅
  ├─ 选择一个测试 Session
  ├─ 订阅 EventTypeMessage 和 EventTypeStreamMessage
  ├─ 注册回调函数处理消息和流式事件
  └─ 输出: 事件句柄（可用于取消订阅）
  ↓
[步骤 9] 测试 GetSessionHistory
  ├─ 输入: GetSessionHistoryRequest{SessionID, PageSize=5}
  └─ 输出: 历史消息列表（游标分页）
  ↓
[步骤 10] 测试 SendTextMessage
  ├─ 输入: SendTextMessageRequest{SessionID, Content="Hello from AgentManager demo!"}
  ├─ 发送文本消息
  └─ 等待 Agent 响应（通过事件回调接收）
  ↓
[步骤 11] 测试 SendImageMessage（可选）
  ├─ 检查 TEST_IMAGE_PATH 是否存在
  ├─ 如果存在: 发送图片消息
  └─ 如果不存在: 跳过并提示
  ↓
[步骤 12] 测试 SendFileMessage（可选）
  ├─ 检查 TEST_FILE_PATH 是否存在
  ├─ 如果存在: 发送文件消息
  └─ 如果不存在: 跳过并提示
  ↓
[步骤 13] 测试 SendMergerMessage
  ├─ 输入: SendMergerMessageRequest{SessionID, Title="Daily Summary", Summaries=[...]}
  ├─ 发送聚合消息（包含多个摘要条目）
  └─ 等待 Agent 响应
  ↓
[步骤 14] 测试 SendCompositeMessage（可选）
  ├─ 检查是否有可用的图片或文件
  ├─ 如果有: 发送复合消息（文本+图片+文件）
  └─ 如果没有: 跳过
  ↓
[步骤 15] 进入交互式聊天模式
  ├─ 等待用户输入
  ├─ 发送用户消息
  ├─ 接收并显示 Agent 响应（支持流式展示）
  ├─ 输入 'quit' 或 'exit' 退出
  └─ 处理 SIGINT/SIGTERM 信号
  ↓
结束
```

## 输出示例

```
============================================================
=== Step 1: Get AuthCode ===
============================================================
AuthCode: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...

============================================================
=== Step 2: Create SDK Client ===
============================================================
SDK client created successfully!

============================================================
=== Step 3: Build AgentManager ===
============================================================
AgentManager initialized successfully!

============================================================
=== Step 4: Test ListAgents ===
============================================================

--- 4.1: List Agents (page 1, size 5) ---
Total agents: 10
  [1] ID: agent-123, Name: 智能助手, Type: WUYING, IMID: im_user_001
  [2] ID: agent-456, Name: 客服助手, Type: WUYING, IMID: im_user_002
  ...

--- 4.2: List Agents with keyword search ---
Searching with keyword: 智能
Found 3 agents matching keyword '智能'
  [1] ID: agent-123, Name: 智能助手
  ...

============================================================
=== Step 5: Test ListSessions ===
============================================================

--- 5.1: List All Sessions (offset 0, count 20) ---
Total sessions: 5
  [1] GroupID: sg_001, ConversationID: sg_001
  ...

--- 5.2: List Sessions filtered by AgentID ---
Filtering by AgentID: agent-123
Found 2 sessions for agent 'agent-123'

============================================================
=== Step 6: Test CreateSession ===
============================================================
Creating session for AgentID: agent-123
Session created successfully!
  GroupID: sg_006
  ConversationID: sg_006
  AgentID: agent-123

============================================================
=== Step 7: Setup Event Subscription ===
============================================================
Using existing session: sg_001
Event subscription registered!

============================================================
=== Step 8: Test GetSessionHistory ===
============================================================

--- 8.1: Get Session History (first page) ---
Messages: 5, Total: 25, HasMore: true
  [1] user (15:04:05): 你好
  [2] assistant (15:04:10): 你好！有什么可以帮助你的吗？
  ...

============================================================
=== Step 9: Test SendTextMessage ===
============================================================

Sending text message...
Text message sent! ID: msg_001
Waiting for agent response...
[智能助手]: 你好！很高兴为你服务。

============================================================
=== Step 10: Test SendImageMessage ===
============================================================
Skipped: Test image not found at './test.png'
Set TEST_IMAGE_PATH env var to test this feature

============================================================
=== Step 11: Test SendFileMessage ===
============================================================
Sending file: ./test.txt
File message sent! ID: msg_002

============================================================
=== Step 12: Test SendMergerMessage ===
============================================================
Sending merger message...
Merger message sent! ID: msg_003
Response received!

============================================================
=== Step 13: Test SendCompositeMessage ===
============================================================
Skipped: No image or file available for composite message

============================================================
=== Step 14: Interactive Chat (type 'quit' to exit) ===
============================================================

You: 请总结一下今天的天气
[智能助手]: 今天天气晴朗，温度适宜...

You: quit
Goodbye!
```

## 伪代码示例

### 基本使用流程

```
// 1. 创建容器和客户端
container = create_service_container()
client = wuying.NewClient(ClientOptions{AuthCode: authCode})

// 2. 构建 AgentManager
mgr = client.BuildAgentManager(ctx)

// 3. 查询 Agent 列表
agents = mgr.ListAgents(ctx, &GetAgentListRequest{
    PageNum:  1,
    PageSize: 20,
    Keyword:  "助手",
})

// 4. 创建 Session
session = mgr.CreateSession(ctx, &CreateSessionRequest{
    AgentID: agents[0].ID,
})

// 5. 订阅事件
handle = mgr.SubscribeEvent(ctx, &SubscribeEventRequest{
    SessionID:  session.GroupID,
    EventTypes: [EventTypeMessage, EventTypeStreamMessage],
}, callback)

// 6. 发送消息
mgr.SendTextMessage(ctx, &SendTextMessageRequest{
    SessionID: session.GroupID,
    Content:   "你好！",
})

// 7. 查询历史
history = mgr.GetSessionHistory(ctx, &GetSessionHistoryRequest{
    SessionID: session.GroupID,
    PageSize:  20,
})

// 8. 清理
handle.Unsubscribe()
```

## 注意事项

1. **SessionID 必填**: 与 SingleAgentManager 不同，AgentManager 的所有消息发送和历史查询都需要显式指定 SessionID
2. **测试文件**: 图片和文件消息测试需要实际存在的文件，可以通过环境变量指定路径
3. **事件订阅**: 建议在发送消息前注册事件订阅，以确保能接收到 Agent 的回复
4. **流式展示**: 示例中包含流式消息的打字机效果展示，通过 `fmt.Print` 增量输出
5. **交互式聊天**: 支持 `quit` 和 `exit` 命令退出，也支持 Ctrl+C 信号处理
6. **多 Session 测试**: 可以先创建多个 Session，然后在交互式聊天中切换不同的 SessionID 进行测试
7. **异步模式**: 所有方法都支持异步模式，通过 `manager.WithAsync(callback)` 启用
8. **资源管理**: 程序结束时记得调用 `client.Close()` 释放资源
9. **IM 数据目录**: 示例使用独立的 IM 数据目录 `./.wuying-im-data-agent-manager`，避免与其他示例冲突
10. **错误处理**: 每个步骤都有完整的错误处理，测试时请关注错误输出

# 无影 SDK (JS/Node.js) 完整 API 参考 (第二部分：详细示例与高级特性)

---

## 目录

- [Model 便捷方法](#model-便捷方法)
- [流化会话详细 API](#流化会话详细-api)
- [调用选项详解](#调用选项详解)
- [完整使用示例](#完整使用示例)
- [FAQ](#faq)

---

## Model 便捷方法

### Agent 便捷方法

```typescript
// 在 Agent 对象上直接调用
async agentListSessions(agent: Agent, ctx: ExecutionContext): Promise<SessionList | null>
async agentCreateSession(agent: Agent, ctx: ExecutionContext): Promise<Session | null>
async agentListInstalledSkills(agent: Agent, ctx: ExecutionContext): Promise<InstalledSkill[]>

// 使用示例
const agent: Agent = /* ... */;
const ctx: ExecutionContext = {};
const sessions = await agentListSessions(agent, ctx);
```

### Session 便捷方法

```typescript
async sessionSendTextMessage(session: Session, ctx: ExecutionContext, content: string): Promise<Message | null>
async sessionSendTextMessageSync(session: Session, ctx: ExecutionContext, content: string, timeout?: number): Promise<SyncMessageResponse | null>
async sessionSendImageMessage(session: Session, ctx: ExecutionContext, imagePath: string): Promise<Message | null>
async sessionSendFileMessage(session: Session, ctx: ExecutionContext, filePath: string): Promise<Message | null>
async sessionGetHistory(session: Session, ctx: ExecutionContext): Promise<MessageList | null>
function sessionSubscribeEvent(session: Session, ctx: ExecutionContext, callback: (event: Event) => void): SubscriptionHandle

// 使用示例
const session: Session = /* ... */;
await sessionSendTextMessage(session, {}, "你好");
```

### InstalledSkill 便捷方法

```typescript
async skillEnable(skill: InstalledSkill, ctx: ExecutionContext): Promise<void>
async skillDisable(skill: InstalledSkill, ctx: ExecutionContext): Promise<void>

// 使用示例
const skill: InstalledSkill = /* ... */;
await skillEnable(skill, {});
```

---

## 流化会话详细 API

### AspStreamType 枚举

```typescript
enum AspStreamType {
  Desktop = 'desktop',         // 云电脑
  Application = 'application', // 云应用
}
```

### AspStreamStatus 枚举

```typescript
enum AspStreamStatus {
  Creating = 'creating',           // 创建中
  Connecting = 'connecting',       // 连接中
  Connected = 'connected',         // 已连接
  Disconnected = 'disconnected',   // 已断开
  Error = 'error',                 // 错误
}
```

### AspStreamEventType 枚举

```typescript
enum AspStreamEventType {
  OnTicketReady = 'onTicketReady',       // 票据准备就绪
  OnConnected = 'onConnected',           // 连接成功
  OnDisconnected = 'onDisconnected',     // 连接断开
  OnError = 'onError',                   // 发生错误
  OnStatusChanged = 'onStatusChanged',   // 状态变化
}
```

### AspManager 功能管理方法详解

#### 输入控制
- `enableInput(enabled): void` - 打开/关闭键鼠操作
- `enableKeyBoard(enabled): void` - 唤起和关闭键盘
- `setInputEnabled(enabled): void` - 设置输入是否启用
- `setTouchEnabled(enabled): void` - 设置触摸是否启用
- `openSoftKeyboard(open): void` - 打开/关闭软键盘

#### 音视频与剪贴板
- `setMicrophoneEnabled(enabled): void` - 设置麦克风是否启用
- `setClipboardEnabled(enabled): void` - 设置剪贴板是否启用

#### 显示控制
- `setResolution(width, height, degree?): void` - 设置分辨率和旋转（degree 为 0 或 90）
- `setMonitorsConfig(scale): void` - 设置缩放比（例如 200 表示 200%）
- `setGraphicConfig(mode): void` - 设置画质模式（'fluent' | 'high' | 'auto'）
- `setMouseMode(mode): void` - 设置鼠标模式

#### 文件传输
- `uploadFileAction(files, showDialog?): void` - 上传文件
- `downloadFileAction(showDialog?): void` - 下载文件
- `getFileTransformInfo(callback): void` - 监听文件传输能力及信息

#### 截图与诊断
- `getScreenshot(callback, immediate?): void` - 获取当前截图
- `startPingDiagnosis(params): void` - 检测网络状况
- `getDesktopIdleTime(callback): void` - 获取云电脑无操作时间

#### 通信
- `sendRuntimeMsg(msg, appId): void` - 发送消息给 Guest 内的应用
- `setUiParams(param): void` - 设置 UI 配置
- `customASPAction(action, data): void` - 调用 ASP API
- `refreshConnect(userInfo): void` - 断开后用新的连接信息重连

#### 事件订阅
- `addHandle(name, callback): void` - 注册事件监听
- `addConnectionListener(actionName, callback): void` - 监听连接事件
- `addClipboardListener(callback): void` - 监听剪贴板事件
- `addInputCallback(callback): void` - 获取输入事件

#### 通道通信
- `sendLyncMessage(channel, message): void` - Lync 通道发送消息
- `addLyncListener(channel, action, callback): void` - 监听 Lync 通道
- `sendDataChannelMessage(channel, message): void` - 数据通道发送消息
- `addDataChannelListener(channel, action, callback): void` - 监听数据通道

#### 其他
- `enableDataIsland(enable): void` - 显示/隐藏数据岛
- `setLocalConfig(action, enable, delay): void` - 设置 localConfig
- `setClipboardModule(action, data, extra?): void` - 剪贴板模块配置
- `setDpi(dpi): void` - 设置 DPI
- `stopConnection(): void` - 断开连接

---

## 调用选项详解

### WithAsync 函数

启用异步模式，操作完成后在微任务中调用回调函数。

```typescript
export type AsyncCallback = (result: unknown, err: Error | null) => void;

export function WithAsync(callback: AsyncCallback): CallOption
```

**特点：**
- 方法立即返回 null
- 回调在微任务队列中执行
- 用于不需要等待返回值的场景

**示例：**
```typescript
const result = await agentManager.sendTextMessage(
  {},
  { sessionID: 'xxx', content: 'hello' },
  WithAsync((msg, err) => {
    if (err) console.error(err);
    else console.log('Message sent:', msg?.id);
  })
);
console.log(result);  // null
```

### CallOptionsFrom 函数

从 CallOption 列表中提取异步回调函数（内部使用）。

```typescript
export function CallOptionsFrom(opts: CallOption[]): AsyncCallback | null
```

### executeWithCallback 函数

执行异步或同步调用（内部使用）。

```typescript
export async function executeWithCallback<T>(
  callback: AsyncCallback | null,
  fn: () => Promise<T>
): Promise<T | null>
```

---

## 完整使用示例

### 示例 1：基本的多 Agent 聊天

```typescript
import { Client, EventType } from 'wuying-sdk-nodejs';

async function chatExample() {
  const client = Client.create({
    authCode: 'user-auth-code',
  });

  try {
    // 构建 Manager
    const agentMgr = await client.buildAgentManager({});

    // 获取 Agent 列表
    const agentList = await agentMgr.listAgents({}, {
      pageNum: 1,
      pageSize: 20,
    });

    if (!agentList?.agents.length) {
      console.error('No agents available');
      return;
    }

    const agent = agentList.agents[0];
    console.log(`Using agent: ${agent.name}`);

    // 创建会话
    const session = await agentMgr.createSession({}, {
      agentID: agent.id,
    });

    if (!session) {
      console.error('Failed to create session');
      return;
    }

    console.log(`Session created: ${session.id}`);

    // 发送消息
    const msg = await agentMgr.sendTextMessage({}, {
      sessionID: session.id,
      content: 'What is AI?',
    });

    console.log(`Message sent: ${msg?.id}`);

    // 订阅事件
    const handle = agentMgr.subscribeEvent(
      {},
      {
        sessionID: session.id,
        eventTypes: [EventType.Message, EventType.StreamMessage],
      },
      (event) => {
        if (event.type === EventType.Message) {
          console.log('Message:', event.message?.content);
        } else if (event.type === EventType.StreamMessage) {
          console.log('Stream:', event.message?.content);
        }
      }
    );

    // 获取历史消息
    const history = await agentMgr.getSessionHistoryMessageList({}, {
      sessionID: session.id,
      pageSize: 10,
    });

    console.log(`History: ${history?.messages.length} messages`);

    // 清理
    handle.unsubscribe();
  } finally {
    await client.close();
  }
}

chatExample().catch(console.error);
```

### 示例 2：同步消息等待响应

```typescript
import { Client } from 'wuying-sdk-nodejs';

async function syncMessageExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const agentMgr = await client.buildAgentManager({});
    const agents = await agentMgr.listAgents({});
    const session = await agentMgr.createSession({}, {
      agentID: agents.agents[0].id,
    });

    // 发送消息并同步等待响应
    const response = await agentMgr.sendTextMessageWithSync({}, {
      sessionID: session.id,
      content: 'Calculate 2 + 2',
      timeoutSeconds: 30,
    });

    if (response) {
      console.log(`Round ID: ${response.roundID}`);
      response.messages.forEach((msg, i) => {
        console.log(`Message ${i}: ${msg.content}`);
      });
    }
  } finally {
    await client.close();
  }
}

syncMessageExample().catch(console.error);
```

### 示例 3：SingleAgentManager 快速开发

```typescript
import { Client } from 'wuying-sdk-nodejs';

async function singleAgentExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const sam = await client.buildSingleAgentManager({});

    const agent = sam.agent();
    console.log(`Agent: ${agent.name}`);
    console.log(`Group ID: ${sam.groupID()}`);
    console.log(`Conversation ID: ${sam.conversationID()}`);

    // 无需指定会话 ID，直接发送消息
    const msg = await sam.sendTextMessage({}, {
      content: 'Hello from single agent!',
    });

    console.log(`Sent: ${msg?.id}`);

    // 获取历史
    const history = await sam.getSessionHistoryMessageList({}, {
      pageSize: 5,
    });

    console.log(`Total messages: ${history?.total}`);
  } finally {
    await client.close();
  }
}

singleAgentExample().catch(console.error);
```

### 示例 4：技能管理

```typescript
import { Client } from 'wuying-sdk-nodejs';

async function skillExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const skillMgr = await client.buildSkillManager({});

    // 获取分类
    const categories = await skillMgr.listCategories({});
    console.log('Categories:', categories.map(c => c.categoryName));

    // 获取技能
    const skills = await skillMgr.listSkills({}, {
      pageSize: 20,
      pageNumber: 1,
    });
    console.log('Skills:', skills.map(s => s.skillName));

    // 获取已安装技能
    const installed = await skillMgr.listInstalledSkills({}, {
      desktopID: 'desktop-123',
      categoryID: 'cat-001',
    });

    console.log('Installed:', installed.map(s => s.skillName));

    // 启用技能
    if (installed.length > 0) {
      const skill = installed[0];
      await skillMgr.setSkillEnabled({}, {
        skillNames: [skill.skillName],
        enabled: true,
      });
      console.log(`Enabled: ${skill.skillName}`);
    }
  } finally {
    await client.close();
  }
}

skillExample().catch(console.error);
```

### 示例 5：流化会话（ASP）

```typescript
import {
  Client,
  AspStreamType,
  AspStreamEventType,
} from 'wuying-sdk-nodejs';

async function aspExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const aspMgr = await client.buildAspManager({});

    // 启动流化会话
    await aspMgr.startAspStream({}, {
      resourceId: 'desktop-resource-id',
      streamType: AspStreamType.Desktop,
      containerElementId: 'stream-container',
      width: '1920px',
      height: '1080px',
      openType: 'inline',
    });

    // 订阅事件
    const unsubscribe = aspMgr.onEvent((event) => {
      console.log('Event type:', event.type);
      
      if (event.type === AspStreamEventType.OnConnected) {
        console.log('Connected!');
        
        // 连接后可以进行操作
        aspMgr.setResolution(1920, 1080);
        aspMgr.setGraphicConfig('high');
      } else if (event.type === AspStreamEventType.OnError) {
        console.error('Error:', event.data);
      }
    });

    // 监听连接事件
    aspMgr.addConnectionListener('onConnected', (eventName, data) => {
      console.log('Connection event:', eventName, data);
    });

    // 获取截图
    aspMgr.getScreenshot((blob) => {
      console.log('Screenshot size:', blob.size);
    });

    // 启动网络诊断
    aspMgr.startPingDiagnosis({
      timeout: 5000,
      callback: (resourceId, response) => {
        console.log('Ping response:', response);
      },
    });

    // 60 秒后停止
    setTimeout(async () => {
      await aspMgr.stopAspStream();
      unsubscribe();
    }, 60000);
  } finally {
    await client.close();
  }
}

aspExample().catch(console.error);
```

### 示例 6：全局事件订阅

```typescript
import {
  Client,
  EventType,
  withEventTypes,
  withSessionIDs,
  withCallbackTimeout,
  withCustomFilter,
} from 'wuying-sdk-nodejs';

async function globalEventsExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    // 订阅所有消息事件
    const msgHandle = client.subscribeEvent(
      (event) => {
        console.log('Message:', event.message?.content);
      },
      withEventTypes(EventType.Message, EventType.StreamMessage),
      withCallbackTimeout(5000)
    );

    // 订阅特定会话的事件
    const sessionHandle = client.subscribeEvent(
      (event) => {
        console.log('Session event:', event.type);
      },
      withSessionIDs('session-1', 'session-2')
    );

    // 自定义过滤
    const customHandle = client.subscribeEvent(
      (event) => {
        console.log('Filtered event:', event);
      },
      withCustomFilter((event) => {
        // 只接收包含特定关键字的消息
        return event.message?.content?.includes('AI') ?? false;
      })
    );

    // 列出所有订阅
    const subs = client.listSubscriptions();
    console.log(`Active subscriptions: ${subs.length}`);

    // 清理
    msgHandle.unsubscribe();
    sessionHandle.unsubscribe();
    customHandle.unsubscribe();
  } finally {
    await client.close();
  }
}

globalEventsExample().catch(console.error);
```

### 示例 7：用户切换

```typescript
import { Client } from 'wuying-sdk-nodejs';

async function userSwitchExample() {
  const client = Client.create({ authCode: 'user1-code' });

  try {
    // 用户1：获取 Agent
    let agentMgr = await client.buildAgentManager({});
    let agents = await agentMgr.listAgents({});
    console.log('User1 agents:', agents?.agents.map(a => a.name));

    // 切换到用户2
    await client.switchUser({ authCode: 'user2-code' });

    // 需要重新构建 Manager（旧的引用失效）
    agentMgr = await client.buildAgentManager({});
    agents = await agentMgr.listAgents({});
    console.log('User2 agents:', agents?.agents.map(a => a.name));

    // 重新订阅事件（旧的订阅丢失）
    client.subscribeEvent((event) => {
      console.log('User2 event:', event.type);
    });
  } finally {
    await client.close();
  }
}

userSwitchExample().catch(console.error);
```

### 示例 8：异步调用模式

```typescript
import { Client, WithAsync } from 'wuying-sdk-nodejs';

async function asyncCallExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const agentMgr = await client.buildAgentManager({});

    // 异步模式：立即返回 null，结果通过回调传递
    const result = await agentMgr.listAgents(
      {},
      {},
      WithAsync((agents, err) => {
        if (err) {
          console.error('Failed:', err);
        } else {
          console.log('Success:', (agents as any)?.agents?.length);
        }
      })
    );

    console.log('Result:', result);  // null

    // 给回调时间执行
    await new Promise(resolve => setTimeout(resolve, 100));
  } finally {
    await client.close();
  }
}

asyncCallExample().catch(console.error);
```

### 示例 9：错误处理

```typescript
import {
  Client,
  TimeoutError,
  NetworkError,
  AuthError,
  BusinessError,
  isRetryable,
} from 'wuying-sdk-nodejs';

async function errorHandlingExample() {
  const client = Client.create({ authCode: 'invalid-code' });

  try {
    const agentMgr = await client.buildAgentManager({});
    const agents = await agentMgr.listAgents({});
  } catch (err) {
    if (err instanceof AuthError) {
      console.error('Authentication failed');
    } else if (err instanceof TimeoutError) {
      console.error('Request timeout');
    } else if (err instanceof NetworkError) {
      console.error('Network error');
    } else if (err instanceof BusinessError) {
      console.error('Business error:', err.businessCode);
    } else {
      console.error('Unknown error:', err);
    }

    // 判断是否可重试
    if (isRetryable(err)) {
      console.log('This error is retryable');
    }
  } finally {
    await client.close();
  }
}

errorHandlingExample().catch(console.error);
```

### 示例 10：模型便捷方法

```typescript
import { Client } from 'wuying-sdk-nodejs';
import {
  agentListSessions,
  sessionSendTextMessage,
  skillEnable,
} from 'wuying-sdk-nodejs';

async function modelMethodsExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const agentMgr = await client.buildAgentManager({});
    const agents = await agentMgr.listAgents({});
    const agent = agents.agents[0];

    // 使用 Agent 便捷方法
    const sessions = await agentListSessions(agent, {});
    console.log('Sessions:', sessions?.sessions.length);

    if (sessions && sessions.sessions.length > 0) {
      const session = sessions.sessions[0];

      // 使用 Session 便捷方法
      const msg = await sessionSendTextMessage(
        session,
        {},
        'Using model method!'
      );
      console.log('Sent:', msg?.id);
    }

    // 使用 InstalledSkill 便捷方法
    const skillMgr = await client.buildSkillManager({});
    const installed = await skillMgr.listInstalledSkills({}, {
      desktopID: 'desktop-id',
    });

    if (installed.length > 0) {
      await skillEnable(installed[0], {});
      console.log('Skill enabled');
    }
  } finally {
    await client.close();
  }
}

modelMethodsExample().catch(console.error);
```

---

## FAQ

### Q1: Client 是单例吗？
**A:** 是的。`Client.create()` 采用全局单例模式，全局只会创建一个 Client 实例。后续调用返回同一实例。

### Q2: 如何释放 Client 资源？
**A:** 使用 `close()` 彻底销毁（不可重用），或 `logout()` 仅清理状态（可重用）。

### Q3: SingleAgentManager 和 AgentManager 有什么区别？
**A:** 
- AgentManager：多 Agent、多会话管理，每次操作需指定 agentID 或 sessionID
- SingleAgentManager：单 Agent 快速开发，自动关联单个 Agent 和会话

### Q4: 如何实现异步调用？
**A:** 使用 `WithAsync()` 函数作为调用选项：
```typescript
manager.sendTextMessage(ctx, req, WithAsync((result, err) => {
  // 处理结果
}));
```

### Q5: 如何订阅特定会话的事件？
**A:** 使用 `agentManager.subscribeEvent()` 指定 sessionID，或全局 `client.subscribeEvent()` 配合 `withSessionIDs()` 过滤。

### Q6: 如何切换用户？
**A:** 使用 `client.switchUser()` 方法。切换后需要重新构建 Manager 实例和事件订阅。

### Q7: 哪些错误可以自动重试？
**A:** NetworkError、TimeoutError、RateLimitError、ServerError。使用 `isRetryable()` 判断。

### Q8: 如何获取 Agent 的在线状态？
**A:** `listAgents()` 会自动通过 OpenIM 订阅并返回 `onlineStatus` 字段（Online 或 Offline）。

### Q9: 同步消息的 roundID 是什么？
**A:** roundID 用于跟踪一轮对话。当 `sendTextMessageWithSync()` 返回时，会包含该轮次的所有消息。

### Q10: ASP 流化会话在哪个环境运行？
**A:** 仅支持浏览器环境。需要预先在 HTML 中加载 Wuying WebSDK。

---

## 相关文件位置

| 文件 | 路径 |
|------|------|
| Client | `/wuying-sdk-nodejs/src/client.ts` |
| AgentManager | `/wuying-sdk-nodejs/src/manager/agent-manager.ts` |
| SingleAgentManager | `/wuying-sdk-nodejs/src/manager/single-agent-manager.ts` |
| SkillManager | `/wuying-sdk-nodejs/src/manager/skill-manager.ts` |
| AspManager | `/wuying-sdk-nodejs/src/manager/asp-manager.ts` |
| 模型类型 | `/wuying-sdk-nodejs/src/model/*.ts` |
| 导出入口 | `/wuying-sdk-nodejs/src/index.ts` |
| Demo 示例 | `/wuying-sdk-nodejs/examples/main-multi-agent-demo.ts` |


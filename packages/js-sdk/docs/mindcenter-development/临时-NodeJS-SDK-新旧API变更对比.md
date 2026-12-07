# Node.js SDK 新旧 API 变更对比（临时评审版）

日期：2026-09-15。新版代码基准：`e593991`，分支 `feature/gateway-im-optimzie`。

用途：帮助调用方了解改了什么、如何迁移、哪些能力现在可以调试。旧版以本地 `master` 的接口和当前保留的 Legacy 实现为依据，不代表已核验线上所有发布版本。本文不替代 [13 号 API 合同](./13-公开接口合同-初始化Agent与Conversation.md)，不新增接口承诺。

## 1. 先看主要变化

| 维度 | 旧版 | 新版 | 调用方影响 |
| --- | --- | --- | --- |
| 初始化 | `Client.create({authCode}, config)` | 原入口保留，新增 `loginToken` 及配套身份字段 | 原 authCode 初始化不必改 |
| Agent 查询 | `AgentManager.listAgents` 查询旧 Agent | 旧逻辑改名 `ListAgentsOld`；`listAgents` 改为按 Runtime 查询 | **同名接口语义变化，不能直接升级后照旧调用** |
| 会话入口 | `AgentManager` 操作 Session | 新增 `ConversationManager` 操作 Conversation | 不是将 Session 类型简单改名 |
| 消息入口 | `AgentManager` / Session 便捷函数 | 集中到 `ConversationManager` | 请求标识改为 `conversationId` |
| 发送结果 | 旧 `Message`，同步等待返回 `roundID + messages` | 发送受理、内容流、Turn 执行结果分开 | 不再把发送成功当作执行完成 |
| 历史分页 | `lastMessageID + pageSize` | `beforePosition + limit` | 游标不能互换，位置为 int64 字符串 |
| 归档 | 旧 `dismissSession` 是解散 | 新增归档、取消归档 | 解散不等于归档，不能自动迁移映射 |
| 底层链路 | Legacy/OpenIM | 目标为新 IM/V2 → AgentGateway | 当前生产适配尚未完整接通 |

新普通异步方法使用 Promise 单结果通道，不接收旧 `WithAsync` 参数。`sendMessageStream` 是例外：同步返回异步可迭代句柄。旧方法继续保留原有回调语义；使用 `WithAsync` 时 Promise 返回 `null`，结果通过回调交付。

## 2. Client：兼容原初始化，增加 LoginToken

### 2.1 入参对比

```ts
// 旧版（继续支持）
const client = Client.create({ authCode }, { clientId });

// 新增方式；仍是同一个 Client，不是另一个登录接口
const client = Client.create(
  { loginToken, sessionId, endUserId, loginRegionId },
  { clientId },
);
```

| options 字段 | 旧版 | 新版规则 |
| --- | --- | --- |
| `authCode?: string` | 必填 | 无非空 loginToken 时必填，继续走换票逻辑 |
| `loginToken?: string` | 无 | 新增；非空时优先使用，不失败回退 authCode |
| `sessionId?: string` | 换票取得 | 直接传 loginToken 时必填；这是登录会话，不是业务 Conversation |
| `endUserId?: string` | 换票取得 | 直接传 loginToken 时必填，用于登录态管理 |
| `loginRegionId?: string` | 非原 ClientOptions 字段 | Runtime 查询配套字段；办公网络 ID 登录场景需要，不用桌面地域代替 |

返回仍为 `Client`，不是 Promise；`await Client.create(...)` 不会等待鉴权完成。新业务方法等待所需登录态。直接导入 LoginToken 只做本地字段校验，其有效性由后续服务调用验证。

### 2.2 Manager 与资源释放

| 接口 | 返回 | 变化 |
| --- | --- | --- |
| `buildAgentManager(ctx)` | `Promise<AgentManager>` | 保留 |
| `buildConversationManager(ctx)` | `Promise<ConversationManager>` | 新增；不增加 RuntimeManager |
| `close()` | `Promise<void>` | 继续用于资源释放，不删除会话或取消远端 Turn |

`Client.create` 仍有单例约束；切换身份先 close，再创建。旧凭据辅助入口继续保留，不要求调用方迁移为新鉴权 Manager。

## 3. Agent：旧列表保留，新列表改为 Runtime 维度

以下方法均属于 `AgentManager`，第一个参数均为 `ctx: ExecutionContext`。

| 接口 | 旧请求 / 返回 | 新请求 / 返回 | 迁移说明 |
| --- | --- | --- | --- |
| 旧列表 | `listAgents(ctx, req?, ...opts)` → `Promise<AgentList \| null>` | `ListAgentsOld(ctx, req?, ...opts)`，其余不变 | 保持旧业务时只改方法名，注意大写 L |
| 新列表 | 无等价接口 | `listAgents(ctx, {runtimeId})` → `Promise<RuntimeAgentList>` | 选择 Runtime 后查询其 Agent；不返回旧 Agent 模型 |
| 模型列表 | 本次未建立旧同义入口 | `listAgentModels(ctx, {runtimeId})` → `Promise<RuntimeModelList>` | 供后续会话模型配置；模型与 Agent 关联仍待确认 |
| Runtime 列表 | 无本次新合同的对应接口 | `listRuntime`：计划提供，**暂无可用签名/实现** | 等待 ListRuntimeData 协议，不用占位调用 |

旧列表请求仍为：`pageNum?、pageSize?、keyword?、agentPlatform?、queryFotaUpdate?`；返回 `{agents: Agent[], total: number}`。

新版测试模型：

```ts
interface RuntimeAgent { agentId: string; runtimeId: string; name: string }
interface RuntimeModel { modelId: string; name: string }
interface RuntimeAgentList {
  runtimeId: string;
  schemaVersion: string;
  dataVersion: string; // int64 十进制字符串
  agents: RuntimeAgent[];
  requestId?: string;
}
// RuntimeModelList 外层字段相同，以 models: RuntimeModel[] 替代 agents。
```

新列表没有 `keyword/pageNum/total`，不能把旧 Agent 的在线状态、IM 标识等直接套入新模型。`listAgents` 与 `listAgentModels` 目标均使用 GetRuntimeData，分别查询 `agent.list` 与 `agent.models`；SDK 内部注入登录凭据，不让调用方每次传 Token。不在新查询失败时自动回退旧接口。

## 4. Conversation：新增独立入口，Legacy Session 保留

### 4.1 基础接口对照

旧列为 `AgentManager` 方法，新列为 `ConversationManager` 方法。以下省略首个公共参数 `ctx`。

| 能力 | 旧接口及请求 | 新接口及请求 | 新返回 / 关键差异 |
| --- | --- | --- | --- |
| 创建 | `createSession({agentID})` → `Session \| null` | `createConversation({runtimeId, agentId, name, clientRequestId?, config?})` | `CreateConversationResult`；创建受理不代表可发送；当前传 config 会在创建前明确拒绝 |
| 列表 | `listSessions({agentID?, offset?, count?, keyword?})` → `{sessions,total} \| null` | `listConversations({archive?})` | `ConversationSummary[]`；archive 为 active/archived/all，默认 active；不提供旧分页/搜索参数 |
| 详情 | 本次旧 Session 对照中无同名独立入口 | `getConversation({conversationId})` | `ConversationSummary \| undefined`；本地无投影不证明远端已删除 |
| 配置修改 | 无本次新合同的直接对应入口 | `updateConversation({conversationId, config})` | `void`；目前仅 modelId / permissionPreset，不包含重命名 |
| 配置查询 | 无本次新合同的直接对应入口 | `getConversationConfig({conversationId})` | `ConversationConfig`；失败不能用空对象冒充成功 |
| 归档 | **不是** dismissSession | `archiveConversation({conversationId})` | `void`；修改当前用户归档状态，不删除消息、不取消执行 |
| 取消归档 | 无对应新合同入口 | `unarchiveConversation({conversationId})` | `void`；恢复当前用户未归档状态 |
| 解散/删除 | `dismissSession({sessionID})` → `boolean \| null` | 本期不提供 Conversation 删除、关闭、清理 | 旧方法保留，只用于旧链路 |

表中新方法返回值均包装为 Promise。

### 4.2 新的核心模型

```ts
type PermissionPreset = 'ask' | 'approve-for-me' | 'full-access';
interface ConversationConfig {
  modelId?: string;
  permissionPreset?: PermissionPreset;
}
interface CreateConversationResult {
  conversationId: string;
  canonicalConversationId: string;
  linkState: 'pending_ag_binding' | 'active' | 'suspended' | 'dismissed';
  effectiveState: 'pending_ag_binding' | 'active' | 'master_offline' | 'suspended' | 'dismissed';
  provisionState: 'pending' | 'succeeded' | 'failed';
  provisionFailureCode: string;
}
interface ConversationSummary extends CreateConversationResult {
  name: string;
  canSend: boolean;
  isArchived: boolean;
  isPinned: boolean;
  unreadCount: string;    // int64
  lastActivityAt: string; // epoch 毫秒，int64
}
```

迁移时不要直接把 `Session.id/groupId/conversationId` 填入新请求。新的 `conversationId` 是业务调用标识，与 `canonicalConversationId`、登录 `sessionId` 均不可互换；真实身份映射仍待适配。旧 Session 类型、便捷方法保留，不自动变成新 Conversation 的别名。

审批模式是会话配置，不是 Client 身份鉴权。单次工具审批请求与回复属于另一业务能力，当前暂停扩展。

## 5. 消息：从 Session 消息迁移为 Conversation + Turn

### 5.1 六个新接口与旧接口对照

旧方法属于 `AgentManager`，新方法属于 `ConversationManager`；表中省略 `ctx`。

| 能力 | 旧版 | 新版 | 主要变化 |
| --- | --- | --- | --- |
| 发送文本 | `sendTextMessage({sessionID, content}, ...opts)` → `Promise<Message \| null>` | `sendMessage({conversationId, content, clientMessageId?, targetAgentId?})` → `Promise<SendConversationMessageResult>` | 返回发送状态，不是完整展示消息或最终回复 |
| 等待并消费响应 | `sendTextMessageWithSync({sessionID, content, timeoutSeconds?}, ...opts)` → `Promise<{roundID,messages} \| null>` | `sendMessageStream(ctx, 同sendMessage请求)` → `ConversationMessageStream` | 同步返回句柄；分离受理、流消费、执行结果，不返回旧 roundID 模型 |
| 历史 | `getSessionHistoryMessageList({sessionID, pageSize?, lastMessageID?}, ...opts)` | `listMessages({conversationId, limit?, beforePosition?})` → `Promise<ConversationMessagePage>` | limit 默认50、1..100；取更早一页，页内升序；没有 total |
| 详情 | 本次旧 Session 对照中无同名独立入口 | `getMessageDetail({conversationId, messageId})` → `Promise<ConversationMessageDetail \| undefined>` | 返回 message、items、complete；当前只有文本 Item |
| 事件订阅 | `subscribeEvent(ctx, {sessionID, eventTypes?}, callback, ...opts)` → `EventHandle` | `subscribeConversation(ctx, {conversationId}, listener)` → `Promise<ConversationSubscription>` | 建立订阅需要 await；事件模型变化，无 eventTypes 参数；两者均有 unsubscribe |
| 取消执行 | 本次旧接口对照中无对应 Turn 入口 | `cancelTurn({conversationId, turnId})` → `Promise<{conversationId,turnId,status}>` | status 为 requested/cancelled/already_finished；requested 不证明已停止 |

旧历史返回包含 `messages/total/pageSize/lastMessageID/hasMore`；新历史返回 `messages/hasMore/nextBeforePosition?`。旧 `lastMessageID` 不能直接作为新 `beforePosition`。

### 5.2 发送、消息与执行结果分别是什么

```ts
interface SendConversationMessageResult {
  conversationId: string;
  clientMessageId: string;
  sendState: 'processing' | 'sent' | 'unconfirmed' | 'failed';
  messageId?: string;
  turnId?: string;
}
interface ConversationMessage {
  conversationId: string; messageId: string; clientMessageId: string;
  turnId?: string;
  role: 'user' | 'assistant';
  contentType: 'text'; content: string;
  status: 'streaming' | 'completed' | 'cancelled' | 'failed';
  position: string; createdAt: string; // int64；时间为 epoch 毫秒
}
interface ConversationMessagePage {
  messages: ConversationMessage[];
  hasMore: boolean;
  nextBeforePosition?: string;
}
interface ConversationMessageDetail {
  message: ConversationMessage;
  items: Array<{
    itemId: string; turnId: string; messageId: string;
    kind: 'text'; content: string;
    status: ConversationMessage['status']; position: string;
  }>;
  complete: boolean;
}
```

`clientMessageId` 用于同次发送重试关联；省略时 SDK 生成，重试应复用，不能因超时就换 ID。`messageId` 是消息标识，`turnId` 是执行轮次标识；不能互相替代。`sent` 不代表 Turn 完成。

### 5.3 新流式用法

```ts
const conversations = await client.buildConversationManager({});
const stream = conversations.sendMessageStream(
  { timeout: 120_000 },
  { conversationId, content: '你好' },
);
const accepted = await stream.accepted; // 已确认 messageId / turnId，不是执行完成
const contentByMessage = new Map<string, string>();
for await (const chunk of stream) {
  if (chunk.kind !== 'text') continue;
  const previous = contentByMessage.get(chunk.streamMessageId) ?? '';
  contentByMessage.set(
    chunk.streamMessageId,
    chunk.replace === true ? chunk.content : previous + chunk.delta,
  );
}
const turn = await stream.result; // 权威 Turn 结果，不是累计文本
// 需要主动取消执行时，调用 stream.cancel()，或独立的 cancelTurn。
```

| 流句柄成员 | 语义 |
| --- | --- |
| `accepted` | Promise；在发送结果基础上要求 messageId、turnId 已确认；未确认状态不能冒充成功 |
| `AsyncIterable` | 文本 delta 追加、replace 快照覆盖、messageStart/messageEnd 生命周期；按 streamMessageId 归组 |
| `result` | Promise；返回 conversationId/turnId/messageId、completed 或 cancelled 状态、可选 outcome/errorCode；执行错误 reject，interrupt 不解释成正常完成 |
| `cancel()` | `Promise<void>`；请求底层取消，最终状态仍以 Turn 为准 |

普通订阅事件为 `message.updated`、`message.delta`、`turn.completed`、`turn.cancelled`、`turn.failed`、`subscription.closed`，不再是旧 Event 类型。订阅仅覆盖后续事件，历史另查。

取消订阅、退出 for-await 或中断等待不等于取消执行。提前退出流消费时，未完成 result 会拒绝，调用方需处理错误。测试版流默认总时限30秒，可由 ctx.timeout 调整；缓冲有界，溢出明确失败，不承诺断线恢复。完整工具、推理和原始帧合同尚未完成。

## 6. 图片、文件及其他旧能力怎么办

| 旧能力 | 当前处理 | 新版对应计划 |
| --- | --- | --- |
| `sendImageMessage({sessionID,imagePath})` / `sessionSendImageMessage` | 保留旧链路 | Conversation 图片接口未完成；暂停扩展 |
| `sendFileMessage({sessionID,filePath,fileName?})` / `sessionSendFileMessage` | 保留旧链路 | Conversation 文件接口未完成；暂停扩展 |
| `sendMergerMessage({sessionID,title,summaries})` | 保留；现有逻辑格式化文本发送 | 不宣称已有新的转发/合并消息接口 |
| `sendCompositeMessage({sessionID,title,texts?,imagePaths?,filePaths?})` | 保留；当前实现拼接文本及路径说明，不能据名称认定上传了附件 | 不自动映射为新多模态消息 |
| 单次工具审批回复、附件暂存/提交/预览 | 本文不补造旧对应 API | 待继续评审，当前暂停 |
| 其他积分、技能、桌面等旧接口 | 未列入此次改造不代表删除 | 不在本临时文档展开 |

## 7. 当前可以交付调试到哪一步

| 能力 | 当前状态 | 调用方应如何理解 |
| --- | --- | --- |
| Client authCode / LoginToken | 已实现；authCode 换票有真实验证 | 不存在 MockClient；LoginToken 导入不是服务端验证通过 |
| 新 Agent / Model 查询 | 已有公开接口和业务模拟 | GetRuntimeData HTTP 封装已实现，但真实 Payload decoder 未配置；live 不返回虚构成功数据 |
| listRuntime | 未实现 | 不能调用占位接口 |
| Conversation 七个基础接口 | 上层实现及业务模拟已具备 | 生产 V2 装配、身份映射、配置响应待接通；初始 config 不支持 |
| Conversation 六个文本消息接口 | 上层实现、业务模拟、流式测试已具备 | 真实 message adapter 尚未装配；不是已完成 Gateway 生产联调 |
| 图片/文件/单次审批 | 未完成 | 不属于本次可调试的新业务实现 |

业务模拟使用同一个正式 Client：

```ts
const client = Client.create(
  { authCode }, // 仍需真实、有效的登录凭据
  { clientId, businessDataMode: 'mock' },
);
```

`businessDataMode` 默认 live；mock 只替换新业务下游，不替换身份鉴权，不自动模拟旧接口。不要将测试模型与真实业务数据混用。本文反映本地已提交代码，不声明 npm 正式版本已发布。

## 8. 调用方迁移检查单

1. 暂留旧业务：原 listAgents 改为 `ListAgentsOld`，其余 Legacy 调用按原语义保留。
2. 切换新业务：取得 runtimeId，再调用新 listAgents；不能继续把旧 Agent 对象当新 RuntimeAgent。
3. 通过 ConversationManager 创建、查询业务会话；不要复用旧 Session/group 标识。
4. 调整返回模型和分页，移除新接口调用中的 WithAsync 参数。
5. 消费流时区分 accepted、内容块、Turn result；覆盖快照不重复追加，超时不等于远端取消。
6. 等真实适配和未冻结合同补齐后再做生产验收，不能仅凭业务模拟通过判定旧链路已被完整替换。

### 核对来源

- [13 号 API 合同](./13-公开接口合同-初始化Agent与Conversation.md)
- [11 号下游实现方案](./11-逐模块方案评审结论.md)
- [Client](../../src/client.ts)、[AgentManager](../../src/manager/agent-manager.ts)、[ConversationManager](../../src/manager/conversation-manager.ts)
- Conversation 模型（历史路径：`../../src/model/conversation.ts`）、消息模型（历史路径：`../../src/model/conversation-message.ts`）、[Runtime Agent 模型](../../src/model/runtime-agent.ts)
- 旧版对照：本地 master 的 src/client.ts、src/manager/agent-manager.ts；当时保留的 Session 便捷函数（历史路径：`../../src/model/session.ts`，已退役）。

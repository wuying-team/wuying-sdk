# JS 新版交互接入

JS 只公开 `@wuying-team/wuying-sdk` 根入口。不需要初始化或导入 IM 子包。
业务流程为：登录 → 选择 Runtime/Agent → 创建或选择 Conversation → 订阅 → 发送 → 根据 Turn 判断结果。
Gateway 拥有会话与执行事实，SDK 负责同步和投影；云实例 ID、旧 IM 群 ID 不能替代 Conversation ID。

## 初始化与选择

```ts
import { Client } from '@wuying-team/wuying-sdk';
const client = Client.create({ loginToken, sessionId, endUserId });
const ctx = { timeout: 30_000 };
const runtimesAPI = await client.buildRuntimeManager(ctx);
const agents = await client.buildAgentManager(ctx);
const conversations = await client.buildConversationManager(ctx);
const resources = await client.buildAttachmentManager(ctx);
const runtimes = await runtimesAPI.listRuntimes(ctx);
// UI 展示 runtimes.data，同时处理 runtimes.projection 的 phase/coverage。
// 用户明确选择 runtimeId 后再查询 Agent，不能默认取列表第一项。
const candidates = await agents.listAgents(ctx, { runtimeId });
const ref = await conversations.createConversation(ctx, {
  runtimeId, agentId, mode: 'single', name: '新会话',
});
// 已有会话使用 listConversations 返回的 runtimeId + conversationId，不重复创建。
```

新 IM 业务依赖可写的持久化 IndexedDB。浏览器需要允许访问本地存储；Node 运行时须由接入方
提供兼容的持久化 IndexedDB 实现；SDK 当前不附带生产级 Node 持久化适配器。支持范围为 Node
`>=22.12.0`，默认提供全局 WebSocket、crypto.randomUUID、crypto.subtle 和 structuredClone；升级 Node 不会补齐 IndexedDB。
详细前提见 [API V3 §1.1](NodeJS-SDK-API-V3.md#11-先确认运行环境)。测试中的 fake-indexeddb 不能当作生产存储。
`Client.create` 是同身份单例，不接受以另一身份复用；退出账号时关闭 Client 后重新构造。

## 历史、订阅与发送

`listMessages` 返回 `Snapshot<Page<Message>>`。使用 `data.items` 渲染，使用 `data.nextCursor`
继续分页；保留 projection，partial/stale 不表示服务端历史为空。实时订阅返回的是快照，不能直接追加整个列表。

```ts
const history = await conversations.listMessages(ctx, { ...ref, limit: 50 });
const subscription = await conversations.subscribeMessages(ctx, ref, {
  onSnapshot(snapshot) { renderMessages(snapshot); },
  onError(error) { showError(error); },
});
try {
  const completion = await conversations.sendMessageAndWait(
    { timeout: 120_000 }, { ...ref, text: '你好' },
  );
  // accepted 仅为受理凭据。turn.state 才是 completed/cancelled/interrupted。
  showTurn(completion.turn);
} finally {
  subscription.unsubscribe();
}
```

`sendMessageAndWait` 复用已有流式同步 owner，主动消费更新以避免只等待结果时队列积压，
不保留第二份消息历史。该便捷方法仅在终态后返回 accepted；需要提前保存受理标识以恢复等待时，使用下面的 stream.accepted。执行失败会以 `BUSINESS_REJECTED` 拒绝，取消/中断终态仍需调用方区分。
仅需受理凭据可用 `sendMessage`；需要增量展示可用以下流式流程：

```ts
const stream = conversations.sendMessageStream({ timeout: 120_000 }, { ...ref, text });
// 尽早注册两个 Promise 的错误处理，避免独立回执/结果发生未处理拒绝。
const completion = Promise.all([stream.accepted, stream.result]);
void completion.catch(() => {});
for await (const chunk of stream) {
  // 区分 message/text.delta/text.replace/turn；replace 是替换而不是追加。
  renderChunk(chunk);
}
const [accepted, turn] = await completion;
showTurn(turn);
```

AbortSignal、超时和退出迭代只结束本地等待，不隐式取消远端执行。
主动停止使用 `stream.cancel(ctx)` 或 `cancelTurn(ctx, { ...ref, turnId })`，并继续确认终态。
`outcome: unknown` 不能据此重发；通过受理 ID、消息/Turn 查询与订阅恢复确认，避免重复执行。

## 模型、附件和交互

模型列表来自 `agents.listAgentModels(ctx, { runtimeId, agentId })`。新会话模型配置使用：

```ts
await conversations.setConversationConfigOption(ctx, { ...ref, optionId: 'model', value: modelId });
const config = await conversations.getConversationConfig(ctx, ref);
// 回执不证明模型已生效；读取/订阅 application、desired、applied，明确展示 pending/failed。
const staged = await resources.stageAttachment(ctx, { ...ref, file, name: file.name });
await conversations.sendMessageAndWait({ timeout: 120_000 }, {
  ...ref, text: '分析附件', attachmentIds: [staged.attachmentId],
});
```

会话模型选择使用 `ConversationManager.setConversationConfigOption` 的 `model` 选项；旧 Channel Group 模型写入入口已移除。
附件必须先成功暂存，不用本地路径冒充 attachmentId。云 Skill 安装保持独立。

审批和问题通过 `subscribeInteractions(ctx, ref, observer)` 获取；按 kind 显示 permission 或 question，
使用当前快照的 `writeVersion` 作为 `expectedVersion`，分别调用 `respondPermission` 或
`respondQuestion`。不能把 unknown/过期状态当作自动批准，也不能重复回复来掩盖未知结果。
回复后的 pending 需要继续同步确认；切换会话时释放消息、交互和配置订阅。

最后由创建 Client 的调用方执行 `await client.close()`。共享 Client 的子组件只释放自己的订阅。
源码仓库及 release 目录中的完整可类型检查组合示例见 `examples/conversation-workflow.mts`（npm 包仅附本指南）；它接收调用方明确的选择，保留投影元数据，
在发送成功或失败后都释放本次消息订阅，不自动重试、不关闭共享 Client。

## 本次合同与验证边界

新增 `sendMessageAndWait` 和 `MessageCompletion`，其余新版方法保持原协议、数据库、恢复、权限和生命周期所有权。
清理无引用的旧 proto、旧 OpenIM 示例配置、旧路由能力名及旧 IM 错误枚举；后两项属于此前批准的 Legacy 退役范围。
不恢复旧 SingleAgent 自动选取、旧群解散、旧消息合并等行为；对照见 [退役与迁移](JS-OpenIM退役与迁移.md)。
不新增逐 Token、正文或凭据日志；使用原有请求/Turn 关联日志定位执行，等待层不构造新执行状态或采集链路。
本地测试覆盖受理与终态分离、错误/取消传播、无自动重发/远端取消和订阅释放；不代表真实 IM/Gateway 在线验收。

# Web 六项接入能力：JS SDK 使用与验收

适用于本次源码构建的 `@wuying-team/wuying-sdk`，统一使用根 Client。现有发行 ZIP 不会自动获得这些接口。本文区分代码实现、真实测试通过和上游未开放能力，不将接口声明算作验收。

```ts
import { Client } from '@wuying-team/wuying-sdk';
const client = Client.create({ loginToken, sessionId, endUserId }, { clientId: 'sdk-client' });
const runtimesAPI = await client.buildRuntimeManager({});
const agents = await client.buildAgentManager({});
const conversations = await client.buildConversationManager({});
const resources = await client.buildAttachmentManager({});
// 退出账号时关闭 Client。LoginToken/IM Token 不进入应用日志或浏览器持久存储。
```

`Snapshot<T>` 的业务数据在 `data`；`projection` 描述副本状态。账号隔离为 tenantId + userId，runtimeId/安装代用于来源、路由和查询过滤，不能把另一个 Runtime 的 Agent 用于当前请求。Int64 为十进制字符串，时间为 epoch 毫秒，耗时为毫秒。

## 六份需求的对应入口

| 输入文档 | 本次对应入口 | 当前限制 |
|---|---|---|
| 提问卡片 | `list/subscribeInteractions`、`refreshPendingInteractions`、`respondQuestion`、`respondPermission` | Store 拥有生命周期；Hub/恢复查询提供详情。每题暂时最多一个选项或一段文本，`maxSelections=1`、`allowTextWithSelection=false`；不截断多选值 |
| 会话操作栏 | `getConversationHeaderMetadata`、`setConversationPinned`、`renameConversation`、`archive/unarchiveConversation`、`getMemberSnapshot`、`listMemberCandidates`、成员增改删、`getCommandReceipt / subscribeCommandReceipt` | 不复制 Shell 的主 Agent 路由；应用状态没有事实时为 unknown。定时会话不能归档；无原子置顶拖拽重排 API |
| Composer | `getComposerCapabilities`、`getAgentModelCatalog`、配置项写入、`inputParts`、`clientCommandId`、命令回执、`steerTurn`、执行目录/精确取消、草稿附件、工作区 | 技能/MCP 资源生产目录和持久选择、知识授权引用、语音/插件尚未接入公开远端协议，不应启用相应控件 |
| 会话列表 | `list/subscribeConversationGroups`、`list/subscribeSidebarConversations`、`listConversations` 的 pin/order 筛选、`Conversation.presentation` | 当前是已同步用户副本上的筛选与分页，非全账号服务端索引；partial 数量不得称总量。目录按输入变动去重通知，非逐 token 刷新 |
| 首页 | `listAgents`、`Agent.presentation`、`listExperts`、扩展建群返回 | 产品 ID 来自 slug/productId，不按名称猜；未知产品保留未知。专家绑定由当前 primary 作用域解析，不拿“第一个专家/Agent”代替 |
| 历史消息渲染 | `getMessagePresentation`、类型化过程、独立 answer/process coverage、真实 timing、活动 scope | 缓存无完整证明为 partial；refresh 请求 Gateway 的授权消息 span。未知活动不绑定最后一条气泡；不公开内部 reasoning/context |

技能/MCP 的目录与选择目前依赖受信 Host 的 capability binding / 授权域，不能把受信 stdio 方法直接加入 IM 白名单来冒充 Web 支持。通用资源选择设计已移除；知识下载不等于获权知识引用，不能用下载 URL 或拼接 Prompt 替代。上述缺口仍需要 Gateway/Host 的公共资源合同与真实端到端验收，不能宣称六份需求全部完成。

## 目录、首页与侧栏

```ts
const runtimes = await runtimesAPI.listRuntimes({});
const catalog = await agents.listAgents({}, { runtimeId });
const experts = await agents.listExperts({}, { runtimeId, primaryAgentId });
const modelCatalog = await agents.getAgentModelCatalog({}, {
  runtimeId, agentId, consistency: 'refresh',
});
const groups = await conversations.listConversationGroups({}, {
  dimension: 'computer', pin: 'unpinned', titleQuery: '', limit: 10,
});
const rows = await conversations.listSidebarConversations({}, {
  group: { dimension: 'computer', groupKey: groups.data.items[0].groupKey }, limit: 20,
});
const pinned = await conversations.listConversations({}, { pin: 'pinned', order: 'pinned' });
```

仅传实际选中的 groupKey，不解析其私有结构。没有 environmentId 的电脑组使用 Runtime 来源，不能据此声称已经识别物理电脑。Agent 维度有普通产品、群聊、未知三类，特殊组由 kind 表达，不靠中文标题匹配。`groupSearch` 与 `specialLabelMatches` 为 OR；`titleQuery` 先筛会话再分组。游标绑定账号来源代际、查询和分组；更换条件应清空游标，不重用另一组游标。`countAccuracy=partial`、coverage=partial 都不代表已经查全。不得显示误导性的“总共 N 条”。

Agent 目录直接返回可调用的 agentId；同类型的不同实例分别保留。不再提供独立的产品聚合接口。模型默认只采用唯一明确声明；refresh 模型 revision 是只读快照指纹，不是配置 CAS。`getHostCapabilities` 中未协商的能力按 reasonCode 保持不可用，不授予浏览器原生文件、剪贴板或插件权限。

### 专家领域目录（2026-10-18 兼容新增）

```ts
const snapshot = await agents.getExpertDirectory({}, { runtimeId, primaryAgentId });
const directory = snapshot.data;
// 仍须检查 snapshot.projection.phase === 'ready' 及当前账号/Runtime 代次。
// directory.complete 只证明这次专家查询完整，不证明消息副本完整。
const selectable = directory.complete
  ? directory.experts.filter(expert => expert.status === 'available' && expert.capabilities.privateChat.supported)
  : [];
```

返回 `ExpertDirectory` 包含 `runtimeId`、`primaryAgentId`、`experts` 和 `complete`。
新增接口不改变原 `listExperts` 数组返回、任何现有 API 或全局 `projection` 语义。
`data.complete=true` 可以与 `projection.coverage=partial` 同时出现：前者针对本次授权专家领域查询，后者针对消息/历史副本，消费者不得互相替代。

该查询先读取 Gateway 授权的未分页 inventory，再按 primary 的 catalog、环境和 type 调用 `schemaVersion=1` 的 profileResolution。最多解析 128 个不同 profile；超限返回 `UNSUPPORTED`。primary 不唯一返回 `CONFLICT`；范围、schema、重复/外来 profile、未知状态或 available 路由与 inventory 不一致返回 `PROTOCOL_ERROR`；漏掉请求 profile 时返回 `complete=false`。完整结果允许包含 disabled/missing 等不可执行项，其能力为不支持。已请求 Profile 的 available 映射若与首次 inventory 不一致则拒绝；complete 不是跨两次读取的原子快照，也不保证新增 Profile 已被发现，账号撤销沿用原查询栅栏。

调用方还须按精确身份关联产品绑定事实，检查对应私聊/群成员能力，并在执行前重新读取；名称、模板展示信息和目录完整性均不授予执行权限。该接口不修改全局目录或消息副本，不直接修复消息身份/回答完整性提示，也不证明专家后端执行成功。

## 建群、成员映射与操作

```ts
const created = await conversations.createConversation({}, {
  runtimeId, mode: 'group', name: '协作测试', coordinatorAgentId: primaryAgentId,
  members: [
    { agentId: workerAgentId, displayName: '审阅者', clientMemberKey: 'review',
      modelId, responsibility: { mode: 'override', text: '负责审阅' } },
    { agentId: workerAgentId, displayName: '审阅者', clientMemberKey: 'verify' },
  ],
}, { mutationId: 'create-group-unique-id' });
// 同一 ACP 可出现两次。不能按昵称、返回顺序或 agentId 猜 memberId。
if (created.mappingState !== 'complete') throw new Error('等待成员映射确认，不能重复建群');
const ref = { runtimeId: created.runtimeId, conversationId: created.conversationId };
const roster = await conversations.getMemberSnapshot({}, { ...ref, consistency: 'refresh' });
const mapping = created.memberMappings!.find(m => m.clientMemberKey === 'review');
if (!mapping) throw new Error('缺少 review 成员映射');
const member = roster.data.members.find(m => m.memberId === mapping.memberId)!;
await conversations.updateMember({}, {
  ...ref, memberId: member.memberId, expectedVersion: member.writeVersion!,
  responsibility: { mode: 'inherit' },
}, { mutationId: 'member-change-unique-id' });
await conversations.setConversationPinned({}, { ...ref, pinned: true }, { mutationId: 'pin-unique-id' });
```

成员配置变化后必须重新读取 writeVersion；revision/模型指纹不能替代。协调者不可删除/改职责，native Profile 配置受其 owner 管理。创建 `members: []` 表示只有协调者；主实例必须明确且当前可用。只有传 clientMemberKey 的请求才扩展返回映射；缺失映射返回 unknown，不从同名/数组位置补造。修改职责省略不改，inherit 清除群覆盖；配置 desired 不证明 Provider applied。

命令成功和 Store 同步完成是不同时间点。置顶/归档/改名应通过原观察接口或读回确认，不把紧接命令的旧缓存当成失败。Gateway 的置顶写入现已经过原 Store Outbox 事务路径，Outbox 失败会回滚写入；远端副本写入仍受 sync_source 防回环门禁保护。

同一个仍存活的Client若收到原 `sendMessage` 的Relay迟到响应，SDK仅在原requestId、认证Scope、机器发送方、原Target对象与消息连接均一致时，验证JSON-RPC及受理身份并保留精简messageId/turnId引用。原操作后台只读对账可消费该回执，不重发正文；超过调用方等待期限的原失败不会被改写。原Runtime Scope/Target撤销、重连替换、Client关闭、错误发送方或不完整响应均不能建立成功。该恢复覆盖实际收到的原发送受理回执及 conversation.create 的原会话创建回执，不覆盖丢失响应、冷进程本地操作日志缺席、其他命令或完整执行终态。创建回执必须匹配原请求预生成的 conversation.id；仅保留会话引用和有界成员映射，原 clientMemberKey 之外的成员不进入映射，重复/冲突、超长 ID、超量成员及错误会话 ID 均拒绝恢复。恢复不重发创建，也不能恢复已经撤销 Scope 或已经返回的失败调用。缓存沿用原1000条pending请求上限，每条仅保存有界受理ID及原Owner引用；没有新增持久化事实源。既有原操作日志及命令回执保留原key/trace，可定位恢复结果；没有新增正文、逐Token或SLS日志。


`listMembers / subscribeMembers` 默认排除已移除成员；`includeRemoved: true` 保留已同步的 Store 成员 tombstone，返回 `status: removed`，所有编辑和移除能力均不可用。这只表示当前授权副本中已收到的历史，不能据此宣称全量成员审计日志；删除会话仍隐藏其所有成员。`getMemberSnapshot` 继续只返回当前活动 roster，不能拿它代替历史目录。

## 发送、命令回执与执行控制

```ts
const clientCommandId = crypto.randomUUID(); // 发起前由 Web 保存
const accepted = await conversations.sendMessage({}, {
  ...ref, text: '请协作审阅', clientCommandId,
  inputParts: [
    { kind: 'memberMention', memberId: reviewerMemberId },
    { kind: 'text', text: '请协作审阅' },
  ],
});
const receipt = await conversations.getCommandReceipt({}, { runtimeId, clientCommandId });
const stream = conversations.sendMessageStream({ timeout: 120_000 }, {
  ...ref, text: '请解释方案', clientCommandId: crypto.randomUUID(),
});
for await (const chunk of stream) {
  // message 是按 messageId 合并的快照，不是追加一条新消息；同一快照可随 Turn 状态重复出现。
}
const executions = await conversations.listActiveExecutions({}, ref);
const target = executions.data.executions.find(e => e.cancel.supported);
if (target) await conversations.cancelExecution({}, {
  ...ref, executionId: target.executionId, expectedVersion: target.revision,
});
```

`inputParts` 目前支持有序 text/memberMention/attachment；text 片段拼接必须与 text 字段完全一致。与 mentions/targetMemberId 不可混用；普通文字转义后进入既有 member-mention 编码，不自行广播多个请求。技能/Profile/toolRouting 片段尚未接通，不接受伪造引用。历史引用完整往返仍有上游补充项。

历史摘要未声明 inputParts 时，用户消息可从其精确原生 Item span 内已收到的 canonical `user_message.inputParts` 补齐正式附件引用，按原生 Item position 及 Item 内 inputParts 顺序保留；保留摘要原文、sender 和 Message revision，按既有快照变化更新卡片。显式摘要声明、撤回、缺少锚点及同 ID 元数据冲突不做补全。此行为不恢复类型化 memberMention、不宣称全量历史完成，也不把文件引用当作已有远程 HTTPS 下载能力；文件区继续读取 `getMessageFiles`。

相同命令 ID + 相同参数找回同一结果；相同 ID + 不同参数 CONFLICT。不确定结果先查原回执，不新生成 ID 重发。跨页面刷新恢复依赖同账号浏览器 IndexedDB；清库、不同浏览器、服务端结果过期不提供 exactly-once 保证。Mutation 元数据每账号上限 10000，不保存正文/答案/职责；保留和恢复边界详见会话操作文档。

精确执行目录使用真实 owner conversation + Turn + member，先读当前目录再取消；expectedVersion 是执行身份的读快照栅栏，后端仍核验具体 Turn，不是新造的数据库 CAS。stale 响应不能恢复修改权限，child_delegated 不因为列表出现就获得取消权。`subscribeActiveExecutions` 当前来自 Store 缓存，可能 partial；需要当前完整执行集时显式调用 list。steer 只对应真正的 `gateway.steerTurn`，不能用 cancel+send 冒充。

## 草稿附件与远端工作区

```ts
const draft = { runtimeId, draftId: crypto.randomUUID() }; // Web 保存，不要求先建会话
const uploaded = await resources.stageDraftAttachment({}, {
  ...draft, file, name: file.name, uploadId: crypto.randomUUID(),
});
const recovered = await resources.listDraftAttachments({}, draft); // 刷新后按原 draftId 回源恢复
const preview = await resources.getDraftAttachmentPreview({}, {
  ...draft, attachmentId: uploaded.attachmentId,
});
const committed = await resources.commitDraftAttachments({}, {
  ...draft, conversationId: ref.conversationId, attachmentIds: [uploaded.attachmentId],
});
// 正式 ID 可与草稿 ID 不同，必须使用 committed 返回值。
// 等待正式附件 Store 所有权同步后再发送；不可假造已同步记录。
await conversations.sendMessage({}, {
  ...ref, text: '请读取附件', attachmentIds: committed.map(a => a.attachmentId),
  clientCommandId: crypto.randomUUID(),
});
// 未提交的附件可显式丢弃：
await resources.discardDraftAttachments({}, { ...draft, attachmentIds: [unusedAttachmentId] });
const workspaces = await resources.listWorkspaces({}, { runtimeId });
const workspace = await resources.createWorkspace({}, { runtimeId, name: 'review-project' });
// 后续 createConversation 使用 workspaceId: workspace.workspaceId。
```

每文件 1..10 MiB；Query/Preview 不向浏览器返回本地路径。图片仅返回受限 data URL，文本按需读取，不承诺 Office/PDF/音视频转换。uploadId 用于同 Gateway 当前上传传输窗口的幂等关联；Gateway 重启或传输窗口过期后，不根据“找不到上传回执”自动重传未知请求，应先回读原 draftId。草稿持久字节和引用只有 Gateway 一个 owner；SDK 不保存第二份附件目录。

同一上传的显式重复调用保留 Gateway 幂等键，但每次 RPC 使用新的关联 ID；已终结的 Relay requestId 不可重新注册。该修复不增加自动写重试，未知结果仍先读取原 draftId。普通、流式和等待式发送入口共用请求校验，空内容、缺引用或冲突路由在初始化传输及鉴权前拒绝。

上传经真实 IM RPC 取得签名 PUT → 浏览器直接 PUT → Gateway 校验大小/SHA256 → 持久草稿。没有签名 Content-Type 时用 ArrayBuffer，避免 Blob 自动补请求头导致 OSS 403。浏览器仍需存储服务 CORS 放行并暴露 ETag；不关闭浏览器安全策略来验收。仅日志记录失败阶段、HTTP 状态和存储请求 ID，无签名 URL、正文或凭据。

## 历史消息、交互和完整性

```ts
const presentation = await conversations.getMessagePresentation({}, {
  ...ref, messageId, consistency: 'refresh', limit: 20,
});
const { answer, process } = presentation.data;
// answer 与 process 独立 coverage；process.nextCursor 仅代表分页，不代表源完整。
// 翻页继续传同一 messageId 和 nextCursor；snapshotRevision 变化时重新从首段读取。
await conversations.refreshPendingInteractions({}, ref);
const pending = await conversations.listInteractions({}, { ...ref, state: 'pending' });
// 仅对有当前 writeVersion 且没有 unavailableReason 的卡片调用 respondQuestion/respondPermission。
```

历史回答来自 Gateway 授权 span 内最后一个有类型、可见且非空的 assistant_message，其他已识别执行内容进入过程；不是取任意最后 text。缓存 coverage=partial，refresh 的 getTurnDetail 提供该消息完整 span；脱敏/撤回、预算超限或失效不声称 complete。过程逐项携带 messageId/itemId/Turn 和可选 member/toolCall；Hub 原始活动保持 Turn 级 scope，不通过单页只有一条消息推测气泡归属。真实 0ms 与未知时间分开；不把整轮耗时复制到所有消息。

审批/问题需要当前 Store 生命周期和同 owner/Turn 的详情。未落 Store 的 Hub 提示不可直接提交；提交与展示消费同一授权、未过期的详情缓存，并由当前 Store 状态压过旧提示。只恢复已有请求，不重开已答/过期问题，不推算授权、不伪造 writeVersion。回复 applied 表示交互已应用；Agent 是否续答完成仍看 Turn 终态。

## 真实环境证据与交接状态

测试目标：`ecd-fukez5zvcsv3ilcsp`，通过真实 IM/POP；只创建带 SDK 测试标题的会话、草稿和工作区。Gateway 已更新为本次构建并在原桌面登录用户运行，保留原二进制备份；没有清库。

已记录通过：Runtime 目录与环境内 Agent、模型目录/默认/思考合法值、专家目录、单聊/仅协调者群、ACP 重名双身份映射、成员增改删、置顶/改名/归档读回、思考配置读回、多成员提及受理、问题回复及 completed 续答、消息级权威详情、草稿上传/查询/预览/丢弃、工作区列举/创建。

真实浏览器已记录：连接和建会话；流式发送 15 个快照 chunk，其中 3 个 streaming；页面刷新后按原 clientCommandId 找回同一建会话回执。Node 测试使用真实服务与 fake-indexeddb 做存储适配，不将其单独算作浏览器刷新/CORS 证据。

补测已通过：独立草稿提交后发送、审批一次允许后的完整续答、steer/精确取消、新增侧栏/执行/回执观察及退订、真实浏览器附件上传闭环。专家 computer-agent 执行仍因上游能力不可用失败，不能把目录解析成功当成执行通过。资源与知识按用户最新确认另做，原子置顶重排等仍未实现。具体产物、逐接口证据和未通过项见 [验收记录](JS-Web六项能力验收记录-20261016.md)，失败请求没有真实 RequestId 时不编造 ID。


JS业务传输的心跳失败仅对可信RelayError的RESPONSE_TIMEOUT、ACCEPT_TIMEOUT、BUSY、REQUEST_IN_PROGRESS保留仍相同的原Target，以便原命令继续只读对账；不立即重试、不把这些错误更新为健康成功，也不续期或增加授权事实。REQUEST_IN_PROGRESS表示本次收到的结构化Relay错误类别；仅凭该码不推断peer健康、原ping正在执行或服务端为什么返回此码。明确PEER_OFFLINE、授权错误、控制连接关闭/降级与其他未分类错误仍沿原连接退役规则，旧ping回调不能退役替换后的连接。该策略仅属于JS ProductionIntegration；Gateway架构第31篇记录的Go控制端15秒ping/10秒关闭策略保持原样。新增诊断每Client最多120条，只有Runtime、ping requestId、错误类别、retain/retire与非凭据连接代际；没有正文、持久状态或新增SLS投递。

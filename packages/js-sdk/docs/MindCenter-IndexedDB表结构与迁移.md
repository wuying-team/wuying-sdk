# MindCenter IndexedDB 用户级数据模型

2026-09-28。MindCenter SDK 第一版以已鉴权的 `tenantId/userId` 作为唯一物理业务隔离边界。IM Server 把该用户有权接收的 AG Store/Hub 数据推送到端上；SDK 在用户分区内保存 AG 原始导出字段，公开查询按 `runtimeId`、`agentId`、`conversationId` 等业务字段筛选。AG 仍是业务事实 owner，IndexedDB 是可重建的只读副本。

## 数据库

新业务数据库名为 `wuying-mindcenter-v2`，schema version 为 2。MindCenter 的 agMessage 接收库使用 `wuying-mindcenter-v2-ag-message-` 加完整用户键命名，使业务库与接收游标同时从新状态同步，也避免不同用户共享接收游标；通用 AgMessageClient 原有数据库不变。测试阶段不迁移旧的 `wuying-mindcenter-v1`，旧库不会被 SDK 自动删除。切库后，只有服务端仍保留并推送的历史数据能够回补，不能把旧浏览器缓存当作服务端事实。

| Object Store | 用途 |
| --- | --- |
| `conversations` | AG conversation，`conversation_id → id` |
| `agent_session` | Agent 子会话，主键 `conversation_id` |
| `turns` | Turn，`turn_id → id` |
| `turn_items` | `text_delta`、`text_final`、`turn_item`、`user_message`、`reasoning`、`interaction_card`、`error`、`interjection`，`msg_id → id` |
| `permissions` | 权限，`permission_id → id` |
| `conversation_artifacts` | 会话文件，`artifact_id → id` |
| `attachments` | 附件，`attachment_id → id` |
| `conversation_member` | 成员，`member_id → id` |
| `conversation_messages` | 消息，`id` |

九张业务表的主键统一为 `[JSON.stringify([tenantId,userId]), AG业务主键]`。`_sync.runtimeId`、`_sync.installationId`、`_sync.sourcePartition` 保留为来源和查询元数据，不参与业务表主键，也不决定当前用户能否看见一条记录。表上保留用户分区、Runtime 和 AG 常用业务字段索引。SDK 不自行推断用户无权接收的 AG 数据；IM 的用户绑定和授权群校验仍是入口条件。

`rows` 保留按来源和快照代次组织的原始传输归档，`meta` 保留各流独立的检查点，`operations` 保留远程操作恢复状态。这些是断线续传、版本去重和快照原子切换的技术状态，不是业务数据的额外权限或可见性分区。不同来源的 Outbox ID、版本和游标不可直接比较。业务表只保留用户范围内每个 AG 主键的一份最新接收记录；旧来源不会形成第二份业务实体，也不会触发跨实例 `CONFLICT`。

## 写入与查询

- Store 原始行、派生业务行和流检查点在同一 IndexedDB 事务中写入；异常时一起回滚。单个来源内继续检查版本和前驱检查点，防止重放或缺口。
- 持久行提交后，若当前 Runtime 没有内存流式覆盖，Replica 直接发出数据变化通知，不再为了每条 Hub 帧全表读取和解码；存在覆盖时仍读取已提交视图，按覆盖水位清理或标记过期。
- SDK inbox 收到并验证公开 Hub 文本帧后，可先在当前鉴权会话的内存中形成临时消息投影，通知 `subscribeMessages`；这条路径不写第二份业务事实，也不推进应用游标。当前会话最近一次读取的提交快照在序列化文本不超过 8,388,608 字符时暂存在内存（不再设置 5000 行门槛），新预览到来且没有新的 Store 提交时直接从这份快照投影，避免等待 IndexedDB 读事务。所有增量提交通过数据库返回的实际提交回执更新内存快照，并清除对应预览；未被数据库接受的旧版本或重复行不进入缓存。快照切换等非增量提交使缓存失效，Store 正式消息覆盖临时文本。预览有单帧长度、行数与时间上限，换用户、撤权和关闭时清空。
- AG 可能先导出同一轮次的空 `pending` Agent 消息，再导出 Hub 正文，最后才导出 Item 范围和正式摘要。若当前轮次只有一个未绑定 Item 的待处理 Agent 消息，公开 Hub 正文暂时填入这个已有消息框；正式 Store 摘要到达后替换。多个候选消息或已绑定但范围不完整时仍不猜测归属。
- 公开会话和消息订阅对密集到达的变化做 40 毫秒合并查询；首次订阅仍立即返回当前快照。读取使用单次 IndexedDB 只读事务的一致快照，不因读取期间又收到新帧而反复丢弃结果；订阅接着处理后续提交，避免连续流式写入使页面更新饥饿。
- 同一业务主键从不同来源到达时，按已接受的到达顺序更新用户业务行。没有跨来源版本大小比较；AG/IM 应保证授权用户流的顺序和必要的历史回补。`updated_at` 可用于来源归档查询时的裁决，但不能代替服务端事件顺序。
- Snapshot 的 begin/chunk 只写 staging 原始归档；end 达到 cutover barrier 后，按当前有效归档重建该用户的派生业务表。切换前不暴露半快照。
- AG 删除操作保留传输 tombstone；业务读取过滤已删除实体。Hub 原始帧仍留在传输归档，作为临时流式展示，不反写 Store 事实。
- Hub `hub_frame` 的 Outbox `ID` 并非当前用户所有会话的全局主键；原始归档键同时包含根会话、帧 `EntityKey` 和 `ID`。相同编号的不同会话帧必须分别保存；只有完整身份及版本相同而内容不同才是协议冲突。
- `readAccount` 在一次只读事务读取用户业务表和有效来源的 Hub/控制行。当前会话查询使用用户键与会话 ID 的复合索引读取关联行，避免扫描整份用户归档；用户键仍是唯一的物理隔离边界，索引只是查询优化。公开 Manager 在用户集合上投影，按请求中的业务字段过滤；`runtimeId` 是过滤条件，写操作仍须连接目标 Runtime 并校验权限。
- 控制中继断线会使 AG 命令会话失效并撤销旧 Runtime scope，但独立的群消息连接可能仍在投递。已选 Runtime 的持久帧在新命令会话重新授权期间等待，不确认 `appliedSeq`；如果断线恰好发生在业务写入中，SDK 仅对旧 scope 失效重试。群/根会话归属或消息结构校验失败仍直接报错，不以重连绕过。

业务表不等于 AG 全库镜像。当前 Outbox 未导出的列或表不会由 SDK 捏造；同步完整性仍以服务端可用历史及 `Snapshot.coverage` 为准。Agent/模型目录继续走管控 `GetRuntimeData`，不从会话 Store 表推断。

当前连接的 Runtime 查询（含 Agent/模型订阅和会话内投影）只使用当前授权 Gateway installation 的 `agent_catalog`、`runtime_agent_catalog`、`runtime_model_catalog`。它们是连接控制快照，不属于跨安装合并的会话历史：历史安装的可用性、主 Agent 和模型不能按安装键排序覆盖当前连接，也不能在当前目录缺失时充当可执行目录。Gateway 产品目录仍决定成员与主 Agent，RuntimeData 库存仅按既有规则补充；不改变两者的优先级。账号级离线会话浏览继续使用既有合并规则。原始归档、业务表、游标、schema 及历史会话可见性不迁移、不删除；回滚旧客户端可能再次显示历史安装的目录。

## 验证

`src/internal/service/business/ag-tables.test.ts` 与 `src/internal/service/business/account-isolation.test.ts` 覆盖用户隔离、同主键跨实例覆盖、各来源独立游标、事务回滚和快照切换。浏览器测试时重新加载使用新 SDK 构建的 Demo，在开发者工具中查看 `wuying-mindcenter-v2`；旧 `wuying-mindcenter-v1` 保留但不再读取。新库历史量取决于 IM Server 是否提供对应快照/重放，不能仅凭本地新库为空判断 AG 未上报。

消息订阅另有按 16ms 合并的内存预览通知通道；已有 IndexedDB 查询执行中也能调用 `onSnapshot`。数据库查询返回时若已有更新的预览通知，则丢弃该次查询输出并安排后续校正，避免旧查询覆盖实时文本。缓存超出预算或尚无有效基线时，继续使用普通查询路径。

实时预览基线在增量事务成功后消费 Database 返回的实际接受行，保持与 Store/Hub/目录提交同步；被旧版本或幂等检查忽略的行不进入回执。非 Hub 增量提交不再使预览停等全量查询。快照切换仍重新读取，超预算继续降级；并发完成的旧查询不会清除已推进的有效基线。

Hub 正文与 Store Item 的关联使用规范消息 ID：Hub `message_id` 已带 `msg_` 时直接加会话前缀，不重复添加 `msg_`；旧的不带前缀消息仍按原规则补齐。该归一化仅用于展示关联，不修改原始归档、游标或 Store 事实。思考帧不作为正文拼接，最终 Store 消息仍覆盖临时正文。

## Hub 执行过程视图

`ConversationManager.listExecutionActivity(ctx, { runtimeId, conversationId })` 返回 `Promise<Snapshot<ExecutionActivity[]>>`；
`subscribeExecutionActivity(ctx, ref, observer)` 返回 `Promise<Subscription>`，通过 `observer.onSnapshot` 推送相同结构的快照。
此视图按会话、源会话、轮次和消息/工具 ID 合并公开 Hub 帧，展示思考、正文、工具参数与结果、状态和错误；
`sequence` 是首次帧序号，`revision` 是最新帧序号，`frameCount` 是去重后的帧数。
源序号相同的重复投递不会重复拼接，冲突序号不参与展示。替换帧覆盖该段内容；RUN_FINISHED/RUN_ERROR 收束本轮未结束的活动。
不要求 Store 消息区间已经落库；只读派生结果不写入业务表，不推进同步游标，也不覆盖 Store 最终消息。
仅 `visibility=public` 的帧进入视图，内部帧保留原始归档；状态事件只展示公开名称与消息，不展开任意控制载荷。
Demo 在每轮“执行过程”内展示这些内容，工具参数与结果使用纯文本，刷新后从已同步归档恢复。

> 历史对齐与验收记录：下文旧 CloudClient/IM Admin 公开面仅描述当时基线，不属于本次首版客户合同。现行范围以[首版对外边界](customer-api-boundary.md)为准。

# Java 与 Node 能力对齐

基线：`4d52a1af8010507a829f3817c0b43c37fdd97a6e`（2026-11-04，`feature/gateway-im-optimzie`）。Java 使用 JDK 8 的语言、API 和字节码；同一个 JAR 在 JDK 8/11 运行。本文当前范围为 v1.6 的纯 JVM 公开能力补齐，Java 基线34a9eba；v1.5整合及首次 Go `3aa81c2` 验收记录分别保留。

## 公共能力

| Manager | Node 公共方法数 | Java 对应实现 |
|---|---:|---|
| AgentManager | 17 | 目录、产品、专家目录及解析状态、模型与思考配置、宿主能力、云盘/知识库 |
| ConversationManager | 64 | 原有会话/消息/成员/交互；新增摘要/侧栏、执行列表/取消、steer、composer、命令回执、成员配置、消息展示/文件、IM 独立历史、群目录、实时过程 |
| ResourceManager | 17 | 工作区、草稿上传/列表/预览/提交/丢弃、会话附件、IM 群文件导入与查询；五个资源目录/选择接口与 Node 同样不支持 |
| CloudAgentManager | 6 | 云实例、更新、升级、场景 URL；增加 getAgentList 别名 |
| SkillManager / ModelManager / CreditManager | 6 / 2 / 2 | 保留现有云接口 |

[机器可读清单](node-parity-baseline.json) 检查 114 个公共方法的 Java 入口；它不是逐接口真实服务验收清单。浏览器专属的 AspManager 三个方法需要 DOM/Wuying WebSDK，Node 在纯服务端环境也无法直接提供浏览器渲染；JVM SDK 不内嵌浏览器。Android 不在本轮范围内。

Java 以请求 POJO、`CompletionStage<T>`、十进制 Int64 字符串、`byte[]` 文件数据、`Subscription` 表达 Node 的对象、Promise、Blob 和观察能力。读取方法保留 `Snapshot<T>` 的 data/projection 层；构造器和操作参数使用 Java 原有的 request/context 顺序。旧的 `getDownloadURL` / `listAgentInstances` 保留兼容别名。

## 行为实现

- **目录与就绪**：人类端首先同步热点群，冷目录分页不下载历史；增量变更、待应用页、同步标记和恢复游标持久化。所有 v1 目录请求共享一条网络通道；调用者取消不会让尚未结束的交换失去占位。`readinessMode("scoped")` 允许控制链路、目录、摘要、会话分别就绪，选择会话后只同步其授权群。
- **IM 独立读取**：`resolveConversationRead` 从当前账号可见目录确定 controller，只有授权 Runtime 目录的唯一映射才返回 runtimeId；历史使用 IM 元数据/历史接口，复核成员代际，组装并校验 outbox 分片，不打开 Gateway 执行会话，不推进应用 Inbox 游标。
- **写入回执**：可选 MutationOptions 和 `clientCommandId` 绑定请求摘要与安装代际；发送前只持久化请求身份和恢复所需元数据。未知结果不重放业务写，查询原 relay 请求结果并校验 sender/request/返回身份。查询和观察回执保留 Snapshot，终态观察自动结束；未证实的结果保持 unknown。
- **机器批次**：显式机器角色默认启用 `ordered_v1`，可 `.durableBatch(false)` 使用旧逐条路径。必须由本连接 welcome 明确协商并绑定 owner；事务队列、单写租约、冻结批次、同群顺序、四群并发、有限退避和手工恢复共享一个发送器。回执必须同群/同摘要/同批次、同长度/顺序且 ID 唯一，accepted 不伪造 seq 或 persisted。支持全部11项 DurableBatchOptions；封批前取消原子移除待发项，封批后取消保留原批次并返回unknown。异常回执按有限预算重试或暂停，不能更换ID。
- **Relay 围栏**：双向协商 `server_once_v1` 与 `session_seq_v1` 后，在串行写入口分配并冻结 session/sequence；重试不能把旧围栏移到新 session。同 session 重新连接保留单调序号。只有明确的“不认识协商字段”错误允许降级旧 hello；未协商连接继续保留本地完成/未知去重记录。
- **实时过程与消息展示**：只接受已验证 controller、root、owner、Run/Turn 和公开可见事实；工具参数未闭合时保留为文本，工具结束帧不代替结果成功。权威详情和实时片段使用不同版本域；分片、过程、恢复 RPC、队列和根会话数量有上限。撤销、删除、脱敏和安装代际变化清理/隔离旧内容；实时过程始终给出 partial 覆盖，不伪造 Turn 终态。
- **草稿与文件**：草稿上传以账号/Runtime/安装代际/draft/uploadId 为幂等身份并校验文件摘要；复用签名 HTTPS PUT 路径；提交后立即注册返回的附件 ID。IM 群文件仅通过服务端已有、显式公告的接口转换；消息文件/预览结果经过字段白名单，不返回服务端私有路径。

## 示例

```java
SdkConfig config = SdkConfig.builder()
    .dataPath(Paths.get("/private/sdk/business.db"))
    .readinessMode("scoped").streamingEnabled(true).build();

// 已知 Runtime 中只读一个冷会话摘要。
Snapshot<Conversation> summary = conversations.getConversation(ref, ctx)
    .toCompletableFuture().get();

SendRequest send = new SendRequest();
send.runtimeId = ref.runtimeId;
send.conversationId = ref.conversationId;
send.text = "hello";
send.clientCommandId = UUID.randomUUID().toString();
MessageAccepted accepted = conversations.sendMessage(send, ctx)
    .toCompletableFuture().get();

// 发生 unknown 后查询同一次操作；不要用新 ID 重发。
CommandReceiptRef receipt = new CommandReceiptRef();
receipt.runtimeId = ref.runtimeId;
receipt.conversationId = ref.conversationId;
receipt.clientCommandId = send.clientCommandId;
Snapshot<CommandReceipt> result = conversations.getCommandReceipt(receipt, ctx)
    .toCompletableFuture().get();
```

`scoped` 是显式选项，默认 legacy 保留既有接入习惯。服务端未公告的能力返回 UNSUPPORTED；缺少公开授权事实/模型目录时返回 SYNC_NOT_READY 或不支持能力，不通过猜测 agent、owner 或群 ID 获得写权限。问题应答继续遵守 Node 当前的单标量传输限制，多选与自由文本组合不能在此协议下伪装成成功。

## 验证范围

`NodeParityTest` 使用运行固定 Node 源码生成的摘要、执行、消息展示、模型目录对照样例，并测试私有事实、分片恢复、脱敏/删除和回执身份。`DirectoryRequestsTest` 验证实际交换串行、取消和代际；`OrderedDurableSenderTest` 验证共享哈希向量、完整回执、暂停、单写竞争及重启后复用冻结批次。

`NodeParityFakeIT` 通过 TLS HTTP/WSS 验证公开 Manager 的重复写防护、未知回执恢复、冷目录/历史、版本化取消、专家/模型、草稿提交即发送及 scoped 模式。`NodeTransportFakeIT` 验证围栏协商、旧 hello 兼容、新 session 拒绝旧请求，以及默认机器批次。最终 JDK 8/11 数量和日志见 [交付记录](delivery-review.md)。

Fake Gateway 和对照向量不会证明线上所有 Gateway/IM 版本都已部署对应接口。新能力的真实部署组合、真实附件/审批、多端竞争、吞吐与跨平台矩阵仍需各自环境验证；本轮不发布 Maven 制品。2026-10-20 的真实成功记录保留为历史，不延用为本轮新增能力证明。


## 管理员实现整合（2026-11-06）

本轮把普通 Java 对齐实现与 `codex/mc-admin-java@3222c06` 合并到独立整合分支；整合父基线 `f8b6dd4` 的 Node 目录与 `4d52a1a` 完全相同，原 Node 方法/模型基线不变。保留根 Client→原 Manager→BusinessService→内部集成结构，未增加 Java 独有的公开 ImManager。

WuyingClient 新增互斥的管理员认证初始化，管理 IM 能力通过现有 ConversationManager 的七组管理扩展提供；普通连接、业务投影和Store仍为原实例。管理员使用独立协议和注入游标，无普通用户登录/数据库，不赋予 Runtime/Turn/云管理权限。具体签名、身份隔离和语言绑定见 [公开绑定](java-binding.md#统一管理员初始化2026-11-06)。

当前 Node 尚未实现管理员认证/七组管理扩展；这些是保留跨语言共同语义的新增能力，不纳入114项已有Node入口计数。目录复用Page；原始durable与授权历史快照保留管理专用模型，不将原始payload冒充产品Message或已完成Turn。Node/Go源码在本轮只读，后续语言实现可消费同一管理合同。

管理员WS已改用有界RFC6455传输；回归包括分配前长度/累计分片、禁止压缩/重定向、远端Close、代际、永久协议错误及无进展重连预算。新统一入口测试另覆盖分页冻结、原始历史/UNKNOWN、handler→cursor顺序、取消/关闭/迟返回。最终双JVM数量和独立审查以交付记录为准；管理员真实IM/预发仍为NOT_RUN。


## v1.6 全公开面及行为补齐

本轮以 Node 为能力基准，只修改 Java，保留管理员扩展；用户明确将 ASP 列为纯 JVM 不适用。原114方法之外，[完整公开面清单](node-public-surface.json)逐条记录根导出（含类型与别名）、Client/Credential、宿主方法和配置字段，检查 Node 源文件集合/哈希以及 Java 实际公开声明。它是完整源码追溯表，引用测试文件不等于已执行，类型数不等于业务操作数；运行结果以[本轮交付证据](delivery-review.md)为准。

补齐公开 Credential/认证 API、独立 CloudClient、错误元数据与重试/Logger配置；修正云Agent状态、名称或ID筛选、区域FOTA批查、全feature场景URL及部分成功、技能provider/platform、Credit作用域/默认值、云和知识库响应归一化。补齐宿主目录等待/查询、冷群/received事件、连接状态、独立stream观察者、stream查询水位/补洞和全部11项批次配置。公开类型增加Node字段/大小写别名，保留旧Java字段和扁平响应兼容视图。

语言绑定和安全边界见[java-binding.md](java-binding.md#完整公开面补齐v16)：CompletionStage/CallContext替代Promise/Abort；无全局单例，统一异常不暴露rawBody，Logger默认静默，未知写入不盲重放。保留的资源UNSUPPORTED与Node相同。ASP三入口/相关UI类型不适用；绝对HTTPS代理endpoint仍可用于JVM CloudClient，不能把整个代理能力标成浏览器专属。

新增回归入口：PublicAuthCloudTest（认证/签名/异常/生命周期）、CloudNodeParityFakeIT（真实本机HTTPS云请求与响应）、HostNodeParityFakeIT/HostDiagnosticsFakeIT（目录/事件/状态/stream/日志）、DurableBatchOptionsTest/OrderedDurableOptionsTest/OrderedDurableCancellationTest（限额/调度/lease/冻结/取消/崩溃/同ID复用）、DurableBatchCancellationFakeIT/NodeTransportFakeIT（公开发送与wire边界）、StreamReceiverTest（closed分页/gap/截断水位/重连）、OrderedDurableOriginTest/DurableBatchOriginFakeIT（live/历史/回执前自发回显与伪造对照）。这些本地测试补充原协议向量和Node行为fixtures；不替代真实部署、全部接口服务验收、跨平台或容量/长期运行。

## RuntimeManager 首版草稿

以上 JSON 与核验记录是冻结的历史基线，不描述本次工作区的公开接口。当前首版职责与移除范围见 [RuntimeManager 合同](../../../docs/design/manager/runtime_manager.md)，当前接口以源码、构建声明和自动生成的移动端清单为准。历史 SHA 与核验结果不随命名调整改写。

### Selected conversation readiness

In scoped mode, a selected conversation's projection phase is derived from its exact verified membership on the current live group connection, with matching controller and conversation IDs, completed synchronization and no pending application or cold updates. Unrelated failed or deferred groups cannot make that selected conversation stale. Control relay readiness remains separate and cannot promote stale group data by itself. A reconnect must re-verify the selected membership in its new group connection generation; persisted ready data alone is insufficient. Legacy aggregate readiness is unchanged. This read projection does not assert Provider execution success or whole-account history completeness.

### Runtime control-session lease

The Java Client renews each opened Runtime control session with a read-only cascade `ping` every 15 seconds, separately from the WebSocket heartbeat. Each Runtime has at most one pending ping; four isolated workers and a 128-job queue keep observation work bounded. Pings use the original Target/session and a ten-second local wait budget. A confirmed remote session rejection retires only that exact Target; uncertain waits, admission/backpressure or malformed acknowledgements retain the original owner for receipt reconciliation and do not prove successful lease renewal. No ping failure replays a business command or automatically opens a replacement session; a later distinct public call may initialize a new session. Heartbeat dispatch binds the captured Target's control generation at the existing FrameLink write-admission boundary, so a reconnect between the earlier Target check and dispatch cannot send an old session on the new connection. Existing ordinary business calls retain their prior default dispatch path. Generation and lifecycle checks prevent stale or post-close work from replacing or retiring a newer Target.

Only failures emit bounded metadata: at most 120 events (under 1 KiB each) per Client lifetime through the configured logger, with a closed error/action enum, hashed Runtime ID, generated request ID and numeric connection generation. No remote body, prompt, tool data, credential or session ID is logged; logger failure is isolated. SDK diagnostics are local evidence only and do not claim SLS ingestion.

### Desired model projection ownership

A primary/single conversation's desired model comes only from that conversation row. A coordinator member's older model cannot replace it, and an absent conversation model does not acquire a guessed member default. Only a projected group root keeps the existing coordinator model selection (non-removed coordinator with a nonempty model). Child, delegated, internal and unknown roles do not become public config owners.

This correction is read-only derivation from the existing replica. Primary writeVersion remains the hash of the same conversation model and permission preset; group aggregate writeVersion and member versions remain unchanged. It adds no persistence, network request, retry, log, public field or Provider application assertion. An already accepted configuration CAS is not replayed to repair its readback. Local regression evidence does not replace a new fresh live run.

## 结构化成员提及与附件的同一文本编码

发送 `inputParts` 或 `mentions` 时，普通文字中的 XML 特殊字符和看起来像成员标签的 literal 仍是文字；只有显式、当前有效的成员 ID 获得提及语义。附带正式附件时，Java 现在将同一个已校验、已编码的 prompt 文本送入附件准备的 text part，因此最终 `prompt`、`inputParts` 和 prepared `content` 不会出现一份转义、一份原始标签的分岔。调用方 `SendRequest.text` 保持原值，附件 ID 与原 Runtime/Conversation 绑定不变；不新增请求、重发或所有权。没有结构化提及的旧文本加附件路径保持其原文本编码。

`MixedAttachmentInputFakeIT` 使用实际公开 Client/Manager，经正常本地 TLS/WebSocket、原草稿上传/提交及正式附件 ID 验证 plain、stream、wait 和旧式 mentions 路径；同时验证未知成员和 targetMemberId 混用在准备/发送前拒绝，以及旧文本加附件不被额外转义。测试端只模拟冻结 Gateway 的未知群成员拒绝规则，不宣称云端验收或证明某次历史云请求的最终拒绝阶段。超时/未知结果的原操作保留和只读对账合同不变，绝不据此重发。

### Attachment Outbox timestamps

Gateway Store's `attachment` Outbox schema owns `created_at` and `updated_at` as string timestamps (RFC3339 with up to nine fractional digits). The Java replica/projector validates this shape only for those two attachment fields, retaining the original payload bytes and legacy unsigned-decimal ABI. It does not skip attachments, normalize persisted dates, weaken other source fields, advance a failed group, or change caller IDs/fingerprints. Invalid dates, zones, containers and other kinds' non-numeric timestamps still fail `PROTOCOL_ERROR`.

The original Java2821 SDK518 run remains failed: the attachment record at IM sequence3 failed validation before its accepted Turn rows could apply. Local regression tests and a controlled public TLS/WS Client fixture prove the compatibility change; they do not replace that cloud run or certify a new deployed SDK.


## 统一工具活动快照（2026-11-22）

实时执行过程读取 Gateway 正式的
`ACTIVITY_SNAPSHOT(activityType=agent-gateway.tool-activity.v1)`，按其 `content`
里的工具调用 ID、名称与显式状态归并，缺少终态不能推断执行成功。既有 `CUSTOM(name=agent-gateway.tool.v1)`保持原行为；未知 Activity 类型不按内容形状冒认为工具。公开可见性、授权 root、
原始执行身份、去重和预算仍由原投影校验，不增加 Provider 名称判断、业务调用、
持久状态或自动重放。

三种语言共用的规范化器输出、来源与局部验证边界见
[共享工具活动样本](../../../testdata/live-process/README.md)。本地样本通过不等于
真实云端执行回归通过，也不补写历史失败结果。


## ExecutionActivity 的原 Replica 实时入口（2026-11-23）

`Messaging.inbound` 的已校验 stream 包同时交给原 BusinessService 的
ExecutionActivity 展示入口和原 LiveProcess fanout；Activity 不从 LiveProcess
DTO 反推，也不需要客户先开启 LiveProcess 订阅。公开 list/subscribe 仍经同一
Replica→Projector 解码正式公开 Hub 行，未知类型和状态不提升成真实 running。

BusinessService 只为同一 current Target 复用原 Replica。target/controller、
installation/control generation、可见群和原 membership generation 必须持续
匹配。每 Replica 最多256行/1MiB，单 Payload32KiB，120秒读时过期；最多缓存32个
Target Replica，失效、淘汰和关闭清除内存。通知沿原订阅调度以50ms合并；不增加
轮询、SLS、正文日志或错误回放。内存预览不写 Inbox、业务归档、checkpoint、
received/applied 或操作回执；实际 durable 行优先并退休同 key 的预览。

这是 partial 展示事实，不能证明完整历史、消息内容覆盖、Turn终态或恢复进度。
缺失/未知状态不造 running；未组装 chunk、越预算或非公开/错误 scope 行不进入
这个有界预览，原 durable 恢复与既有 LiveProcess chunk 路径保持各自职责。
当前原始 name/state/toolCallId 可用不等于存在 input/output 正文。

`ExecutionActivityStreamIngressTest` 使用真实编译的公开 Manager、Messaging
inbound/StreamReceiver 和实际 BusinessService handler；仅通过测试反射注入
合成的已认证传输 owner 状态。FrameLink 不启动、Socket 不连接，HTTP interceptor
和 dialer 拒绝 I/O，测试不访问网络。它验证原入口缺口、两个独立观察者、
当前 running→terminal/list、成员撤销/代际和身份拒绝、durable 优先与内存预算。
这是本地合同验证，不替代 Java 云端回归；测试 JVM17/release8 不冒称已验证
Java8/11运行时或最新已部署制品。

> 本页保留历史工程背景；当前客户接口以根 Client、业务 Manager 和首版对客边界为准。底层传输、原始流回调与显式群同步不再对外。

# Java 公开绑定与恢复约定

`buildRuntimeManager(ctx)` 新增 `runCommand(request, observer, ctx)` 与 `subscribeCommand(request, observer, ctx)`，
使用 RuntimeCommandListener 接收受理、逐桌面输出/退出码及完成事件，返回 RuntimeCommandSubscription。
本轮仅 AK/SK 0930 支持执行和查询，1002 返回 UNSUPPORTED；关闭订阅只停止本地观察。
详见[Runtime 命令合同](../../js-sdk/docs/统一Client与桌面创建.md#runtime-命令执行与结果事件)。

统一 `WuyingClient` 现支持 `ClientOptions.builder().accessKey(ak,sk)`，通过 `create` / `wait` / `getAuthCode`
衔接桌面创建与 authCode 用户态初始化。对外管理员只使用该 POP 管理模式，它与用户登录字段互斥；内部 IM 扩展不是客户认证模式；
不创建用户 DB，也不启动 IM。详见 [统一管理入口合同](../../js-sdk/docs/统一Client与桌面创建.md) 和
[完整示例](../examples/ProvisionDesktop.java)。

根 Client 的 `start/stop/reboot/reset(DesktopOperationRequest, CallContext)` 支持用户态与 AK/SK；
`delete` 同签名且仅限 AK/SK。返回受理结果；`reset` 用户态须指定 imageId，管理员可省略以保留服务端默认重置行为。
权限、参数和部分失败语义见上述合同。

当前通用能力对齐 Node `4d52a1af8010507a829f3817c0b43c37fdd97a6e`，见 [Node 对齐](node-alignment.md)。`java-api-coverage.json` 保留首次 Go `3aa81c2` 交付的历史入口清单；当前完整公开面见 `node-public-surface.json`，原114方法见 `node-parity-baseline.json`，源码映射不作为真实服务全验收表。

## 语言与生命周期

`Client` → `WuyingClient`；工厂 `BuildXManager` → `buildXManager`。业务读写返回 `CompletionStage<T>`，失败 stage 的 cause 为脱敏 `BusinessException`，可读 `code/outcome/retryable/traceId`；配置构造和同步订阅注册可直接抛异常。`CallOption`/`WithAsync` 由异步 API 统一替代；`BusinessError.Error()` 对应 `BusinessException.getMessage()`。Go 字符串 enum 使用相同 wire 字符串，公开 `Int64` 保持十进制字符串，agmsg uint64 使用 BigInteger 或十进制游标，不转 double。

普通身份的 Client 构造执行本地 Store 初始化，首次业务调用才认证/建连接；管理员身份不创建该 Store。Manager 与 Client 共享生命周期；关闭后的业务方法失败为 `CLIENT_CLOSED`。每个业务调用在入队时建立 child context 并计算预算；本地队列饱和为 `OVERLOADED`，不会冒充取消。显式 `CallContext` 必须非 null；普通调用取其剩余预算与 config.timeout（默认30秒）的较小值。流生命周期取 context 剩余预算与10分钟的较小值，CallContext.defaults() 只有30秒，需要长流时应显式增加 context 预算。取消等待、unsubscribe、stream.close 不下发业务取消；只有 cancelTurn/stream.cancel 发出远端取消。

`SubscriptionListener<T>.onSnapshot(Snapshot<T>)` 为当前页完整快照，可合并中间版本；每个观察者有独立串行回调任务，总注册上限128。慢回调不阻塞另一个观察者；挂起不返回的用户回调继续占用其资源额度。宿主传输事件使用独立有界回调池，调用方也应快速返回。原始 stream outlet 注册上限128，取消/到期自动释放。

`MessageStream.accepted()` 只表示业务受理；`next(ctx)` 一次仅一个等待者、队列128，`result()` 等待所选 Turn 终态；消费队列后才结束。超时的 next 不吞掉稍后更新；cancel(ctx) 使用自己的预算等待受理再取消；关闭流不取消远端执行。队列溢出为 `BUSINESS_REJECTED/unknown`。

## 宿主传输


`connect(ctx)` 启动后台连接，Java 调用方随后显式 `waitReady(ctx)` / `waitRelayReady(ctx)`。Ready 取决于角色/接收模式；人类默认按需模式等待热点群连续 Inbox 且 handler 已应用，冷群保持 deferred，显式 sync 提升优先级。机器全量模式和仅发布模式按各自协议握手和同步条件处理。初始同步 progress 的 phase 为 `priority` 或 `complete`；complete 只表示本轮优先集合完成，全量目录/群状态分别读取。

宿主结果使用 `Map<String,Object>`，保留协议字段名；如 `getHistory` 返回带 `records/nextAfterSeq/more` 的 Map，而 Go 公开 GetHistory 返回记录切片。Java 同样自动续页直到 limit 或末页、最多10000页；显式历史读取不调用 durable handler、不推进本地应用游标。`loadDurableMessage` 只查当前可见群的本地 Inbox。

durable/transient/request/message 使用各自单 handler；stream 可同时注册多个独立观察者，每个观察者128条/1MiB上限、独立 worker，单观察者溢出只关闭它并报告 OVERLOADED。缺 durable handler 时暂停应用并保留 Inbox，注册后重试。relay 请求 handler 接收 context 和原始 Map；异步 delivery 不生成业务 response，但释放 credit。同步 response 用同一 deliveryId 重试 ACK，最终也释放 credit。取消排队任务不运行 handler；已运行任务等待 handler 退出，成功退出后报告 too_late，不提前宣称取消完成。

广播只允许机器角色；保留原 requestId，结果按 distinct deliveryId 交给广播观察者。首个响应还完成返回 stage；之后的响应不会被已完成 pending 吞掉。广播标记持久化并保留24小时、最多4096项，过期释放额度，重启可识别保留窗内广播；普通 late response 只接受已记录请求/目标匹配的响应。设备在线查询只允许人类角色，最多100个目标；整批成功才替换监控集，断线/失去授权产生 unknown，不能解释为 offline。授权撤销后清监控并停止轮询。

## 数据与重试

SQLite 是 SDK 的本地副本 owner，不写 Gateway 原生状态。一个文件只能被一个活跃 Store 打开；schema/application ID/损坏/其他账号边界错误 fail closed，不删除或重建未知数据。凭据不入库。Inbox 接受和 received 连续推进同事务；业务批次及 checkpoint 同事务；handler 成功后推进 applied。崩溃中间点重放以幂等 checkpoint 防止重复业务应用。

Outbox 在发送前保存原 ID、payload、stream seq/时间；unknown 不分配新 ID 盲重发。`getPublishState` 先按原 group/clientMessageId 查询，确认后才解开 stream end barrier；`retryPublish` 查状态后仅重用冻结包。durable 已受理回执仍可查询并单调升级为 persisted，查询未知/断网不抹去已知受理；persisted 不会降级。活跃接收群的自发持久化记录合并本地 Inbox，和回执同事务提交，跳过远端 handler；Push 早于回执也按本地 Outbox 识别来源，仅发布模式不做此合并。已确认回执与 Outbox/成员代际同事务校验；撤销后旧回复不能重建回执。私有随机身份 token 仅用于本地 CAS，不写 wire。无未决包才能 end；整个 stream 分配→发送→结算按流串行。

relay durable claim 与原请求 hash/owner/session 绑定；进程崩溃后未完成 claim 为未知，不因时间过去就重新执行。已完成结果可在匹配会话中重放；新的 session/连接代际不复用旧能力。业务层附件、交互及 CAS 还需检查 Runtime、安装代际、会话、版本和公开授权选项。

本轮未变更 SQLite 表结构。机器队列记录加性补齐私有 queueIdentity（源自单调 queueKey），防止取消后的同 ID 新发布被旧等待者误认；不进入 wire/公开状态，不改写旧冻结批。新回执、目录增量、草稿和机器批次使用原独立键空间；升级保留旧 Inbox/Outbox。Windows/Linux 原生库、真实部署组合及发布门禁见 README，不用本地 fake 成功替代。

## Node 新能力的 Java 绑定

`createConversation` 返回 `CreatedConversation`（继承 `ConversationRef`），包含群成员 clientMemberKey 映射和协调者 ID。需要幂等创建/成员修改/重命名/问题应答时，使用带 `MutationOptions` 的重载；发送和 steer 使用稳定 clientCommandId。`getCommandReceipt`、`getQuestionResponseReceipt` 返回 `Snapshot<...>`；观察接口终态自动结束，未知结果按退避查询原请求，不重新提交命令。

`getMessageFiles`、`getMessagePresentation`、`getComposerCapabilities`、工作区/草稿查询保留 Snapshot。`resolveConversationRead` / `listConversationHistory` 支持不指定 Runtime 的 IM 归属解析与只读历史。新模型 Int64 仍为十进制 String；普通数值使用 Java 数值类型，机器端批次 accepted 的 seq 为 null。

`SdkConfig.readinessMode("scoped")` 将控制、摘要、Agent/模型目录、选中会话的就绪分开；默认 legacy 保留原用法。`subscribeLiveProcess` 需要 streamingEnabled(true)，每个 Client 至多四个根会话，详情恢复和显式刷新共用四个并发槽及有界队列。过程只是 partial 的 UI 视图，执行终态仍读取权威 Turn。

`AgMessageConfig.role(MACHINE)` 默认启用机器批次；durableBatch(false) 显式关闭，也可传入不可变 `DurableBatchOptions`。11项配置为 waitMs、maxItems、maxRequestBytes、maxQueuedItems、maxQueuedBytes、maxGroups、maxInFlightGroups、maxRetriesPerConnection、retryInitialBackoffMs、retryMaxBackoffMs、claimLeaseMs，默认分别为2ms、32、192KiB、1024、32MiB、128、4、5、100ms、2s、10s。范围按 Node 约束验证，超界构造失败；配置真实驱动队列容量、事件调度、并发、退避、单写租约。只有协商 ordered_v1 后才入队；旧冻结批不能因配置缩小而拆分或重新计算 hash，超过新上限时保留并暂停。显式 retryPendingDurableBatches 或新的连接代际可恢复相应暂停。

封批前取消/超时会原子删除队列和 Outbound、释放额度，返回 CANCELLED/TIMEOUT + not_started，查询为 not_accepted；封批后取消返回 PERSISTENCE_UNKNOWN/unknown 并保留原 batch/ID/hash，不保证远端未接收。单调序号不因删除回退，已冻结内容不换 ID 重发。

`updateLoginCredentials` 校验同一 endUserId、区域与 IM 主体/地址后原位更新；失败保留旧三元组。IMCredentials 为内部连接数据；getIMCredentials 与 refreshLogin 不属于公共入口。


## 普通会话查询与配置

会话列表沿用Node的pin筛选和排序规则：activity/default先按置顶分组再活动时间，pinned另外按精确pinOrder排序；agent筛选包含群成员。分页身份绑定pin/order等完整查询条件。主动syncConversation/syncGroup先建立Runtime控制事实后再应用durable；只读群目录与独立历史不因此建立Gateway执行会话。updateConversationConfig不接受thinkingLevel（UNSUPPORTED），思考档位必须通过setConversationConfigOption的已有独立选项合同更新。

## 内部 IM 管理扩展

原管理员群目录、历史、原始 durable 发布及订阅实现统一放在 `internal.admin`。这些实现只供 SDK 内部接线和测试，不属于客户可调用的 ConversationManager 合同，也不作为第三种对客认证方式。详见[首版对外边界](customer-api-boundary.md)。

## 完整公开面补齐（v1.6）

Java 只消费冻结 Node 能力基准，保留既有管理员扩展；用户确认纯 JVM，AspManager 三个 DOM/WebSDK 入口及相关 UI 类型标为不适用。不得把方法/类型存在写成真实服务已逐项通过。全清单与 `scripts/check-node-public-surface.py` 记录源哈希、Java 声明、绑定和回归入口；私有测试注入、浏览器存储实现不属于 JVM 公开业务合同。

认证由一个 Authentication owner 管理，普通 Client 自动完成登录态续期、IM 换票和连接恢复。客户不调用 refreshLogin，不维护刷新定时器，也不读取 IMCredentials。已有登录态由同一个 owner 验证并更新；失败不覆盖旧凭据。根 Client 的关闭和账号切换规则保持。独立凭据对象相关旧低层接口不作为普通客户接入流程。

CloudClient、CloudClientOptions、AuthApi 位于 internal.cloudapi，签名、TLS、超时与脱敏行为保持。客户通过根 Client 的 create/wait/getAuthCode 使用相同内部传输，不直接拼接 Action/version。

SdkConfig.maxRetries 默认3，沿 Node 含义为只读调用最多尝试次数，0表示不执行该重试包装的读取；retryBaseDelay/retryMaxDelay 控制退避。临时错误只在原调用预算内重试，未知写入不盲重放。authCodeRefreshInterval 默认30分钟、loginTokenDefaultExpiry 默认2小时；scoped 与 waitForAllGroups=true 组合拒绝。relayRequestDiagnostics 默认true，128项异步诊断队列只记录白名单字段，Logger失败不改变请求结果。

BusinessException 保留稳定 code/outcome/retryable/traceId，另提供 getKind、getHttpStatus/getStatusCode、getRemoteCode/getBusinessCode、getRequestId；Node 异常类以统一异常及元数据绑定，不公开 rawBody。Errors.isRetryable 穿透异步异常。CallContext.traceId(value) 是头部安全的请求关联标识，child复制；不是幂等承诺。

技能写已返回原TaskIDs后，后续观察失败保留unknown及不可变`getTaskIds()`元数据；旧构造器默认空列表。精确HTTP400/Missing.TaskIds只读兼容及身份、上下文与禁止重放边界见[技能任务观察](skill-task-observation.md)。

CloudAgent 的状态为 ready/building/error/unknown，onlineStatus 为 online/offline；keyword 在本地按名称或 ID 忽略大小写筛选。场景 URL 返回 GenerateSceneUrlResponse.items 中全部成功 feature，某项失败不抹去其他成功项，空目录回退一次空 scene；原 url/requestId/expireTime 保留首项兼容视图。技能安装/卸载请求显式携带 agentProvider/agentPlatform。CreditPackageQuery 的 fillAgent 默认true、要求明确作用域；旧 DescribeCreditPackageAgentsRequest 及 CloudAgent 兼容入口保留默认false，CloudAgent仍允许省略查询。响应支持 Pascal/camel、Data/data 多种云格式；知识库必需列表缺失不伪装空成功。

宿主 waitForGroupDirectory 仅等待认证和目录元数据，onColdGroupUpdate 不写 Inbox/游标；onReceived 只通知实时入站的新 Inbox，独立于 applied，排除重复和自发消息；历史补拉不触发该事件。普通和批次发送都在原Inbox事务中向各自信封owner校验发送者/群/消息ID/内容后标记localOrigin，不复制第二Outbox。listGroups/getGroup/resolveConversationGroup 消费原目录 owner，readHistoryPage 只读一页。onStatus 发布实际 connecting/authenticated/syncing/ready/degraded/closed。stream outlet 携带 Node 的 packet/seq/issuedAtMs/replayed，已关闭流仍补齐结束前的缺口后才通知 closed；连续无进展历史恢复有界，gap保留供新连接恢复。旧 streamHistory 保留原 Map 形状，readStreamHistoryPage 提供嵌套 state 与 packet records 的类型化 Node 绑定。

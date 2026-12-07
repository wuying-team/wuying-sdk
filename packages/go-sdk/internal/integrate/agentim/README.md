# Go SDK 内置 Agent IM 传输实现

默认热点5群预加载，首个群连续接收并应用后Ready；其余已有群按需同步，新入群自动同步。根配置和公开transport/agmessage均可配置热点数1–100。不存在自动全量回退；显式WaitForAllGroups与publish_only保留。详见[热点五群与按需同步](docs/AGMessage.md#热点五群与按需同步)。

本目录是 `wuying-sdk-go` 主模块的内部实现，不单独发布；应用使用根 Client/Manager。传输内部入口是 [`agmessage.Client`](agmessage/)。旧 Endpoint V2 根包、`wire` 和 `canonical` 已退役；不要再使用 `EnsureAgentUser`、`EnsureGroup`、`Sync/Checkpoint` 或旧下行 Pull 接口。当前中继和虚拟群消息由同一个 `agmessage.Client` 提供，内部使用两条独立的 WebSocket 连接。

接入方提供可刷新的 IM Token 和持久化 `MessageStateStore`（含原子安装实例 ID），设置 `RunFormAgentGateway` 或 `RunFormMindCenter`，再调用 `Connect`。AG 创建本地业务会话后，通过 `CreateVirtualGroup` 获得虚拟群；发 durable 消息用 `PublishDurable`，控制请求用 `RelayRequest` / `RelaySend`。详见[完整接入指南](docs/AGMessage.md)。

同一 `Client` 的已验证 IM 用户不能在重连时变化；换登录人必须先 `Close` 旧 Client，再创建新 Client。调用方提供的 `MessageStateStore` 必须按机器与人类 OWNER 隔离，不能把另一用户的群、收件箱、待发送记录或 `clientInstanceId` 交给新 Client。AG 当前使用 `Scope(machine, owner)` 在本地表中分区持久化；这只约束 SDK 本地状态，**不替代** AG Outbox、游标与 GC 的 owner 隔离。现阶段只验收固定单一 OWNER，不宣称同库 A→B 切换已可用。

AG 集成验收还须覆盖“同一 OWNER 的有效 Outbox 行先于首次机器连接写入”：这些行不能被旧 V2 存量门禁误挡，且只能在当前 OWNER 的群内投递。SDK 升级本身不能修复 AG 的首次订阅门禁或多 OWNER 共库问题；请在 AG 侧分别验收后再开放对应场景。

`PublishDurable` 返回有效 `accepted` 即表示 IM 已接手，接入方可以推进本地发送游标；此时 `Persisted=false`、`Seq=nil` 是正常结果，不要逐条等 OTS。`persisted` 是后续存储证据，**不**证明对方收到、已读或业务处理成功。结果为 `unknown` 时，保留原 `clientMessageId` 和数据，使用 `GetPublishState` / `RetryPublish` 对账或重试。

接收 durable 消息仍依赖群内 seq、历史补拉和 `receivedSeq` / `appliedSeq` 游标；这些接收能力不能因为发送侧不等 seq 而删除。成员离线不影响已验证的发送受理。

Go 现在也支持显式自然人身份：`Config.Role=RoleHuman`，默认按需同步；机器设 `RoleMachine`，默认也采用按需同步。双 Token 场景创建两个独立 Client，人端按需同步，机器端显式设 `ReceiveMode=ReceivePublishOnly`（仍可建群、发布及处理控制中继）。两份 Store/凭据/安装 ID 必须隔离，不自动复用、停掉人端或切换角色。机器独占群不保证在人端可见，业务副本分工由 AG 决定。详见[双角色接入](docs/AGMessage.md#双角色与只发布模式)和[可编译接线示例](examples/dual-role/clients.go)。

显式角色需要新版 IM Gateway 回显身份与接收能力，旧服务端不支持时明确报错，不会假装只发布生效。未设置 Role 的旧调用保持角色兼容与完整接收能力，初始化使用按需策略。新显式角色的同步中继仅在注册 `OnRelayRequest` 后才可作为同步接收方；注册/注销会重新建立控制连接以更新会话能力，异步中继不受这个开关影响。

从 `wuying-sdk-go` 根目录执行：`go test -race ./internal/integrate/agentim/...`、`go vet ./internal/integrate/agentim/...`。`local_e2e_test.go` 等真实环境测试需要显式授权和专用测试资源，普通测试不会自动访问或写入 OTS。

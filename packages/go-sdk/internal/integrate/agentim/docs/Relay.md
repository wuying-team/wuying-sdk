# 在线中继接入（统一 `agmessage.Client`）

> SDK 内部传输维护参考；以下包路径与示例仅供主模块内使用。应用通过根 Client/Manager 接入，见 [Go SDK 接入文档](../../../../README.md)。

新中继与虚拟群消息共用 `github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage.Client`。业务方只构造**一个 Client**；内部是 `/relay/v1/ws` 与 `/agmsg/v1/ws` 两条独立长连接，复用同一个 IM token provider 和持久化实例 ID。完整创建虚拟群、durable 收发和中继接入见 [AG 消息统一指南](AGMessage.md)。

仅需中继的用户控制端可设置 `Config.DisableGroupMessage=true`；仍使用同一 Client 类型与持久 Store，但只建立 `/relay/v1/ws` 连接，并以 `WaitRelayReady` 等待就绪。

```go
cfg := agmessage.DefaultConfig()
cfg.GatewayAddr = "https://jvs-im-ws-enterprise-test0.wuyinggw.com"
cfg.RunForm = agmessage.RunFormAgentGateway
cfg.Store = persistentStore // 实现 MessageStateStore + AtomicInstanceIDStore
client, err := agmessage.New(cfg, tokenProvider) // 仅创建这一个 Client
if err != nil { return err }
defer client.Close()

_, err = client.OnRelayRequest(func(ctx context.Context, req agmessage.RelayInboundRequest) (json.RawMessage, error) {
    return handleControlRequest(ctx, req.Data)
})
if err != nil { return err }
if err = client.Connect(ctx); err != nil { return err }
if err = client.WaitRelayReady(ctx); err != nil { return err }

result, err := client.RelayRequest(ctx, agmessage.RelayRequestOptions{
    SendOptions: agmessage.RelaySendOptions{
        TargetUserID: targetIMUserID,
        Data: json.RawMessage(`{"action":"create_conversation"}`),
    },
})
receipt, err := client.RelaySend(ctx, agmessage.RelaySendOptions{
    TargetUserID: targetIMUserID,
    Data: json.RawMessage(`{"event":"refresh"}`),
})
_ = result; _ = receipt; _ = err
```

`persistentStore`、`tokenProvider`、业务 handler 和目标 userId 由接入方提供；SDK 不注册用户。`Connect` 只等待群消息 ready，中继状态可用 `LinkState(LinkControlRelay)` 单独观察。`RelayRequest` 等对端业务结果，`RelaySend` 只等 IM 受理；它们的回执与 `PublishDurable` 的首段 Kafka `accepted` 不能混用。


## 入站去重与纯探针（2026-10-15）

中继 wire 不变，`Data` 始终由接入方解释。`RelayConfig.EphemeralRequest` 是默认关闭的
本地纯函数，仅可匹配无业务副作用、`Persist=false` 的同步探针；SDK 不接受发送者指定
“跳过去重”的 wire 标记。探针仍经过正常身份认证、解码、并发上限、处理器和 response ACK，
仅在处理结束后删除短暂内存记录，重复投递可以再次检查当前状态；不写长期去重存储。
异步消息、持久请求及未匹配操作继续使用普通去重。

`RelayDedupStore` 是可选的持久执行登记接口；统一 Client 会自动使用注入的
`MessageStateStore` 上的同名能力，也可由 `ControlRelay.DedupStore` 显式注入。
未协商服务端一次投递能力时，没有该能力的旧 Store 仍使用原内存窗口和 1024 条满额拒绝行为，不静默提前淘汰。
SDK 通过已验证接收身份、发送身份和 deliveryId 派生不透明存储键；记录内容为不可变请求指纹、
claimId、连接 sessionId、截止时间、完成标记及必要的冻结响应，不保存原请求正文或凭据。

业务处理器执行前必须原子 Claim；完成后以 claimId/hash CAS 保存终态，再从内存删除。
未过期记录只允许完全相同的投递重用，冲突拒绝；同一连接可以重传相同终态响应，
不把旧连接的冻结响应重绑定到新连接。重启后仍为 pending 的记录表示结果未知，
不得再次执行，也不得仅因过了 24 小时就删除。SDK 的登记与业务事务不是同一事务，
因此不承诺业务 exactly-once；结果未知须通过业务幂等/状态对账处理。
执行前 Claim 存储故障失败关闭并报告 STORAGE_UNAVAILABLE，不降级回内存继续执行。

已完成记录沿用 24 小时保留期。SDK 每分钟或每完成 128 条（先到者）触发一次
最多 256 条过期终态清理，不清理 pending；存储实现负责作用域隔离、原子性及磁盘容量监测。
内存只持在途及未成功持久化的保护记录，不再累计所有完成投递直到 1024 条。
配置/能力在创建 Client 时固定，不修改运行中的 cfg。旧进程的内存记录不会在升级时凭空迁移，
生产升级须排空在途写操作，旧结果未知的操作不能自动重放；既有部署在重建 Client 时已丢失
的去重事实无法由新增接口重建。短暂断线或重建 Client 不是清除重放保护的修复方案。


### Handler credit and response acknowledgements (2026-10-20)

HandlerConcurrency bounds actual application handler execution. A returned (or
recovered-panic) sync/async handler releases that execution permit before response
ACK waiting/retransmission. InboundCapacity still bounds complete outstanding
deliveries, including response ACK wait, and durable dedup retirement/completion
remains unchanged. Unacknowledged responses do not consume all execution permits
and prevent subsequent RPCs or probes from reaching the application. This does
not bypass a durable claim, drop an uncertain delivery, or remove ACK retries.


## 来源凭据、一次投递与完成记录回收（2026-10-29）

业务调用接口、Token、目标用户和回执含义不变。SDK 在新中继 hello 同时请求
`deliveryDedupMode=server_once_v1` 和 `requestFenceMode=session_seq_v1`。只有 welcome 明确确认
两项能力，并且某一条 delivery 实际携带合法 `requestFence`，该条投递才可以在完成后回收本地
保护记录。只确认旧 `server_once_v1`、或者同一连接收到的旧来源无 fence 投递，仍使用旧防重
窗口；旧来源的1024条历史记录满额不应阻挡携带新来源凭据的投递。

`requestFence` 是 SDK 自动维护的内部传输元数据，包含来源认证 `sessionId` 与该连接单调
`sequence`（1..9007199254740991），不进入业务 `Data`，不改变业务语义指纹，不要求接入方传参。
多个并发发送在同一短临界区内分配序号并完成实际写队列入队，避免大消息编码较慢导致高序号
先入队；锁外才等待网络写出和受理/业务回执。明确入队失败可以留下序号空洞，但序号不复用。
新认证连接从1重新计数，旧 RetryEnvelope 保持原始 SID/序号，不改绑到新连接。

`RetryEnvelope` 只增加可选内部 `requestFence`，既有保存数据缺省仍能读取。重试原封发送
requestId/issuedAt/dedupEpoch/data及原fence，unknown后不能刷新meta重新执行。旧保存数据没有
fence时，SDK不会在新连接上为它补发新凭据；IM只查询已有状态，不重新受理旧请求。有fence的
保存请求若当前连接不支持该能力，SDK明确返回 UNSUPPORTED_VERSION，不剥掉凭据发给旧服务端。

旧严格服务端明确拒绝 `deliveryDedupMode` 或 `requestFenceMode` 未知字段时，SDK最多重新握手
一次并同时省略两项能力。只接受当前物理连接握手期的远端 PROTOCOL_ERROR 完整未知字段消息，
frameId可缺省或匹配本次hello；冲突frameId、本地非法welcome、泛化协议错误均不触发降级。

IM 是来源防重和一次入队的权威：同一投递只进入冻结目标会话队列一次；内部重复调用只查询
已有事实，不再次入队；旧会话不可改绑；请求状态缺失、CAS结果未知、入队前后崩溃均不得自动
重建执行。来源 guard/owner 状态缺失也不能被解释为从未执行。请先升级全部 IM Gateway，再
使用新 SDK；旧只声明 server_once_v1 的SDK应由新IM降回旧保护，不宣称仅靠旧mode即可安全GC。

新能力下无 `RelayDedupStore` 时，热索引只保留排队、执行中和等待响应ACK的投递。同步响应
仍按既有预算重传完全相同字节，ACK后回收；预算耗尽或断线也不重新调用 handler。异步处理
结束后回收，delivery_release仅归还流控，不表示业务成功。实际在途容量、待ACK和写队列仍有界，
已经完成的历史数量不再作为新来源准入上限。

配置既有 `RelayDedupStore` 的接入方继续执行前Claim、完成写登记，无新AG存储或新表。
Claim失败不执行业务；新能力投递未进入业务时归还冻结会话额度。Complete失败仍报错并保留
磁盘pending；对受新来源保护的投递回收热记录，避免短暂故障锁死新请求；旧来源维持原内存
保护。不能删除pending或伪造完成；该登记与业务事务不在同一事务中，不承诺业务exactly-once。

容量拒绝的BUSY通过既有有界写队列尽力反馈，不新增拒绝重传协程。写队列/连接失败时仍可能
未知或超时，不能承诺BUSY必达。普通业务响应已有的有界ACK重传保持不变。

本次只涉及新中继，不修改群消息同步、InstantMsg、热点群Ready、普通IM或AG业务。

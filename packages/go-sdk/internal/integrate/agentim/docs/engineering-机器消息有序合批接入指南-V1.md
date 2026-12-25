> 内部工程说明，不属于客户 API。下面的旧公开入口已移除，仅保留实现与协议背景。

# 机器消息有序合批接入指南 V1

日期：2026-10-21。仅新 agMessage durable、显式机器模式。机器消息端默认合批，可显式关闭；普通人端、旧Role空值、纯中继、热点5群、目录查询及transient/流式接口不自动启用合批，不增加根业务SDK必填参数。

## 1 使用现有公开传输入口

已持有机器凭据和本地Store的宿主（如AG）使用 `github.com/aliyun/wuying-sdk-go/transport/agmessage`，不要引用 internal 或旧 agent-im-client-go。

```go
cfg := agmessage.DefaultConfig()
cfg.GatewayAddr = existingGatewayAddr
cfg.Role = agmessage.RoleMachine
cfg.ReceiveMode = agmessage.ReceivePublishOnly
cfg.Store = existingMachineOwnerStore
// 以下调优块可整体省略：RoleMachine且消息链路开启时，nil默认启用。
cfg.DurableBatch = &agmessage.DurableBatchConfig{
    Enabled: true,
    MaxDelay: 2 * time.Millisecond,
    MaxItems: 32,        // 零采用32，上限32
    MaxBytes: 192*1024, // 零采用192KiB，最小34KiB
}
client, err := agmessage.New(cfg, existingCredentialProvider)
if err != nil { return err }
defer client.Close()
if err := client.Connect(ctx); err != nil { return err }

receipt, err := client.PublishDurable(ctx, groupID, "", stableMessageID, data)
```

示例的 agmessage、time、ctx及宿主变量按已有工程引入。`data` 仍是带 `type` 的业务JSON，单条最多32KiB。批量仅替换传输封装，不解释业务正文。逐条调用API不变，允许并发调用以提供合批空间；逐条等待返回再发下一条没有足够消息供合批。

关闭须在New之前显式设置：

```go
cfg.DurableBatch = &agmessage.DurableBatchConfig{Enabled: false}
```

**nil不再表示关闭。** 保留现有Enabled bool接口：非nil配置的Enabled=false（包括空配置对象）明确关闭；只调容量/诊断时需同时Enabled:true。nil机器默认MaxItems=32、MaxBytes=192KiB、MaxDelay=2ms；显式配置中的MaxDelay=0仍表示不主动等待，不改变旧参数含义。配置在构造时复制，修改原指针不能热切换运行中的Client。

默认机器合批仍要求AtomicDurableBatchStore；自定义Store不支持时明确构造失败，不静默退回不可靠的内存队列。需要沿用旧Store/单发时显式关闭。人的RoleHuman、旧Role空值、DisableGroupMessage纯中继默认行为不变；人端显式开启合批仍拒绝。

连接需由IM确认 `durableBatchMode=ordered_v1` 和已验证OWNER；服务端关闭能力/旧版本/非机器身份必须明确失败，不回退单条。不要由调用方声明OWNER绕过服务端类型校验。

## 2 回执和顺序

- `receipt.State == PublishStateAccepted` 表示IM的Kafka受理已确认。无需等待 `Persisted` 或 `Seq`；不把本地入队视为成功。
- accepted 后接收、seq和异步落库由IM负责，业务可清理本地待发送事实。
- 同一机器、同一Store、同群以**原子本地入队顺序**为准，不保证并发goroutine开始时间的先后。每群最多一批未决，整批确认后才发后批。
- 不同机器可以同群并发，各自保序，群最终顺序由原Kafka/Redis seq链路决定。人的多设备连接不受机器队列写权限制。
- `PERSISTENCE_UNKNOWN` 不是明确失败，也不是成功。SDK保存原正文、ID、batchId、摘要和顺序，自动原批有界重试；不需要业务再次提供消息正文。
- 每轮最多5次，耗尽保留并暂停本群，不让后批越过；重连或现有 `RetryPublish` 可触发恢复。重试继续原批，不拆批、换ID或按单条降级。
- 本次明确拒绝（参数、权限、群关闭等）立即暂停，与Node一致；仍保留原批，因为不能据此证明更早未知尝试未提交。
- `GetPublishState` 在新模式返回原本地事实，不逐条远程等待持久化。不要拿缺seq判断发送失败。
- 已封批后的context取消/超时只结束当前等待，不能撤回，SDK继续恢复。尚未封批可原子取消。Close保留已落本地未决数据；未提交本地事务且未accepted的调用可能直接返回关闭。

## 3 复用Store，不提供新数据库

可选 `AtomicDurableBatchStore.UpdateDurableBatch(ctx, func(DurableBatchTx) error)` 必须支持同一事务的 GetMany/PutMany/DeleteMany/Scan。原 `MessageStateStore` 必选接口没有新增方法；能力缺失时不得开启批量。

一条正文一个KV；待发索引按本地单调序号排列，封批最多32条。空闲群首次入队与首批冻结共用一次原子提交；已有队列的整批accepted与下一批冻结共用一次原子提交，失败整体回滚。恢复时仅在缺少冻结批次时另行原子封批。不能拆成几次非原子SaveOutbound，也不会减少持久性等级或提前返回accepted。SDK拥有队列/租约/恢复策略，宿主只提供存储事务。

建议Store同时实现可选 `DurableBatchViewStore.ViewDurableBatch(ctx, func(DurableBatchTx) error)`：回调提供一致只读快照，PutMany/DeleteMany必须拒绝。SDK用它枚举待发群和读取已冻结批次；没有此能力时兼容退回Update事务，但不主动写租约。内置bbolt与AG SQLite均已实现，只读扫描不生成写预留或刷盘。租约由原固定调度协程每约3.33秒续期，其他修改事务仍原子核验代际并续租，不按扫描次数写库。

`MaxDelay`是并发攒批的最大短等待，只有单条调用在途时立即调度；并发时仍保留短窗口。串行调用不再固定增加2ms，但仍是一次调用一次确认，不承诺得到并发合批吞吐。同群元数据批读去重，不为每条入队重复读取含整批正文的冻结记录。

内置bbolt State复用原文件/账号scope和独占文件锁，AG State复用原SQLite `ag_message_state`。不新建数据库/业务表。每scope最多1024条待发、32MiB正文、128群；容量不足明确OVERLOADED。accepted出站记录沿用原保留策略，unknown不按年龄删除。存在未决队列时群清理拒绝，不静默清正文。

本地写权为随机owner+代际+10秒租约，每次修改均检查。同一Store只允许一个机器Client推进；跨两个独立数据库不能互相fence，不支持用同一机器身份部署独立双写。

Close最多等待worker5秒，未完成时不提前释放写权，下一实例可能需等待原10秒租约到期；磁盘/事务自身阻塞不作固定时间内恢复承诺。

Store租约绑定服务端已验证机器userID和OWNER。Token刷新继续原队列；OWNER切换须选择原有正确scope并新建Client，错误scope明确拒绝。A→B→A恢复A原scope；不能把A未决消息转给B。

## 4 发布和回滚

先发IM消费者兼容解码，再发rpc-msg和msggateway，确认允许 `agMessage.durableBatch.enabled`，最后升级默认开启的机器SDK。未支持ordered_v1的旧服务端会被新机器SDK明确拒绝，不能静默降级。需要临时继续旧单发时，在发送端显式Enabled:false。旧SDK没有新字段时继续旧单条路径；人端/流式协议不变。

**宿主封装注意：** 如果原代码只在开关true时填写DurableBatch，false时什么都不做，新SDK会将后者解释为默认开启。关闭分支必须显式传入`&DurableBatchConfig{Enabled:false}`。AG在2026-10-21后续接线已同步：消息总闸内缺省开启，显式false关闭，配置保存后保留false；WithDurableBatch包括false也写入SDK配置。该AG接线不修改Outbox业务或vendor，其他宿主也须自行确保显式关闭不会变成空操作。

变更发送模式前先收口原未决队列；关闭配置不是撤销已封批消息、不是清库或把原批改成单发，不自动迁移没有可靠发送顺序的旧未决记录。

出现问题先停止新批量发送并保留原队列，不清数据库。Kafka存在批次积压时必须保留消费者解码能力，不能直接回滚到看不懂批次的旧msgtransfer。当前AG临时vendor快照和未发布SDK commit不等同已发布模块版本，按AG来源清单构建。

## 5 验证边界

本地覆盖摘要互通、合批/大小、ACK丢失原批重试、bbolt重开、SQLite原子写、单写接管、取消、旧回执、OWNER隔离和旧人端。真实本地Kafka/Redis测试500条完整收到并能查历史，支持两AG同群验证各自局部顺序。

该测试的Transfer/Push编排为受控模拟、OTS为fake，不代表预发端到端延迟。性能细分应区分SDK本地存储、WS/RPC编解码、Kafka确认和接收端持久化；不能用关闭刷盘后的诊断数据作为产品配置收益。P95≤2秒仍需生产链路实测，不作吞吐或延迟保证。

## 6 可选分段诊断（2026-10-21）

仅开启机器durable合批时生效。构造Client前给现有合批配置增加可选回调，原接入与回执接口不变：

```go
// 缺省配置为nil；不能直接解引用。若原来明确关闭，保留关闭意图，不自动打开。
if cfg.DurableBatch == nil {
    cfg.DurableBatch = &agmessage.DurableBatchConfig{Enabled: true, MaxDelay: 2 * time.Millisecond}
}
cfg.DurableBatch.Diagnostics = func(e agmessage.DurableBatchDiagnostic) {
    existingDiagnosticLogger(e) // 宿主现有诊断输出；不可再查询消息正文或Token。
}
```

`existingDiagnosticLogger`为宿主已有日志函数，不是SDK新增依赖。`Diagnostics=nil`默认关闭采集，不代表`DurableBatch=nil`关闭机器合批。启用时每个发送器只启动一个固定诊断协程、128项内存队列，队列满丢日志并增加`DroppedEvents`，不等待日志完成、不改变发送/重试/本地事务。回调panic被隔离；回调必须最终返回，Close不等待日志回调，不对阻塞回调反复创建协程。关闭或队列满时允许丢诊断，不能因缺日志认定消息丢失。

- `Stage=publish`：逐条`ClientMessageID`，`PrepareUs`为校验/规范化等，`EnqueueUs`包含等待入队协程及入队原子事务，`AcceptedWaitUs`为本地提交后等待本条结果。它不是本地CPU耗时，可能在等前批完成。`TotalUs`为本次SDK调用内部总耗时，不含压测脚本调用前的任务排队。
- `Stage=attempt`：`BatchID + FrameID + Attempt`关联网关，最多32个`ClientMessageIDs`关联逐条事件；每个网络尝试一条。`SealUs`为读取/恢复封批，`WireEncodeUs`为批次字节校验/准备，仅首尝试记录，二者不包含在attempt的`TotalUs`内。
- `FrameEncodeUs`为call帧编码；`WriterWaitUs`为原WS写锁等待；`WriteUs`为`TransportConn.Write`调用时间，可能含宿主传输封装，不是纯网络上传耗时。
- `ReplyReceivedAtMs`在`Read`返回处取时间；`ReplyDecodeUs`与`ReplyDispatchUs`分开测。`SocketRoundTripUs`从Transport Write开始到Read返回，包含服务端处理，不是纯网络RTT。
- `ReceiptValidateUs`为批次回执校验；`SettleUs`为本地确认Store调用全过程（包含冻结下一批）。`SettleBodyUs`为事务回调累计，`NextFreezeUs`是其中子项；`SettleWaitCommitUs=SettleUs-SettleBodyUs`包括Store锁等待、开事务/提交等，不能直接称为磁盘fsync。
- `CompletedAtMs`不等于回执刚收到。回执可能早于Write返回，`ReplyBeforeWriteDone=true`时Write与SocketRoundTrip重叠，不可简单相加。Us字段用单调时钟，AtMs墙钟只作检索，禁止直接相减作为跨机器网络延迟。

不记录正文、凭据、摘要或原始错误文本。只采集新批次；原单条durable、transient/流式、目录和历史补拉不生成这些事件。Node/Web接收端无需变更。

## 7 原生保序批量提交接口（PublishDurableBatch，2026-12-23）

机器宿主（如 AG Outbox）手持一组同群有序待发消息时，若在循环里逐条同步调用 `PublishDurable` 等待回执，会导致 SDK 在途并发数始终为 1，线上的 `durable_batch_publish_v1` 退化为单条批（`messages: 1`）；而直接并发起多个 goroutine 调用单条接口则无法保证入队顺序。为此 SDK 在 `agmessage.Client` 上新增了保序切片批量提交入口，原有单条接口保持不变：

```go
const MaxBatchPublishItems = 256

type DurablePublishItem struct {
    ClientMessageID string
    Data            json.RawMessage
}

type PublishItemResult struct {
    ClientMessageID string
    Receipt         PublishReceipt
    Err             error
}

type BatchPublishResult struct {
    Items           []PublishItemResult
    ConfirmedPrefix int
}

// 示例：一次提交同群连续持久消息，并仅推进已连续确认的前缀游标。
res, err := client.PublishDurableBatch(ctx, groupID, "", batchItems)
if res.ConfirmedPrefix > 0 {
    advanceOutboxCursor(batchRows[res.ConfirmedPrefix-1].ID)
}
if err != nil {
    // 保留 batchRows[res.ConfirmedPrefix:] 的原 ClientMessageID / Retry 句柄按原序恢复。
    return err
}
```

关键行为契约：

1. **原子按序入队、不插队、零 `MaxDelay` 等待**：显式 `PublishDurableBatch` 将整个切片（`1..256` 条，满足单事务 KV 写入上限）作为一个任务投入单写 `intake`，跳过 `2ms` `MaxDelay` 短等待，并在同一次 `UpdateDurableBatch` 事务内按切片顺序连续分配 `DurableBatchOrder`。并发的其他单条或批量请求只能排在整批之前或之后，绝不插进切片中间。
2. **自动拆批与同群单批在途**：超出 `32` 条或当前协商封批上限（阶段 1/2 为 `192 KiB`，协商 `256k_v1` 且 `maxPublishDataBytes > 32768` 时默认 `480 KiB`）时自动按序拆批；同群同一时刻最多 1 个冻结批次在途，前批拿到服务端 `accepted` 并落盘结算后才发出下一批。
3. **部分成功与前缀推进**：`Items` 与输入切片严格一一对应。`ConfirmedPrefix == len(items)` 时顶层 `err == nil`；部分成功（`0 <= ConfirmedPrefix < len(items)`）时，顶层 `err` 返回 `Items[ConfirmedPrefix].Err`。调用方只推进前 `ConfirmedPrefix` 条游标，剩余未决项保留原冻结批次与原 `ClientMessageID`（通过重连、原 ID 重提或 `RetryPublish` 恢复，禁止换新 ID 或跳过未决项）。
4. **取消安全与前置校验**：提交前校验参数、批内重复 `ClientMessageID`、JCS 合法性及协商字节上限（任一项不合法整批拒绝、零落盘、不暂停群队列）；调用方 `ctx` 取消时，仅从同群 `pending` 实际队尾单事务逆序撤销尚未封批且无共享等待者的连续后缀（`State = PublishStateNotAccepted`），已封批在途项保持 `PERSISTENCE_UNKNOWN` 继续恢复，绝不产生中间序列空洞。未开启机器合批或 `RoleHuman` 调用时明确返回 `UNSUPPORTED_VERSION`，不静默降级单发。

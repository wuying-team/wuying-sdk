> 内部工程说明，不属于客户 API。下面的旧公开入口已移除，仅保留实现与协议背景。

# 消息合批升级与接入变更指南 V1

日期：2026-10-21。适用于源码提交 `55bf486215f33d6e0d2cc3147902ea46ed5b7f79` 已包含的 Go SDK 消息有序合批及耗时诊断。本文随 Go 模块提供，不表示新增版本号、修改 AG 业务协议或已经替接入方发布应用。

结论：普通根 Client / Manager 接入不需要改发送接口或增加必填参数；直接使用 `transport/agmessage` 的机器宿主需要核对服务端能力、Store 和开关透传。升级 SDK 不要求业务自行组批、分配 Seq、等待 OTS 或解析 Kafka。

## 一 接入方先判断自己属于哪一类

| 接入方式 | 必须检查或调整 | 不需要改变 |
|---|---|---|
| 根 `wuying.NewClient` 和业务 Manager | 升级实际模块或应用制品，保留既有登录、持久化和关闭流程 | 原发送/订阅/业务流接口；不新增合批、OWNER、平台或身份必填参数 |
| AG 等机器宿主，使用公开 `transport/agmessage` | `RoleMachine` 且消息链路开启时，未填 `DurableBatch` 现在默认开启；核对原子 Store、IM 协商和关闭透传 | 原 `PublishDurable` 逐条接口、群寻址、业务 data 内容、原中继连接和接收模式 |
| 显式 `RoleHuman`、旧 Role 空值或 `DisableGroupMessage=true` | 不要为提速而伪装成机器；继续已有角色和能力配置 | 不会自动开启机器合批；纯控制中继、热点 5 群、目录和接收调度不因此改变 |
| 直接机器宿主但尚未准备好原子 Store / 服务端 | 在构造 Client 前明确关闭合批，或先完成适配；不能把构造失败自动伪装成成功 | 仍可明确选择原单条发布，不需要新数据库或新增服务端表 |

根业务 Client 内部采用人身份消息接收路径，与机器发布默认值是两个边界。下文的 `PublishDurable` 回执和 `RetryPublish` 专属于底层消息传输，不替代根 `ConversationManager.SendMessage`、`SendMessageStream` 的任务受理、结果和未知执行查询。

## 二 机器宿主的必查清单

1. **确认升级的是实际构建使用的 SDK。** 更新 go.mod/go.sum；使用 vendor 的工程还要更新 vendor 和来源记录。只改依赖声明、不更新实际 vendor，或只改本地源码、不重建正在运行的 AG，不算完成升级。不要求切换既有构建模式。
2. **IM 先准备好。** 先部署支持批次解码的 MsgTransfer，再部署支持 `ordered_v1` 的 RPC-Msg/MsgGateway，并允许机器合批。关闭能力或旧版本会让新机器连接明确失败，不会静默降级单条。
3. **自定义 Store 提供 `AtomicDurableBatchStore`。** 复用已有文件、账号 scope 和事务；同一事务完成批读、批写、删除和有界扫描。缺失能力会使 `New` 返回 `durable batch requires AtomicDurableBatchStore`，而不是悄悄使用内存队列。
4. **显式关闭必须到达 SDK。** 老封装若只有 `if enabled { cfg.DurableBatch = ... }`，false 分支留 nil，现在会变成默认开启，必须修正。
5. **保留持久文件与正确 scope。** 同一机器/OWNER 的恢复继续原 Store；不要换临时路径、清库、让两个独立数据库共用同一机器身份双写，或将 A 的未决队列交给 B。
6. **若宿主仍要求 `Persisted=true` 或 `Seq>0` 才推进，应移除该要求。** 有效 accepted 已表示发送到 IM 成功；后续接收、排序和持久化由 IM 负责。SDK 本地入队或 WS 写出不是这个成功边界。
7. **核对自定义消息 ID。** 新合批的 clientMessageId 为 1–128 字节，字符集 `[A-Za-z0-9._:-]`；UUID 和 `agout_` 加十六进制摘要符合要求，空格、中文、`/`、`@` 不符合。自定义 `Config.IDs` 产生的帧 ID 也须满足该约束。不得修改已冻结消息的 ID 或内容来绕过错误。
8. **升级前收口需要保序的旧未决发送。** 重发同 ID 的旧未决记录若没有可靠入队序号，会明确返回 `UNSUPPORTED_VERSION`，不自动重建顺序；已经 accepted 的旧事实无需重发。不要用清库或新 ID 跳过未知旧消息。

SDK 根入口的 bbolt 适配已具备批量能力；AG 自定义 SQLite State 需要其自身版本提供适配。SDK 提交不等于 AG 的依赖、vendor、适配器和部署也已更新。AG 的业务 Outbox 扫描、消息计划和 processed 游标仍归 AG，本文不要求改写其内容协议或业务处理逻辑。

## 三 配置与开关示例

### 默认机器构造

以下为可编译的公开入口示例；调用方传入原有 cfg 和凭据提供方。保留原来的 GatewayAddr、Store、ControlRelay、接收模式及其他能力，不为开启合批重建第二条业务连接。

```go
package upgradeexample

import agmessage "github.com/aliyun/wuying-sdk-go/transport/agmessage"

func NewMachineTransport(cfg agmessage.Config, credentials agmessage.CredentialProvider) (*agmessage.Client, error) {
    cfg.Role = agmessage.RoleMachine
    // DurableBatch 为 nil 时默认开启；原 Store 必须提供原子批量能力。
    return agmessage.New(cfg, credentials)
}
```

此函数只构造 Client。后续沿用宿主原流程注册 handler、Connect 和 Close；接收型 Client 不要因复制示例而移除既有 `OnDurableMessage` 注册。身份仍由原凭据提供方及 IM 校验，不靠调用方声明 OWNER。

### 将宿主开关完整透传

```go
package upgradeexample

import (
    "time"
    agmessage "github.com/aliyun/wuying-sdk-go/transport/agmessage"
)

func SetBatchEnabled(cfg *agmessage.Config, enabled bool) {
    batch := agmessage.DurableBatchConfig{MaxDelay: 2 * time.Millisecond}
    if cfg.DurableBatch != nil {
        batch = *cfg.DurableBatch // 保留已有容量、等待窗口和诊断配置。
    }
    batch.Enabled = enabled
    cfg.DurableBatch = &batch // false 也必须填写，不能留 nil。
}
```

在 `New` 之前调用，cfg 必须非 nil。`nil` 代表符合角色条件时缺省开启；`&DurableBatchConfig{Enabled:false}` 明确关闭，非 nil 空配置也表示关闭。只填写诊断或容量而忘记 `Enabled:true`，会保持关闭。运行中修改原 cfg 不会热切换 Client。

### 正确判断传输发送成功

```go
package upgradeexample

import agmessage "github.com/aliyun/wuying-sdk-go/transport/agmessage"

func IsIMAccepted(receipt agmessage.PublishReceipt, err error) bool {
    return err == nil && (receipt.State == agmessage.PublishStateAccepted ||
        receipt.State == agmessage.PublishStatePersisted)
}
```

仍逐条调用原 `PublishDurable(ctx, groupID, "", stableMessageID, data)`。本轮新合批正常返回 accepted；上例同时认可旧路径更强的 persisted 状态，但不再要求它或非空 Seq。accepted 后业务可以按原成功流程推进自己的 Outbox 游标或清理待发送业务行；不要手工删除 SDK 私有 outbound、batch 或 lease 数据，也不要据此标记对端已读或 AG 业务已执行完成。

`PERSISTENCE_UNKNOWN` 不算成功，也不是“确定没有发送”。SDK 会保留原消息 ID、正文和冻结批次，自动进行有界重试；耗尽后暂停该群，后批不能越过。需要恢复时使用原身份/Store、重连或将 SDK 错误自带的 Retry 句柄传给现有 `RetryPublish`；第二个参数是 `*agmessage.PublishRetry`，不是消息 ID 字符串。不换 ID，不重新构造不同内容，不拆批单发。新模式的 `GetPublishState` 返回本地可证明事实，不逐条远程等待落库；不能用它轮询强求 Seq。

下例只在需要恢复已暂停发送的受控入口调用，不要在每次错误回调中递归无限重试；它不是 SDK 新增 API，也不用于重发根业务 Manager 的 Agent 任务。

```go
package upgradeexample

import (
    "context"
    "errors"
    agmessage "github.com/aliyun/wuying-sdk-go/transport/agmessage"
)

func RetryUnknownPublish(ctx context.Context, client *agmessage.Client, original error) (agmessage.PublishReceipt, error) {
    if original == nil {
        return agmessage.PublishReceipt{}, errors.New("requires an original unknown publish error")
    }
    var outcome *agmessage.AGMessageError
    if !errors.As(original, &outcome) || outcome.Code != agmessage.CodePersistenceUnknown || outcome.Retry == nil {
        return agmessage.PublishReceipt{}, original
    }
    return client.RetryPublish(ctx, outcome.Retry)
}
```

封批后的 context 取消或超时只结束当前等待，不撤回已发送批次，SDK 仍按原队列恢复；尚未封批时可由 SDK 原子取消。不能把本地超时直接认定为确定未发送并换 ID 重投。根业务 Manager 的取消/任务结果仍按其原合同，不由传输取消代替。

若收到明确的 `OVERLOADED`，按原业务待发队列限速和退避，避免继续扩大并发或清理未决数据；它不是 accepted。单条 data 仍须是包含非空 `type` 的业务 JSON，单条字节上限不是合批容量。

## 四 可选性能优化

合批对外仍是逐条调用、逐条结果，业务不要自行创建 Kafka 批次或合并消息 data。现有循环若每次等待一条回执后才发送下一条，升级后仍可用，但通常每批只有一条，不会自动获得高并发吞吐。

只有在接入方的业务队列、游标和顺序要求允许时，才考虑**有界**并发提交。可先用 8 并发做本地验证，再按真实数据评估 16/32；这些是评估起点，不是 SDK 必填参数或性能承诺。不要直接给 AG Outbox 加 goroutine、无界 `Promise.all` 或每消息一个协程；未经验证不得并发推进连续处理游标。

同一机器同群按 SDK **原子本地入队顺序**发送，不保证 goroutine 启动顺序、切片 index 或业务时间戳顺序。若业务要求输入数组严格按 index 到达，不可直接改成任意并发调用。不同 AG 各自保序，群最终 Seq 由 IM 决定。默认每批最多 32 条/192 KiB，单条 data 最多 32 KiB；更大的业务正文不能靠调合批参数绕过单条限制。

### 可选开启批量耗时诊断

```go
package upgradeexample

import (
    "time"
    agmessage "github.com/aliyun/wuying-sdk-go/transport/agmessage"
)

func ConfigureBatchDiagnostics(cfg *agmessage.Config, write func(agmessage.DurableBatchDiagnostic)) {
    batch := agmessage.DurableBatchConfig{Enabled: true, MaxDelay: 2 * time.Millisecond}
    if cfg.DurableBatch != nil {
        batch = *cfg.DurableBatch // 不偷偷打开调用方已经明确关闭的开关。
    }
    batch.Diagnostics = write
    cfg.DurableBatch = &batch
}
```

同样在 `New` 之前配置。回调只接收时间和关联元数据，不得额外查询正文或 Token；队列有界、满时可丢诊断，回调必须及时返回。`TotalUs` 不含调用 SDK 之前的业务/压测排队；`SocketRoundTripUs` 包含服务器处理，不是纯网络 RTT；嵌套指标不能重复相加。详细字段见[机器消息有序合批接入指南](./engineering-机器消息有序合批接入指南-V1.md)。

中继时间诊断是另一条可选日志链路：根 Client 沿用已有 Logger 的 Debug；直接宿主在原 RelayConfig 上设置 Diagnostics，不要覆盖原 URL、PeerKind 或其他字段。`write_finished` 仅说明本地写调用边界，不能替代有效 accepted；诊断不是新的业务确认机制。

## 五 发布 回退与验收

升级前先验证宿主 Store 和实际 IM 协商，再替换应用制品。Go 可用 `go list -m -json github.com/aliyun/wuying-sdk-go`、`go version -m <应用二进制>` 核对构建依赖；本地 replace、旧 vendor 或未保留模块信息时还应检查实际源码/来源清单，不能只看主应用提交号。

切换关闭前停止新发送并收口未决队列。关闭不迁移旧 namespace、不删除 unknown、不把原批改成单条；关闭期间不会由已关闭的批量发送器恢复旧未决批次，需要回到原身份/Store 的批量模式继续处理。不能借回退绕过未知批次的顺序屏障。Kafka 有批次积压时保留服务端解码能力，不回滚到不认识批次的 MsgTransfer。

接入方最少应验证：默认开启和显式关闭均符合预期；收发及历史 ID/内容/Seq 一致；丢回执后原 ID 重试；进程重开后使用原 Store 恢复；原中继、流式、热点 Ready 和新入群流程仍可用。不得靠清库让测试通过。

2026-10-21 的一次预发样本是 1000 条 × 32000 字节、并发 32，整批全收到 16.911 秒，逐条端到端 P95 16.016 秒（含发送排队）；SDK 调用到接收回调 P95 744.90 ms。默认合批不等于业务 Outbox 自动并行，也不承诺端到端 P95≤2 秒。

普通根业务接入可继续[现有 README](../README.md)；流式分类、streamId/start/end、缓存恢复仍按[流式消息接入指南](./engineering-流式消息接入指南-v1.md)，本轮没有自动把 durable 改成 transient 或修改 Hub/Store 业务内容。

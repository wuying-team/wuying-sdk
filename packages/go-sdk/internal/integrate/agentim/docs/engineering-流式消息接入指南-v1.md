> 内部工程说明，不属于客户 API。下面的旧公开入口已移除，仅保留实现与协议背景。

# 流式消息接入指南 v1：Go 业务端与 AG 宿主

更新：2026-10-16。适用代码基线：`71c56ec` 及包含该能力的后续版本，协议为 `replay_v1`。模块为 `github.com/aliyun/wuying-sdk-go`，不再引用独立的 `agent-im-client-go` 或 Go `internal` 包。

## 0. AG 同学从这里开始：必须改哪些地方

**结论：不能只升级依赖、把 `PublishDurable` 改名就上线。** 需要同时修改依赖与初始化、流身份/组包、发布分支、回执判定、自定义 Store、Outbox 恢复和验收。SDK 负责流内传输序号、协议校验和有限回放；AG 负责识别自己的流生命周期、冻结发送计划、解释正文。本文不规定 `TEXT_MESSAGE_END` 或 `RUN_FINISHED` 等业务事件与流结束的一对一关系，也不要求最终结果关联字段。

以下落点根据本机 `Agent-gateway` 的 `5d4adc6a` 核对，**不是对 AG 远端最新分支的断言**。开始开发先记录 AG 实际 HEAD；如果文件已迁移，按符号定位，不要将旧文件整体覆盖回去。

| 顺序 | AG 当前落点 | 必改内容 | 完成判据 |
| --- | --- | --- | --- |
| A1 | `go.mod`、import、`vendor` | 迁到 `github.com/aliyun/wuying-sdk-go/transport/agmessage`；核对实际依赖包含流式接口和回执修复，不保留失效的旧目录 replace | 普通构建和 vendor 构建指向同一 SDK 版本 |
| A2 | `internal/channel/relay/machine.go: NewMachine`，以及实际分支的 Client 装配点 | 在现有机器 Client 配置增加 `StreamModeReplayV1`；沿用原 Token、State、OWNER scope、ControlRelay 和 handler | 中继仍可用；消息连接确认新能力后才发流包 |
| A3 | 产生 `Source=hub` / `DataType=hub_frame` 的业务入口、Outbox 元数据 | 由 AG 标识可短期丢弃的流包，并持久保存 streamId、phase 和传输类型 | 重启、重试不变流、不重复 start；其他 Hub/Store/Agent 数据保持原类型 |
| A4 | `internal/outbox/agmessagepush/channel.go: Publisher / Push / publishRows` | 新增流式发布接口和分支；按流拆批、冻结分片，不再全部走 durable | durable 原路；新流使用 transient+stream；不双发 |
| A5 | 同文件 `publishRows` 的回执校验 | 按实际发送类型校验；新流只接受合法 `transient + accepted` | 不再硬编码只允许 `DeliveryClassDurable`，也不要求流包 persisted/seq |
| A6 | `internal/outbox/agmessagepush/state.go` | 实现 `AtomicStreamOutboxStore`，补路由字段兼容、scope 隔离和群清理 | 原子分配/结算，重启可恢复；不能复用原无条件 upsert 充当并发安全保证 |
| A7 | `internal/outbox/agmessagepush/service.go`、`internal/outbox/consumer.go` 及实际恢复调度器 | 明确连续 ack、部分批成功、unknown 挂起、错误隔离、GC 和开关切换 | 不误推进未确认行；一条永久失败流不能永久重试整个 Hub 批次 |
| A8 | 上述模块单测、SDK 合同测试、集成测试 | 按第 10 节逐项留证 | 区分本地、真实 IM、UI、性能，未测不写 PASS |

本机 AG 快照仍引用 `wuying-sdk/agent-im-client-go/agmessage`，且 `State` 仅声明原 `MessageStateStore` 和 `AtomicInstanceIDStore`。**这些适配不会因 SDK 仓库有新代码就自动完成。** 不要直接使用本机 SDK 路径作为最终交付依赖；实际拉取渠道、版本和 vendor 更新沿用 AG 的发布规范。

### 0.1 不能顺手改变的边界

- 不更换 Token 身份、不取消 OWNER/scope 隔离、不新建每包 Client、不关闭现有中继 handler。
- `store`、`agent` 和尚未明确分类为可短期丢弃的 Hub 事件继续原 durable 链路；**不能将全部 `Source=hub` 一刀切为流式**。
- 不将原 `SendMessageStream` 业务命令改成低层传输接口；不要求 IM/SDK 理解 AG 信封、文本、工具或最终答复。
- 不重新分配 durable seq，不用 stream.seq 推进 durable 接收/应用游标；服务端 Topic/消费组由 IM 侧部署，AG 不直接操作 Kafka。
- 本文是改造任务与合同，不代表 AG 上述功能已经实现；本文更新本身不会修改 AG 数据库或代码。

## 1. 选择正确入口

| 接入方 | 公开入口 | 能力 |
| --- | --- | --- |
| 使用统一 SDK 的 Go/移动端业务 | 根包 `wuying.Client`、`config`、`model` | 可选启用 `Streaming`（`UserConfig.Streaming.OnEvent`）接收原始流事件；仍使用已有 Manager 发业务命令 |
| 已自行持有 IM Token、持久 Store 的 AG/MindCenter 宿主 | `transport/agmessage` | 发送流包、接收流包及查询短期回放 |

`ConversationManager.SendMessageStream` 是已有业务命令与 Turn 结果接口；`agmessage.Client.SubscribeStreamEvents`（兼容保留 `Deprecated` 别名 `OnStreamEvent`）与根 `UserConfig.Streaming.OnEvent` 是原始传输观察接口。启用后不会自动把业务内容改成流包，AG 发布侧仍须接线。不要再创建一套旧 OpenIM/V2 Client。

## 2. 运行前提和确认语义

- IM 须已部署并启用流式能力及对应资源。配置只协商能力，不会替你创建服务端资源。人和 AG 的注册、Token、地址及虚拟群须属于同一实例；SDK 不注册用户或修复 OWNER。
- `data` 是带非空 `type` 的 JSON 对象，单包规范 JSON UTF-8 上限 **32 KiB**，业务字段由宿主与接收端约定。
- 流包是 `transient + stream`，不写 OTS 消息历史。有效回执为 `State=accepted`，表示 IM 已接手；`Seq=nil`、`Persisted=false` 正常。它不表示对端收到或业务执行完成。
- 只有显式启用才发送新流包，缺省不启用。原 durable Inbox、received/applied 游标、控制中继和业务最终结果逻辑继续使用原链路。
- 本文是源码/本地验证基线，不声称所有预发或生产已开启；真实 Kafka/Redis/多 Pod、UI 与性能要按目标环境单独验收。

## 3. 根 Client：接收原始流事件

```go
package streamexample

import (
    "context"

    wuying "github.com/aliyun/wuying-sdk-go"
    "github.com/aliyun/wuying-sdk-go/config"
    "github.com/aliyun/wuying-sdk-go/model"
    "github.com/aliyun/wuying-sdk-go/transport/agmessage"
)

func OpenView(ctx context.Context, login wuying.ClientOptions, dataPath string,
    target model.ConversationRef, consume agmessage.StreamHandler) (func() error, error) {
    client, err := wuying.NewClient(login, &config.UserConfig{
        ClientID: "your-product",
        DataPath: dataPath,
        Streaming: &config.StreamingConfig{Enabled: true},
    })
    if err != nil { return nil, err }
    stop, err := client.OnStreamEvent(ctx, consume)
    if err != nil { _ = client.Close(); return nil, err }
    conversations, err := client.BuildConversationManager(ctx)
    if err == nil {
        _, err = conversations.SyncConversation(ctx, target)
    }
    if err != nil { stop(); _ = client.Close(); return nil, err }
    return func() error { stop(); return client.Close() }, nil
}
```

示例使用既有业务会话，在打开目标会话前注册回调；`target` 是 `RuntimeID + ConversationID`，不是 IM groupId。多个页面共享 Client 时，页面只退订，应用统一关闭 Client。根 Client 继续接收原来的登录参数，不能把 IM Token 填进 `LoginToken` 字段。

也可在 `Streaming.OnEvent` 配置一个回调；根 Client 支持多个 `OnStreamEvent` 订阅。配置回调与订阅会同时执行，同一消费者选一种即可。未启用时根 Client 的订阅返回 `UNSUPPORTED_VERSION`。

## 4. AG 宿主：开启发送能力

已有统一 `agmessage.Client` 的宿主，**优先在原配置上增加 `StreamMode` 并复用原 Client**，不要为每条消息新建连接。宿主提供的 Store 除原 `MessageStateStore`、`AtomicInstanceIDStore` 外，发送流包必须实现 `AtomicStreamOutboxStore`。

下面是独立纯发送宿主的最小构造示例。它关闭控制中继，仅用于说明消息发布；现有 AG 需要中继控制时应沿用原配置，不复制该关闭项。

```go
package streamexample

import (
    "context"
    "encoding/json"

    "github.com/aliyun/wuying-sdk-go/transport/agmessage"
)

type StreamStore interface {
    agmessage.MessageStateStore
    agmessage.AtomicInstanceIDStore
    agmessage.AtomicStreamOutboxStore
}

func OpenPublisher(ctx context.Context, gateway string, store StreamStore,
    credentials agmessage.CredentialProvider) (*agmessage.Client, error) {
    cfg := agmessage.DefaultConfig()
    cfg.GatewayAddr = gateway
    cfg.ClientID = "your-agent-host"
    cfg.Role = agmessage.RoleMachine
    cfg.RunForm = agmessage.RunFormAgentGateway
    cfg.ReceiveMode = agmessage.ReceivePublishOnly
    cfg.DisableControlRelay = true // 纯发送示例；统一 AG Client 保留原中继配置。
    cfg.StreamMode = agmessage.StreamModeReplayV1
    cfg.Store = store
    client, err := agmessage.New(cfg, credentials)
    if err != nil { return nil, err }
    if err = client.Connect(ctx); err != nil { _ = client.Close(); return nil, err }
    return client, nil
}

func PublishPacket(ctx context.Context, client *agmessage.Client,
    groupID, streamID, clientMessageID, phase string, data json.RawMessage,
) (agmessage.PublishReceipt, error) {
    // 空 conversationID 由 SDK 根据已知 groupID 规范化；不传业务会话 UUID。
    return client.PublishStreamTransient(ctx, groupID, "", clientMessageID,
        agmessage.StreamSend{ID: streamID, Phase: phase}, data)
}
```

凭据 provider 返回本次身份的 IM Token；通过既有安全凭据源读取，不输出日志。使用已经创建/恢复好的虚拟群 groupId；示例不自动建群、改成员或写 user 表。宿主在生命周期结束时调用 `Close()`。

调用顺序为同一 streamId 的 `start → delta… → end`。逻辑包使用稳定且各不相同的 clientMessageID，例如同一业务 Outbox 项的 ID。phase 使用 `StreamPhaseStart/StreamPhaseDelta/StreamPhaseEnd` 常量。SDK 自动分配从 1 开始的流 seq，并冻结 `issuedAtMs`；调用方不传这两个字段。

同一流不要并发启动 start/delta/end：SDK 会串行保护分配，但不保证竞争 goroutine 的业务调用顺序。上一包结果未知时暂停该流，先恢复原包；end 不能越过未确认包。不同流可以独立推进，宿主仍应限制总体并发与内存。

### 4.1 原子 Store 必须保证什么

| 方法 | 必须在宿主 Store 实现的语义 |
| --- | --- |
| `BeginStreamPacket` | 一次事务冻结 seq、issuedAtMs 和完整 OutboundEnvelope；分配失败不消耗 seq；同 ID 同内容复用原信封 |
| `SettleStreamPacket` | 一次事务写入原包结果和流状态；accepted 的 end 封流，确定拒绝标记 broken；重复结算幂等 |
| `LoadStreamSendState` | 读取持久发送状态，进程重启仍能继续核对原未知包 |

接口完整签名以 `transport/agmessage.AtomicStreamOutboxStore` 为准。缺少能力会在发帧前返回 `UNSUPPORTED_VERSION`。不能用两个独立写操作或纯内存 Map 伪装成原子持久化；也不要用服务端 2000 包 / 8 MiB 窗口限制整个流的累计发送量。

SDK 有这套接口，不代表 AG 自定义 Store 自动具备它。接入方须实现并验证事务语义；本轮 SDK 文档更新不会改 AG 的 Store/Outbox。

完整字段、事务伪代码、并发要求和 `SaveOutbound` 的会话补全问题见第 8 节。仅实现三个同名空方法、或只在内存中递增计数，不能通过接入验收。

### 4.2 未知结果的安全重试

```go
package streamexample

import (
    "context"
    "errors"

    "github.com/aliyun/wuying-sdk-go/transport/agmessage"
)

func RetryUnknown(ctx context.Context, client *agmessage.Client, original error,
) (agmessage.PublishReceipt, error) {
    var detail *agmessage.AGMessageError
    if !errors.As(original, &detail) ||
        detail.Code != agmessage.CodePersistenceUnknown || detail.Retry == nil {
        return agmessage.PublishReceipt{}, original
    }
    // ctx 由宿主设置期限；若仍未知，继续保留原记录/句柄，不能换 ID 发送下一包。
    return client.RetryPublish(ctx, detail.Retry)
}
```

结果未知不是确定失败：保留原 clientMessageID、正文、streamId、phase 和持久信封，不能重新分配 seq 或刷新原包时间。`GetPublishState(ctx, clientMessageID)` 可做状态核对，但 unknown/not_accepted 不能证明服务端从未接手。有效 accepted 后可推进业务待发送项，不必等 OTS；确定拒绝需修正原因，broken 流重新开始时使用新 streamId。

## 5. 接收、回放和生命周期

低层 `agmessage.Client` 暴露 `SubscribeStreamEvents(handler)`（兼容保留 `Deprecated` 别名 `OnStreamEvent(handler)`）；根 `wuying.Client` 通过 `UserConfig.Streaming=&config.StreamingConfig{Enabled:true, OnEvent:...}` 配置流事件回调。低层接收需启用接收模式并在 Connect 前注册已有 durable 处理器；`ReceivePublishOnly` 不接收流。低层流处理器只能注册一个，重复注册报 `CONFLICT`。

`StreamHandler` 签名是 `func(context.Context, agmessage.StreamEvent) error`。`event.Type` 为 `packet` 时，读取 `GroupID/SenderUserID/ClientMessageID/MessageID/Data` 及 `Stream.ID/Seq/SeqString/Phase/IssuedAtMs`。`Type=lifecycle` 时读取 `Status`，不把它当正文。

- 按 `(GroupID, SenderUserID, Stream.ID)` 区分流；流内 seq 连续交付并去重，不保证跨流全局顺序。
- Go 事件采用平铺字段，**没有 Node 的 `event.packet` 或 `replayed` 字段**；不要照搬 Node 事件结构。
- 原 `OnTransientMessage` 与流事件出口可收到同一流包，业务只能选择一个路径展示正文，避免重复。
- handler 返回 error 或 panic 会报告到本地错误通道，不构成发送方业务失败 ACK；它也不会让流包进入 durable Inbox 重试。低层使用 `OnError` 观察错误，回调应快速返回。
- 同 Client 重连可对已跟踪流有限补拉。进程重启/新 Client 没有旧接收游标，不承诺恢复完整实时过程。
- `closed` 不是业务 Turn 成功；`truncated/not_found` 或缺口错误表示流不完整/不可恢复，业务应通过既有 durable 或业务状态恢复最终事实。

低层维护接口（根 Client 不直接暴露）：

| 方法 | 参数 |
| --- | --- |
| `StreamList` | `ctx, groupID, cursor, limit`；默认 20，最多 100 |
| `StreamState` | `ctx, groupID, senderUserID, streamID` |
| `StreamHistory` | `ctx, groupID, senderUserID, streamID, afterSeq, maxRecords`；afterSeq 为排他下界，默认页量 20，最多 100 |

状态中的 `MinSeq/MaxSeq` 是短期保留水位。服务端 closed 不代表你的应用已经收到所有包；手动补拉也必须检查连续范围和缺口，不能只看到 `More=false` 就宣称完整。Node 接收端已在 `71c56ec` 修复 closed/maxSeq 提前停止，跨端联调应使用包含该修复的制品。

## 6. 窗口、升级与验收

每流短期窗口最多 **2000 包 / 8 MiB**。新保留策略镜像发布后，未结束流从最后一个有效新包写入起空闲 **1分钟**回收；有效end写入后保留 **30秒**，无接收者或推送证明不完整也不延长。读取和重复包不续期。以上是回放窗口，不是单包上限，也不是端到端已读或永久可靠性承诺。单包 data 仍为 **32 KiB**，streamId 为 1–128 位 `[A-Za-z0-9._:-]`，seq 最大 9007199254740991。

控制中继默认 10 MiB、persist=true 1 MiB 与流式大小无关；不要通过 `RelayMaxDataBytes` 扩大流包。原本需要持久保存的业务消息继续走durable；本模式不额外要求AG提供最终完整答复，也不把所有流增量强制改为durable。

先启用 IM，再升级接收 SDK，再开启 AG 发送及其原子 Store。Node 本地库有 v1→v2 升级边界，关闭旧标签页后升级，禁止删库解决未知结果。Go 自定义 Store 如需扩展结构，应通过宿主的事务/迁移流程部署。

验收至少覆盖：start/delta/end、同 ID 重试不变包、unknown 时不推进下一包、end 不越过未知包、缺中间包/缺尾包补拉、同 Client 重连、截断/TTL/提前清理的明确失败、普通 durable 和中继无回归。记录版本、环境、`groupId/senderUserId/streamId/clientMessageId/seq` 与收发时间；不打印凭据或正文。

代码、本地测试和离线包验证不替代真实 AG Store、线上资源、浏览器 UI、多 Pod 和性能验收。对端已收到的判断以接收回调证据为准，不能只依据发送 accepted 或网关写成功日志。

## 7. AG 发布改造：冻结计划，再发送，不改变业务正文

### 7.1 谁提供什么

| 数据 | 责任方 | 保存和使用规则 |
| --- | --- | --- |
| `groupId` | AG 既有会话绑定逻辑 | 沿用已授权绑定；不是业务会话 UUID，也不是streamId |
| `streamId` | AG 业务入口 | 一条业务流只生成一次并持久保存；不同 AG/用户的状态隔离，新流不复用旧 ID |
| `phase` | AG 业务入口/组包器 | 映射为start/delta/end；业务结束如何识别由AG定义，SDK不解析正文推断 |
| `clientMessageId` | AG 冻结发送计划，或SDK首次分配后保存 | 同一传输包唯一；重试保留，不按重试次数重新生成 |
| `data` | AG | 完整不透明JSON对象；保留必要的业务信封/分片字段，传输层不解析或组装业务文本 |
| `stream.seq`、`issuedAtMs` | SDK调用原子Store分配 | 与出站信封同事务保存；AG业务层不填写、不改写、不向IM申请durable seq |

建议在 AG 现有 `ag_message_state(scope,kind,key,value)` 中增加独立 kind 保存**不可变发送计划**和**流发送状态**，复用现有唯一约束，不要求新增 IM 表。kind 名称是 AG 本地建议，不是 SDK 协议字段；以下用 `stream_plan`、`stream_send` 表示。AG 如果已有同等能力可复用，不重复造队列。

冻结计划至少包含：版本、身份scope、groupId、deliveryClass、streamId/phase、覆盖的原Outbox行ID、固定分片列表、每片clientMessageId与正文/正文hash、处理状态。**首次发送前落盘**；只保存hash却仍在重试时重新拼装可能变化的正文，不算冻结。SDK的 `outbound` 则保存每片实际分配后的完整 `OutboundEnvelope`，两者职责不同。

### 7.2 批次和大包规则

当前 AG 按root/source聚合，最多50行、约24KiB一批，较大单行再拆 `.chunk`。新流必须增加以下边界：

1. 不混合身份scope、group、deliveryClass、streamId或不同phase；原durable聚合逻辑保持不变。
2. `start`、`end` 默认各自独立包；delta可在同一流内按有界大小/时间窗口聚合。AG必须冻结批次覆盖的行ID及正文，重试时不因新行到达而重新组包。
3. 业务消息分片时，每个实际IM包各占一个stream.seq，并使用独立、稳定clientMessageId。若start正文被分片，仅首片为start，其余为delta；若end正文被分片，前片为delta，**最后一片才是end**。不能每一片都标start/end。
4. 32KiB按完整 `data` 的规范JSON UTF-8计算，包含业务信封、JSON转义与base64膨胀；不是原始正文长度。2000包/8MiB不是发送端累计预算。
5. 同一行拆成多片，只有所有片均确认accepted，该行才能完成。重试先加载原计划：已accepted片幂等复用，unknown片恢复原包，不重新分配整批。
6. `.batch/.chunk`仍是AG与接收业务方的内容协议；原始 `SubscribeStreamEvents`（兼容别名 `OnStreamEvent`）不会自动调用旧durable业务投影或分片组装器。若业务继续使用分片，接收业务层必须明确复用/实现相应组装，不能只换发送类型却期待原消息列表自动更新。

### 7.3 发布与回执校验参考

下面是能独立编译的分流示例。`FrozenPacket` 是本文示例类型，**不是SDK新增公开类型**；实际应映射到AG冻结计划。调用前后仍要执行原身份有效性检查，以下函数不替代 `Valid()`、群权限或Outbox事务。

```go
package streamexample

import (
    "context"
    "encoding/json"
    "errors"
    "github.com/aliyun/wuying-sdk-go/transport/agmessage"
)

type PacketPublisher interface {
    PublishDurable(context.Context, string, string, string, json.RawMessage) (agmessage.PublishReceipt, error)
    PublishStreamTransient(context.Context, string, string, string, agmessage.StreamSend, json.RawMessage) (agmessage.PublishReceipt, error)
}

type FrozenPacket struct {
    GroupID, ClientMessageID, DeliveryClass string
    Data json.RawMessage
    Stream *agmessage.StreamSend
}

// 这不是“确定未受理”：上层必须保留原包核对，不能推进游标或换ID。
var ErrUnconfirmedReceipt = errors.New("publish receipt association or state is unconfirmed")

func PublishFrozen(ctx context.Context, client PacketPublisher, p FrozenPacket) (agmessage.PublishReceipt, error) {
    var r agmessage.PublishReceipt
    var err error
    if p.GroupID == "" || p.ClientMessageID == "" {
        return r, errors.New("frozen packet requires stable group and client message IDs")
    }
    switch {
    case p.DeliveryClass == agmessage.DeliveryClassDurable && p.Stream == nil:
        r, err = client.PublishDurable(ctx, p.GroupID, "", p.ClientMessageID, p.Data)
    case p.DeliveryClass == agmessage.DeliveryClassTransient && p.Stream != nil:
        r, err = client.PublishStreamTransient(ctx, p.GroupID, "", p.ClientMessageID, *p.Stream, p.Data)
    default:
        return r, errors.New("invalid frozen delivery plan")
    }
    if err != nil { return r, err }
    if r.GroupID != p.GroupID || r.ClientMessageID != p.ClientMessageID ||
        r.ServerMessageID == "" || r.DeliveryClass != p.DeliveryClass {
        return r, ErrUnconfirmedReceipt
    }
    if p.Stream != nil {
        if r.State != agmessage.PublishStateAccepted || r.Persisted || r.Seq != nil {
            return r, ErrUnconfirmedReceipt
        }
    } else if r.State != agmessage.PublishStateAccepted && r.State != agmessage.PublishStatePersisted {
        return r, ErrUnconfirmedReceipt
    }
    return r, nil
}
```

现有 `Publisher` 接口还包含 `CreateVirtualGroup`，扩展时保留它以及所有mock；不要直接用上面的最小示例替换整个现有接口。返回accepted后推进的是**这一片/这一行的发送完成事实**，不是整条流结束、不是Redis已清理、也不是接收业务已应用。

### 7.4 同流保序批量提交（PublishStreamBatch，2026-12-23）

当宿主已在同一 `(groupID, streamID)` 下准备好连续多包（例如 Standalone 事件的 `[start, end]` 或多片 `delta`）时，可使用原生保序批量入口消除逐包串行 RTT：

```go
type StreamPublishItem struct {
    ClientMessageID string
    Phase           string
    Data            json.RawMessage
}

// 示例：一次按序提交同流切片（最多 256 条）。
res, err := client.PublishStreamBatch(ctx, groupID, "", streamID, streamItems)
if res.ConfirmedPrefix > 0 {
    markPacketsAccepted(streamItems[:res.ConfirmedPrefix])
}
if err != nil {
    var agErr *agmessage.AGMessageError
    if errors.As(err, &agErr) && agErr.Code == agmessage.CodeUnsupportedVersion {
        // 面向尚未协商 streamBatchMode="ordered_v1" 的旧网关，可回退既有单包 PublishStreamTransient。
    }
    return err
}
```

行为边界与安全约束：

1. **单批校验与范围**：单次调用面向同一 `(groupID, streamID)`，长度 `[1, 256]`；同批内 `start` 只能位于首项、`end` 只能位于末项，批内重复 `ClientMessageID` 或超出协商单条字节上限时提交前整批拒绝。
2. **原子分配与旧 Store 兼容**：整批在单个互斥临界区内按序追加进同流队列，不被并发单包插队；若自定义 `Store` 实现 `AtomicStreamBatchOutboxStore`（`BeginStreamBatch` / `SettleStreamBatch`），预算内的 `[start, delta..., end]` 可合并为 1 次 `stream_batch_publish_v1` RTT；仅实现 `AtomicStreamOutboxStore` 时自动在 `end` 前截断分批发送。
3. **失败严格止损与恢复顺序**：任一前序包出现冲突、超时 `PERSISTENCE_UNKNOWN`、过载 `OVERLOADED` 或本地结算落盘失败（统一返回 `CodePersistenceUnknown` 阻止误推游标）时，后续尚未分配序号的包立即短路中止（`PublishStateNotAccepted`，不分配 `seq`、不发网）。跨调用恢复时，SDK 通过本地 `Unresolved` 账本强制先从最早的未决序号按原序重试，防止跳号把整条流打成 `broken`。
4. **老网关兼容**：连接未协商 `streamBatchMode="ordered_v1"`（例如指向尚未升级的 `0.1.3` 网关）时明确返回 `CodeUnsupportedVersion`，不会静默降级；宿主可在该错误码下回退既有单包 `PublishStreamTransient`。

## 8. 自定义 Store：字段、原子事务和清理

### 8.1 数据模型与并发约束

`StreamSendState`必须完整保存以下字段，不自行简化掉终态或未决集合：

| 字段 | 含义 |
| --- | --- |
| `GroupID / StreamID` | scope内的流键；`scope`继续隔离已验证身份/OWNER，不能只按streamId全局共享 |
| `NextSeq` | 下一可分配序号，初始1；分配事务失败不递增 |
| `Unresolved[seq]=clientMessageId` | 已分配、尚无确定结果的包；unknown/限流不能当已完成删除 |
| `Closing` | end已经分配，禁止再分配新包，即使end回执未到 |
| `Ended` | end已accepted，流不能重开 |
| `Broken` | 已分配包遭确定拒绝，流不能继续；重新开始使用新streamId |

`OutboundEnvelope.Stream`完整保存ID、Phase、Seq、SeqString、IssuedAtMs；还需保留原GroupID、ConversationID、DeliveryClass、Data、DataHash、ClientMessageID及发送结果。序号仅属于该流，不能拿来更新 `received/applied/inbox`。

AG现有 `State.transaction` 可以复用，但现有 `put` 的无条件upsert**不能单独保证跨Client/并发事务分配不重复**。须使用该数据库支持的写串行事务、行锁或版本CAS；首次创建用唯一约束+冲突回滚，不能“查不到→覆盖写NextSeq=2”。SQLite场景应验证实际事务/忙重试行为，不能照搬仅在其他数据库生效的 `SELECT FOR UPDATE`。SDK单流锁只覆盖一个Client，不代替数据库并发保护。

所有相关读写必须使用事务内的 `tx`，任何一步失败回滚整个事务。禁止持有数据库事务等待Kafka、WebSocket或业务回调；限制事务重试次数并尊重ctx取消。

### 8.2 BeginStreamPacket 事务

以下为事务伪代码，不是可直接粘贴的AG实现：

```text
验证env.Stream与send匹配、首次请求seq未分配、issuedAtMs有效
事务开始并取得该scope/group/stream的写保护
  按clientMessageId查询outbound
  若已存在：验证群/类型/正文hash/streamId/phase一致
             返回原信封（原seq、原时间），不再分配
  若不存在：加载stream_send
    新流只允许start，NextSeq初始化为1
    已Closing/Ended/Broken拒绝新包；非首次start拒绝
    delta/end必须已start；end之前Unresolved必须为空
    校验NextSeq不超过9007199254740991
    在env.Stream冻结NextSeq、十进制SeqString及issuedAtMs
    写outbound；NextSeq加1；登记Unresolved
    若为end立即设Closing=true
    写stream_send
事务提交；返回已冻结信封
```

同ID但不同内容是冲突，不是覆盖更新。相同旧包的幂等查询应先于“已关闭流拒绝新包”，否则正常的重复end也会被错拒。SDK调用方在unknown后应暂停该流的新包；Store至少严格执行上述end屏障，不能把unknown按成功结算。

### 8.3 SettleStreamPacket 事务

```text
校验参数group/stream/seq与信封一致、outcome为accepted或broken
事务开始并取得同流写保护
  加载已有流和已冻结outbound；不存在则拒绝迟到结算，不重建已清理群
  验证seq确已分配、原包身份和内容未变
  幂等重复结算保持已有确定结果，不回退accepted/persisted，不重开流
  原子保存outbound结果并移除对应Unresolved
  accepted end -> Ended=true（Closing不撤销）
  确定拒绝 -> Broken=true
  保存stream_send
事务提交
```

只有成功提交后本地结果才算持久保存。测试必须注入“保存信封后、保存流状态前”的故障，证明不会只写一半。`LoadStreamSendState`读取同scope权威状态；不得用未恢复的内存Map覆盖数据库。

### 8.4 AG 的 SaveOutbound 也要修复规范会话补全

本机AG的 `state.go: SaveOutbound`仍直接比较旧/新 `ConversationID`。请求只传groupId时，回执可能补齐规范 `agc_…`，这会触发 `outbound identity conflict`，导致“消息已送达、本地accepted没保存”。SDK内置bbolt Store已修复，**不会自动修复AG的GORM实现**。

处理规则：

- GroupID、DataHash、DeliveryClass、ClientMessageID仍严格一致。
- 对非空有效 `agv_<suffix>`，只允许空ConversationID补为 `agc_<相同suffix>`；旧重试传空时保留已确认的规范ID。
- 非空ID不能换成另一会话，不能跨群改绑；非虚拟群不应用这条特例。
- `Stream`元数据已冻结后不能修改；已经持久化/受理的事实不能被迟到的unknown覆盖。
- 新流包SDK会在冻结前规范化会话ID，但原durable请求和历史待发记录仍需上述兼容。不能靠要求所有调用方必填conversationId来掩盖存量问题。

参考SDK实现与回归：[内置Store](../../../business/store.go)、[回执重启/冲突回归](../../../business/outbound_receipt_test.go)、[真实回环WS回归](../../../business/outbound_receipt_ws_test.go)；完整方法签名和字段见[传输Store合同](../agmessage/store.go)。它们是实现参考，不是AG应导入的内部包。

### 8.5 清理、scope失效与本地容量

群退出/关闭或scope销毁时，把相关stream_send、stream_plan、outbound与原群状态纳入同一个清理边界；迟到结算必须失败，不能把已清群重新创建。重登/切换OWNER先停止旧Client与worker，再切换隔离scope，不能把旧流包迁入新用户。

服务端短期正文保留窗口不等于AG本地GC期限。含unknown的原包不得仅凭本地年龄删除；已完成计划也要等原Outbox连续完成水位、未决包与重放引用都已释放后才能清理。保留轻量终态用于防止本地旧ID重开，具体保留上限由AG的重放窗口和容量预算决定，并纳入验收。禁止新增不设上限的内存流Map。

## 9. Outbox、错误和开关：不能只改发送函数

### 9.1 结果处理矩阵

| 结果 | AG动作 | 原Outbox可否记发送成功 |
| --- | --- | --- |
| 合法流式 `transient + accepted` | 持久记录本片完成，所有片完成后才确认对应原行；不等OTS/Redis清理 | 是，仅连续已确认前缀 |
| durable原合法accepted/persisted | 保留原处理逻辑 | 是 |
| `PERSISTENCE_UNKNOWN`、连接中断、等待超时、回执关联不一致 | 保留冻结计划/信封，原ID恢复；暂停该流后续包，退避且允许取消 | 否 |
| `OVERLOADED` | 本次未受理，但原流包保持未决；同包退避重试，不换ID，不放行end | 否 |
| 参数、大小、内容冲突、已分配包确定拒绝 | 停止该流后续发送，按原失败隔离机制留证；不重建同ID流 | 否；失败处置不等于IM accepted |
| 权限撤销、群关闭、身份变化 | 停旧scope发送；不能更换Token后重发旧scope原包 | 否 |
| SDK `UNSUPPORTED_VERSION` | 先分清服务端未协商或宿主缺Store接口，修正部署/接线；不静默降级重发 | 否 |
| SDK `OnError`报告Store保存失败，但返回有效accepted | IM受理事实不撤销；报警并修复本地一致性，确认本地冻结记录再推进恢复流程 | 不得忽略本地持久状态不一致后继续宣称重启安全 |

错误消息文本不是稳定分支条件。使用SDK错误类型/Code，结合是否已分配信封、是否已发送以及流本地状态判断；不要看到 `INVALID_ARGUMENT` 就将尚未分配的新流误标broken。当前服务端没有承诺专用的 `STREAM_EXPIRED` 公共错误码，不要凭空写这个switch分支。

原始包时间超过服务端重放窗口后不能刷新时间重放“复活”。需要终止恢复时，记录 `incomplete/abandoned/failed` 等AG本地处置事实与原因，不能伪装成“IM未收到”或accepted。**是否允许自动放弃过期流式业务，由AG依据内容分类确定；默认不擅自丢弃，也不自动改发durable。**

### 9.2 连续ack与失败隔离

当前AG的Consumer按source维护单调游标，并支持“成功前缀＋剩余失败”。新实现必须保持：

1. `Push`返回的ackID只能覆盖已经完整处理的连续前缀；一行分片部分成功不能确认整行，更不能返回批内最大ID跳过中间unknown。
2. 可分别保存后续独立流的处理结果，但**源完成水位不能跨过缺口**。若要让其他流先行，需有界按流调度和持久计划；不能用“放入内存队列”冒充IM确认。
3. 本机AG当前把多数发布错误包装成 `DeferDeliveryFor`，这会绕过Consumer的MaxRetries/死信流程。新流式分支不能把确定的坏包、已终止流也永远包装成deferred，否则整个Hub可能反复重试。
4. 复用既有死信/失败处置事务时，只隔离受影响的流式行并保留原因；不能把同批其他流或durable行一起视为坏数据。保留“正常发送成功”和“本地失败后推进”的不同审计记录。
5. 不改共享Consumer对durable/身份依赖失败的语义，不借本次改造允许其自动丢弃。必要的调度或失败隔离放在新流式分支/适配层，并补旧路径回归。
6. 如果AG先交付最小串行版本，要明确说明同一Hub source的unknown仍可能暂时阻塞后续行；**不能宣称已经实现不同流完全互不阻塞**。永久失败出口和有界重试是启用前必验项。

### 9.3 建议的AG开关与切换顺序

建议AG提供独立默认关闭的流式发布开关；名称由AG配置规范确定，本文不虚构现成配置字段。SDK的StreamMode是能力协商，不替代AG业务分流开关。

1. 核对实际SDK依赖、Store事务和接收端版本；先部署IM及独立资源，再升级接收端。
2. AG打开能力协商，但先不改变旧Outbox的deliveryClass；确认握手、durable和中继正常。
3. 记录业务分流切换边界，只给此后**新创建且业务明确分类的流**冻结transient计划。已有durable待发项和unknown项保持原类型、ID、正文与scope。
4. 小流量打开AG分流；同一逻辑包只走一条路径，禁止新transient和旧durable Hub重复发送。
5. 关闭开关只停止创建新流式计划；已经冻结的流继续原路收尾/恢复，或走明确失败处置。不能将它们原地改成durable、清数据库或重置游标。
6. 如果旧接收端不支持，不向其宣称能够展示新流。回退部署须考虑Node IndexedDB版本；不能靠删除SDK库回滚。

## 10. 可交接的验收清单与提交内容

| 编号 | 用例 | 必须观察到的结果 |
| --- | --- | --- |
| AG-S01 | 默认关闭；既有durable与控制中继 | 行为不变，不产生流式包 |
| AG-S02 | 启用但缺AtomicStreamOutboxStore；服务端不回显能力 | 明确失败，不静默成功/降级；不影响未启用旧Client |
| AG-S03 | 同流start/delta/end | 序号从1连续；同源重试不变seq/issuedAtMs；end后拒绝新包 |
| AG-S04 | 相同ID原包重试；同ID改正文/流/phase | 前者幂等；后者冲突且原记录不变 |
| AG-S05 | 同流两个Client竞争分配、事务中途失败 | 不重复seq、不跳号、不半写；重试有界 |
| AG-S06 | accepted回执丢失、进程重启、原包恢复 | 不变ID/组包/时间；同流后续与end不越过未决包 |
| AG-S07 | accepted后Store结算或业务Outbox游标更新失败 | 可由冻结记录恢复，不丢包、不重新生成流；故障有日志 |
| AG-S08 | 空conversationId回执补全、重启查询；错误会话ID | 同群补全成功并保存accepted；错误绑定仍拒绝 |
| AG-S09 | 多流交错、混phase、跨群、较大正文分片 | 不串流/混批；仅最后片end；源行完成取决于全部片 |
| AG-S10 | unknown、OVERLOADED、确定拒绝、过期、权限撤销 | 分支符合第9节；不永久defer确定坏流、不误推进其他行 |
| AG-S11 | 关闭群/切身份时迟到回执 | 不恢复已清数据，不跨scope结算 |
| AG-S12 | 接收端短断线、缺中间包/尾包、截断/提前清理 | 可恢复窗口内按序补齐；不可恢复明确提示，不伪造完整结果 |
| AG-S13 | 新模式开关关闭/重新打开、有既有pending | 旧计划不改类型，不双发，不清游标规避问题 |
| AG-S14 | 并发流＋同时发送durable | 分别统计调用→accepted、调用→实际接收延迟，记录数量、字节、并发和错误；不能以单次成功承诺200ms |

建议AG提交按顺序拆为：依赖/类型与配置 → 原子Store及迁移 → 冻结组包/发布回执 → 恢复/隔离 → 测试与开关说明。每步报告修改文件、命令、结果、未覆盖项，不以mock通过代替真实IM或UI验收。

交付时附：AG与SDK准确commit/vendor来源、部署环境和IM版本、开关默认值与切换边界、原子Store的并发实现、业务流分类及起止映射、unknown/过期处置选择、本地GC策略、测试用例结果与性能原始数据。不包含Token、完整业务正文或用户数据库。

AG业务方仍需给出三个明确答案，开发者不得自行猜测：**哪些Hub事件允许短期丢弃；一个streamId对应何种业务生命周期；过期无法恢复的流是否允许自动失败隔离。** 这三个决定只影响AG内容分类/处置，不改变IM/SDK不透明传输合同，也不要求最终完整答复关联。


### 2026-10-27 保留窗口调整

以上1分钟/30秒规则须由IM新保留策略镜像发布后生效，de3f1bb仍使用此前窗口。公开SDK接口、Token、seq与streamId用法不变，以服务端expiresAtMs/状态为准。持续每50秒发新包的长流仍可继续；连续空闲超过1分钟后，调用方应使用新streamId和start，不把旧ID重新打开。end后超过30秒不保证补拉完整过程。原始包重试年龄与轻量防重放凭据可长于正文窗口，不代表服务端继续保存正文，也不是本地Outbox的GC授权。

# 自然人/AG/MindCenter 虚拟群消息 SDK 接入指南（Go）

原始流消息的公开接入示例见 [流式消息接入指南 v1](../../../../docs/流式消息接入指南-v1.md)，区分根 Client 与 AG 宿主 transport 入口。

> SDK 内部传输维护参考。应用通过根 Client/Manager 接入，见 [Go SDK 接入文档](../../../../README.md)。Gateway 宿主可使用公开 `github.com/aliyun/wuying-sdk-go/transport/agmessage`；下文同名配置与进度类型已由该包转出，不需要导入 internal 路径。

适用入口：`github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage.Client`。它是**新中继 + 虚拟群消息的统一业务 Client 类型**：每个身份内部两条独立长连接，消息使用 `agmsg/v1`，控制请求使用 `relay/v1`；群消息不经过中继。中继实现已在模块内部，业务方只需从 `agmessage` 使用重新导出的凭据、请求与回执类型，同一身份无需另建中继 Client。

## 双角色与只发布模式

“唯一 Client”指统一 API 类型，不是进程单例。一个进程可以创建两个对象，各自使用独立 Token provider、安装 ID 和身份隔离的 Store；共享底层数据库句柄时也必须由 Store 分区。SDK 不解析 AG 的 EndUserID，不自动绑定两个 Token，不关闭调用方数据库。

| 场景 | 配置 | 群消息行为 |
| --- | --- | --- |
| 只有机器 Client | `RoleMachine`，不传 ReceiveMode | full接收能力：默认热点5群，其余按需，实时收发 |
| 只有自然人 Client | `RoleHuman` | 与Web相同的按需同步及人→机器中继 |
| 两个 Token 同时存在 | 人端 `RoleHuman`；机器端 `RoleMachine + ReceivePublishOnly` | 人保持在线按需接收；机器只发布群消息，继续处理控制中继 |
| 旧调用不传 Role | 原 RunForm 配置 | 角色兼容保持；默认协商按需模式，热点5群，见下节 |

## 热点五群与按需同步

默认预加载最近5个虚拟群，首个群连续接收并应用本轮固定目标后消息Ready；其他热点逐群完成。非热点已有群只发现目录，不主动下载历史。新入群自动同步，手动打开群后保持实时跟进。单群按seq从允许的起点完整恢复，缓存可靠时续拉，不只取尾部。

根配置：

```go
cfg := &config.UserConfig{
    ClientID: "my-app", DataPath: sdkOwnedDatabasePath,
    InitialSync: &config.InitialSyncConfig{ReadyGroupLimit: 5},
}
client, err := wuying.NewClient(options, cfg)
// 检查err；通过根Client构建ConversationManager。
```

ConversationManager新增ListGroupSyncStates(ctx, model.RuntimeRef)、SyncConversation(ctx, model.ConversationRef)、SubscribeGroupSyncStates(ctx, model.RuntimeRef, handler)。先订阅单群状态；打开非热点会话时调用SyncConversation，成功后再使用完整业务视图。状态回放避免错过已发生的完成事件，取消订阅调用Unsubscribe。Runtime授权流程不变，全局Ready不代表其他机器或群已经就绪。

自带Token/Store的宿主使用公开transport/agmessage（不是旧agent-im-client-go模块）：先注册OnDurableMessage，再Connect；按群使用SyncGroup、GetGroupSyncState、ListGroupSyncStates、SubscribeGroupSyncStates。Ready需要handler应用完成，不等UI渲染。InitialSyncProgress的complete只表示本轮热点预加载完成。

默认/0热点数为5，可配置1–100。IM先升级，UNSUPPORTED_VERSION或索引关闭不再自动全量回退。显式WaitForAllGroups=true保留旧全量接收模式，publish_only行为保持；新按需状态接入使用默认模式。

内置根入口Store持久化完整目录基线；自定义MessageStateStore可额外实现transport/agmessage.DirectoryBaselineStore，原必选Store接口不变。没有该可选能力时只有本Client内存基线，跨进程按首次初始化处理，不能保证自动识别停机期间所有非热点新入群；需要此保证的接收型宿主应实现LoadDirectoryBaseline/SaveDirectoryBaseline。publish_only不需要目录基线。

`RefreshGroupDirectory(ctx)` 的同一轮显式分页连续占有目录对账门闩，不在页间反复等待后台的业务让行。它可能等待已经开始的单片后台对账；该片内每个后台目录请求保留250ms间隔和最多5秒业务让行。等待门闩期间，调用方取消、超时或连接结束会立即结束该调用的等待，不影响当前持有者。显式刷新进入后，后台增量在本轮完成或取消后继续；显式请求仍受调用方上下文、单次请求超时和连接代际约束，消息补拉和实时成员通知使用独立调度。

```go
humanConfig := agmessage.DefaultConfig()
humanConfig.GatewayAddr = gateway
humanConfig.Role = agmessage.RoleHuman // RunForm 缺省为 web，中继 peer 缺省为 human
humanConfig.Store = humanScopedStore
human, err := agmessage.New(humanConfig, humanTokenProvider)
// 检查 err，然后注册 human.OnDurableMessage，再 human.Connect(ctx)。

machineConfig := agmessage.DefaultConfig()
machineConfig.GatewayAddr = gateway
machineConfig.Role = agmessage.RoleMachine // RunForm 缺省为 agent_gateway
machineConfig.ReceiveMode = agmessage.ReceivePublishOnly
machineConfig.Store = machineScopedStore
machine, err := agmessage.New(machineConfig, machineTokenProvider)
// 检查 err，先注册 machine.OnRelayRequest，再 machine.Connect(ctx)。
// 如需确保控制入口已在线，另等 machine.WaitRelayReady(ctx)。
```

可编译的完整接线函数见 `internal/integrate/agentim/examples/dual-role/clients.go`；`go test ./internal/integrate/agentim/examples/dual-role` 检查编译。可运行的本地双角色同步/发布回归：`go test -race ./internal/integrate/agentim/agmessage -run TestDualRoleHumanSyncMachinePublishOnlyIndependent -count=1`，只访问 loopback fake peer，不使用真实 Token/OTS。

Role 是行为选项，不能授予权限。IM 用验签 Token 的 userId 查询 user.ex：`userType=AI` 为 desktop，否则为 human；不按 `agi-` 前缀判定。显式 Role 与服务端身份、中继 PeerKind 必须一致。显式角色握手还必须得到服务器对 `identityKind` 和 `receiveGroupMessages` 的确认，缺少确认返回 `UNSUPPORTED_VERSION`，身份不匹配返回 `UNAUTHORIZED`。部署顺序为新版 Gateway 先上线，再启用新 SDK 的显式角色。

只发布模式仍需要 Store 保存稳定安装 ID、Outbound 和不确定重试状态。`Connect` 表示发布通道 ready，不表示人端已同步、机器 Inbox 完整或 AG 业务副本可用；`PublishDurable` 的 accepted 语义不变。不会自动拉群/历史/对账，不处理群 delivery，也不把 persisted 发布回执合入 Inbox；`OnDurableMessage`、`OnTransientMessage`、`Sync`、`SyncGroup` 明确拒绝。显式 `GetHistory` / 管理查询仍允许，不会自行应用消息。`DisableGroupMessage` 是“只开中继”，不是只发布，不可混用。

机器仍保留群成员资格，关闭接收只作用于这一个 WS 会话；同一用户其他 full 会话不受影响。人端权限不保证覆盖机器独占群，是否给人加成员、业务 Store/Hub 如何分工、防回环、业务副本如何初始化都由 AG 处理。任一 Token 断开不切换另一 Client 的角色/ReceiveMode。更换已验证身份必须重建 Client 和独立 Store。

显式角色下，只有注册 `OnRelayRequest` 的会话才参与同步请求路由；不要给人端注册无意义的失败 handler。注册/注销 handler 会重连控制链路来冻结新的能力代际（建议在 Connect 前注册）；连接切换期间的在途不确定结果仍按原 requestId 查询，不自动重执行业务。在线会话都不支持同步 handler 时 IM 返回 BUSY/not_accepted，而非 PEER_OFFLINE；异步 delivery 和 presence 不受影响。首个有效回复（包括业务 failed）结束同步等待，超时也结束；多回复观察接口保持原语义。

自然人可调用 `GetDevicePresence(ctx, userID)`、`UpdateDevices(ctx, userIDs)`、`OnDevicePresence(handler)`；ID 是设备的 IM userId。IM 每次验证设备 user.ex.wyId 归属，UpdateDevices 最多100个去重 ID，任一无权限则整批失败且保留原监控列表。监听只报告 online/offline/unknown，断线为 unknown；有监听且有目标时每5秒共用一次查询，最后一个 unsubscribe/Close 停止。`CheckedAtMs=nil` 表示没有当前可信采样，不能当 offline；机器不能使用人端监控接口。

此模式不改变普通 IM、表结构、Topic、hash、端口或 ACK 配置。新 SDK 接线并不自动升级 AG 的依赖/vendor，也不自动改变现有 AG 的角色分工。

## 发送回执：业务只判断 IM 是否接手

调用 `PublishDurable` 后，只按 SDK 的返回结果处理发送游标：

| 返回结果 | 业务含义 | 本地待发送记录 |
|---|---|---|
| `err == nil` 且 `receipt.State` 为 `PublishStateAccepted` 或 `PublishStatePersisted` | IM 已确认接手此消息；同 ID 恢复时可能已升级为 `persisted` | 可推进/清除 |
| `CodePersistenceUnknown` | 无法证明 IM 是否接手，**不是**确定失败 | 保留原 `clientMessageID` 和原数据，通过 SDK 状态查询或同 ID 安全重试 |
| 明确拒绝错误 | 本次消息未获受理；按错误码修正身份、成员、参数或容量问题 | 不按成功推进 |

业务发送成功**不要求** `Persisted=true`、`Seq!=nil`，也不必知道 IM 内部队列或数据库。`accepted` 不代表对端已收到、已读或业务回调已执行；若业务需要这些结果，必须另建业务层确认，不能从发送回执推断。`GetPublishState` 的 `accepted` 同样表示 IM 已接手；`persisted` 是可选的后续诊断状态，不是发送方推进游标的门槛。

Outbox 等批量接入方应在**本行全部消息/分片**取得有效 `accepted`（或同 ID 恢复后的 `persisted`）后推进该行游标；任一条结果未知就保留该行及原 ID。不要因 `Persisted=false` 或 `Seq=nil` 延迟确认，也不要每发一条再轮询持久化状态。

## 先看当前联调边界

- 当前推荐只发 `durable`；`transient` 暂不接入业务。2026-10-09 的 SDK 技术探针已在预发验证双向 `accepted` 回执、实时 Push、后续持久化及空缓存历史恢复；这不等同于真实 AG 应用验收或高并发性能验收。
- **只有一个 AG 和一个人也可能跨网关**。SDK 的自动补拉用于恢复断线或漏推；发送回执不表示另一端实时收到。实时到达应以接收端回调单独验收。
- 预发消息入口：`https://jvs-im-ws-enterprise-test0.wuyinggw.com`（SDK自动转为 `wss://.../agmsg/v1/ws`）。生产地址由环境负责人给出；不要把测试域名写死在正式业务配置里。
- 这里的 Go SDK 包目前在仓库源码中；接入方要确认所引用的模块提交/制品**确实包含** `agmessage`，不要仅凭旧版本号判断。测试脚本的内存Store只用于测试，不可用于业务持久化。

## 身份与业务边界

1. 管控系统先注册 AG/MindCenter 用户和自然人用户并签发各自 IM token。**SDK 不注册用户，也不修改 `user` 表。** AG 的 IM `user.ex.userType` 必须严格等于 `"AI"`，其 `ex.wyId` 必须指向已存在、非 AI 的自然人 IM `user_id`。本地 MindCenter 可是 `r-*`，云电脑可为 `agi-*`；**前缀不是鉴权依据**。
2. AG 侧先创建业务 Conversation，再用 `CreateVirtualGroup` 把该 `conversationId` 绑定到 IM 虚拟群。IM 自动将 AG 身份与 `ex.wyId` 对应的人类群主入群；返回 `groupId`（`agv_*`）。该 `groupId` 是后续收发的通道句柄，AG/客户端仍各自解释业务 `data`，不需要创建普通 IM 群。
3. AG 可按业务需要追加成员，成员变更用 `memberRevision` 做 CAS；不要每次发送消息都重复全量拉人。唯一人类群主不可移除。AG 使用创建时绑定的身份与稳定 `clientInstanceId` 执行受限管理；人类群主也可按服务端授权管理已有群。
4. 任何当前有效成员都可双向发送 `durable`。新成员只补入群后的历史。发送方自己的**当前 session**不会收到远端回推；SDK 会在后续状态查询/历史补拉时合并自己的消息；同身份的其他 session 可收取。
5. 在线控制请求在同一个 `agmessage.Client` 上调用 `RelayRequest` / `RelaySend`，独立连接状态由 `LinkState(LinkControlRelay)` 观察；控制连接失败不阻断消息连接。

## 接入前要提供什么

| 项目 | 接入方责任 |
|---|---|
| 网关地址 | `Config.GatewayAddr`，使用对应环境的 HTTPS 地址；SDK派生 `/agmsg/v1/ws` 和 `/relay/v1/ws` 两个 WSS 路径 |
| Token provider | 实现 `agmessage.CredentialProvider.GetCredential(ctx)`，每次连接/重连提供当前 **IM token**；`agmessage.Credential{Token: token}` 即可，不用自报 userId/platformId |
| 运行形态 | `RunFormAgentGateway` 或 `RunFormMindCenter`，只说明业务运行形态，不是鉴权凭据；中继默认按 desktop peer 接入 |
| 本地持久Store | 实现 `agmessage.MessageStateStore` **且同时实现** `AtomicInstanceIDStore`；SDK不内置 SQLite/BoltDB |
| 业务 handler | 按 `messageId` 做幂等，解析 `data` 并写自己的业务实体；IM/SDK不解释 AG 的实体协议 |

`AtomicInstanceIDStore.GetOrCreateClientInstanceID` 必须在事务中 get-or-create，同一 AG 安装实例重启后返回同一个 ID。不要每次启动生成新 ID，也不要把一个安装实例的 Store 复用于另一个 AG 身份。`MessageStateStore` 的完整方法签名见 [`agmessage/store.go`](../agmessage/store.go)：至少持久化可见群、每群状态、`receivedSeq`/`appliedSeq`、durable inbox 和冻结的 outbound envelope。`AppendDurable` 写消息与推进连续 `receivedSeq` 必须原子；`MarkApplied` 单调；`CleanupGroup` 原子清除该群本地状态。**不能用测试中的 `newMemStore()` 上线。**

同一设备在 AG 侧若切换人类 OWNER，必须关闭旧 Client 并使用按 `(machine, owner)` 隔离的新 Store scope；SDK 会拒绝同一 Client 重连时的已验证 IM 用户变化。该 SDK scope 不负责 AG 通用 `push_outbox` 的归属、游标或 GC；多 OWNER 共用一份 AG 业务数据库目前不在单 OWNER 验收范围内，不能仅升级 SDK 就启用。

新增成员的 `JoinedAfterSeq` 由服务端按入群时已分配 seq 冻结并随可见群返回。接入方实现的 Store 在该群尚无本地游标时，`LoadReceivedSeq`/`LoadAppliedSeq` 与首次 `AppendDurable` 都必须以 `GroupState.JoinedAfterSeq` 为起点，不能从 0 等待无权读取的入群前消息；已存在的游标不可因一次列表刷新而回退。

## 完整调用顺序：先建业务会话，再建 IM 虚拟群

```text
管控注册 AG/人类 IM 身份并签发 token（现有链路）
  → AG 创建自己的业务 Conversation，得到 conversationId
  → AG Go SDK Connect（token + 持久 Store）
  → CreateVirtualGroup(conversationId)
  → IM 创建特殊虚拟群、加入 AG 和 ex.wyId 对应的人类群主，返回 ready + groupId
  → AG / 人类各自用 groupId 双向 Publish durable
  → IM 确认接手后回 accepted；接收 SDK 在线收取或稍后补拉
```

**不是**调用普通 IM 的 `create_group`。SDK 创建的是 `AGVirtualGroup` 类型的消息分发投影，不侵入 AG 自己的 Conversation/成员/Agent 表。AG 业务应保存 `AG conversationId ↔ IM groupId` 绑定；同一个创建者身份、同一稳定 `clientInstanceId`、同一 `conversationId` 的重试应收敛到同一个群，不能超时后换一个业务 ID 盲目新建。当前 AG 用户初次建群必须有合法 `ex.wyId`；IM 会自动把该自然人设为唯一群主，**无需在请求里重复传 owner ID**。

### 1. 连接

先构造 `Config`、注册 `OnDurableMessage`，再调用 `Connect(ctx)`；下方“最小 durable 业务流程”给出完整初始化示例。只有连接成功后才发管理/消息请求。`Config.GatewayAddr` 填 HTTPS 网关地址，SDK自行派生 WSS；`RunFormAgentGateway`/`RunFormMindCenter` 不用于鉴权。`Token provider` 在重连时也会被调用，必须拿到仍有效的 IM token。

### 2. 创建 IM 虚拟群

公开方法：

```go
func (c *Client) CreateVirtualGroup(
    ctx context.Context, req agmessage.CreateVirtualGroupRequest,
) (*agmessage.VirtualGroup, error)
```

| 请求字段 | 必填 | 含义 |
|---|---|---|
| `ConversationID` | 是 | AG/MindCenter 自己的业务会话 ID；**不是** IM `agc_*` ID |
| `GroupName` | 否 | 展示名称，缺省为空 |
| `FaceURL` | 否 | 展示头像地址 |
| `Introduction` | 否 | 展示简介 |

```go
group, err := client.CreateVirtualGroup(ctx, agmessage.CreateVirtualGroupRequest{
    ConversationID: agConversationID,
    GroupName: "研发讨论", // 可选
})
if err != nil { return err }
if group.Status != agmessage.GroupStatusReady { return errors.New("虚拟群尚未 ready") }
saveBinding(agConversationID, group.GroupID) // 业务方自己的持久化映射
```

返回的 `VirtualGroup` 至少关注：`ConversationID`（原业务 ID）、`GroupID`（`agv_*`，后续发送/加人用它）、`ConversationIDIm`（IM内部 `agc_*`，业务不必使用）、`Status`（须为 `ready`）、`MemberRevision`（成员增删 CAS）、`ProfileRevision`（资料更新 CAS）、`GroupRevision`（关闭 CAS）。服务端仅允许当前 `user.ex.userType="AI"` 的身份创建；`wyId` 缺失、目标不存在或目标仍是 AI 都拒绝，不产生只有 AG、没有人类群主的 ready 群。真人不能调用 Create，Web SDK也不导出此接口。

### 3. 发送一条 durable 消息

```go
func (c *Client) PublishDurable(ctx context.Context,
    groupID, conversationID, clientMessageID string,
    data json.RawMessage,
) (agmessage.PublishReceipt, error)
```

常用方式只传 `groupID`，另两个定位/ID字段传空字符串：

```go
data := json.RawMessage(`{"type":"entity_upsert","data_msg":{"id":"e-1"}}`)
receipt, err := client.PublishDurable(ctx, group.GroupID, "", "", data)
if err != nil { return err }
if receipt.State != agmessage.PublishStateAccepted && receipt.State != agmessage.PublishStatePersisted {
    return errors.New("IM 未确认接手消息")
}
log.Printf("group=%s clientMessageId=%s", receipt.GroupID, receipt.ClientMessageID)
```

| 参数/返回 | 规则 |
|---|---|
| `groupID` / `conversationID` | 至少有一个；两者都传时必须指向同一绑定。推荐保存并使用建群返回的 `GroupID` |
| `clientMessageID` | 可留空让 SDK 生成并冻结；如果业务自己生成，必须在该逻辑消息重试时复用同一个 ID |
| `data` | 必须是含非空 `type` 的 JSON 对象。`data_msg`、`stream` 等均是业务自定义字段，IM/通用 SDK 不解析 |
| `PublishReceipt` | `State=accepted` 或 `persisted` 均可确认 IM 已接手；`ClientMessageID` 用于未知结果的同 ID 恢复，`GroupID` 用于确认目标。当前新消息受理回执中的 `Persisted=false`、`Seq=nil` 不是发送失败 |

`accepted` 是 SDK 对业务的发送成功边界：IM 已接手此消息，后续处理由 IM 负责。业务不要逐条等待 `persisted` 或 `Seq`，也不要把 `accepted` 解释成“人类端已收到/处理”。成员离线不影响发送受理。`data` 上限 32 KiB（32768 bytes），整个帧上限 200 KiB（204800 bytes）；超限先让业务分片，不要绕过 SDK 校验。当前阶段**不要**用 `PublishTransient` 代替 durable。

### 4. 接收与主动补拉

在 `Connect` **之前**注册一次 `OnDurableMessage(handler)`。`DurableMessage` 有 `GroupID`、`Seq`、`MessageID`、`ClientMessageID`、`SenderUserID`、`Data`、`LocalOrigin`。SDK先把消息放入本地 inbox，再调用 handler；handler 返回 `nil` 后推进 `appliedSeq`，返回错误则该群稍后重试同一 seq，不会跳过。业务 handler 应以 `MessageID` 幂等落自己的实体库，不要假设 SDK 游标与业务库跨库原子。

接收方离线、断线、漏推时 SDK 自动按群水位补拉；也可主动调用：

```go
records, err := client.GetHistory(ctx, group.GroupID, 0, 20) // seq > 0，最多20条
if err != nil { return err }
for _, record := range records {
    // 仅 durable；record.Data 仍是 AG 自定义 JSON
    _ = record
}
err = client.SyncGroup(ctx, group.GroupID) // 显式触发该群对账/补拉（通常无需手动调）
```

`GetHistory` 只读取历史，不替代正常 handler；`Sync(ctx)` 可要求 SDK 对所有可见群对账，`LoadDurableMessage(ctx, groupID, seq)` 可读 SDK 本地 inbox 的某条消息。自己当前 session 发出的消息**不实时回推给自己**，但后续可在状态查询/历史补拉时合入本地 inbox；不会伪造一次远端 handler 回调。同身份其他 session 可收到或补拉。

新版双路链路允许在线 Push 和授权历史补拉先于最终落库：`GetHistory` 可能返回 Redis 中仍待落库的连续消息。SDK 会按 `(groupId,seq)` 有序去重，**不会**把该历史页的可读上界误记为 OTS `PersistedSeq`；`GetPublishState=accepted` 仍表示 IM 已接手，只有 `persisted` 才是后续存储证据。业务不需要区分 Redis/OTS，也不能用收到回调推断 OTS 已完成。

### 5. 追加成员、查询成员、关闭群

AG 拉人时调用 `AddVirtualGroupMembers`，不是重建群；跨云电脑拉另一个 Agent 时，目标也须是**已由管控注册**的 IM 用户。`GetVirtualGroup` 先读最新 `MemberRevision`，再 CAS 增量修改：

```go
current, err := client.GetVirtualGroup(ctx, groupID, "")
if err != nil { return err }
change, err := client.AddVirtualGroupMembers(ctx, groupID,
    current.MemberRevision, []string{existingIMUserID})
if err != nil { return err } // STALE_MEMBER_REVISION 时重新取群版本
for _, item := range change.Results {
    // 每个 userId 的实际结果单独检查；不要只看顶层 err。
    _ = item
}
page, err := client.ListVirtualGroupMembers(ctx, groupID, "", 50)
_ = page; _ = err // 创建时绑定的 AG 可分页对账；不暴露给普通 Web SDK
```

移人调用 `RemoveVirtualGroupMembers(ctx, groupID, memberRevision, userIDs)`；含唯一人类群主的移除批次整批拒绝，初版无群主转让。`UpdateVirtualGroupProfile(ctx, groupID, profileRevision, update)` 改展示资料，`CloseVirtualGroup(ctx, groupID, groupRevision)` 关闭且从普通列表移除；这两项须人类群主或服务端验证过的创建 AG 受限代理。关闭后不重开、不物理删除历史；审计用 `AuditClosedHistory`，不要在正常页面调用。

## SDK 公开能力速查（`agmessage.Client`）

| 类别 | 方法 | 当前接入建议 |
|---|---|---|
| 连接/状态 | `New`、`Connect`、`Close`、`LinkState`、`OnLinkState`、`OnError`、`UserID`、`SessionID`、`ClientInstanceID` | 先注册 handler 再连接；持久保存实例 ID，连接状态与中继状态分别观察 |
| 建群/查询 | `CreateVirtualGroup`、`GetVirtualGroup`、`ListVirtualGroups` | AG 创建；Web 只列已授权群；分页结果用 `NextCursor` |
| 成员 | `AddVirtualGroupMembers`、`RemoveVirtualGroupMembers`、`ListVirtualGroupMembers` | 增量 CAS；检查 `MemberChangeResult.Results`；成员查询仅绑定 AG |
| 群管理 | `UpdateVirtualGroupProfile`、`CloseVirtualGroup`、`AuditClosedHistory` | 需服务端操作级鉴权；关闭后仅授权审计 |
| durable发送/状态 | `PublishDurable`、`GetPublishState`、`RetryPublish` | `accepted` 或 `persisted` 均表明 IM 已接手；未知时原 ID/原数据有界重试；不以 `Persisted/Seq` 判断发送成功 |
| durable接收/补拉 | `OnDurableMessage`、`GetHistory`、`SyncGroup`、`Sync`、`LoadDurableMessage` | handler按 `MessageID` 幂等；自动补拉是默认路径 |
| 中继控制 | `WaitRelayReady`、`RelayRequest`、`RelaySend`、`RelayRetry`、`RelayCancel`、`RelayGetRequest`、`RelayGetHistory` | 同一 Client，内部独立 relay/v1 连接；同步等业务结果，异步只等受理 |
| 中继入站/观察 | `OnRelayRequest`、`OnRelayMessage`、`OnRelayLateResponse`、`OnRelayError` | 在 Connect 前注册业务 handler；中继错误与虚拟群消息错误分别处理 |
| transient | `PublishTransient`、`OnTransientMessage` | **接口存在，但当前预发未验收，本阶段不要给业务使用** |
| 流式重放 | `PublishTransient(..., StreamSend)`、`SubscribeStreamEvents`（兼容保留 `OnStreamEvent`）、`StreamList`、`StreamState`、`StreamHistory` | 可选显式协商 `StreamMode=replay_v1`；不落库，仅保留窗口内补拉，见下节 |

这张表列的是同一个 `agmessage.Client` 的公开能力；`relay` 包只提供类型和内部协议实现，不需要再创建第二个业务 Client。旧 Agent IM V2 客户端不在这张表内。

## 同一个 Client 怎么调用中继

`Connect(ctx)` 发起两条连接，但只等待**群消息链路**同步到 ready 才返回；中继独立鉴权，必须另用 `WaitRelayReady(ctx)` 等其可用。两条连接复用同一个 token provider 和 Store 中的稳定 `clientInstanceId`，互不阻断。

`Connect(ctx)` 和 `WaitRelayReady(ctx)` 的超时/取消只结束本次等待，包括首次群消息初始化尚未 Ready 的场景。后台同步和已建立的中继连接继续运行；多个等待者中一方超时，不会取消另一方，也不会重建 Client、重绑身份或改变正常在途请求。调用前 ctx 已取消时，不启动连接或后台任务。首次读取稳定安装身份的临时存储错误由同一个中继启动任务退避恢复，不新建客户端；身份不匹配仍明确拒绝。

宿主不再使用该实例或退出/切换账号时，必须调用 `Close()`；它终止两条连接及后台恢复，旧实例不能重新启动。不能把群消息 `Connect` 超时直接解释为云电脑中继离线，应读取 `LinkState(LinkControlRelay)` 或等待 `WaitRelayReady`。群同步仍须满足原有逐群应用和 Ready 条件，本修复不会提前宣称历史完整。

中继与虚拟群消息的数据和成功边界不同：

仅使用控制中继的身份可设 `Config.DisableGroupMessage=true`，随后调用 `WaitRelayReady`；该实例不会发起群消息连接，`Connect` 会明确返回错误。仍须注入持久 `Store`，以便同一身份在重启后复用实例 ID。

```go
// 在 Connect 之前注册入站 AG 控制处理器（若 AG 需要接收 Web 发来的请求）。
_, err := client.OnRelayRequest(func(ctx context.Context, req agmessage.RelayInboundRequest) (json.RawMessage, error) {
    // 按 req.Data 处理 AG 业务；返回值成为同步中继结果 data。
    return json.RawMessage(`{"conversationId":"conv-123"}`), nil
})
if err != nil { return err }

if err := client.Connect(ctx); err != nil { return err }
if err := client.WaitRelayReady(ctx); err != nil { return err }

// 同步中继：等待对端业务结果；不是虚拟群消息发布。
result, err := client.RelayRequest(ctx, agmessage.RelayRequestOptions{
    SendOptions: agmessage.RelaySendOptions{
        TargetUserID: targetUserID,
        Data: json.RawMessage(`{"action":"create_conversation"}`),
    },
    Timeout: 30 * time.Second,
})
if err != nil { return err }
_ = result.Data

// 异步中继：回执仅证明 IM 受理，不证明对端执行完成。
receipt, err := client.RelaySend(ctx, agmessage.RelaySendOptions{
    TargetUserID: targetUserID,
    Data: json.RawMessage(`{"event":"refresh"}`),
})
_ = receipt; _ = err
```

上面是调用形状示例，`client`、`targetUserID` 和业务处理逻辑由应用提供。中继请求的 `data` 可是任意 JSON，**与虚拟群 durable 消息必须含 `data.type` 的约束不同**。业务方如果仅需要群消息，仍可关闭中继连接用于特定测试，但正常统一接入默认派生同域 `/relay/v1/ws`；如两条链路不同域，可用 `Config.ControlRelay.URL` 覆盖中继地址。中继断线或对端离线按 `agmessage.RelayError` 处理，不会把 `PublishDurable` 的 `accepted` 改成失败；反过来消息链路不可用也不伪造中继成功。

Token provider 可以只返回 token（下面的 `loadIMToken` 由现有凭据系统实现，不在 SDK 内注册用户）：

```go
type tokenProvider func(context.Context) (string, error)

func (p tokenProvider) GetCredential(ctx context.Context) (agmessage.Credential, error) {
    token, err := p(ctx)
    if err != nil { return agmessage.Credential{}, err }
    return agmessage.Credential{Token: token}, nil
}

// provider := tokenProvider(loadIMToken)
```

## 最小 durable 业务流程

下面的 `store`、`provider`、`applyOnce` 由业务方注入；这是 SDK 调用代码，不包含业务数据库实现：

```go
package bridge

import (
    "context"
    "encoding/json"
    "errors"
    "time"

    "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
)

func Open(ctx context.Context, store agmessage.MessageStateStore,
    provider agmessage.CredentialProvider,
    applyOnce func(context.Context, agmessage.DurableMessage) error,
) (*agmessage.Client, error) {
    cfg := agmessage.DefaultConfig()
    cfg.GatewayAddr = "https://jvs-im-ws-enterprise-test0.wuyinggw.com"
    cfg.RunForm = agmessage.RunFormAgentGateway // 本地 MindCenter 改用 RunFormMindCenter
    cfg.Store = store
    cfg.AcceptTimeout = 20 * time.Second // 等待 IM 受理回执的本地超时上限

    client, err := agmessage.New(cfg, provider)
    if err != nil { return nil, err }
    if _, err = client.OnDurableMessage(applyOnce); err != nil {
        _ = client.Close()
        return nil, err
    }
    if err = client.Connect(ctx); err != nil {
        _ = client.Close()
        return nil, err
    }
    return client, nil // 应用退出时调用 client.Close()
}

func CreateAndPublish(ctx context.Context, client *agmessage.Client,
    agConversationID string,
) (string, error) {
    group, err := client.CreateVirtualGroup(ctx, agmessage.CreateVirtualGroupRequest{
        ConversationID: agConversationID,
        GroupName: "AG 会话", // 可选展示字段
    })
    if err != nil { return "", err }
    data := json.RawMessage(`{"type":"entity_upsert","data_msg":{"id":"example"}}`)
    receipt, err := client.PublishDurable(ctx, group.GroupID, "", "", data)
    if err != nil {
        var e *agmessage.AGMessageError
        if errors.As(err, &e) && e.Code == agmessage.CodePersistenceUnknown && e.Retry != nil {
            // 保存原 clientMessageId/业务数据，之后用同一 handle 查询并重试；
            // 不能换新 ID，也不能把未知结果报告成发送失败或已成功。
            receipt, err = client.RetryPublish(ctx, e.Retry)
        }
    }
    if err != nil { return "", err }
    if receipt.State != agmessage.PublishStateAccepted && receipt.State != agmessage.PublishStatePersisted {
        return "", errors.New("IM 未确认接手消息")
    }
    return group.GroupID, nil
}
```

上例只是演示恢复入口；生产代码不要在同一个即将超时的 `ctx` 中无界重试。`RetryPublish` 仍可能返回 `PERSISTENCE_UNKNOWN`，应由有界后台任务持有原 envelope 再查 `GetPublishState`/重试。`OnDurableMessage` 回调抛错会阻塞**该群**的 `appliedSeq` 并重试同一消息；其他群继续。SDK 的游标提交与业务实体库不是跨库原子事务，所以 `applyOnce` 必须用 `messageId` 或等价业务键幂等。不要在回调里无条件再次 Publish 造成回环。

`data` 必须是含非空 `type` 的 JSON 对象（上例的 `data_msg` 只是业务字段）；IM 不解析其业务含义。单条 `data` 最多 32 KiB，完整协议帧最多 200 KiB，大对象由业务分片。不要把 token、密钥或用户注册资料放进 `data`。

## 常用管理与查询

```go
group, err := client.GetVirtualGroup(ctx, groupID, "") // 或按创建方作用域传 conversationID
page, err := client.ListVirtualGroups(ctx, "", 50)
members, err := client.ListVirtualGroupMembers(ctx, groupID, "", 50) // 仅绑定的创建 AG

// 以最新 memberRevision 做增量操作；冲突时先重新查询，再决定重试。
added, err := client.AddVirtualGroupMembers(ctx, groupID, group.MemberRevision, []string{otherHumanID})
_ = added // 检查 Results 中每个成员的状态，不只检查顶层 err
// client.RemoveVirtualGroupMembers(ctx, groupID, added.MemberRevision, []string{otherHumanID})

history, err := client.GetHistory(ctx, groupID, 0, 20) // durable，按 seq 升序；另见 SDK 自动补拉
_ = page; _ = members; _ = history; _ = err

// 结束 AG Conversation 时，由授权的创建 AG/人类群主按当前群版本关闭：
// closed, err := client.CloseVirtualGroup(ctx, groupID, group.GroupRevision)
```

`GetVirtualGroup`、`ListVirtualGroups` 与 `GetHistory` 不要求业务读取普通 IM 群聊/会话表。关闭后普通列表/历史隐藏；授权群主或创建 AG 如需审计，可使用独立 `AuditClosedHistory`。初版不支持重开、群主转让、删除/更新/撤回历史消息。

## 连接与异常的正确理解

### 冷启动必须完整同步

`authenticated` 只表示 Token 验证完成；`syncing` 表示正在获取可见虚拟群列表和各群完整历史；`ready` / `Connect(ctx)` 成功表示各群本轮固定快照已连续写入本地 inbox，**不表示业务 handler 已全部处理完**，处理进度仍由 `appliedSeq` 表示。

SDK自动补拉先按`HistoryPageLimit`（默认20）请求，再按实际记录编码大小自适应调整，小消息最多500条、大消息缩页；可选`BackfillPageMaxRecords`限制自动页上限（默认500，范围1..500），接入方不必设置。公开`GetHistory`默认仍为20条。网关按200 KiB最终JSON字节预算截页，SDK只跟随返回的`nextAfterSeq`，不猜测偏移。每群以首个有效历史页的`snapshotMaxSeq`冻结本轮目标，新尾部由Push或下一轮对账补齐；Redis可读水位不会被误写成OTS持久化事实。

本轮不增加`MessageStateStore`必需方法；业务方已有原子`AppendDurable`实现继续使用，无需AG配合Store改造。Node SDK自带IndexedDB采用页级原子批量提交；Go仍按已有Store合同逐条原子提交，完整性和Ready语义一致，但不能承诺两种存储的性能相同。

`Config.SyncTimeout`（默认 10 秒）限制周期目录对账和一轮等待handler追平的预算，不限制首次全量同步；首次同步错误会在连接存活时重试，错误、缺行或取消不会变成 Ready。请给 `Connect(ctx)` 合理的冷启动预算，并在退出时调用 `Close()`；超时不代表历史不存在。背景补洞和同群同步合并，断线后新连接从已提交的连续游标继续。

两端 SDK 与支持500条上限的 RPC Msg、200 KiB字节分页的 Gateway 须在同一调试窗口配套升级，版本一致后再验证。旧 SDK 可能拒绝超过100条的新历史页；旧 RPC Msg 会将超过100条的请求回退为20条，无法获得新上限的收益。更旧的不按字节截页的 Gateway 还可能返回超限大页，不能承诺版本混用。普通 IM 和控制中继帧限制不属于此次变更。

- `Connect` 完成鉴权及首次群列表/历史同步后返回；`OnLinkState(LinkGroupMessage, ...)` 可观察 `ready/degraded`。控制中继连接可独立启用，失败不会阻断消息连接。
- `PublishDurable` 成功返回 `accepted`，表示 **IM 已接手后续可靠处理**。业务可推进本地发送游标，不必检查 `Persisted/Seq`；这不表示对端已收到或处理。成员离线不影响受理；接收 SDK 重连和周期对账会补拉。
- 历史版本曾出现跨 Gateway 实时 Push 漏路由；现有版本已通过 SDK 技术探针的双向实时 Push 验证，但该探针未强制跨 Gateway。每版仍应单独验收实时到达，不要把补拉回调当作实时 Push 证据，也不要用固定 Gateway Pod 掩盖路由问题。
- `PERSISTENCE_UNKNOWN` 保留同一 `clientMessageId`/数据做状态核对与安全重试；`UNAUTHORIZED` 检查 token、AI标记和 `wyId`；`NOT_VIRTUAL_GROUP_MEMBER` 检查成员状态；`STALE_MEMBER_REVISION` 重新取版本；`VIRTUAL_GROUP_CLOSED` 停止发布。应用不要吞掉本地 Store 错误。
- 本阶段**不要调用 `PublishTransient`**：它不落库、不补拉，当前预发未验收。若未来启用，须另行接受其可丢失合同。
- “目标云电脑是否在线”应定义为其 AG userId 具有 ready、未过期且所属节点仍存活的**中继 session**，普通 IM 在线状态不具备这个含义。当前 Go 统一 Client 尚未公开 presence 主动查询/变化监听接口；业务方不要用普通 IM 在线 API 代替，也不要通过发一条业务请求来探测在线。

## 流式重放（可选，`streamMode=replay_v1`）

流式重放是**显式可选的协商能力**：`Config.StreamMode = agmessage.StreamModeReplayV1` 时 hello 追加 `streamMode=replay_v1`，welcome 必须回显同值，否则 `Connect` 返回 `UNSUPPORTED_VERSION`（fail closed）；不设置时握手与旧版逐字节一致。IM 需先升级到支持该协商的版本，旧 Gateway 会直接拒绝显式协商。

发送一侧：

```go
cfg.StreamMode = agmessage.StreamModeReplayV1 // 可选启用；welcome 不回显则 Connect 明确失败

receipt, err := client.PublishStreamTransient(ctx, groupID, "",
    "", // clientMessageID 可留空；未知重试必须复用同一 ID
    agmessage.StreamSend{ID: "stream-1", Phase: agmessage.StreamPhaseStart}, chunk)
// 后续包 Phase=delta，最后 Phase=end；err 均须检查
```

- 只在 `transient` 通道上有效且必须绑定虚拟群；`data` 仍是不透明业务 JSON（同 `PublishTransient` 校验）。
- SDK 在**首次写出前**一次性冻结 `seq`（每流从 1 连续）与 `issuedAtMs`（按 welcome.serverTimeMs 校正的服务器对齐时间）；`PERSISTENCE_UNKNOWN` 后经 `RetryPublish` 重试会原样重发同一 `seq`/`issuedAtMs`，绝不重新分配。
- 相位与顺序：`start` 必须为 seq=1；`end` 只能在先前包都已确定accepted后提交，并立即阻止后续新包。unknown须重试原包，不能新分配seq。明确失败使流broken；新流使用新ID。
- 新模式accepted只在IM入口Kafka确认后返回，不表示对端收到，也不表示落库；流式正文不写OTS。2000包／8MiB是服务器保留窗口，不限制流累计发送总量；最后有效新包后空闲TTL为1小时，查询/重复包不续正文TTL。成功end排空可提前清理；无接收者/异常保留至TTL。
- 发送方自定义Store必须实现可选 `AtomicStreamOutboxStore`，在同一事务冻结序号、issuedAtMs、outbound和关闭状态。未实现只拒绝流式发送，不影响原durable/transient或流式接收。内置业务State已支持；AG自定义Store需由AG同学适配，本轮未改AG。服务端TTL不等于本地发送记录TTL。

接收一侧：

- 低层 `agmessage.Client` 的 `SubscribeStreamEvents(handler)`（兼容保留 `Deprecated` 别名 `OnStreamEvent(handler)`）注册单个原始流出口；可与 `OnTransientMessage` 同时使用。根 `wuying.Client` 则通过 `UserConfig.Streaming=&config.StreamingConfig{Enabled:true, OnEvent:...}` 启用流事件回调。原业务 `SendMessageStream` 不变，不能将其当成新传输 publish。
- SDK只处理元数据，正文原样交付，不进durable Inbox、不推进durable游标。收到缺口时异步补拉，同一Client重连主动补齐已跟踪流；最多2个补拉worker，不阻塞WS读循环。新Client不宣称恢复旧流，可显式调用下方只读接口；不自动激活非热点群。
- 事件 `Type=packet` 携带原始Data和Stream；`Type=lifecycle` 明确报告截断、清理或无保留证据。截断后可继续交付仍保留的尾部，但不能把它解释成完整过程。handler必须快速返回，异常/过载通过OnError报告，不把业务回调成功当服务器清理门槛。
- 去重与冲突：同 `(groupId,senderUserId,streamId,seq)` 重复且内容哈希一致时静默去重；seq 复用但内容不同、`end` 之后再来包、`start` 的 seq≠1 均上报 `MESSAGE_CONFLICT`。

补拉一侧（只读 call，仍走原有成员校验）：

```go
page, err := client.StreamList(ctx, groupID, "", 50)        // 当前成员可见的流
info, err := client.StreamState(ctx, groupID, senderID, sid) // 单流保留状态
hist, err := client.StreamHistory(ctx, groupID, senderID, sid, afterSeq, 50)
```

- `StreamHistory.afterSeq` 是调用方已见到的最后 seq，`Records` 按 seq 升序；每条记录保留完整 delivery 形态（`StreamRecord.Raw` 为服务端返回的原始记录字节，`Data` 不透明）。
- `status=truncated` 且无记录表示请求点低于保留窗口，**不得当作空历史**继续推进；`not_found` 表示无保留证据（含已过期且无证据的流）；`closed` 为该流的终态。SDK 绝不伪造被截断的行。

## 交付前检查

200 KiB Gateway 与两端 SDK 必须配套升级：旧100 KiB解码器会拒绝新大页，不能先单独更新Gateway后继续使用旧SDK。此次不增加业务必填参数，分页上限500和data32 KiB不变。200 KiB版本的预发验收需单独执行，不能引用旧100 KiB版本的耗时作为本版结果。

1. Token provider 可刷新 IM token，AG `userType=AI`、`wyId` 指向预期人类用户；此链路不调用注册接口。
2. 同一 Store 重启保持 `clientInstanceId`、群列表、inbox、outbound 和双游标；handler 重试按 `messageId` 幂等。
3. AG 建群返回 `ready` 后发 durable；人类端用 Web SDK 能列群、补拉并回发；接收端不依赖实时 Push 才能最终收齐。
4. 对接业务数据仅通过 `data`；SDK 不要求了解 AG 内部表，也不会把虚拟群消息送进普通 IM UI。

离线单测：`go test ./internal/integrate/agentim/agmessage/...`、`go test -race ./internal/integrate/agentim/agmessage/...`。预发实测应使用独立测试 Conversation、真实 token 和受控写入范围；本仓库的 opt-in smoke 不应在普通单测中自动写 OTS。


### Go 发送锁生命周期与背压（2026-10-23）

同一个 Client 可连续发送任意数量的不同 streamId；历史流数量不占用发送锁名额。
SDK 的临时锁只串行化同 `(groupId,streamId)` 的重叠调用，登记持有者和等待者引用，
全部退出后立即回收。等待支持调用方 context/deadline、连接代次结束和 Close；
取得锁前已取消的调用不会为新包分配 seq、持久化 envelope 或发网络帧。
SDK 不为锁等待创建额外 goroutine，也不提供无限待发送队列；调用方继续限制自身并发。

本地锁回收与服务端一小时回放窗口相互独立。NextSeq、unresolved、Ended/Broken 和
冻结 envelope 仍由注入的 AtomicStreamOutboxStore 原子保存；已结束流不会因锁回收重开，
未知结果仍复用原 clientMessageId、seq、issuedAtMs 和数据，不能换 ID 重发。
每连接 MaxOutstandingPerConn=64、单 Data 32 KiB 与帧 200 KiB 的资源边界保持不变；
它们限制真实在途请求/数据，不构成累计流数量限制。不同 streamId 或不同群不共享发送锁。

本地回归包括 10,000 个短流/20,000 个公开 API 发布、同键并发与取消竞态、等待超时、
其他群独立发送和 Close 唤醒，并复用已有未知回执/重连与冻结身份测试。
这些测试不代表真实 IM 服务端的性能、TTL 或跨端 UI 已验收。

在途 exchange 已满时，本地返回 `OVERLOADED`，不发出该帧；若包已由 Store 分配，
保留其 unresolved、序号、时间戳及原 ID，不标记流为 Broken。容量释放后调用方可用
原 ID 和原数据重试，成功确认后才能继续结束该流；SDK 不自动重试或跳过包。

流式 publish 的 `OVERLOADED` 错误携带冻结的 `ClientMessageID` 和 `Retry`，
包括调用方未指定 ID、由 SDK 生成的情况。容量恢复后显式调用 `RetryPublish(ctx, err.Retry)`；
错误仍表示本次未受理，不转换为 `PERSISTENCE_UNKNOWN`，也不自动重发。

### 大账号全量目录边界（2026-10-29）

显式设置 `WaitForAllGroups: true` 时，目录仍按每页50群串行读取；每20页让行后继续当前游标，直到服务端返回结束游标。20页不再作为账号群数量上限。循环游标、取消或连接换代会终止本轮，未完整读取的目录不会替换此前完整名单。此改动不改变默认热点5群/首群Ready策略，也不会将部分历史伪装成全量Ready。

全量历史较多时，仍可能超过调用方45秒等待预算；该等待超时只结束本次等待，不关闭共享中继。业务若无需全量阻塞，应采用默认热点/按需同步，而非扩大超时或反复重建Client。

# 无影 Go SDK：统一业务入口

用户态还支持 `ClientOptions{OrganizationID: org, Username: user, Password: password}`，
首次用户调用通过统一身份服务完成登录，随后复用原有 LoginToken owner 和刷新流程。
组织 ID 不等于办公网络 ID；额外验证返回 LOGIN_CHALLENGE_REQUIRED，密码不会自动重试或落盘。
完整约束见[组织账号密码登录合同](../js-sdk/docs/统一Client与桌面创建.md#组织-id用户名和密码登录)。

根 Client 支持 AK/SK 管理员 `Create/Wait/GetAuthCode`，以及用户态和管理员态的 `Start/Stop/Reboot/Reset`；
`Delete` 仅限 AK/SK。基础操作使用 `*model.DesktopOperationRequest`，返回受理结果；`Reset` 用户态须指定 ImageID，管理员可留空以保留服务端默认重置行为。
详见[统一 Client 与桌面操作合同](../js-sdk/docs/统一Client与桌面创建.md)。

`BuildRuntimeManager(ctx)` 还提供 `RunCommand` / `SubscribeCommand`，以 `RuntimeCommandListener` 返回受理、逐桌面输出/退出码和完成事件。
本轮执行与结果查询仅支持 AK/SK 0930，1002 入口预留并返回 UNSUPPORTED；取消观察不终止远端命令。
参数、观察预算和恢复坐标见[Runtime 命令合同](../js-sdk/docs/统一Client与桌面创建.md#runtime-命令执行与结果事件)。

本目录现采用与 JS 根 Client 相同的 Agent / Conversation / Resource 业务分层。旧 OpenIM、SingleAgentManager、Session 和全局事件接口已退役，不保留兼容调用入口；旧消息缓存不会自动读取、迁移或删除。新版移动绑定位于 `mobile/`，Android/iOS 包装、测试和构建入口分别位于相邻的 `wuying-sdk-android/`、`wuying-sdk-ios/`；见 [移动绑定合同](docs/MOBILE_BINDING.md)。旧移动 API 不恢复。

新流式消息请阅读 [流式消息接入指南 v1](docs/流式消息接入指南-v1.md)：根 Client 的可选接收、AG 宿主发布、原子 Store、accepted/unknown 重试与回放窗口。原业务 `SendMessageStream` 接口语义不变。

升级本轮机器默认合批与诊断能力，先读[消息合批升级与接入变更指南 V1](docs/消息合批升级与接入变更指南-V1.md)：普通根业务入口无需改接口；AG 等直接机器宿主须核对原子 Store、显式关闭透传、服务端协商和实际 vendor。文档区分必须适配与可选并发优化，不要求业务自行组批或等待 Seq/落库。

最新 Node 业务能力对齐及只读历史、实时过程、附件与回执接入，见 [JS 对齐说明](docs/JS_ALIGNMENT.md#2026-11-06按-node-4d52a1a-补齐业务能力)。

## 源码开发



```sh
cd wuying-sdk-go
go test -race -timeout 60s ./...
go vet ./...
# 可选：需要相邻 JS 包已安装开发依赖，只读取 JS、不修改其源码。
node scripts/js-projection-fixtures.mjs
node scripts/js-web-fixtures.mjs
node scripts/check-js-api-parity.mjs
```

## 最小接入

```go
client, err := wuying.NewClient(wuying.ClientOptions{
    AuthCode: authCode, // 从应用登录服务获取，勿写入日志。
}, &config.UserConfig{ClientID: "my-app", DataPath: sdkOwnedDatabasePath})
if err != nil { return err }
defer client.Close()

agents, err := client.BuildAgentManager(ctx)
if err != nil { return err }
runtimeManager, err := client.BuildRuntimeManager(ctx)
if err != nil { return err }
runtimes, err := runtimeManager.ListRuntimes(ctx)
if err != nil { return err }
// 页面/调用方展示 runtimes 数组，选择 runtimeId，再查询设备 Agent。
agentList, err := agents.ListAgents(ctx, model.RuntimeRef{RuntimeID: runtimeId})
if err != nil { return err }
_ = agentList

conversations, err := client.BuildConversationManager(ctx)
if err != nil { return err }
ref, err := conversations.CreateConversation(ctx, model.CreateRequest{
    RuntimeRef: model.RuntimeRef{RuntimeID: runtimeId},
    Name: "项目助手", Mode: "single", AgentID: agentId,
})
if err != nil { return err }
stream := conversations.SendMessageStream(ctx, model.SendRequest{
    ConversationRef: ref.ConversationRef, Text: "你好",
})
defer stream.Close() // 只停止本地等待，不取消远端执行。
accepted, err := stream.Accepted(ctx)
if err != nil { return err }
_ = accepted // 表示受理，尚非最终回复。
for {
    update, err := stream.Next(ctx)
    if err == io.EOF { break }
    if err != nil { return err }
    render(update)
}
turn, err := stream.Result(ctx)
if err != nil { return err }
_ = turn // completed / cancelled / interrupted；执行失败以 error 返回。
```

对应 import：`github.com/aliyun/wuying-sdk-go`（默认包名 `wuying`）、`/config`、`/model`，以及标准库 `context`、`io`。完整可编译的调用顺序见 `examples/unified/main.go`；示例只在调用方显式设置环境变量后访问真实服务。

已有登录态可传 `LoginToken + SessionID + EndUserID`，优先于 AuthCode；可选 `LoginRegionID` 与当前登录地域配套。构造 Client 不发送网络请求，第一次业务/云 API 调用才换票。SDK 内部持有登录凭据，令牌只在内存中，不写入业务数据库。每个 Client 有独立生命周期；关闭后已有 Manager 不可继续使用，切换账号先 Close 再构造。

## 查询、订阅与错误

列表查询返回 `model.Page[T]`，当前页在 `page.Items`，下一页游标为 `page.NextCursor`；观察与部分详情查询仍使用 `model.Snapshot[T]`。`Projection.Phase` 与 `Coverage` 一起解释；ready 不代表完整历史。当前 IM 增量副本只声明 partial，不能把空数据当成远端不存在。会话标识始终是 `RuntimeID + ConversationID`，不传 Provider Session ID 或 IM groupId。

`SubscribeMessages` 等方法返回 Subscription，接收当前页完整快照；更新时整体替换这一页，不能每次追加整页。退出页面调用 Unsubscribe。历史分页游标绑定查询范围与副本版本；过期返回 CURSOR_EXPIRED，重新查询首页。Int64 字段为十进制字符串，禁止经 float64 转换。

`SendMessage` 仅等待受理；`SendMessageAndWait` 发送一次并消费有界更新直到 Turn 终态。流句柄更新队列上限为 128，调用者应持续 Next；堆积满时明确失败，不静默丢弃或自动取消远端任务。显式 `CancelTurn` 或流句柄 `Cancel` 才请求业务取消。

统一错误先声明 `var target *model.BusinessError`，再通过 `errors.As(err, &target)` 读取。读取 Code、Outcome 和 TraceID；Outcome=unknown 时不可换 ID 盲目重发。TraceID 是关联号，不是业务幂等保证。Context 取消只取消本地等待；普通调用内部预算 30 秒，流句柄默认 10 分钟，父 Context 可以提前截止。

业务 RPC 的 Relay 同步等待使用有效 Context 在发送时的剩余预算，不再固定截断为 15 秒；普通调用的 30 秒内部上限保持不变。Relay 的 1..120 秒协议范围不会延长更短 Context 的本地等待。该设置不覆盖 Gateway 或底层 Agent 的服务端超时；已发送写入超时/取消仍可能是 unknown，只查询原请求回执，不自动重新创建或发送。

## 能力范围

- RuntimeManager：设备目录、宿主能力、云实例资源管理。
- AgentManager：Agent 和模型查询、订阅；独立 HTTP 文件空间/知识库查询与下载。
- ConversationManager：单聊/群聊创建、查询、搜索、成员、配置 CAS/单选项、归档；文本和附件发送、消息详情、Turn、执行活动、审批/问题与流式终态。
- AttachmentManager：附件远程上传（1..10 MiB、单分片）、提交前丢弃与短时预览/下载。云 Skill 和 MCP 使用各自已有管理链路。
- SkillManager、CreditManager、RuntimeManager 保留云端接口，不启动旧 IM。Skill 启停使用所属实例的 `SkillManager.SetSkillEnabled`，旧 `InstalledSkill.Enable/Disable` 已移除。
- ASP 的浏览器 DOM/iframe 渲染不属于 Go 运行时能力；Go 不模拟浏览器 UI。移动端原生流化由宿主团队适配。

群聊初始模型、交互编码和资源能力必须遵守当前 Gateway 公共合同；没有明确支持的组合应返回错误。权限回复只允许已同步、仍 pending、版本一致且公开提供的选项，不能构造 host 专属放行。

## 持久化与恢复

默认库在用户缓存目录 `wuying-sdk/business.db`；生产可指定应用拥有的 DataPath。使用 bbolt 文件锁、0700 目录和 0600 新文件；同一路径不允许多个进程/Client 同时写，第二个打开失败为 STORAGE_UNAVAILABLE。不同并发 Client 应使用不同 DataPath。文件由 SDK 独占，不能指向 Gateway 数据库或旧 OpenIM 缓存。

传输收件、稳定安装 ID、双游标和业务副本共用一份 SDK 文件，通过账号、Runtime 和源安装分区。先提交业务批次，再返回 durable handler 成功；SDK 随后推进 appliedSeq。崩溃重放由业务版本和检查点去重。分片持久保存，完整性校验通过后才应用。成员移除后传输状态清理，本地查询同时检查当前群可见性；留存的历史业务归档不再可见。

冷启动先完成身份验证和群同步才能展示缓存；已验证连接短暂断线可展示 stale/partial 副本。账号级列表不自动连接所有设备。目录按 60 秒预算刷新；远端执行和权限仍由服务端裁决。日志只记录固定错误码、请求关联号，不记录令牌、消息正文、附件签名 URL；不新增 SLS 采集。

## 2026-10-20 新一轮 JS 对齐

当前 Go 根业务接口已补齐当前 JS 工作区的 Web 新能力，包括侧栏分组、会话/成员操作、
命令回执、精确执行取消、Composer、消息展示、持久草稿附件和工作区。
完整范围、迁移变化、保留的 UNSUPPORTED 与验收边界见 [重新对齐说明](docs/JS_REALIGNMENT_20261020.md)。
Agent/Conversation/Resource 三个 Manager 共 81 个 JS 方法均有 Go 入口；这不替代行为验证。
新增只读示例见 [web-workflow](examples/web-workflow/main.go)。
`CreateConversation` 返回 `CreatedConversation`，后续请求使用其 `.ConversationRef`。
本轮基线包含未提交的 JS 增量，不代表已发布制品或真实桌面联调通过。

Skill / Model / Runtime / Credit 的 Go 和 Android/iOS 接入见 [云管理接入](docs/CLOUD_MANAGERS.md)。

可使用同一 V3 JS Demo 切换 Node/Go 做业务测试，接入与本机启动见 [Demo 测试桥](docs/DEMO_TEST_BRIDGE.md)。


- [中继发送与回包等待解耦 V1](docs/中继发送与回包等待解耦-V1.md)：ACK窗口、独立回包预算、兼容性与消息/流式链路区别。
- [Go 中继内存投递接入与验证 V1.0](docs/Go中继内存投递接入与验证-V1.0.md)：`memory_wait_v1` 自动协商、`queued` 语义、私有 `resumeToken` 断连无损恢复与兼容边界。
- [AG 消息 256 KiB 扩容与传输优化接入指南 V1](docs/AG消息256KiB扩容与传输优化接入指南-V1.md)：`256k_v1` 协商扩容、`streamBatchMode: "ordered_v1"`、`drainMode: "v1"` 排空错峰重连、流尾静默探测与老网关 0ms 降级。

## RuntimeManager 首版职责

首次对外版本统一使用 RuntimeManager 管理环境目录、宿主能力及云实例资源；AgentManager 只保留 Agent 相关操作。旧 Manager、旧工厂与被迁移的移动方法名不提供兼容别名。接口、标识边界与制品要求见 [RuntimeManager 合同](../../docs/design/manager/runtime_manager.md)。当前为本地源码稿，尚未发布。

列表查询统一使用 `limit` / `cursor`，返回 `items` / `nextCursor`，默认每页 50 项，最多 100 项。详见[列表分页](https://wuying-sdk.mintlify.app/domain-model/page)。

默认创建桌面无需传办公网络或模板：Go 使用 `admin.Create(ctx, nil)`。默认上海、服务端默认办公网络、4核8GiB Windows Server 2025 可用系统模板；省略等待选项仍返回受理结果。详见[默认创建合同](../js-sdk/docs/统一Client与桌面创建.md#最简默认创建)。


内部传输和会话同步不作为客户接口提供。普通业务使用会话、消息查询及消息订阅；详见[首版对客 API 边界](../../docs/design/对外接口边界.md)。Gateway 的固定 vendor 版本不在本次调整范围内。

### Composer 的有效配置读取

`GetComposerCapabilities` 通过 Gateway 的普通 `getSession` 读取 Gateway 按既有字段 owner 合成并返回的有效 `sessionConfig`；`projectionOnly=true` 只适用于不需要此事实的持久投影视图，会省略有效配置。权限预设取 Gateway 权威。Composer 保留原会话和 Agent 范围，不从默认模型猜测缺失的当前配置；上游失败直接返回。`model` 选项的当前 `value` 与独立模型目录是不同信息，`options` 为可选字段，不保证为模型枚举提供候选列表。该读取不改 Provider 配置、不自动重试写操作。
配置读回不代表任何 Turn 已由该模型执行，也不将 desired 视为 Provider applied 的证明。

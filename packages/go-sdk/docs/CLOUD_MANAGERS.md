# Go / Android / iOS 云管理接入

Go 根 Client 新增 AK/SK 模式及 `Create` / `Wait` / `GetAuthCode`，
见 [统一管理入口合同](../../js-sdk/docs/统一Client与桌面创建.md) 与 [完整服务端示例](../examples/provision-desktop/main.go)。
本次新增能力仅限直接 Go API，不向 Android/iOS 桥分发管理员密钥或扩展移动 ABI；下文按当前用户态 Manager 入口说明。

当前移动清单为七个 Manager、96 个入口；Skill、Runtime、Credit 共 16 项移动入口。
旧 Model/CloudAgent/Resource 入口已按首版职责收敛，不提供兼容别名。
浏览器 ASP/DOM 渲染不属于 Go/gomobile 能力。方法覆盖并不表示已完成真实云账号验收。

## 所有权与构建

这些 Manager 均由同一根 Client 构建，复用该 Client 的凭据、Service、Router、HTTP 客户端和
关闭生命周期。Java/Swift → mobile → Manager → Service → Router → Cloud API；移动包装
只转换 JSON 和维护本地请求句柄，不导入 internal、不持有第二份业务库或账号/路由状态。
登录地域由同一 Credential 持有，IM Authentication 通过该凭据读取，云实例/Skill 请求
消费同一 loginRegionId，不再由业务认证包装保存第二份。
这些 HTTP 云管理调用无需建立 IM 会话，不会初始化旧版 OpenIM 或直接访问 Agent Provider。

```go
client, err := wuying.NewClient(wuying.ClientOptions{
    LoginToken: loginToken, SessionID: sessionID, EndUserID: endUserID,
}, &config.UserConfig{DataPath: privateAccountDBPath})
if err != nil { return err }
defer client.Close()
skills, err := client.BuildSkillManager(ctx)
if err != nil { return err }
cloudAgents, err := client.BuildRuntimeManager(ctx)
if err != nil { return err }
credits, err := client.BuildCreditManager(ctx)
if err != nil { return err }
// 使用上述 Manager 的同名导出方法，例如：
_, err = credits.DescribeCreditPackageAgents(ctx,
    &manager.DescribeCreditPackageAgentsRequest{AgentType: billingType, AgentIds: billingIDs})
// skills / cloudAgents 交给对应业务组件消费。
```

移动端沿用同一 Client.request 和事件 envelope，无需另外初始化 Manager。初始化配置可传
`clientId`、`appStreamEndpoint`、`skillMgmtEndpoint`、`salesEndpoint`；默认保持 SDK 配置。
标准 ECD endpoint 按 regionId 切换地域；自定义 Sales endpoint 保持完整 URL，和 Node 一致。
不要在客户端分发 AK/SK。身份由登录凭据的服务端权限决定，SDK 不绕过鉴权。

## 公开接口

下表 method 为 Android `Methods.xxx` / Swift `Methods.xxx` 对应的字符串。
普通 Go 使用各 Manager 的导出方法及 `manager.*Request`，保留原有 snake_case JSON 标签；
**移动桥的请求和返回均为 Node camelCase**，不接受旧 snake_case 别名或未知字段。
嵌套 DTO 同样转换；ModelInfo/metadata 等不透明字典保留原键名，日期编码为 ISO8601 字符串。
清单 [api.json](../mobile/api.json) 标注的是 Go 输入类型，移动字段转换合同以本文为准。

| method | 移动 request / 行为 |
| --- | --- |
| `skill.listCategories` | 可选 `limit`、`cursor`；返回分类分页结果 |
| `skill.listInstalledSkills` | `runtimeId` 或旧名 `desktopID`；可选 `categoryID`、`skillName` |
| `skill.setSkillEnabled` | `skillNames` 非空、显式 `enabled` 布尔；目标 `runtimeId` 或 `desktopID`；等待操作任务终态 |
| `skill.listAgentAuthedSkills` | 必填 `runtimeId`；可选 `agentPlatform`、`agentProvider`；返回 `items`、`nextCursor`，保留总数等附加字段 |
| `skill.entInstallSkills` | `runtimeId`、非空 `skillIds`；可选 `agentProvider`、`agentPlatform`，原样透传；等待任务终态 |
| `skill.entUninstallSkills` | `runtimeId`、非空 `skillInfos:[{skillId,skillName}]`；可选 provider/platform 同上；等待任务终态 |
| `runtime.listRuntimes` | 可选 `limit`、`cursor`；返回授权执行环境的 `Page<Runtime>`（`items`、`nextCursor`） |
| `runtime.approveFotaUpdate` | 必填 `resourceId`、`appVersion`；可选 `regionId`、`uuid`、`targetStatus` |
| `runtime.generateSceneUrl` | 必填 `desktopId`；可选 `regionId`；返回 `{items:[{requestId,url,feature:{featureId,featureName,icon}}]}` |
| `runtime.generateSceneKey` | 必填 `desktopId`、目标 `regionId`；可选 `scene`，缺省 AgentGateway；单次签发，返回 `{requestId,baseUrl,key,expireTime?}`，Key 不拼入 URL、不日志、不持久化，unknown 不自动重试 |
| `runtime.describeCreditPackageAgents` | 可选 `agentType`、`agentIds`、`fillAgent`；默认 false，保留 Node 此入口的宽松查询行为 |
| `runtime.describeCreditUsageInfo` | 可选 `usageType`、`agentIds`、`fillAgent`，保留 Node 此入口的查询行为 |
| `credit.describeCreditPackageAgents` | 必填非空 `agentType`、非空且无空白项的 `agentIds`；`fillAgent` 默认 true，显式 false 保留 |
| `credit.describeCreditUsageInfo` | `usageType` 为 User 或 Agent；Agent 必须给出非空且无空白项的 `agentIds`；可选 `fillAgent` |

Runtime 目录只公开 listRuntimes / subscribeRuntimes；底层 ListAgentInstances 仍是内部云 Action。底层旧列表的关键词、云端分页参数、FOTA 扩展参数及 AgentList DTO 不再公开；公开列表统一使用 `limit` / `cursor`，返回 `items` / `nextCursor`。云状态不替代目录的 IM 在线状态与投影。

SceneKey 复用 Go 当前 SalesEndpoint 规则：只有标准 `ecd.<region>.aliyuncs.com`
按目标 region 换主机；显式 pre/VPC/自定义端点（含 `ecd-pre`、`ecd-vpc`）原样保留，
调用方须配置与目标资源地域匹配的端点。这与当前 Node 对部分官方 pre/VPC 主机的
区域重写不同，不能仅传 region 来修正显式端点。两种地域字段独立：LoginRegionId
由原 Credential 持有，RegionId 由本次资源请求提供。详情见 [Go 对齐增量](JS_ALIGNMENT.md#ci-对齐增量2026-12-01)。

Scene URL 查询所有 Feature，逐个生成；单个失败跳过，全部失败返回空 items；Feature 查询
失败或无结果时用空 scene 调一次。取消/超时仍报告错误。保留原 Go 显式 Scene/客户端参数
及首个 URL 兼容字段；移动端只接受表中两字段、只返回 items。场景 URL 默认使用 Node 同样的 ClientType=Web；
ClientOS 从 Go runtime 的 OS 映射 Android/iOS/MacOS/Windows/Linux，替代 Node 的
navigator/process 检测。原 Go 显式客户端参数仍优先。URL 类型并不提供 ASP 原生渲染能力。

Credit 的 User 查询不传 InstanceIds/FillInstance；Agent 模式将 agentIds/fillAgent 映射到这两项。
周期积分仍按 API 原值除以 100000。普通 Go 中若需显式关闭填充，使用
`FillAgent:false, FillAgentSet:true`；省略 FillAgentSet 时专用 CreditManager 使用 Node 默认 true。
RuntimeManager 中同名入口不使用该默认，仍为 false。

## 标识和错误边界

Skill 历史参数名 runtimeId 指云端确认的 desktop/identity ID，不保证等于 IM RuntimeID。
Model 的 channelSessionId/groupId 是云端 channel group，不接受 Gateway Conversation ID；
新版会话切模型使用 `conversation.setConversationConfigOption`。Credit 查询必须使用计费侧
确认的 agentType/agentIds，不从桌面、产品 Agent UUID 或 IM 群 ID 推导。

新增接口均为 call，使用异步终态回调；不接受 MutationOptions、附件字节或 Go CallOption
函数跨 ABI。技能安装/卸载/启停复用原有集中任务轮询；结果数组中的 operationStatus 才表示
每项任务结果，HTTP 调用返回不等于每个任务成功。页面取消只停止本地等待，不撤销云操作。

本地参数错误为 INVALID_ARGUMENT/not_started，原 BusinessError 保留；其他云错误隐藏原文、
endpoint 和响应正文，保留已有 requestId 作为 traceId。普通云读取沿用认证/权限/超时错误分类（HTTP 401/403 归为认证失败）。FOTA approval 以更具体的 [单次派发与结果合同](fota-approval-outcome.md) 为准：成功须有安全的原 RequestId；HTTP 401/403 不单独证明写入被拒绝，非明确拒绝名单中的 `Denied` 保持 `OUTCOME_UNKNOWN/unknown`。移动桥接透传此原 BusinessError，不把它重分类为普通读取的 `UNAUTHENTICATED`。
写调用发生超时或未知错误时 outcome=unknown；移动包装不自动重发。底层云 Service 沿用既有错误分类
和有限重试，不提供 IM mutationId 去重承诺；不要依靠重试实现 exactly-once。应用应查询
云端状态后决定下一步。

### 知识下载复合任务的原回执

`AgentManager.DownloadKnowledgeFiles` 每次调用只选一次原 UUID，并为第 i 个文件使用
原 `uuid-i` 执行一次 Init 和一次 Start，不自动重发。调用方应在首次调用前保存显式
UUID 与原 Space/File 范围；它不是 IM MutationID，也没有新增 CommandReceipt 保证。
本地参数/调用前取消仍为 `not_started`。两项知识任务 Action 在已派发后遇到传输失败、
超时、服务端5xx、不明拒绝或不可解析成功响应时保留 `unknown`；第一项 Init 的受控
结构化4xx请求/身份拒绝可以是 `confirmed`，这不单独授予重放权限。

Init 返回唯一非空原 TaskId 后，该任务已经存在。任意后续 Start、下一文件 Init、
结果解析或响应后的 Client 关闭失败都不能把整次复合操作称为未开始。此时沿用
`model.OperationTaskWaitError`，`errors.As` 到 `*model.BusinessError` 得到
`OUTCOME_UNKNOWN/unknown`；可用 `AcceptedTaskIDs()` 取得已知、无歧义且去重的原任务
ID副本，原 cause 可继续检查。缺失/多义任务响应不合成 TaskId。错误默认文本不含
远端正文、URL或凭据；该回执信息不是第二任务状态库，也不允许换 UUID/盲目重发。
HTTP/SDK调用成功、Start返回链接和应用实际有界读取并校验文件内容应分开记录。

这一边界只适用于 AnonymousInitKnowledgeFileDownloadTasks 和
AnonymousStartKnowledgeFileDownloadTasks；知识查询、其他云 Action、既有配额、登录
owner及SDK重试配置保持原合同。普通读取错误不借此改分类。已知任务仍需按原服务
回执核对；此接口不新建任务恢复/取消 API。

不新增业务日志或逐任务轮询日志，移动 Client 使用 DiscardLogger。已有云 requestId/任务ID
及结构化终态可用于联调关联；不复制 Gateway Run 日志 owner。未验证移动端 SLS 投递，
也未宣称真实账号、桌面双端收发、审批、iOS 原生运行已验收。

接入示例：[Android CloudManagement](../../android-sdk/examples/CloudManagement.java)、
[iOS CloudManagement](../../ios-sdk/Examples/CloudManagement.swift)。构建与生命周期
仍遵守 [MOBILE_BINDING](MOBILE_BINDING.md)。验证结果见 [本轮记录](CLOUD_MANAGERS_VALIDATION.md)。

技能原写已受理后，等待失败现在保留 `OperationTaskWaitError.AcceptedTaskIDs()` 的原任务
坐标并明确 `OUTCOME_UNKNOWN/unknown`，不能将查询失败解释为安装未受理或重发写操作。
`Missing.TaskIds` 的精确只读兼容、关闭与诊断边界见[任务观察合同](skill-task-read-compatibility.md)。

# RuntimeManager 首版接口

本页记录首次对外版本的 RuntimeManager 职责与接口合同。当前为基于 05bd99e（codex/admin-aksk-client） 的本地源码稿；
旧交付制品不因源码更新而具备新入口。本次按首版设计直接调整，不提供旧 Manager、旧工厂或旧移动方法名的兼容转发。

## 职责

RuntimeManager 管理执行环境目录及云实例资源；AgentManager 管理环境内可调用的 Agent、产品、
专家和模型目录，以及现有云文件/知识库入口。Manager 是无状态调用门面，复用根 Client 的
Service、凭据、数据库与关闭生命周期，不建立第二份账号、连接、路由或业务状态。

| RuntimeManager 操作 | 职责 |
|---|---|
| listRuntimes / subscribeRuntimes | 读取或观察当前身份授权的执行环境目录 |
| getHostCapabilities | 读取目标环境的公开宿主能力投影 |
| approveFotaUpdate | 按真实资源身份与目标版本请求固件升级 |
| generateSceneUrl | 查询场景并生成对应访问地址 |
| describeCreditPackageAgents / describeCreditUsageInfo | 保留云实例侧查询的实际作用域与默认值；独立计费查询另用 CreditManager |

不再导出 GetAgentListRequest、AgentList 或 listAgentInstances；不提供同名兼容方法。
AgentManager 不再包含 listRuntimes、subscribeRuntimes、getHostCapabilities。
根 Client 只提供 buildRuntimeManager（Go：BuildRuntimeManager），不保留 buildCloudAgentManager。

## Runtime 基础生命周期管理

最新桌面基础管理由根 Client 直接提供 start / stop / reboot / reset / delete（Go 为大写方法）。它们属于 Runtime 领域，但不是 RuntimeManager 的新方法；create / wait 也继续使用根 Client。

start、stop、reboot、reset 支持用户态与 AK/SK；delete 仅支持 AK/SK。用户态 reset 必须传 ImageID/imageId，管理员态可省略并保留服务端默认镜像行为。桌面请求使用明确的 regionId 和 desktopIds，不把 runtimeId 直接当成云桌面资源 ID。

返回 requestId/逐资源受理结果不等于完成状态；重置使用 RebuildDesktops，会初始化系统盘。写操作不自动重试，本地取消不撤销已被云端接手的操作。CLI 已有对应 desktops 命令；Android/iOS 移动清单没有这些根 Client 基础管理入口。

## 统一的 Runtime 查询

- listRuntimes 返回 Page<Runtime>，当前页为 items，续查位置为 nextCursor；subscribeRuntimes 保留 Snapshot 与同步状态。
- 唯一公开列表入口是 listRuntimes。底层 ListAgentInstances 是内部云 Action，不作为 SDK 方法公开；底层旧列表的 keyword 和 queryFotaUpdate 参数不属于现有 listRuntimes 合同；公开列表使用统一 limit / cursor 分页。
- Runtime 替换 RuntimeSummary，不保留旧类型别名；查询列表无 .data 包装，使用 items / nextCursor；认证或目录失败报错。云资源状态不冒充 IM 在线状态。
- runtimeId、agentInstanceId、resourceId 与计费 agentIds 不自动互转；同属 RuntimeManager 不表示字段相同。
- 云管理请求沿用原云 Service，仅构建 Manager 或查询云实例不会额外启动 IM 同步。
- 所有权限、请求字段、错误和取消语义仍由对应 Service/协议负责；本次不改 provider 的 HTTP action/path 或业务 DTO。

## 调用方式

```ts
const runtimeManager = await client.buildRuntimeManager(ctx);
const { items: runtimes, nextCursor } = await runtimeManager.listRuntimes(ctx);
const agents = await client.buildAgentManager(ctx);
const available = await agents.listAgents(ctx, { runtimeId });
```

Go 使用 BuildRuntimeManager / ListRuntimes；Java 使用 buildRuntimeManager / listRuntimes。
观察结束释放本地订阅；Client 关闭不等于远端任务取消。

## Android / iOS

通过 Client.request 与 Methods 常量调用，同一 Go 生成器产生分发、Java 与 Swift 常量。
RuntimeManager 的七个方法只注册 runtime.*；不会注册 cloudAgent.* 或 agent 下的三个旧 Runtime 方法名。
其余 Agent 专属方法继续使用 agent.*。当前为 94 项方法，七个 Manager（Agent、Conversation、Attachment、Workspace、Skill、Runtime、Credit），不因职责调整新增业务能力。

```java
Client.Request watch = client.request(Methods.runtimeSubscribeRuntimes, new JSONObject(), onEvent);
```

```swift
let watch = try client.request(method: Methods.runtimeSubscribeRuntimes, onEvent: onEvent)
```

需重新构建对应 AAR/XCFramework；旧制品不支持新方法名。
原生初始化、应用私有数据库、账号隔离、回调线程、本地取消及资源预算合同不变。

## 验证

检查工厂与公开方法归属、原云请求字段和认证、云查询不启动 IM、目录投影/订阅/关闭、管理员拒绝、
移动 allowlist 和已删除入口拒绝，以及 CLI/示例直接消费者。SDK 假服务测试与类型编译不替代设备或真实账号验收。

## 远程脚本

管理员通过同一 RuntimeManager.runCommand / subscribeCommand 执行脚本和恢复结果观察，用户态当前 UNSUPPORTED。逐桌面接受、输出替换与完成事件保留原回执；停止本地观察不停止远端脚本，也不自动重发未知结果。Node/CLI 管理员 OAuth 和静态 AK/SK 都遵守云端权限。

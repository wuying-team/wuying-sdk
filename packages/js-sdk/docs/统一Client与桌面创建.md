# 统一 Client：AK/SK 管理员态与桌面操作

本合同适用于 `codex/admin-aksk-client` 上的 Node.js、Go、Java SDK 及其 CLI 包装。统一入口按凭据选择调用方式：
AK/SK 模式签名调用云管理接口；组织账号密码、authCode 或已有登录态模式调用原有用户接口。RAM/服务端仍裁决权限，
SDK 不把普通用户 Token 升级为管理员身份。Java 的 `adminAuthentication`（IM 管理员 Token）仅供内部装配，不是对客认证模式，不能混入 AK/SK。

## 组织 ID、用户名和密码登录

Node.js、Go、Java 根 Client 新增组织账号密码入口，得到的仍是用户态权限，可继续使用用户桌面操作和原有 Manager。
组织 ID 对应统一身份服务的 `LoginIdentifier`，用户名对应 `EndUserId`；**组织 ID 不是 OfficeSiteId**。
三项须同时提供且非空白，与 AK/SK、AuthCode、已有 LoginToken/SessionId/EndUserId、Java IM 管理员 Token 互斥。
可选 `loginRegionId` 属于登录环境，首次请求发送 RegionId；未指定时使用配置的 appStreamEndpoint 环境，不按桌面地域切换。
密码原样编码，不裁剪首尾空格。旧凭据入口的优先级和语义保持不变。

```ts
const client = Client.create({ organizationId, username, password }, { clientId });
await client.getAuthCodeCredential().waitForReady({ timeout: 30000 });
// 此后使用同一个 client 的 start/stop/reboot/reset 和业务 Manager。
```

```go
client, err := wuying.NewClient(wuying.ClientOptions{
    OrganizationID: organizationID, Username: username, Password: password,
}, cfg)
// 构造不联网；首次用户操作触发登录。结束后 client.Close()。
```

```java
WuyingClient client = new WuyingClient(ClientOptions.builder()
    .passwordAuthentication(organizationId, username, password).build(), config);
// 构造不联网；可等待 client.getAuthCodeCredential().waitForReady(ctx)，或直接调用用户操作。
```

首次只发送一次匿名 HTTPS POST `GetLoginToken / 2021-02-20` 到配置的 appStreamEndpoint：
ClientId、LoginIdentifier、EndUserId、Password、CurrentStage=ADPassword（及可选 RegionId）。禁止明文 HTTP、重定向和自动重发密码。
成功条件是 NextStage 缺省/null/空白，同时返回完整 SessionId、EndUserId、LoginToken。
非空 NextStage 返回 `LOGIN_CHALLENGE_REQUIRED`，即使带有中间 LoginToken 也不安装或调用后续业务；
MFA、SSO、改密和风险验证码的交互续接暂未提供，须先用交互式无影客户端完成验证，再使用支持的凭据入口。
密码错误、超时或挑战后不会自动重新登录；显式重试须关闭旧 Client 并重新创建。
Node 构造时沿用现有异步认证，等待者取消只结束本地等待；关闭 Client 会中止密码请求并拒绝迟到结果。
Go/Java 登录遵守首次调用的取消与期限，Client 关闭继续通过既有 lifetime 拒绝业务。

登录三元组仍由现有 credential owner 独占，刷新仅发送既有 LoginToken，不以密码重复登录。
为兼容旧路由，公开 AuthCodeCredential 类名和 managed-user 的 AuthCode 类型标识保留；不代表首次请求仍调用 GetStsToken。
凭据仅在调用方和 SDK 内存中使用；请勿记录或序列化初始化 options。Go/Java 的 toString 已脱敏，Node 不应打印 options/Client。
SDK 不持久化密码，不返回远端错误正文，不新增认证正文/凭据日志；沿用认证开始、完成、失败及 trace 元数据，无逐轮日志。
本轮覆盖 Node/Go/Java 根 SDK 和 CLI；移动包装未新增密码入口。

CLI 支持 `WUYING_CREDENTIALS` 中的相同 JSON，或 WUYING_ORGANIZATION_ID / WUYING_USERNAME / WUYING_PASSWORD 环境变量（不持久化）。
需要保存后续登录态时用 `wuying auth login --stdin` 输入 JSON，可含 clientId、loginRegionId。
该命令只调用 SDK 根 Client 的登录 owner，成功后以原有 0600 私有文件保存登录三元组，**从不保存密码**，失败保留旧凭据。
`auth import --stdin` 不接受保存密码，须改用 auth login；CLI 不提供明文密码命令行参数。
LOGIN_CHALLENGE_REQUIRED 的 CLI 退出码为 4，普通密码拒绝为 3。

协议依据：WebSDK `packages/websdk-request/api/getLoginToken.ts` 的 appstream-center 入口；
UIS `UserAuthServiceImpl.buildLoginTokenContext` 的组织 LoginIdentifier 解析、`LoginStage` 的 ADPassword 阶段，
`BaseLoginStageValidator.execute` 在无下一阶段时调用 `EnterpriseLoginModelHelper.buildForLoginSuccess` 安装最终登录态。
POP `gws_GetLoginToken_2021-02-20.xml` 定义上述请求与顶层响应字段。本地 mock 验证不替代真实组织策略、跨地域和生产采集验收。

## 公开入口

### Node / CLI 管理员 OAuth 与临时凭据

CLI 新增 `wuying auth oauth --profile admin --aliyun-profile wuying-admin`，通过本机
阿里云 CLI（>=3.3.0）打开浏览器完成管理员 OAuth 授权；`--reuse` 使用已配置的同名 OAuth profile。
RAM 身份须按[官方文档](https://help.aliyun.com/zh/cli/oauth-credentials)安装官方应用并分配身份。
Wuying 只保存 profile 引用，官方 Node credentials SDK 拥有 OAuth/STS 获取、缓存和刷新持久化，
不复制 refresh/access token。权限仍由 RAM/云服务裁决，不将 OAuth AccessToken 当作无影 LoginToken。
详见 [CLI 凭据说明](../../cli/README.md#alibaba-cloud-oauth-administrator-login)。

Node 根 Client 增加可选 `securityToken`（须与静态 AK/SK 同时提供）和独占的 `credentialProvider`：

```ts
const admin = Client.create({
  credentialProvider: async (ctx) => {
    const current = await credentialOwner.getCredentials();
    return { accessKeyID: current.accessKeyId, accessKeySecret: current.accessKeySecret,
      securityToken: current.securityToken };
  },
});
```

`AdministrativeCredentialProvider` 接收 ExecutionContext，返回一个原子的 AdministrativeCredentials。
Provider 与所有静态凭据/用户字段互斥；浏览器拒绝管理员模式。每次管理员 RPC 都重新消费 provider，
覆盖 create/wait、基础操作、getAuthCode 和 Runtime 查询；SecurityToken 在签名前加入参数。
凭据获取、缓存、续期、并发控制、持久化和关闭由调用方 provider owner 负责，SDK 不再保存一份令牌。
获取失败/空凭据返回 UNAUTHENTICATED（confirmed，尚未发送业务请求），不回显 provider 错误正文。
请求超时预算包含获取凭据；取消/关闭/超时后拒绝迟到业务发送，provider 若忽略取消仍可能在后台完成自身刷新，
调用方须保持其 owner 租约至刷新结束。凭据到期或 API 拒绝不会自动重发资源写入。
CLI 以官方 provider、刷新单飞、整个官方配置文件的锁和退出前 drain 实现该租约；不同 Wuying OAuth profile
也不能并行使用，因为官方回调整体重写配置文件。其它工具不得并发修改/刷新该官方配置。
Node 与 CLI 提供本轮 OAuth/动态 STS 接入；Go、Java 继续使用既有静态 AK/SK 入口，本轮不宣称 OAuth 支持。

### 最简默认创建

Node.js 支持不传任何调用参数：

```ts
const created = await admin.create();
```

Go 使用 `admin.Create(ctx, nil)`，Java 使用 `admin.create(ctx)`；CLI 使用 `wuying desktops create`，不再要求请求 JSON。它们仅支持管理员身份，继续使用同一根 Client 的签名、取消和生命周期。

| 默认项 | 规则 |
|---|---|
| 地域 | `cn-shanghai`；可用 regionId 显式覆盖 |
| 办公网络 | `OfficeSiteId=default`，由服务端按当前账号复用或准备默认基础办公网络；SDK 不保存账号专属网络 ID |
| 规格和系统 | 4 vCPU / 8 GiB、Windows Server 2025、ASP、非 GPU 的可用系统模板 |
| 模板选择 | 不硬编码 BundleId/ImageId；使用签名 DescribeBundles，遍历分页并核对系统、CPU、MiB 内存、库存与镜像状态。优先 zh-CN，多个匹配项按 BundleId 排序选择；磁盘配置沿用选中系统模板 |
| 数量 | 默认模板路径为 1 台 |
| 策略 | 默认模板路径使用平台系统策略 `system-all-enabled-policy`；可显式覆盖 policyGroupId |
| 计费 | 未指定字段保留云端默认值，不额外设置自动续费；显式字段仍按原合同处理 |
| 等待 | 省略选项仍只返回受理结果；需等待资源就绪时显式 wait=true |

regionId、officeSiteId、bundleId 现在可以省略；显式模板仍直接使用，不额外查询模板目录。无匹配模板时在创建前返回 UNSUPPORTED，不降级为其他系统/规格。目录格式错误或重复游标返回 PROTOCOL_ERROR；最多读取100页，每页100项。签名身份需要 DescribeBundles 的读取权限；SDK 没有权限时不尝试绕过或改用另一身份。

例如只保留业务身份和等待要求：

```ts
const created = await admin.create(ctx, { endUserIds: [endUserId] }, { wait: true });
```

无 endUserIds 的零参创建不自动为任意普通用户分配桌面；后续 AuthCode 对话示例仍应明确目标用户。默认 Windows 系统模板也不承诺预装特定 Gateway/Agent，AI 接入前须核对部署与在线状态。wait 的 Running/Stopped 就绪规则、未知结果不重发，以及显式模板调用的字段行为保持原合同。

默认网络解析复用服务端 `default` 约定，模板选择位于各语言云 API 集成层，不创建第二份网络/镜像配置数据库。没有新增正文、凭据或逐轮日志；新读调用遵守既有调用期限、签名和错误边界。

协议字段参考：[CreateDesktops](https://help.aliyun.com/en/wuying-workspace/developer-reference/api-ecd-2020-09-30-createdesktops)、[DescribeBundles](https://help.aliyun.com/zh/wuying-workspace/developer-reference/api-ecd-2020-09-30-describebundles)。系统模板目录是否提供指定配置，以目标地域实际响应为准。本轮验证使用本地桩，不代表已实测创建云资源。

### 通用桌面 API

| 能力 | Node.js | Go | Java | CLI |
| --- | --- | --- | --- | --- |
| 管理员 Client | `Client.create({accessKeyID,accessKeySecret}, config)` | `wuying.NewClient(ClientOptions{AccessKeyID,AccessKeySecret}, cfg)` | `new WuyingClient(ClientOptions.builder().accessKey(ak,sk).build(), config)` | AK/SK JSON 经 `auth import --stdin` 或环境变量输入，每次命令初始化统一 Client |
| 创建桌面 | `client.create(ctx, request, {wait?,pollIntervalMs?})` | `client.Create(ctx, request, DesktopCreateOptions{Wait,PollInterval})` | `client.create(request, options, ctx)`，省略 options 的重载不等待 | `desktops create --request-file create.json [--wait]` |
| 单独等待 | `client.wait(ctx, {regionId,desktopIds,pollIntervalMs?})` | `client.Wait(ctx, *model.WaitDesktopsRequest)` | `client.wait(WaitDesktopsRequest, ctx)` | `desktops wait --request-file target.json` |
| 用户授权码 | `client.getAuthCode(ctx, params)` | `client.GetAuthCode(ctx, *model.GetAuthCodeRequest)` | `client.getAuthCode(GetAuthCodeParams, ctx)` | `auth code --request-file user.json` |

CLI 基础操作对应 `desktops start/stop/reboot/reset/delete`，接收同一 JSON 请求模型，支持 `--stdin` 替代文件。
完整的管理员导入、创建、authCode 转用户态及后续操作见[源码仓库中的 CLI 接入说明](../../cli/README.md#desktop-provisioning-and-basic-operations)（此链接供源码 checkout 使用）。
CLI 只包装根 Client，不另写签名/换票逻辑；AK/SK Client 不进入用户 IM 链路。

对外创建方法名为 `create` / `Create`；`CreateDesktops` 是内部 POP Action。AK/SK Client 不建用户数据库、
不换用户登录票、不启动 IM 连接或用户 Token 刷新，也不占用 Node 用户 Client 单例。
管理员和用户 Client 可同时存在，分别关闭。RuntimeManager 统一承载目录、资源操作及命令入口，不提供 CloudAgentManager 或 listAgentInstances 兼容别名。对外只通过统一 Client 的 getAuthCode 获取票据；CloudClient/doRPC 与旧根包 getAuthCode 辅助入口不再公开。
AK/SK 必须成对且非空，与组织账号密码、authCode、loginToken、sessionId、endUserId、loginRegionId 互斥；
AK/SK 只在受信任服务端配置，Node 浏览器环境拒绝此模式。用户态 Client 调用上述管理方法、
AK/SK Client 调用仅用户态支持的 Manager 操作返回 `UNSUPPORTED`；关闭后拒绝新调用。

## 桌面基础操作：用户态与管理员态

下列方法继续放在同一个根 Client，不要求调用者创建低层 POP 客户端，也不增加独立凭据 owner。
SDK 根据 **Client 初始化的鉴权方式** 选择协议；请求不能自带 LoginToken、SessionId、AK/SK 或覆盖协议版本。
用户态即使在旧配置中提供过 AK/SK，也不会因此获得删除权限。

| 对外方法（Go 首字母大写） | POP Action | 用户态 | AK/SK 管理员态 |
| --- | --- | --- | --- |
| `start` | StartDesktops | 2020-10-02 | 2020-09-30 |
| `stop` | StopDesktops | 2020-10-02 | 2020-09-30 |
| `reboot` | RebootDesktops | 2020-10-02 | 2020-09-30 |
| `reset` | RebuildDesktops | 2020-10-02 | 2020-09-30 |
| `delete` | DeleteDesktops | 本地拒绝，UNSUPPORTED，不发请求 | 2020-09-30 |

Node：`client.start(ctx, request)`（其它四项同签名）；
Go：`client.Start(ctx, *model.DesktopOperationRequest)`；
Java：`client.start(DesktopOperationRequest, ctx)`。
返回 `DesktopOperationResponse`，包含 `requestId`；重置另有 `results:[{desktopId,code,accepted}]`。
方法返回表示请求已受理，**不表示开关机、重启、重置或删除已完成**；原 `wait` 仍只表示桌面创建完成，
不能用于证明一次重启或重置完成。本批未增加这些操作的终态事件等待，也不会因返回时仍处于 Running 而误报重启完成。

共用参数为 `regionId` 与显式 `desktopIds`：不接受空列表、空白 ID、重复 ID 或按群/全部资源操作。
用户态与重置最多 20 台；管理员开机/关机/重启/删除最多 100 台，超过时拒绝，不自动拆成多次写请求。
标准 ECD 端点按目标 regionId 切换；自定义端点保持不变。登录地域不从桌面地域推导，资源调用不转发 LoginRegionId。
用户凭据仅由既有登录 owner 注入 ClientId、SessionId、LoginToken；管理员请求没有用户凭据和用户登录交换。

| 可选字段 | 允许范围 | 行为 |
| --- | --- | --- |
| `clientToken` | 仅用户态四项操作 | 原样透传 1–64 个 ASCII 字符；缺省时每次调用生成一次 UUID，不据此自动重试 |
| `stoppedMode` | 仅管理员 `stop` | StopCharging / KeepCharging，省略保持服务端计费默认值；不隐式启用任何值 |
| `osUpdate` | 两态 `stop` / `reboot` | 显式 false 会发送，省略不会发送 |
| `imageId` | 仅 `reset`；用户态必填，AK/SK 管理员态可省略 | 指定时透传所选镜像；管理员省略时不发送 ImageId，保留服务端默认重置行为，不猜测或查询填充镜像 |
| `operateType` | 仅 `reset` | 只接受显式 replace；省略保持服务端磁盘处理规则 |

Go 对应字段 `RegionID/DesktopIDs/ClientToken/StoppedMode/OSUpdate/ImageID/OperateType`，OSUpdate 为布尔指针；
Java 为 `regionId/desktopIds/clientToken/stoppedMode/osUpdate/imageId/operateType`，osUpdate 用 Boolean 保留省略。
管理员省略镜像用 Node 的 undefined/不设置、Go 的空字符串、Java 的 null；显式空白镜像 ID 会被拒绝。
0930 的 ImageId 为可选；1002 的协议仍要求 ImageId，SDK 不将管理员默认行为推断到用户态。
默认镜像的具体选择由服务端负责，SDK 不承诺它是创建时镜像、当前镜像或某个全局镜像。
不适用于当前操作或鉴权方式的字段会在网络请求前拒绝，不静默忽略。Java 原 IM 管理员 Token 模式不隐式取得云资源管理权限。

重置明确调用 **RebuildDesktops**，不是面向共享桌面池的 ResetDesktops。
重建会初始化系统盘；更换操作系统或显式 replace 还可能清除/替换数据盘，具体镜像、快照和磁盘效果以
[RebuildDesktops 官方合同](https://help.aliyun.com/en/wuying-workspace/developer-reference/api-ecd-2020-09-30-rebuilddesktops) 为准。
SDK 要求响应逐项覆盖本次所有桌面；重复、缺失或不属于本次目标的结果视为 PROTOCOL_ERROR/unknown。
每项 `Code` 忽略大小写等于 `success` 时标记 accepted=true，保留原始 `code`；其他 code 为 accepted=false。
预发 ECD 实测会返回小写 `success`，不能仅匹配 `Success`。此标记仍只表示受理，不代表重置完成；不返回服务端 Message 正文。
HTTP 200 不代表所有桌面重建已受理，更不代表重建完成。

所有写请求单次提交，不自动重试。明确的业务拒绝为 confirmed；断线、超时、5xx、408、重定向或不完整响应
不能证明写入未发生，保留 unknown，调用方应先按 requestId/资源状态核对。
取消或关闭 Client 会取消本地请求，不能撤销云端已接手的操作。
本地测试覆盖两种鉴权的 Action/Version、凭据隔离、false 编码、无权限删除、重置部分失败及丢项、未知结果不重试；
另在 2026-11-19 的隔离测试桌面上执行了真实管理员创建、开关机、重启、重置和删除验证；
执行结果与终态证据由测试仓库报告保存。每次响应保留有界 requestId/受理元数据，不新增逐轮日志或正文/凭据采集。

```ts
// admin/user 都来自根 Client 初始化；选择其有权操作的明确桌面。
const target = { regionId, desktopIds: [desktopId] };
await user.start({}, { ...target, clientToken: operationId });
await admin.stop({}, { ...target, stoppedMode: 'KeepCharging', osUpdate: false });
await user.reboot({}, target);
// 以下是有意触发数据重建/资源释放的独立调用，不属于创建示例的自动后续步骤。
const resetReceipt = await user.reset({}, { ...target, imageId });
for (const item of resetReceipt.results ?? []) {
  if (!item.accepted) handleRejectedDesktop(item.desktopId, item.code);
}
// 管理员可不指定新镜像，保留服务端的默认重置行为。
const defaultResetReceipt = await admin.reset({}, target);
await admin.delete({}, target);
```

## Runtime 命令执行与结果事件

本次新增 `client.buildRuntimeManager(ctx)` / Go `BuildRuntimeManager` / Java `buildRuntimeManager`，
通过 RuntimeManager 的 `runCommand` 与 `subscribeCommand` 使用命令能力。既有 Manager 与目录入口不在本次删除范围。
**0930 AK/SK 管理员态支持执行和查询；1002 用户态本次只预留入口，返回 UNSUPPORTED，不执行或查询命令。**
这是本轮明确的产品范围；不会把用户凭据送到管理员接口，也不会恢复旧测试授权码入口或旧全局 OpenIM 事件中心。

| 能力 | Node.js | Go | Java | CLI |
| --- | --- | --- | --- | --- |
| 执行并观察 | `runtime.runCommand(ctx, request, observer)` | `runtime.RunCommand(ctx, *model.RunCommandRequest, observer)` | `runtime.runCommand(request, observer, ctx)` | `runtimes run-command --request-file command.json` |
| 恢复结果观察 | `runtime.subscribeCommand(ctx, request, observer)` | `runtime.SubscribeCommand(ctx, *model.SubscribeCommandRequest, observer)` | `runtime.subscribeCommand(request, observer, ctx)` | `runtimes subscribe-command --request-file observation.json` |

执行会单次提交 [RunCommand / 2020-09-30](https://help.aliyun.com/zh/wuying-workspace/developer-reference/api-ecd-2020-09-30-runcommand)，
返回包含 receipt 与 unsubscribe 的本地订阅（Go 为 `Receipt()` / `Unsubscribe()`，Java 为 `getReceipt()` / `unsubscribe()`）。
receipt 含 regionId、desktopIds、invokeId、requestId；这是受理坐标，不是执行成功证明。
恢复观察接收 regionId、desktopIds、invokeId 和可选 pollIntervalMs，只查询、不再次提交 RunCommand。
观察已有 invokeId 时 receipt.requestId 为空，不能伪造原提交的 RequestId。

RunCommandRequest 必填 regionId、desktopIds、type、commandContent。必须显式指定 1–50 个互不重复的桌面 ID，
不把 Runtime 目录 ID 自动当作云桌面 ID。type 原样交由服务端验证，不从桌面平台猜测；公开接口的
PowerShell/Bat 类型及环境限制以服务端合同为准。脚本按 UTF-8 计算，Base64 编码后的长度最多 16 KiB。
contentEncoding 可为 PlainText 或 Base64，省略保留服务端明文默认值；显式 Base64 必须是合法的标准编码。
可选 timeoutSeconds 表示**云端执行**的秒数，省略沿用服务端默认值；Go 零值为省略，Node undefined / Java null 为省略。
endUserId、commandRole 仅按显式输入透传，SDK 不隐式选择执行用户或提升权限。
Go 字段为 RegionID、DesktopIDs、Type、CommandContent、ContentEncoding、TimeoutSeconds、EndUserID、CommandRole、PollIntervalMs。
Java 字段与 Node 的 camelCase 相同；timeoutSeconds/pollIntervalMs 用 Long 区分省略。

SDK 的结果状态源是 [DescribeInvocations / 2020-09-30](https://help.aliyun.com/zh/wuying-workspace/developer-reference/api-ecd-2020-09-30-describeinvocations)：
限定同一 regionId + invokeId + DesktopIds，显式请求 IncludeOutput/IncludeInvokeDesktops 和 PlainText。
经验证的查询快照进入 Client 所有的短暂事件/观察通道；调用者不必自行轮询。
本轮没有声称云端主动 Push。云端继续拥有执行事实，SDK 不持久化第二份命令状态或脚本/输出数据库。

observer 提供 onEvent 与 onError（Go 为 `RuntimeCommandListener{OnEvent,OnError}`，Java 为同名接口）：

| 事件 kind | 含义 |
| --- | --- |
| accepted | RunCommand 已返回 InvokeId/RequestId；恢复观察不会伪造这个事件 |
| desktop | 单桌面的完整输出快照和状态，包含 terminal、success、output、exitCode、dropped、截断标记以及可用的错误信息；不是可直接追加的输出 delta |
| completed | 本次明确的所有桌面均已到达已验证终态；包含逐桌面 results 和 allSucceeded，完成不等于全部成功 |

exitCode 对外统一为十进制 int64 字符串，未提供时不伪造 0。只有桌面状态为 Success 且退出码为 0 才算 success；
Failed/Timeout/Cancelled/Aborted/Terminated/Stopped/error/invalid 等明确终态按失败返回。
未知状态或缺失桌面继续等待，父级 InvocationStatus 不能代替逐桌面事实。非法、重复、异 scope 的结果会停止观察，
同一次分页查询须全部验证后才发布；重复输出快照不重复通知，已验证的桌面终态不会被迟到的 Pending/Running 回退。
每个观察只发送一次 completed。回调按事件顺序调用；回调应快速返回，消费者异常与 SDK 请求隔离。

可同时保持最多 32 个观察，执行前先预留观察容量，避免受理后才因容量不足拒绝。
默认查询间隔 2 秒，pollIntervalMs 接受 10–60000ms（短间隔用于本地测试），最多遍历 10 页并拒绝循环游标。
每个桌面输出快照最多保留 16 KiB、错误信息最多 8 KiB；超限及云端 dropped 均显式标记，不能当作完整输出。
HTTP 响应沿用各语言原有上限：Node/Go 为 1 MiB，Java 为 8 MiB；归一化后的单桌面输出预算仍相同。
Node/Go 缺省观察 10 分钟，观察预算最多 1 小时；Java 服从 CallContext
且最多 1 小时（defaults 仅 30 秒）。HTTP 另受 SDK 配置 timeout 限制，需要长执行时显式给整个观察足够预算。

执行请求不自动重试，不生成未被协议支持的幂等承诺；RunCommand 超时/断线仍可能已执行。
已受理后的查询拒绝、断线、超时或本地关闭通过 onError 返回，执行结果仍是 unknown，不等于脚本执行失败。
保留 receipt 后可在新 Client 使用 subscribeCommand 恢复只读核对；任何 retryable 提示都不授权重发 RunCommand。
unsubscribe/关闭订阅只取消本地观察和未完成的查询，不调用 StopInvocation、不撤销已受理命令。
Client 关闭会停止其观察、定时器与请求；回调中的取消/关闭也不能导致重复执行或重复终态。

```ts
const runtime = await admin.buildRuntimeManager({});
const subscription = await runtime.runCommand({ timeout: 600_000 }, {
  regionId, desktopIds: [desktopId], type: 'RunPowerShellScript',
  commandContent: 'Write-Output "hello"',
}, {
  onEvent(event) {
    if (event.kind === 'accepted') saveReceipt(event.receipt);
    if (event.kind === 'desktop') replaceOutput(event.result.desktopId, event.result.output);
    if (event.kind === 'completed') handleCompleted(event.results, event.allSucceeded);
  },
  onError(error) { handleObservationFailure(error); },
});
// 保持 Client 存活到结果结束；仅在不再需要本地观察时 subscription.unsubscribe()。
```

CLI 使用相同 JSON 模型；JSONL 中每条事件的 type 为 runtime-command、data 为 SDK 事件。
默认等待终态；全部成功才返回 completed/退出 0，任一桌面失败返回 RUNTIME_COMMAND_FAILED/退出 5，
逐桌面结果保留在 error.details。观察失败保留 receipt 恢复坐标并返回 unknown；1002 返回 UNSUPPORTED。
CLI 没有自动重发、RunCommand 请求日志或第二份历史库，原自然语言 `wuying run` 含义保持不变。
脚本及输出仅作为调用输入/结果交给消费者，不写 SDK 诊断日志；查询不产生逐轮正文/SLS 日志。
本地测试不能代替真实 RAM、云助手/镜像支持、生产事件采集/SLS 或 Linux/Windows 原生安装验收。

## 创建参数与响应（模板创建）

创建使用 [ECD CreateDesktops / 2020-09-30](https://help.aliyun.com/en/wuying-workspace/developer-reference/api-ecd-2020-09-30-createdesktops)。
创建支持省略资源配置：regionId 默认 cn-shanghai；officeSiteId 默认由云服务解析的 default 办公网络；
bundleId 省略时按上文规则选择可用的 4c8g Windows Server 2025 系统模板，amount 默认 1，policyGroupId 默认平台系统策略。
显式提供 bundleId 时沿用显式模板路径：仅补默认地域和办公网络，其他省略字段保留云端默认值。
还支持 policyGroupId、desktopName、amount（1–300）、endUserIds（最多 100 个非空 ID）、userAssignMode、chargeType、period、periodUnit、
autoPay、autoRenew。Go 名称使用 `ID/IDs`；布尔指针区分省略与 false。Java 用装箱布尔区分；Node 原样保留 false。
用户列表编码为 `EndUserId.1` 等一基索引参数；计费/周期参数不由 SDK 隐式补值。
PrePaid 必须给 period；其它规格、库存、余额、周期合法性和授权由云服务验证。

创建走 SalesEndpoint；标准 `ecd.<region>.aliyuncs.com` 随请求 regionId 切换，自定义地址保持原样。
GetAuthCode 走 AppStreamEndpoint；三个 SDK 都支持配置这两个端点。默认沿用既有 SDK 国内上海地址，
国际站/预发需提供所在环境的正确端点，不能从本地成功推断跨环境已验收。
签名正文包含 AccessKeyId、一次性 nonce 和 Signature，不发送 AccessKeySecret 原文。拒绝重定向，
HTTPS 为默认安全边界；Node/Go 仅允许 loopback HTTP 测试，Java signed HTTP 保持既有 HTTPS-only。
响应有界，错误不回显凭据或远端正文。

创建结果为 desktopIds、orderId、requestId，ready 只有完成等待后才为 true。
HTTP 成功不是桌面可用或订单已支付的证明；仅返回订单而无桌面 ID 时不能等待，也不能把它当作已创建完成。
创建每次只提交一次，无自动重试。公开协议未声明创建幂等键，SDK 不承诺 exactly-once；
写请求超时/断线是 outcome unknown，应先按订单/资源查询核对，禁止以再次 create 作为恢复策略。
要可靠保存恢复坐标，推荐先 `create`（不等待）并保存结果，再 `wait`；Go 的合并等待失败也保留创建响应与 error。

## 资源事件中心与 wait

等待分为状态源适配器、Client 内部事件中心和按 regionId + desktopId 过滤的 waiter。
本轮真实状态源是签名 [DescribeDesktops / 2020-09-30](https://help.aliyun.com/en/wuying-workspace/developer-reference/api-ecd-2020-09-30-describedesktops)：
wait 先登记事件订阅，再立即读状态；状态适配器将查询事实转为内部资源事件，waiter 据此收敛。
这能覆盖资源在订阅前已创建完成的情况。没有恢复已退役的 OpenIM 事件中心、没有全局状态库，
也没有把公开的客户端 publish 当作可信资源事实。本轮未接入服务端主动 Push；以后可将经认证资源事件接到同一内部入口，
但必须保留初始状态校验与断线后的事实核对，不能只凭无来源事件宣告成功。

所有指定资源为 `Running` 或 `Stopped` 才成功；这里只表示创建完成，Stopped 不表示在线可运行。
`Error`、`Deleted`、`Expired` 明确失败。Creating、未知状态、资源缺失继续等待；错误状态优先于成功。
每份验证后的查询响应作为一个事件批次整体应用，先核对失败，再决定成功；终态唤醒等待者，
不必等它自己的下一次查询或慢请求完成。已观察到的创建成功不会被迟到的 Creating 快照回退，
失败终态立即锁定并结束等待。Java 使用异步查询和定时调度，长等待不占满查询线程。
每次查询按最多 100 个桌面分批，单次 wait 最多 300 个，Client 内最多 128 个活跃等待。
默认状态源间隔 2 秒，允许 10ms–60s（短间隔仅供本地测试），没有逐轮业务日志。
Node 缺省 wait 预算 10 分钟；Go 额外以 10 分钟封顶并服从调用方 deadline；
Java 使用同一个有绝对 deadline 的 CallContext（仍受 10 分钟内部上限）。每次 HTTP 还受配置 timeout 限制。
`create(wait=true)` 不重新提交创建，等待只读状态；需要较长等待时显式提供整个流程的超时预算。

成功、失败、超时、取消、Client 关闭都会移除订阅、停止定时器并取消尚未完成的 HTTP 请求。
取消等待不会删除桌面、撤销订单或取消云端创建；调用方可保存 desktopIds 后单独恢复 wait。
状态中心仅持有本地等待所需短暂状态，资源生命周期事实和用户授权仍由云服务持有。

## 创建 → authCode → 用户态 Client

前提：已存在并核验目标用户。无需预先提供办公网络 ID；默认网络由服务端解析。使用默认可用系统模板，或显式提供自己的可用模板；镜像与后续 Gateway/Agent 操作兼容性由部署方确认。
创建时将目标用户加入 endUserIds，随后为**同一用户**获取 authCode；不要把返回的桌面 ID 当作 endUserId。
loginRegionId 属于登录服务，不能从桌面的 regionId 推导；本例省略它，已有登录流程提供时才显式透传。
[GetAuthCode / 2021-02-18](https://help.aliyun.com/en/wuying-appstreaming/developer-reference/api-appstream-center-2021-02-18-getauthcode)
通过同一 AK/SK Client 签名调用，要求 endUserId 或 externalUserId；默认 TokenType=LoginToken，
不默认自动创建用户，不默认附加 Policy。authCode 为短期、一次性凭据，立即交给用户态 Client，不记录日志。

完整代码：[Node](../examples/provision-desktop.ts) 随 npm 包交付，可在安装 `tsx` 的受信任 Node 环境运行。
Go、Java 示例位于 SDK 源码仓库（不随 npm 包分发）：
`wuying-sdk-go/examples/provision-desktop/main.go`、`wuying-sdk-java/examples/ProvisionDesktop.java`。
示例完成创建、等待、获取授权码、用户态初始化及Runtime 目录查询；后续会话/执行继续使用已有用户 Manager。
桌面创建成功不保证模板已安装 Agent、Agent 已注册或 IM 已在线；列表为空需按真实部署状态处理，不能伪造 Runtime/Agent ID。

## 验证与观测边界

本地 HTTP/TLS 测试核对 Action/Version、AK/SK 签名、用户列表及 false 编码、身份隔离、无用户 DB 副作用、
创建一次、Creating→Running、失败/缺失资源、超时/关闭清理，以及 authCode→用户 Client 的后续请求。
不会创建真实计费桌面。测试通过只证明 SDK 合同；真实 RAM、订单/支付、库存、用户授权、跨环境及生产 IM 联调需另行验证。
创建/GetAuthCode 响应保留 requestId；等待只用有界资源元数据，无 Prompt、消息正文、Token、AK/SK 或逐轮 SLS 日志。
新增链路尚无生产采集/SLS 验收，不能把源码回归当作生产事件投递成功。

## 首版对外边界

客户使用统一 Client 的管理员 AK/SK 或用户态入口。底层 CloudClient/doRPC、IM 管理目录/群投递扩展以及 IM 凭据读取、根 Client 手动刷新入口均属于内部实现，不纳入对外 API。登录态由现有认证 owner 自动续期，不要求应用维护刷新定时器。用户态 SDK 自带 CLI 的认证预检复用同一个内部 owner，不另起取票/刷新实现；TypeScript 的 @internal 成员在交付声明中移除。

## 旧 Channel Group 模型写入接口移除（2026-11-17）

`setChannelGroupModel` 及其请求、结果类型和移动桥入口已删除，不保留兼容别名。新版会话模型切换使用 `ConversationManager.setConversationConfigOption` 的 `model` 选项；成员模型通过成员配置接口设置。

## 旧云模型配置读取入口移除（2026-11-17）

`getAgentInstanceModelConfig`、专用请求及 ModelConfig/Provider/LLM/价格 DTO 已删除；不再导出独立 ModelManager 或 buildModelManager 工厂，也不保留移动桥兼容入口。模型目录使用 AgentManager.listAgentModels 或 getAgentModelCatalog；默认模型按目录返回的 defaultModelId 读取。会话和成员模型选择继续使用各自的配置接口。云端模板、价格和旧 Channel Session 模型配置不再作为本 SDK 的对客能力。

## Agent 目录入口（2026-11-17）

查询可调用的 Agent 统一使用 `AgentManager.listAgents`（Go：`ListAgents`），按 Runtime 返回分页目录。`listAgentProducts` 及专用 ProductCatalog/ProductPage（Go/Java 另含 Product）已移除，不保留兼容别名；Android/iOS 移动桥也不再接受 `agent.listAgentProducts`。内部 Agent 展示元数据与实例标识仍由原目录维护，此变更不改变 Agent 路由、可用性或会话创建规则。

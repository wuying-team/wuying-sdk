# 无影 Node.js / TypeScript SDK API 文档（V3）

> 本版本所有列表查询统一为 limit/cursor，返回 items/nextCursor，默认50项、最多100项；观察事件仍保留 Snapshot。见[统一分页](https://wuying-sdk.mintlify.app/domain-model/page)，完整类型以随包 index.d.ts 为准。

更新时间：2026-10-16。V3 表示 API 代际，不表示 npm 包版本；当前仓库包版本仍为 `1.0.0`。完整逐方法核验来自 2026-10-09 历史记录；本轮合并仅同步退休入口、云 Manager 和配置边界，没有重新完成全接口核验或构建/服务验收。新增 Web API 的完整签名与返回字段尚待同步到本文，请参考源码仓库的 [Web 会话操作](JS-Web会话操作与交互.md)、[Web 六项接入说明](JS-Web六项接入能力交付说明.md) 和 src/model/{business,web-workspace}.ts；这些内部参考不随本对客包附带，其历史证据不代表本轮合并结果。

本文面向应用接入和测试交付，按 Client、Agent、Conversation、Resource、Skill、Credit、Model、ASP、错误与示例组织。接口以当前公开导出和实现为准。本文是新建的 V3 文档，参考 V1 的模块组织，没有覆盖 V1 正文。迁移字段与行为见 [V1 到 V3 迁移接口对照](V1-V3-迁移接口对照.md)，逐项修订依据见 [API 核验记录](NodeJS-SDK-API-V3-核验记录.md)。后续接口变更应直接更新本文。

SDK 内部管理消息流传输；应用使用消息订阅和 sendMessageStream。

## 当前首版草稿

Runtime 目录、观察与能力查询属于 RuntimeManager；AgentManager 只保留 Agent 目录与现有文件/知识库能力。旧 CloudAgentManager 工厂和迁出的 AgentManager 方法不保留。精确当前职责见 [RuntimeManager 合同](../../../docs/design/manager/runtime_manager.md)。本文保留历史功能说明，完整签名以本次构建声明为准。

## 1. 运行环境与能力范围

### 1.1 先确认运行环境

包支持 ESM 和 CommonJS，声明的 Node 版本为 `>=22.12.0`，Node 18/20 不再属于支持范围。**包能导入或构建成功，不等于新版会话链路在纯 Node 环境开箱可用。** 当前新版业务存储使用 `globalThis.indexedDB`，消息连接使用全局 WebSocket；根 Client 没有公开的存储工厂或 WebSocket 工厂配置项。

| 功能 | 浏览器 / Electron 等浏览器渲染环境 | 原生 Node 环境 |
| --- | --- | --- |
| 导入包、`Client.create()`、构建 Manager | 支持；构建完成不代表鉴权或连接已完成 | 支持；不代表新会话链路可运行 |
| 登录鉴权、云 HTTP、Skill / Credit / Model 查询 | 需要有效凭证、网络及相应服务权限 | 可用；需要运行时所用的 fetch / 加密能力与有效凭证 |
| `listRuntimes()` / `subscribeRuntimes()` | 读取授权设备目录 | 目录读取不打开 IndexedDB 或消息连接；需 `crypto.randomUUID` 等运行时能力 |
| Runtime 内 Agent / Model 查询，Conversation 查询、写入、观察与恢复 | 需要可用 IndexedDB、WebSocket、Web Crypto、fetch、Blob、AbortSignal、structuredClone，以及可访问的服务端 | 需要额外提供兼容的全局 IndexedDB；受支持的 Node 默认提供原生 WebSocket。当前 SDK 未提供生产 Node 持久化适配器 |
| 会话附件上传与访问 | 需要远程附件接口、签名 HTTPS 上传和存储 CORS | 除新版链路环境依赖外，还需 Blob 与 Web Crypto；未声明纯 Node 全链路交付保证 |
| ASP 桌面 / 应用流化 | 需要 DOM、无影 WebSDK 及其浏览器 / 宿主支持 | 不支持在纯 Node 中渲染 |

Node `>=22.12.0` 默认提供全局 WebSocket，也仍不能补齐原生缺失的 IndexedDB。`fake-indexeddb` 可用于进程内测试，它的数据不随进程退出保留，不能作为生产持久化方案。缺失或不可用的 IndexedDB 会导致 `STORAGE_UNAVAILABLE`，连接初始化也可能报告 `SYNC_NOT_READY`；缺少 WebSocket 会使新版消息连接失败。独立旧 relay 的 Node WebSocket 适配不适用于新版 AGMessage 消息连接。

新版持久化恢复依赖实际可用的存储与服务端同步链路。关闭本地流消费、请求超时和页面退出不能证明远端 Turn 已取消；跨进程恢复、写操作结果查询和消息可靠投递不能仅根据“包支持 Node”推断。

### 1.2 接口状态

| 状态 | 含义 | 当前范围 |
| --- | --- | --- |
| 已实现 | 有公开方法与当前生产请求 / 投影实现 | 授权 Runtime 目录、Agent / 模型目录、会话创建与查询、改名、配置、归档、成员、消息、Turn、执行活动、交互响应、附件；云 HTTP 和复用 Manager |
| 能力依赖 | 能否调用或得到完整结果取决于同步状态、Gateway、Agent、权限或浏览器 / 宿主环境 | 多 Agent 协调、配置生效、取消、审批选项、提问、附件远程上传与预览、ASP |
| 当前不支持 | 类型或方法可见，但生产集成没有相应公开投影 / 命令 | 宿主专用审批选项；纯 Node 原生持久化适配 |

“已实现”不承诺所有部署都启用。读取对象的 `capabilities` 和版本字段，并处理 `UNSUPPORTED`、`SYNC_NOT_READY` 等错误。当前生产 Runtime 目录的 state 固定为 unknown，两个 capability 的 supported 均为 false、reasonCode 为 AG_CAPABILITIES_UNKNOWN；这是未接入在线状态和能力事实，不能据此判断设备离线，也不能把目录发现等同于连接成功。其它对象的 capability 也是投影推导结果，不等于实时能力协商或授权结果。

## 2. 包入口与 Client 初始化

AK/SK 管理员模式新增 `Client.create({accessKeyID,accessKeySecret})`，实例上的 `create` / `wait` / `getAuthCode`
完成桌面创建与用户授权码获取；随后用原有 authCode 入口创建用户态 Client。它不占用用户单例，
与下面的用户登录字段互斥；详见 [统一管理入口](统一Client与桌面创建.md) 和
[完整代码](../examples/provision-desktop.ts)。管理员权限由云服务验证；资源 wait 的当前事件源为签名状态查询。

根 Client 还提供 `start` / `stop` / `reboot` / `reset` / `delete`，统一签名为 `(ctx, DesktopOperationRequest)`。
前四项支持用户态 1002 与 AK/SK 管理员态 0930；删除仅支持管理员态。`reset` 映射 RebuildDesktops，
用户态须传 imageId，管理员态可省略以保留服务端默认重置行为；返回受理结果，不等待操作完成。
参数与部分失败处理见[桌面基础操作合同](统一Client与桌面创建.md#桌面基础操作用户态与管理员态)。

### 2.1 导入

```ts
// ESM / TypeScript
import { Client, BusinessError } from '@wuying-team/wuying-sdk';
import type { Context, ConversationRef, SubscriptionListener, Message } from '@wuying-team/wuying-sdk';
```

```js
// CommonJS
const { Client, BusinessError } = require('@wuying-team/wuying-sdk');
```

唯一公开入口为 `@wuying-team/wuying-sdk`。旧 `@wuying-team/wuying-sdk/mindcenter`、`@wuying-team/wuying-sdk/ag-message`、`@wuying-team/wuying-sdk/relay` 和包内 `dist` 子路径均不导出，包路径解析会报告 `ERR_PACKAGE_PATH_NOT_EXPORTED`。IM 消息协议、传输和存储属于内部实现，业务接入通过根 Client 和 Manager 使用。

根包默认 `AgentManager`、`ConversationManager`、`Message`、`ConversationRef` 均为新版业务类型。旧 `LegacyAgentManager`、`LegacyConversationManager`、`SingleAgentManager`、`Session`、`LegacyMessage`、`LegacyConversationRef` 及其 Client 工厂已退休，不提供兼容回退。纯云能力通过 `RuntimeManager` 使用。

| 根导出 | 当前含义 |
| --- | --- |
| `AgentManager / ConversationManager / AttachmentManager / WorkspaceManager` | 新版 Manager 类；Client 工厂返回业务接口，调用方按第 2.4 节提取工厂类型 |
| `Agent / Conversation / Message / ConversationRef` | 新版同步业务的数据类型 |
| `RuntimeManager / Agent` | 执行环境目录与云资源控制面 Manager、云实例数据接口；不是新版 Agent / Conversation，也不提供旧 Session/IM |
| `BusinessError / BusinessErrorCode` | 新版业务错误类与错误码类型 |
| `CloudBusinessError / LegacyBusinessError / ErrorCode` | 云错误类、该类的兼容别名与云错误枚举；保留错误别名不恢复旧 IM Manager |

签名表中的本地辅助类型不自动成为根导出。`IMCredentials`、`QuestionAnswer`、`InteractionResponse` 等可按正文定义或从工厂方法提取；不要从内部源码路径导入。

### 2.2 ClientOptions

```ts
interface ClientOptions {
  accessKeyID?: string;
  accessKeySecret?: string;
  authCode?: string;
  loginToken?: string;
  sessionId?: string;
  endUserId?: string;
  loginRegionId?: string;
}
```

| 字段 | 类型 | 必选 | 说明 |
| --- | --- | --- | --- |
| `accessKeyID` / `accessKeySecret` | `string` | AK/SK 模式成对必选 | 受信任服务端的管理凭据，与全部用户登录字段互斥 |
| `authCode` | `string` | 用户态且无有效 `loginToken` 时必选 | 由业务登录流程取得的授权码；非空字符串 |
| `loginToken` | `string` | 与 `authCode` 二选一 | 已有登录态；有效非空值存在时优先消费，忽略同时传入的 `authCode` |
| `sessionId` | `string` | 使用 `loginToken` 时必选 | 与登录态对应的 Session；不能借用会话 `conversationId` |
| `endUserId` | `string` | 使用 `loginToken` 时必选 | 与登录态对应的用户身份 |
| `loginRegionId` | `string` | 否 | 登录服务地域；有值时应与本次登录态一致。透传至 IM 凭证兑换 ConsumerUserGetExtToken、授权 Runtime 目录 ListAgentInstances 及 RuntimeData 查询，不从目标 Runtime 地域推导 |

缺少登录方式、字段非字符串，或 `loginToken` 缺少 `sessionId` / `endUserId`，会同步抛出普通 `Error`。空白 `loginToken` 不作为有效登录态。鉴权失败在实际请求时以异常返回。凭证仅由应用登录流程提供，不应写入代码、日志或文档。

`loginRegionId` 由应用登录流程确认，有值时使用服务端字段 `LoginRegionId` 透传。本次新增透传的 SDK Action 是 `ConsumerUserGetExtToken`（Version `2021-02-20`）和 `ListAgentInstances`（Version `2021-09-03`）；RuntimeData 查询原已透传。`GetStsToken` / `RefreshLoginToken` 本次未新增该参数。未提供时保持省略，SDK 不从设备、Runtime 或其它业务请求的 regionId 猜测。该透传不保证过期或无效登录态恢复，也不能作为所有 `NOT_LOGIN` 错误已解决的依据。

```ts
// 已有登录态：传入本次登录得到的三个字段。
const client = Client.create({ loginToken, sessionId, endUserId }, { clientId: 'my-app' });

// 或使用业务登录流程返回的授权码。
const clientWithCode = Client.create({ authCode }, { clientId: 'my-app' });
```

以上是两种独立初始化选择。`Client.create()` 管理全局单例：相同凭证复用实例；同账号登录态续期使用 `updateLoginCredentials()`，保留已建立连接和游标；切换身份、显式切换 `clientId` 或已有 `initialSync` 策略，先 `await client.close()` 或 `await client.logout()` 再创建。不要在同一进程同时使用两个身份上下文。

### 2.3 UserConfig

| 字段 | 类型 | 默认值 | 用途与边界 |
| --- | --- | --- | --- |
| `clientId` | `string` | `'sdk-client'` | 应用标识；应与登录流程匹配 |
| `timeout` | `number` | `30000` | 供消费该配置的复用客户端使用，毫秒；不是所有 HTTP 链路统一超时，见第 8 节；新版业务 Context 另有规则 |
| `maxRetries` | `number` | `3` | 仅作用于消费该配置的旧服务重试链；第 8 节直接云 HTTP 与 Skill 单次写提交不据此自动重放 |
| `logger` | `Logger` | 默认日志器 | 实现 `info/warn/error/debug(msg, ...args)` |
| `initialSync` | `{ readyGroupLimit?: number; waitForAllGroups?: boolean }` | 预加载最近 5 群，首群补齐后 Ready | readyGroupLimit 为 1..100 的安全整数，0 / 省略按 5；waitForAllGroups 默认 false。其余历史群按需同步，Ready 不等于全部历史已同步 |
| `streaming` | `{ enabled?: boolean }` | 关闭 | 启用流式更新，由 SDK 内部消费并通过业务订阅交付；目标 IM 也须启用 |
| `relayMaxDataBytes` | `number` | 10485760（10 MiB） | 控制中继发送上限，只能调小，persist=true 仍限 1 MiB；AG 流包默认限 32 KiB，协商 `dataLimitMode: "256k_v1"` 且服务端放开后自动升至 256 KiB |
| `relayRequestDiagnostics` | `boolean` | `true` | `false` 关闭逐请求中继耗时诊断，不关闭其他错误诊断；Client 单例创建后不能切换，需先关闭再创建 |
| `skillMgmtEndpoint` | `string` | `https://ecd.cn-shanghai.aliyuncs.com` | Config 保存该字段，但当前 Skill / Knowledge 客户端未消费，实际由内部 appStreamEndpoint 推导；V1 也存在此限制 |
| `salesEndpoint` | `string` | `https://ecd.cn-shanghai.aliyuncs.com` | 文件空间 / 积分管理端点 |
| `accessKeyID` / `accessKeySecret` | `string` | 空 | 需要 AK/SK 签名的复用 API；只能在受信任服务端配置 |

`timeout` 必须大于 0，`maxRetries` 不能小于 0。UserConfig 没有 `indexedDBFactory`、`webSocketFactory`、`gatewayUrl`、`storagePath` 等新版注入参数。

`imDataDir`、`imPlatformId`、`businessDataMode` 已退休，即使通过 JavaScript 传入也会报告 `Retired SDK configuration`，不再用于初始化旧 IM 或模拟成功。

### 2.4 Client 方法

| 签名 | 入参 / 前置条件 | 返回与错误 | 示例 |
| --- | --- | --- | --- |
| `Client.create(options: ClientOptions, userConfig?: UserConfig): Client` | 有效登录信息；单例规则见上文 | 同步返回 Client；初始化参数或身份冲突抛 `Error` | `Client.create({ authCode }, { clientId: 'my-app' })` |
| `updateLoginCredentials(ctx: Context, credentials: {loginToken: string; sessionId: string; endUserId: string; loginRegionId?: string}): Promise<void>` | 仅导入 loginToken 的 Client；同 endUserId、同地域；服务端换票确认同 IM 身份与环境 | 原位更新凭据，保留连接、Manager、游标和订阅；不同身份/环境报 UNAUTHENTICATED，并发更新报 CONFLICT；失败不替换旧凭据 | `await client.updateLoginCredentials({}, {loginToken, sessionId, endUserId, loginRegionId})` |
| `buildAgentManager(ctx: Context): Promise<AgentManager>` | `ctx` 必选，可传 `{}`；Client 未关闭 | 缓存的新版 AgentManager；`CLIENT_CLOSED` | `await client.buildAgentManager({})` |
| `buildConversationManager(ctx: Context): Promise<ConversationManager>` | 同上 | 缓存的新版 ConversationManager；`CLIENT_CLOSED` | `await client.buildConversationManager({})` |
| `buildAttachmentManager(ctx: Context): Promise<AttachmentManager>` | 同上 | 缓存的 AttachmentManager；构建不证明资源能力已支持 | `await client.buildAttachmentManager({})` |
| `buildWorkspaceManager(ctx: Context): Promise<WorkspaceManager>` | Client 未关闭 | 工作空间查询与创建；与附件使用同一 Client 身份 | `await client.buildWorkspaceManager({})` |
| `buildSkillManager(ctx: ExecutionContext): Promise<SkillManager>` | 有效用户登录态用于实际请求 | 复用 SkillManager；请求错误见第 9 节 | `await client.buildSkillManager({})` |
| `buildCreditManager(ctx: ExecutionContext): Promise<CreditManager>` | Client 未关闭 | 独立积分 HTTP Manager；`CLIENT_CLOSED` | `await client.buildCreditManager({})` |
| `buildRuntimeManager(ctx: ExecutionContext): Promise<RuntimeManager>` | Client 未关闭；实际请求需云权限 | 授权环境目录、能力与云实例/资料/FOTA/场景 URL 及用量查询；构造不连接 IM | `await client.buildRuntimeManager({})` |
| `buildAspManager(ctx: ExecutionContext): Promise<AspManager>` | 启动流化还需浏览器环境 | 复用 ASP Manager | `await client.buildAspManager({})` |
| `logout(): Promise<void>` | 登出当前身份 | 清理身份、连接与状态；释放全局实例；旧 Client / Manager 不得继续使用 | `await client.logout()` |
| `close(): Promise<void>` | 结束使用 | 释放连接、订阅及容器资源；重复关闭可调用；之后重新 `create()` | `await client.close()` |

构建新版 Manager 是轻量入口，首次业务查询或命令才打开对应的新消息连接与同步。authCode 模式的 Client 初始化可能启动换票 / 登录态刷新，不应假设 `Client.create()` 完全没有网络请求。Client 构建方法不接收新版 `WithAsync` 选项；使用 `await`。

同账号续期不需要重新创建 Client，也不应清理本地 Inbox 或重新加载全部群。`updateLoginCredentials()` 允许同身份的 SessionId 轮换，采用普通业务 Context 的超时和取消规则；先向服务端验证真实 IM userID 和接入端点，成功后才替换登录态。旧凭据的迟到刷新不会覆盖新状态。已经建立的 WS 按既有心跳和吊销检查运行，后续换票/重连使用新登录态；本接口不使旧 Token 绕过过期或撤权。切换账号、地域或 clientId 仍须关闭旧 Client 后创建新实例。接入方负责持久保存自己取得的新登录态；SDK 不写入浏览器的业务登录存储，也不在换票失败时自动重发业务消息。

四个新版 build 方法保留 ctx 入参，但当前构建阶段不消费其 timeout、signal 或 traceId，不套用业务 Context 校验。IM 换票和续期由内部认证 owner 管理，应用不直接获取 IM 凭据或启动刷新定时器。Skill / Model / ASP 与 Cloud 工厂也检查 Client 关闭状态；关闭后不应继续使用任何 Client 或 Manager。

TypeScript 调用方应使用工厂返回值的类型推断。上表的 Manager 返回类型指业务结构契约；根包导出的同名 Manager 类包含内部私有成员，不能直接把工厂返回值注解为该类。需要保存 API 类型时，从 Client 方法提取：

```ts
import type { Client } from '@wuying-team/wuying-sdk';
type AgentAPI = Awaited<ReturnType<Client['buildAgentManager']>>;
type ConversationAPI = Awaited<ReturnType<Client['buildConversationManager']>>;
type ResourceAPI = Awaited<ReturnType<Client['buildAttachmentManager']>>;
```

IM 凭据是 SDK 内部连接数据，不提供应用侧读取接口。

### 2.5 服务端取得 AuthCode

如果登录流程尚未提供 AuthCode，由受信任后端通过管理员 Client 的 `getAuthCode` 申请，再交给当前用户。根包不再导出 CloudClient、CloudClientOptions 或独立 getAuthCode；底层签名传输保留在内部。


### 2.6 Runtime 端口服务与场景凭据

两个入口都使用 `client.buildRuntimeManager(ctx)` 和同一用户登录态，不创建额外 Client、连接或凭据存储。

| 方法 | 请求 | 返回 |
| --- | --- | --- |
| `generateSceneUrl(ctx, request, ...opts)` | `desktopId`、可选 `regionId`、新增可选 `scene/clientOS/clientType/uuid` | `{items:[{requestId,url,feature}]}`，保留原返回形状 |
| `generateSceneKey(ctx, request, ...opts)` | `desktopId`、必填资源 `regionId`、可选 `scene`（省略或空串为 `AgentGateway`） | `{requestId,baseUrl,key,expireTime?}`，与 URL 返回分开 |

`generateSceneUrl` 传入非空 `scene` 时，仅签发该场景一次，不先查询功能列表；数字字符串表示端口，命名场景使用服务端实际声明。省略或空串沿用原功能发现模式：逐个尝试功能，发现为空时仅做一次省略 Scene 的旧调用。旧服务可能将省略的 Scene 解释为 Jupyter，不能把这个分支用于判断整个端口服务是否可用。发现模式仍可跳过已确认的不支持场景，全部不支持仍返回空 `items`；显式场景的失败直接抛出，不包装成空成功。

```ts
const runtime = await client.buildRuntimeManager({});
// 使用实际获权桌面、资源地域和已监听的端口。
const urls = await runtime.generateSceneUrl({}, {
  desktopId, regionId, scene: '8080', clientType: 'SDK',
});
// Gateway 场景返回独立的鉴权凭据，不是可以直接打开的 signed URL。
const access = await runtime.generateSceneKey({}, {
  desktopId, regionId, scene: 'AgentGateway',
});
// 通过对应服务的鉴权协议消费 access.baseUrl / access.key；不得写日志或拼进普通 URL。
```

资源地域和登录地域是不同字段。`generateSceneKey` 不以登录地域填补缺失资源地域；登录凭据已有的登录地域仅填入 `LoginRegionId`，不能由资源地域补造。ECD 的生产、`-pre`、`-vpc` 配置域名按资源地域选址，显式自定义 endpoint 保持原样。SceneKey 的裸域名 BaseUrl 补 `https://`，非 HTTPS/带 userinfo/畸形响应按协议错误拒绝；Key 和回执按不超过 512 UTF-8 字节的非空、不含控制字符的字符串校验，URL 上限 8192 字符。Key 和 URL 都应按敏感凭据处理，不记录正文。

两种签发均为单次请求，不跟随 HTTP 重定向、不自动重试。5xx、断连、派发后取消或超时、无安全回执、坏响应等返回 `outcome=unknown`、`retryable=false`；发现模式也不会吞掉 unknown 后继续签发下一项。服务端 4xx `Service.NotSupport` 只有携带有效回执时才归为 `UNSUPPORTED/confirmed`。遇到 unknown 应先核对服务端原实例/场景记录，不能重放整个调用。`uuid` 是设备身份，不提供幂等保证。

端口访问仍由服务端的账号/资源权限、`portProxy` 策略、AgentGateway 能力标记和实际监听服务决定。签发成功只证明取得凭据，不证明端口可访问；自动化验收还应检查鉴权后的实际响应。该新增 SceneKey 入口本次仅在 Node SDK 提供；Go/Java 现有显式 Scene 参数不等于已具有新 SceneKey 入口。本地受控 HTTP/重定向测试和构建检查不替代真实云端验收。

## 3. 通用调用契约

### 3.1 Context、标识与快照

```ts
interface Context {
  signal?: AbortSignal;
  timeout?: number;
  traceId?: string;
}
interface RuntimeRef { runtimeId: string }
interface AgentRef extends RuntimeRef { agentId: string }
interface ConversationRef extends RuntimeRef { conversationId: string }
type Int64 = string;
interface Page<T> { items: T[]; nextCursor: string | null }
interface Snapshot<T> { data: T; projection: Projection }
interface SubscriptionListener<T> {
  onSnapshot(value: Snapshot<T>): void;
  onError(error: BusinessError): void;
}
interface Subscription { unsubscribe(): void }
```

新版业务查询、观察和命令的 ctx 必选，可传 `{}`；普通业务 timeout 为 `1000..120000` 毫秒，默认 `30000`。观察的超时约束初始读取，不是订阅存活期。`sendMessageStream()` 流生命周期为 `1000..3600000` 毫秒，默认 `600000`。traceId 可选非空字符串。Client 构建、getIMCredentials 与复用云 HTTP 使用各自规则，不能套用这个范围。取消 signal 是取消本地等待或观察，不自动发送远端 Turn 取消命令。

业务 RPC 的 Relay 同步等待继承该调用在实际发送时的剩余预算，不再固定截断为 15 秒；准备阶段已消耗的时间不会重新计时。Relay 协议范围为 1..120 秒，剩余不足 1 秒时本地等待仍按调用截止时间结束。此预算不修改 Gateway 或底层 Agent 自己的服务端超时。已发送写请求的超时/取消仍可能返回 `outcome=unknown`，继续通过原请求回执核对，不自动重发业务写入。无调用 Context 的后台连接和目录维护保留其原有独立预算。CLI 使用同一 Node 业务实现。

所有必选标识为非空字符串。新版 ID 从新版 API 返回值取用；不要把 agentId 当作 Runtime、云桌面或计费实例 ID，不要给 conversationId 手动添加 / 去除 sg_ 前缀。新版同步业务请求拒绝未声明字段；ClientOptions 与复用云 HTTP 不共享这个本地校验保证，但也不应传类型未声明字段。Int64 是无符号十进制字符串，用于位置、序号、修订号、时间戳等；比较大整数时用 BigInt，不直接转为 Number。

| Projection 字段 | 类型 / 值 | 使用方法 |
| --- | --- | --- |
| `phase` | `initializing / ready / stale / resyncing / unavailable` | 展示同步状态；`ready` 也需结合覆盖范围与对象能力 |
| `coverage` | `partial / complete` | `partial` 表示当前数据不保证完整，空列表不能证明远端为空 |
| `generation` | `string` | 本地投影代际；代际变化后旧游标失效 |
| `viewVersion` / `statusVersion` | `string` | 数据与同步状态的变更版本，不是写入 CAS 版本 |
| `commitId?` | `string` | 本地提交标识，用于诊断 / 快照关联 |
| `lastSyncedAt?` | `Int64` | 最近同步时间；不是每个快照都提供 |

### 3.2 list / get 与 observe 的区别

新版同步业务的 `list*` / `get*` 返回调用时刻的一份本地投影快照，必要时先连接指定 Runtime 并初始化同步；它们不是每次调用都直接查询远端完整列表。Runtime 目录和第 8、9 节的云 HTTP 方法是独立查询链路，不能套用本地消息投影语义。`observe*` 返回订阅句柄，在初始快照和后续数据 / 状态变化时调用 `onSnapshot`，后续异常交给 `onError`。调用 `unsubscribe()`、终止传入的 signal 或关闭 Client 可释放订阅。

观察回调收到的是完整快照，按对象 ID 和 `revision` 替换 / 合并 UI 数据，不把每次快照当作一批新增消息。首轮失败也可能使 `observe*()` 返回的 Promise reject，因此订阅创建和 `onError` 都应处理。订阅不能作为永不报错、永不重复的事件队列。

### 3.3 分页、版本与写入结果

分页 `limit` 默认 `50`，范围 `1..100`；游标是 SDK 生成的不透明字符串，不解析、不改写、不跨查询条件复用。`CURSOR_EXPIRED` 后从无游标重新读取。会话列表按置顶、最近活动及标识排序；消息默认取最新一页，页内按位置升序，下一游标继续读取更早消息。

需要 `expectedVersion` 的方法必须传最近读取结果的 **`writeVersion`**，不能用 `revision`、`viewVersion` 或自行生成的值。没有 `writeVersion` 表示当前结果不能据此安全写入。冲突后重新读取当前对象，由应用决定是否仍要修改。

会话 / 成员写方法返回标识引用；这不是最新完整对象，也不证明模型提供方已应用配置。写入后通过 `get*` 或 `observe*` 查看状态。发生 `OUTCOME_UNKNOWN` 或 `outcome: 'unknown'` 时，先观察 / 查询，不能立即重发同一业务写入：公开发送请求没有应用自定义幂等键参数。

## 4. RuntimeManager 与 AgentManager：执行环境与 Agent 目录

### 4.1 方法

| 签名 | 必选 / 可选参数与前置条件 | 返回值 | 主要错误与示例 |
| --- | --- | --- | --- |
| `listRuntimes(ctx: Context, options?: ListOptions): Promise<Page<Runtime>>` | 当前身份有效；不连接所有设备 | 授权 Runtime 目录 | `UNAUTHENTICATED / PROTOCOL_ERROR`；`await runtimesAPI.listRuntimes({})` |
| `subscribeRuntimes(ctx: Context, observer: SubscriptionListener<Runtime[]>): Promise<Subscription>` | observer 两个回调必选；不自动探测所有设备 | 目录观察句柄 | 同上、`INVALID_ARGUMENT`；`await runtimesAPI.subscribeRuntimes({}, runtimeObserver)` |
| `listAgents(ctx: Context, req: RuntimeRef & ListOptions): Promise<Page<Agent>>` | `runtimeId` 必选；授权目录中存在且可连接 | 所选设备的产品 Agent 目录 | `FORBIDDEN / SYNC_NOT_READY / STORAGE_UNAVAILABLE`；`await agents.listAgents({}, { runtimeId })` |
| `subscribeAgents(ctx: Context, req: RuntimeRef, observer: SubscriptionListener<Agent[]>): Promise<Subscription>` | 同上；observer 必选 | Agent 目录观察句柄 | 同上；`await agents.subscribeAgents({}, { runtimeId }, agentObserver)` |
| `listAgentModels(ctx: Context, req: AgentRef & ListOptions): Promise<Page<Model>>` | `runtimeId/agentId` 必选；模型目录已同步 | 所选 Agent 的模型选项；未知 agentId 可能返回空列表，不保证 NOT_FOUND | `SYNC_NOT_READY`（目录未同步）、通用查询错误；`await agents.listAgentModels({}, { runtimeId, agentId })` |

`AgentManager` 的 7 个云文件 / 知识库 HTTP 方法见第 8 节；它们与 Runtime 消息连接独立。

### 4.2 返回类型

| 类型 | 字段 | 说明 |
| --- | --- | --- |
| `Runtime` | `runtimeId, name, state` | `state: online / offline / unknown`；当前目录的未知状态不表示离线 |
| | `capabilities.agentQuery/conversationCreate` | 每项 `{ supported: boolean; reasonCode?: string }`；当前均为 false / AG_CAPABILITIES_UNKNOWN |
| `Agent` | `runtimeId, agentId, name, enabled, availability, revision` | `availability: available / unavailable / unknown`；创建时使用该目录返回的 Agent 标识 |
| | `category?: primary / agent, probeStatus?` | 产品角色和原始探测状态；例如“未安装”与一般不可用应保留区别 |
| | `capabilities.group/modelConfig/cancel/resources` | 分项能力；不要从名称推断协调 Agent。当前 Agent 的 modelConfig/resources 不声明支持 |
| `Model` | `modelId, name, available, revision` | 使用返回的完整 `modelId`；它可能包含提供商前缀，不自己拼接模型代码。公开类型不继承 AgentRef，路由由 listAgentModels 请求中的 runtimeId/agentId 确定 |

当前目录没有接入 presence，也没有主动轮询新增设备；subscribeRuntimes 不保证自动发现新增设备或更新在线状态。Agent 的 cancel capability 当前固定 true，modelConfig/resources 固定 false，group 仅对可用 primary 为 true。这些字段不是所有命令的本地拦截器，最终可执行性由下游确认。

```ts
const runtimesAPI = await client.buildRuntimeManager({});
const agents = await client.buildAgentManager({});
const runtimes = await runtimesAPI.listRuntimes({});
const runtime = runtimes.items[0];
if (!runtime) throw new Error('当前用户没有可访问的设备');

const catalog = await agents.listAgents({}, { runtimeId: runtime.runtimeId });
const agent = catalog.items.find(a => a.enabled && a.availability === 'available');
if (!agent) throw new Error('当前设备没有已确认可用的 Agent');

const models = await agents.listAgentModels({}, {
  runtimeId: agent.runtimeId, agentId: agent.agentId,
});
const model = models.items.find(m => m.available);
```

请求只带公开 AgentRef 的两个字段。未知字段校验同样适用于完整返回对象，不能把完整目录对象直接充当请求。

## 5. ConversationManager：会话、配置与成员

以下方法均需第 1 节的新版链路环境。通用查询错误见第 11 节；命令还可能因设备、权限、生命周期或服务端能力失败。

### 5.1 创建、列表、改名与归档

```ts
type CreateRequest =
  { runtimeId: string; name: string; mode: 'single'; agentId: string;
    config?: ConversationSettings } |
  { runtimeId: string; name: string; mode: 'group'; coordinatorAgentId?: string;
    members: { agentId: string; displayName?: string }[];
    config?: ConversationSettings };
interface ConversationQuery {
  runtimeId?: string;
  search?: string;
  archive?: 'active' | 'archived' | 'all';
  agentId?: string;
  limit?: number;
  cursor?: string;
}
```

| 签名 | 入参必选与默认值 | 返回 / 前置条件 / 主要错误 | 示例 |
| --- | --- | --- | --- |
| `createConversation(ctx: Context, req: CreateRequest): Promise<ConversationRef>` | `runtimeId/name/mode` 必选；single 需 `agentId`；group 需非空 `members`，成员 Agent 不重复；config 可选但传入不能空 | 新会话引用；需所选设备和 Agent 可用。多 Agent 协调与模型配置依赖部署；`INVALID_ARGUMENT / UNSUPPORTED / BUSINESS_REJECTED` | `await conversations.createConversation({}, { runtimeId, mode: 'single', agentId, name: '工作会话' })` |
| `listConversations(ctx: Context, req: ConversationQuery): Promise<Page<Conversation>>` | req 必选，可 `{}`；archive 默认 `active`，search 匹配名称，agentId 可按成员匹配 | 指定 Runtime 时连接该设备；**省略 runtimeId 时只浏览当前账号已缓存的设备来源**，投影为 stale/partial，不自动连接其它设备 | `await conversations.listConversations({}, { runtimeId, limit: 50 })` |
| `subscribeConversations(ctx: Context, req: ConversationQuery, observer: SubscriptionListener<Page<Conversation>>): Promise<Subscription>` | 同列表条件；observer 必选 | 同一查询范围的持续快照；账户范围观察仍只更新缓存 | `await conversations.subscribeConversations({}, { runtimeId }, conversationObserver)` |
| `getConversation(ctx: Context, req: ConversationRef): Promise<Snapshot<Conversation \| undefined>>` | `runtimeId/conversationId` 必选 | 未出现在当前投影时 `data` 为 undefined；不能在 partial 下判定远端不存在 | `await conversations.getConversation({}, ref)` |
| `renameConversation(ctx: Context, req: ConversationRef & { name: string }): Promise<ConversationRef>` | 引用 + 非空 name 必选 | 确认后的会话引用；不返回完整对象；通用命令错误 | `await conversations.renameConversation({}, { ...ref, name: '新名称' })` |
| `archiveConversation(ctx: Context, req: ConversationRef): Promise<ConversationRef>` | 引用必选 | 设置归档标记；不是删除 / 解散；通用命令错误 | `await conversations.archiveConversation({}, ref)` |
| `unarchiveConversation(ctx: Context, req: ConversationRef): Promise<ConversationRef>` | 引用必选 | 取消归档；通用命令错误 | `await conversations.unarchiveConversation({}, ref)` |

`Conversation` 返回字段：`runtimeId/conversationId/name/mode/agentId?/revision/executionState/availability/archived/pinned/lastActivityAt/capabilities`。`executionState` 为 `idle/running/error/unknown`，`availability` 为 `available/unavailable/unknown`；capabilities 包含 `send/configure/members/resources`。`pinned` 是读取字段，当前新版没有公开的置顶写方法。创建接口没有 `directory`、cron、语音、父会话、应用自定义幂等键等参数。
2026-11-09 会话运行摘要补充。Gateway 的可选 `executionState` 表示当前会话及其合法关联执行的聚合运行状态，SDK 的摘要读取和已加载侧栏页消费该字段。旧 Gateway 缺少该字段、来源离线或只读快照已过期时返回 `unknown`。持久 Conversation 的 `status` 继续表达会话就绪状态，消息和 Turn 的完成、取消、中断字段保持原有语义。

新增 `subscribeConversation(ctx, ref, observer): Promise<Subscription>`，返回 `Snapshot<Conversation>`。当前会话观察和已加载侧栏页在同一授权 Runtime 下共享运行摘要。已有页覆盖该会话时复用页查询，无覆盖时使用精确摘要查询。外部失效通知沿用约 5 秒节流，不增加轮询。请求按实际派发顺序及授权代次接纳，旧分页响应无法覆盖更新的摘要状态。首次临时读取失败通过 onError 报告并保留当前授权下的订阅，后续按既有失效事件恢复。撤权或授权代次变化会结束该观察，接入方须在明确的连接恢复或重新激活后重绑。摘要状态仅供显示，执行与取消仍走原有身份和能力校验。


Web 使用 scoped readiness 时，AG 侧栏可能包含同账号其它设备的副本；摘要 `environmentId/environmentName` 只用于展示，不能授予路由或执行权限。侧栏普通分页不连接其它设备、不扫描消息历史，也不默认扫描全部 IM 群目录。

选中冷摘要后，调用现有 `getConversation`：SDK 在当前账号可见的 IM 群中按 `conversationId` 查找；唯一匹配直接使用其真实 controller，多个匹配才用请求 Runtime 对应的 controller 消歧，同一 controller 下仍有多群则报 `CONFLICT`。结果需经群/成员批读重新核验，再通过已授权 Runtime 目录反查。接入方沿用返回的 `runtimeId/conversationId` 激活并读取消息，不自己按环境名称推导 AG。无法确认授权归属的摘要为 `availability: 'unavailable'`，能力原因码 `SUMMARY_SOURCE_RUNTIME_UNAVAILABLE`，不可回落当前 AG 发送。

已完整核验且当前 Ready 的同 Scope 精确群绑定，再次打开时用一次远端群批读加本地只读成员快照复核，不因账号目录缓存过期而重扫；撤权、换代或非 Ready 时拒绝旧证明。未有精确绑定时，所有者元数据索引仅在显式选中时按需建立，并发调用共享一次扫描；正结果缓存 30 秒内仍逐次批量核验，缺失结果最多保留 1 秒。分页、时间、条数和字节均有界，未扫完不会断言不存在或唯一。此路径只复用既有目录分页/群批读，不新增 IM 协议、库表或 Topic，旧 SDK 与旧服务端请求格式不变。

同一连接、授权范围与会话的并发内部同步 共用在途绑定核验；完成或失败后回收，切换 Client 或授权代际不会复用旧任务。旧会话找不到绑定直接报告；仅本次成功新建、仍在成员关系注册宽限内的会话进行有界只读重试，不重放创建或发送。



```ts
const ref = await conversations.createConversation({}, {
  runtimeId,
  mode: 'group',
  name: '协作会话',
  coordinatorAgentId,
  members: [
    { agentId: coordinatorAgentId, displayName: '协调 Agent' },
    { agentId: workerAgentId, displayName: '执行 Agent' },
  ],
});
```

协调 Agent 应来自所选设备已确认的产品目录。group 指定 `config.modelId` 时需要可用协调 Agent；未显式传入时当前集成尝试选择启用且可用的 primary Agent，无法确定则 `UNSUPPORTED`。不要依靠 Agent 名称推断角色。

### 5.2 模型与审批策略配置

```ts
interface ConversationSettings {
  permissionPreset?: 'ask' | 'approve-for-me' | 'full-access';
  modelId?: string;
}
interface EffectiveConfig {
  desired: ConversationSettings;
  applied?: ConversationSettings;
  revision: Int64;
  writeVersion?: string;
  application: 'applied' | 'pending' | 'partial' | 'failed' | 'unknown';
  errors?: { field: 'permissionPreset' | 'modelId'; code: BusinessErrorCode }[];
}
```

| 签名 | 入参 / 前置条件 | 返回与边界 | 示例 |
| --- | --- | --- | --- |
| `getConversationConfig(ctx: Context, req: ConversationRef): Promise<Snapshot<EffectiveConfig>>` | 引用必选；配置已同步 | 未同步 `SYNC_NOT_READY`；desired 是保存的期望配置，不证明提供方已生效 | `await conversations.getConversationConfig({}, ref)` |
| `subscribeConversationConfig(ctx: Context, req: ConversationRef, observer: SubscriptionListener<EffectiveConfig>): Promise<Subscription>` | 同上；observer 必选 | 持续配置快照；通用观察错误 | `await conversations.subscribeConversationConfig({}, ref, configObserver)` |
| `updateConversationConfig(ctx: Context, req: ConversationRef & { config: ConversationSettings; expectedVersion: string }): Promise<ConversationRef>` | 非空 config、当前 `writeVersion` 必选；配置能力可用 | 可同时提交模型 / 策略；`INVALID_ARGUMENT / CONFLICT / UNSUPPORTED`。依赖服务端 CAS；写后重新观察 | `await conversations.updateConversationConfig({}, { ...ref, config: { modelId }, expectedVersion })` |
| `setConversationConfigOption(ctx: Context, req: ConversationRef & { optionId: 'model' \| 'runtime.permissionPreset'; value: string }): Promise<ConversationRef>` | optionId/value 必选；模型值用模型目录，策略值用上述枚举 | 单选项命令，无 expectedVersion，无多字段事务；`INVALID_ARGUMENT` 或通用命令错误。写后回读 | `await conversations.setConversationConfigOption({}, { ...ref, optionId: 'runtime.permissionPreset', value: 'ask' })` |

当前生产投影提供 desired，application 固定 unknown，不填 applied/errors，不能把配置接口成功显示成“模型已应用”。Conversation availability 当前固定 unknown，send capability 当前固定 true；configure 按会话类型与可写版本推导，members 仅群会话为 true，不是实时授权或能力协商。权限预设的实际执行范围由 Gateway / Agent 决定；审批按第 6.4 节交互对象响应。

```ts
const current = await conversations.getConversationConfig({}, ref);
if (!current.data.writeVersion) throw new Error('当前配置没有可写版本');
await conversations.updateConversationConfig({}, {
  ...ref,
  config: { permissionPreset: 'ask' },
  expectedVersion: current.data.writeVersion,
});
```

### 5.3 会话成员

| 签名 | 入参 / 前置条件 | 返回与错误 | 示例 |
| --- | --- | --- | --- |
| `listMembers(ctx: Context, req: ConversationRef & ListOptions & { includeRemoved?: boolean }): Promise<Page<Member>>` | 引用必选；includeRemoved 默认 false | 成员快照，含移除成员需显式开启；通用查询错误 | `await conversations.listMembers({}, ref)` |
| `subscribeMembers(ctx: Context, req: ConversationRef & { includeRemoved?: boolean }, observer: SubscriptionListener<Member[]>): Promise<Subscription>` | 同上；observer 必选 | 成员观察句柄 | `await conversations.subscribeMembers({}, ref, memberObserver)` |
| `addMember(ctx: Context, req: ConversationRef & { agentId: string; displayName?: string; modelId?: string }): Promise<ConversationRef & { memberId: string }>` | 引用 / agentId 必选；其它可选；需群成员能力与可用 Agent | 成员引用；通用命令错误、`UNSUPPORTED / CONFLICT` | `await conversations.addMember({}, { ...ref, agentId })` |
| `updateMember(ctx: Context, req: ConversationRef & { memberId: string; expectedVersion: string; displayName?: string; modelId?: string }): Promise<ConversationRef & { memberId: string }>` | memberId / 当前成员 writeVersion 必选；displayName/modelId 至少一项 | 成员引用；空 patch `INVALID_ARGUMENT`，旧版本 `CONFLICT` | `await conversations.updateMember({}, { ...ref, memberId, expectedVersion, displayName: '新名称' })` |
| `removeMember(ctx: Context, req: ConversationRef & { memberId: string; expectedVersion: string }): Promise<ConversationRef & { memberId: string }>` | 引用 / memberId / 当前成员 writeVersion 必选 | 移除后的引用；通用命令错误与冲突；之后观察成员状态 | `await conversations.removeMember({}, { ...ref, memberId, expectedVersion })` |

`Member` 字段为 `memberId/actor/displayName/role/status/modelId?/revision/writeVersion?`；role 为 `coordinator/participant`，status 为 `active/muted/suspended/removed`。当前公开写方法只能改显示名和模型、添加 / 移除成员，没有独立的 mute、suspend 或 role 修改参数。Actor 见第 6.3 节。成员写版本可能随整个群配置变化，需要每次读取最新值。

## 6. ConversationManager：消息、Turn、活动与交互

### 6.1 发送与流式消费

```ts
interface SendRequest extends ConversationRef {
  text: string;
  clientCommandId?: string;
  targetMemberId?: string;
  attachmentIds?: string[];
}
interface MessageAccepted extends ConversationRef {
  clientMessageId: string;
  messageId: string;
  turnId: string;
}
```

| 签名 | 入参与前置条件 | 返回与错误 | 示例 |
| --- | --- | --- | --- |
| `sendMessage(ctx: Context, req: SendRequest): Promise<MessageAccepted>` | 引用 / text 必选；无附件时 text 不能全空白；attachmentIds 是不重复非空 ID；targetMemberId 可选，用返回的成员 ID；需可发送会话 | 只确认接收，**不等待 Agent 完成**；`INVALID_ARGUMENT / NOT_FOUND / CONFLICT / BUSINESS_REJECTED / OUTCOME_UNKNOWN` 及通用错误 | `await conversations.sendMessage({}, { ...ref, text: '你好' })` |
| `sendMessageStream(ctx: Context, req: SendRequest): MessageStream` | 同上；流 ctx 使用流生命周期范围；持续消费 | 同步返回流句柄；参数可能同步抛错，后续通过 accepted/result/迭代异常报告；失败 Turn 以 BUSINESS_REJECTED reject | `conversations.sendMessageStream({ timeout: 600000 }, { ...ref, text: '整理要点' })` |
| `sendMessageAndWait(ctx: Context, req: SendRequest): Promise<MessageCompletion>` | 同流式发送；使用流生命周期 timeout；内部持续消费流 | 一次发送，等待权威 Turn 终态后返回 `{ accepted, turn }`；failed 拒绝，cancelled/interrupted 由调用方区分；超时/取消为未知结果，不自动重发或取消远端 | `await conversations.sendMessageAndWait({ timeout: 120000 }, { ...ref, text: '整理要点' })` |

对于仍在同一个Client中等待对账的消息发送，SDK会消费实际收到的原Relay迟到受理响应：原requestId、机器发送方、认证Scope及原Target/消息连接必须一致，JSON-RPC和受理ID须完整。后台只读查询原命令可取得其受理引用，不重发正文，也不改写已经返回的超时错误。原Runtime Scope/Target撤销或连接替换后不能消费旧响应；该能力不代表冷进程无本地操作日志时可恢复，也不把受理回执当作Turn执行完成。

同一存活 Scope 中尚在后台对账的 `createConversation` 也可消费实际收到的原创建迟到回执：须匹配原预生成会话 ID、原请求/连接/发送方，且只保存会话引用及有界成员映射；无效或重复映射不能恢复。它不重发创建、不改写已经返回的失败，也不提供旧调用缺少 mutationId 时的公开回执恢复保证。

`savedId` 是应用在首次发送前保存、并作为 `SendRequest.clientCommandId` 传入的原标识；查询使用原会话引用。`subscribeCommandReceipt` 使用相同请求引用，观察回执变化而非再次发送。

```ts
const receipt = await conversations.getCommandReceipt({}, { ...ref, clientCommandId: savedId });
// receipt.data.state 仍可能为 pending / unknown；不能由此推断远端未执行。
```

```ts
interface MessageCompletion {
  accepted: MessageAccepted;
  turn: Turn & { state: 'completed' | 'cancelled' | 'interrupted' };
}
interface MessageStream extends AsyncIterable<StreamChunk> {
  readonly accepted: Promise<MessageAccepted>;
  readonly result: Promise<Turn & { state: 'completed' | 'cancelled' | 'interrupted' }>;
  cancel(ctx?: Context): Promise<{ state: 'requested' | 'cancelled' | 'already_finished' }>;
}
type StreamChunk =
  { kind: 'message'; message: Message } |
  { kind: 'text.delta'; messageId: string; turnId: string; itemId: string;
    sequence: Int64; delta: string } |
  { kind: 'text.replace'; messageId: string; turnId: string; itemId: string;
    sequence: Int64; content: string } |
  { kind: 'turn'; turn: Turn };
```

当前生产 Stream 实现发出 `message` 完整快照和 `turn` 状态；`text.delta` / `text.replace` 在类型中定义，但当前 Stream 不保证会产生它们。`message` 可重复出现，按 `messageId` 替换，不拼接整条正文。`accepted` 只是入站确认，`result` 才是完成 / 取消 / 中断终态；Turn failed 时 result 和迭代失败。

流的初始同步观察使用普通默认 30 秒；发送接收确认使用 `min(30000, 流 timeout)` 毫秒。较长的流生命周期不自动延长这两个阶段。

仅允许一个并发迭代消费者；消费过慢达到内部缓冲上限会以 `STORAGE_UNAVAILABLE` 结束流。`break`、AbortSignal 和本地超时结束消费，不取消远端执行。显式 `await stream.cancel()` 或 `cancelTurn()` 才请求远端取消；返回 `requested` 仍需观察 Turn。关闭流不能替代关闭 Client。

### 6.2 消息与 Turn 查询 / 观察

| 签名 | 请求参数 | 返回与主要错误 | 示例 |
| --- | --- | --- | --- |
| `listMessages(ctx: Context, req: MessageQuery): Promise<Page<Message>>` | 引用必选；limit/cursor 可选 | 最新消息页；通用查询、游标错误 | `await conversations.listMessages({}, { ...ref, limit: 50 })` |
| `subscribeMessages(ctx: Context, req: MessageQuery, observer: SubscriptionListener<Page<Message>>): Promise<Subscription>` | 同上；observer 必选 | 同查询窗口的持续完整快照 | `await conversations.subscribeMessages({}, ref, messageObserver)` |
| `getMessageDetail(ctx: Context, req: ConversationRef & { messageId: string; itemCursor?: string; limit?: number }): Promise<Snapshot<MessageDetail \| undefined>>` | messageId 必选；itemCursor/limit 可选 | 未投影消息返回 undefined；items 分页；complete 表示投影覆盖，不表示没有下一页 | `await conversations.getMessageDetail({}, { ...ref, messageId })` |
| `getTurn(ctx: Context, req: ConversationRef & { turnId: string }): Promise<Snapshot<Turn \| undefined>>` | turnId 必选 | 当前 Turn 或 undefined；通用查询错误 | `await conversations.getTurn({}, { ...ref, turnId })` |
| `subscribeTurn(ctx: Context, req: ConversationRef & { turnId: string }, observer: SubscriptionListener<Turn \| undefined>): Promise<Subscription>` | 同上；observer 必选 | 持续 Turn 快照；空值可表示尚未同步 | `await conversations.subscribeTurn({}, { ...ref, turnId }, turnObserver)` |
| `cancelTurn(ctx: Context, req: ConversationRef & { turnId: string }): Promise<{ state: 'requested' \| 'cancelled' \| 'already_finished' }>` | 引用 / turnId 必选；需下游取消能力 | 当前生产只映射 requested/cancelled；already_finished 是保留的类型分支；`UNSUPPORTED / CONFLICT / OUTCOME_UNKNOWN` 及通用命令错误 | `await conversations.cancelTurn({}, { ...ref, turnId })` |
| `listExecutionActivity(ctx: Context, req: ConversationRef & ListOptions): Promise<Page<ExecutionActivity>>` | 引用必选 | 本会话公开执行活动；通用查询错误 | `await conversations.listExecutionActivity({}, ref)` |
| `subscribeExecutionActivity(ctx: Context, req: ConversationRef, observer: SubscriptionListener<ExecutionActivity[]>): Promise<Subscription>` | 引用 / observer 必选 | 推理、文本、工具、状态、错误的聚合活动快照 | `await conversations.subscribeExecutionActivity({}, ref, activityObserver)` |

`MessageQuery = ConversationRef & { cursor?: string; limit?: number }`。`MessageDetail = { message: Message; items: Item[]; complete: boolean; nextItemCursor: string | null }`。继续详情分页时将 `nextItemCursor` 作为 `itemCursor`，不要使用消息列表 cursor。

### 6.3 消息与活动类型

当前生产投影的 coverage 固定 partial，因此详情 complete 不会据此变为 true，不把 complete=true 作为加载结束条件。cancelTurn 当前仅将远端 cancelled=true 映射为 cancelled，其余为 requested，没有 already_finished 分支；回读 Turn 判断执行是否结束。

| 类型 | 完整字段 / 取值 |
| --- | --- |
| `Actor` | `{ kind: 'user'; userId: string }`、`{ kind: 'agent'; runtimeId: string; agentId: string }`、`{ kind: 'system' }` 或 `{ kind: 'unresolved' }` |
| `Sender` | `actor: Actor; memberId?: string; displayName?: string`；未解析身份时按 unresolved 展示，不按显示名猜测用户 |
| `Block` | text：`{ kind: 'text'; text }`；attachment：`{ kind: 'attachment'; attachmentId; name; mime? }`；tool：`{ kind: 'tool'; toolCallId; name; status: running/completed/failed; summary? }`；interaction：`{ kind: 'interaction'; interactionId }`；unsupported：`{ kind: 'unsupported'; typeName }` |
| `Message` | `runtimeId/conversationId/messageId/clientMessageId?/turnId?/sender/blocks/state/position/createdAt/revision`；state 为 `pending/streaming/folded/completed/cancelled/failed/interrupted/unknown` |
| `Item` | `itemId/turnId/messageId/blocks/state/outcome?/position/revision`；state 为 `pending/streaming/completed/failed/cancelled/resolving/resolved/expired/orphaned/unknown` |
| `Turn` | `runtimeId/conversationId/turnId/messageIds/state/errorCode?/revision`；state 为 `active/completed/cancelled/failed/interrupted/unknown` |
| `ExecutionActivity` | `runtimeId/conversationId/activityId/turnId/kind/name/text/result?/state/sequence/revision/frameCount`；kind 为 `reasoning/text/tool/status/error`，state 为 `running/completed/failed` |

Message / Item 是消息事实；ExecutionActivity 是公开执行内容的聚合视图，不能当作另一套消息历史，也不按原始帧数重复追加正文。Block 表列出完整类型契约，但当前生产只组装 text 和已识别的 attachment，未组装 tool、interaction、unsupported；未知 inputParts 可能跳过，不保证占位。工具 / 推理和审批分别读取 ExecutionActivity / Interaction，不假定消息 blocks 一定提供它们。

ExecutionActivity 的工具记录可只有真实 `name` 与执行元数据，`text` / `result` 不保证非空，
不能据此宣称已验证输入或执行结果。正式 `agent-gateway.tool-activity.v1` 快照按精确
ToolCall / Turn 聚合，保留 `toolCallId`、revision 与 frameCount；缺失或未知状态不证明当前
Running，终态不会被后来的 Running 重开。 状态白名单只接收 JSON 字符串；数组、对象、布尔与数值不作字符串转换，也不证明工具状态。旧精确 `agent-gateway.tool.v1` 别名保持兼容，
未知或仅嵌套的正式类型不因字段形似工具而获得工具语义。列表与订阅消费同一聚合 owner；
需要在 Running 时释放观察者的调用方必须检查最新快照，不能用历史 Running 替代当前状态。

已通过当前虚拟群、controller、Runtime 与 Root 边界检查的公开 Hub 流帧，也进入既有有界 Replica display preview；`listExecutionActivity` 与 `subscribeExecutionActivity` 从同一 Hub 聚合 owner 读取。这个暂态展示路径不会把流帧写成 Store 事实、推进 durable checkpoint 或作为原请求回执。它沿用既有每行 Payload 不超过 262144 个 UTF-16 code unit（随 `256k_v1` 扩容由 32768 放宽）、最多 2048 行、120 秒窗口与授权清理；私有帧、坏 Payload 和超预算行不作为公开预览。列表/订阅不要求调用者另建 LiveProcess 订阅，也不能用暂态预览宣称完整历史或操作已经成功。

部分 Gateway 的产品消息摘要只保存 text。若该摘要是合法对象且没有声明 inputParts，SDK 对 `__user__` 消息可从同一 sourceConversation/Turn、原 start/end Item 闭区间内已收到的 canonical `user_message.inputParts` 补齐正式 attachment 引用；引用顺序按原生 Item position 及 Item 内 inputParts 顺序保留。摘要 text、sender、消息身份、revision 与同步覆盖声明保持其原事实；原生 Item 到达或更新时，既有快照观察可以反映新增引用。缺端点、倒置区间、非用户消息、撤回标记或同 ID 的有效元数据冲突均不补齐；摘要显式声明的空/无效 inputParts 也不由其他投影覆盖。不扫描 tool/artifact/执行 content，不产生额外 RPC 或第二份附件目录，不从本地路径推导下载 URL。此补齐不保证所有历史已同步，也不改变 `getMessageFiles` 的独立访问能力或 SOURCE_UNAVAILABLE 结果。

当前生产不保证填充可选的 Message.clientMessageId、Turn.errorCode 和 Item.outcome；Item 主要组装 completed/streaming/unknown。用户消息 displayName 可以是“用户”，但 actor 仍可能 unresolved，不据显示名认定已取得真实 userId。

### 6.4 审批与提问

当前交互投影也可能只有 Store 状态，没有选项和 writeVersion；这种交互卡片不一定报 UNSUPPORTED，但不能提交审批或回答。

交互从当前会话授权同步数据读取。可以响应的交互应为 `pending` 且具有 `writeVersion`；选项 ID 来自该对象。SDK 不授权宿主专用审批选项，不接受应用凭空生成审批选项或绕过所有权检查。

| 签名 | 入参与前置条件 | 返回与错误 | 示例 |
| --- | --- | --- | --- |
| `listInteractions(ctx: Context, req: ConversationRef & ListOptions & { state?: 'pending' \| 'all' }): Promise<Page<Interaction>>` | 引用必选；state 默认 pending | 审批 / 提问对象；无授权交互投影时 UNSUPPORTED；通用查询错误 | `await conversations.listInteractions({}, ref)` |
| `subscribeInteractions(ctx: Context, req: ConversationRef & { state?: 'pending' \| 'all' }, observer: SubscriptionListener<Interaction[]>): Promise<Subscription>` | 同上；observer 必选 | 交互持续快照 | `await conversations.subscribeInteractions({}, ref, interactionObserver)` |
| `respondPermission(ctx: Context, req: ConversationRef & { interactionId: string; optionId: string; expectedVersion: string }): Promise<InteractionResponse>` | 交互 / 当前 options 中 optionId / writeVersion 必选 | applied 或 pending；`INVALID_ARGUMENT / CONFLICT / FORBIDDEN / NOT_FOUND / UNSUPPORTED / OUTCOME_UNKNOWN` | `await conversations.respondPermission({}, { ...ref, interactionId, optionId, expectedVersion })` |
| `respondQuestion(ctx: Context, req: ConversationRef & { interactionId: string; expectedVersion: string; answer: QuestionAnswer }, options?: MutationOptions): Promise<InteractionResponse>` | 交互 / writeVersion / answer 必选；按当前题目约束作答 | 同上；非法、重复或缺失题目回答 INVALID_ARGUMENT；生命周期变化 CONFLICT | 见下方 |

```ts
type QuestionAnswer =
  { answers: { questionId: string; optionIds: string[]; text?: string }[] } |
  { skip: true };
```

`respondQuestion` 可选传 `{ mutationId }`，在调用前由应用生成并保存稳定标识。SDK 将精确 root/owner/Turn/interaction/version、原 Relay key、参数摘要和有界回执元数据写入既有 operations 存储；不保存答案。无 options 的旧调用保持兼容。必须在明确 not_started/无副作用拒绝后才创建下一次显式尝试；pending、unknown、超时或缺卡不允许自动重发。

`getQuestionResponseReceipt(ctx, req: QuestionResponseRef): Promise<Snapshot<CommandReceipt>>` 是只读查询，存在此方法才表示支持稳定答题回执。`QuestionResponseRef` 包含 `runtimeId/conversationId/ownerConversationId/turnId/interactionId/expectedVersion/clientCommandId`，其中 clientCommandId 等于原 mutationId。SDK 校验保存的完整身份和当前授权 Runtime/installation，重开 Client 后也只查原 Relay key；身份不符拒绝，记录/回执缺失继续 unknown。返回 succeeded 仍须检查 result 的 InteractionResponse：pending 不等于回答终态，replied 也不证明原任务已续跑。此查询沿用既有 operations 的容量上限和查询期限；旧无标识答复无法追补原 key，不能使用 traceId 代替。Web 只能在同账号 tab 中保存该引用，不持久化答案。

续跑观察可使用 LiveProcessSnapshot.liveProgress 和对应 item.liveProgress（可选，旧 SDK 不提供）：它们是进程内观察 epoch 与递增水位，仅当前授权 root 接受的实时 tool/text 流事件推进；durable seed、presentation 恢复、绑定和重复帧不推进。gap/成员代次变化开启新 epoch，应用须重新建立基线。答前记录 snapshot 水位，答后只消费同 epoch 且精确 owner/Turn 的 item 水位越界进展；旧/重连/未建立基线时保持等待。水位不持久化，不证明业务因果或 Run/Turn 终态，不能代替执行事件或作为写权限。

题目显式期限非法时，Interaction 提供 `validity: 'unknown'` 且不授予 writeVersion。缺期限不代表非法；合法到期仍禁止提交，不由浏览器自行升级为服务端 expired。保留既有 public interactionId 作为回复 ID；新增可选 canonicalInteractionId（Store 请求 ID）供同 owner/Turn 的占位与详情绑定稳定编辑器。Provider ID 等价只在精确 owner/Turn/kind 内解析，歧义禁写。可选 identityAliases（最多3个请求ID）由 SDK 同一规范化 resolver 提供，只适用于该 runtime/root/owner/Turn/kind。应用用它对照旧结果未知锁和原提交回执，不得自行去前缀、跨owner匹配或用别名替换原回执查询的7字段身份。权威 pending question interrupt 可恢复；failed/cancelled/completed Turn 不复活。

`answers` 必须非空，每个 questionId 不重复，optionIds 必须存在（纯文本回答也传 `[]`），选项不能重复。遵守每题 `allowText/allowMultiple/required`；**当前 Gateway 响应编码每题只接收一个值**，即使读取的题目标记 allowMultiple，提交多个选项或“选项 + 非空自定义文字”也可能返回 `UNSUPPORTED`。只在 `allowSkip` 为 true 时传 `{ skip: true }`，skip 与 answers 互斥。SDK 检查交互版本与选项绑定；版本用于本地快照防护，不能把它理解为 Gateway 接受多字段交互事务。

`Interaction` 公共字段为 `runtimeId/conversationId/interactionId/turnId/state/outcome?/deliveryState/title/revision/writeVersion?/agentId?/ownerConversationId?/expiresAt?`。state 为 `pending/resolving/resolved/expired/orphaned/unknown`；deliveryState 为 `dispatching/provider_accepted/delivered/outcome_unknown/unknown`。permission 分支有 `options: { optionId; label; kind? }[]`；question 分支有 `questions: { questionId; title; options: { optionId; label }[]; allowText; allowMultiple; required }[]` 和 `allowSkip`。

交互响应结构为 `{ interactionId; state: 'applied' | 'pending'; status?; outcome?; selectedOptionId?; resolvedAt?; isAuto? }`。outcome 取 `approved/denied/replied/dismissed/expired/cancelled/auto_approved/auto_denied`。pending 表示最终结果尚待同步；deliveryState 不是最终批准 / 拒绝结果。响应后继续观察交互，不重复点击提交不同答案。`InteractionResponse` 没有根包具名导出，应用可用 `Awaited<ReturnType<ConversationManager['respondPermission']>>` 取得响应类型。

```ts
// permissionInteractionId / selectedOptionId 由应用 UI 的实际用户选择传入。
const interactions = await conversations.listInteractions({}, ref);
const permission = interactions.items.find(i => i.interactionId === permissionInteractionId);
if (permission?.kind === 'permission' && permission.state === 'pending' &&
    permission.writeVersion && permission.options.some(o => o.optionId === selectedOptionId)) {
  await conversations.respondPermission({}, {
    ...ref, interactionId: permission.interactionId,
    optionId: selectedOptionId, expectedVersion: permission.writeVersion,
  });
}

// 假设应用已经根据当前 question 的选项和约束收集用户回答。
if (question.kind === 'question' && question.state === 'pending' && question.writeVersion) {
  await conversations.respondQuestion({}, {
    ...ref, interactionId: question.interactionId,
    expectedVersion: question.writeVersion,
    answer: { answers: [{ questionId: selectedQuestionId, optionIds: selectedOptionIds, text: userText }] },
  });
}
```

## 7. AttachmentManager：会话附件与草稿附件

### 7.2 会话附件（已实现，依赖远程附件能力）

| 签名 | 入参与前置条件 | 返回与错误 | 示例 |
| --- | --- | --- | --- |
| `stageAttachment(ctx: Context, req: ConversationRef & { file: Blob; name: string }): Promise<StagedAttachment>` | 引用 / Blob / 非空文件名必选；大小 **1 字节到 10 MiB**；名称不能含路径分隔符或控制字符；会话已同步 | `{ attachmentId; name; mime; size: Int64; expiresAt?: Int64 }`；`INVALID_ARGUMENT / SYNC_NOT_READY / UNSUPPORTED / PROTOCOL_ERROR / BUSINESS_REJECTED` | `await resources.stageAttachment({}, { ...ref, file: new Blob(['内容'], { type: 'text/plain' }), name: 'notes.txt' })` |
| `discardAttachment(ctx: Context, req: ConversationRef & { attachmentId: string }): Promise<{ state: 'discarded' }>` | 引用 / 暂存 attachmentId 必选；尚未提交给会话 | 仅丢弃本次暂存上传；不删除消息历史或云文件；`NOT_FOUND / CONFLICT` 及通用命令错误 | `await resources.discardAttachment({}, { ...ref, attachmentId })` |
| `getAttachmentAccess(ctx: Context, req: ConversationRef & { attachmentId: string; purpose: 'preview' \| 'download' }): Promise<{ url: string; expiresAt: Int64 }>` | 引用 / attachmentId / purpose 必选；暂存绑定或历史附件所有权已同步 | 有时效 HTTPS URL；当前 preview/download 使用同一远程预览访问适配，不能保证独立下载 URL 或全部格式可预览；`NOT_FOUND / UNSUPPORTED / PROTOCOL_ERROR` | `await resources.getAttachmentAccess({}, { ...ref, attachmentId, purpose: 'download' })` |

暂存成功后，在同一个 Client / 会话中将返回的 attachmentId 传给 `sendMessage` 的 `attachmentIds`；SDK 在发送前提交草稿并准备附件。暂存绑定目前保存在进程内，不能承诺重新启动后凭暂存 ID 继续发送。已接受消息的历史附件根据同步所有权访问，应使用历史消息 Block 中的 attachmentId。

上传需 Gateway 单分片远程上传接口、签名 HTTPS PUT 及可读取的 ETag；浏览器存储 CORS 必须暴露 ETag。过期 URL 重新获取。当前不接受本机路径、任意远程 URL、零字节文件、分片大文件上传或把云盘 fileId 当 attachmentId。

Blob.type 为空时暂存 MIME 默认 application/octet-stream；getAttachmentAccess.expiresAt 是毫秒时间戳的 Int64 字符串。StagedAttachment.expiresAt 可缺省，不据此承诺草稿永久有效。

```ts
const resources = await client.buildAttachmentManager({});
const staged = await resources.stageAttachment({}, {
  ...ref,
  file: new Blob(['需要总结的资料'], { type: 'text/plain' }),
  name: 'notes.txt',
});
const accepted = await conversations.sendMessage({}, {
  ...ref, text: '请总结附件', attachmentIds: [staged.attachmentId],
});
// 发送结果未知时先观察消息与 Turn；不要直接再提交同一条消息。
```

## 8. AgentManager：云文件空间与知识库 HTTP

这些方法复用用户登录态，独立调用云 HTTP，不初始化旧 IM，也不要求新版 Resource catalog。它们使用**云服务确认的业务 ID**；桌面内 Agent UUID、Runtime ID、云盘 ID、知识库 ID、计费实例 ID 不可相互替代。

这七个方法迁移了 V1 的业务能力，但不是原签名的别名：V1 为 `(req, ...CallOption[])`，V3 为 `(ctx, req)`，不再支持 WithAsync。云文件 / 知识文件的原业务字段保持，四个对象响应兼容增加 requestId；数组与 void 响应形状保持。wyDriveId、agentType 和部分分页 / 文件字段的运行时校验确实收紧，详见迁移对照，不把它们误写成 V1 已经强制的条件。

当前 HTTP 适配不经过 V1 的 Service 自动重试链，maxRetries 不使其自动重试。云盘客户端的默认 HTTP 超时为 10000 毫秒；知识库客户端使用 Config.timeout，默认 30000 毫秒；ctx.timeout 可覆盖相应 HTTP 超时。知识库错误响应缺少合法列表时抛普通 Error，不保证统一为 PROTOCOL_ERROR。

`deleteWyDriveFile` 兼容预发的 HTTP 200 / `Code=200` 成功回执；明确 `Success=false` 仍拒绝。
此兼容只解读原删除响应，不重发删除；调用方应以原文件 ID 的目录读回确认删除完成。

类型声明中部分字段可选，但当前方法的运行时校验更严格：`describeWyDriveFiles/getDownloadUrl/deleteWyDriveFile` 均要求非空 `wyDriveId`；`listAgentKnowledgeSpaces` 要求显式 `agentType`。以下以实际必选条件为准。

### 8.1 完整方法签名与请求

| 签名 | 必选参数 | 可选参数 | 返回 / 主要错误 / 示例 |
| --- | --- | --- | --- |
| `describeWyDrives(ctx: ExecutionContext, req?: DescribeWyDrivesRequest & ListOptions): Promise<Page<WyDrive> & { requestId: string; totalSize: number; usedSize: number; capacityNotEnough: boolean }>` | 无，默认 `{}` | `productType, botId` | `{ requestId, items: WyDrive[], nextCursor, totalSize, usedSize, capacityNotEnough }`；鉴权 / HTTP 错误；`await agents.describeWyDrives({})` |
| `describeWyDriveFiles(ctx: ExecutionContext, req: DescribeWyDriveFilesRequest & ListOptions): Promise<Page<WyDriveFile>>` | `regionId, wyDriveId` | `parentFolderId, parentFolderPath, fileNameFilter, limit, cursor, orderType, productType`；**jvsSessionId 在新版不支持** | `{ items: WyDriveFile[], nextCursor }`；INVALID_ARGUMENT、UNSUPPORTED、HTTP 错误；`await agents.describeWyDriveFiles({}, { regionId, wyDriveId, limit: 20 })` |
| `getDownloadUrl(ctx: ExecutionContext, req: GetDownloadUrlRequest): Promise<DownloadUrlInfo & { requestId: string }>` | `regionId, wyDriveId`，`fileId/filePath` 至少一个 | `endpointType, productType` | `{ requestId, url, expireTime, fileName, size }`；INVALID_ARGUMENT、HTTP 错误；`await agents.getDownloadUrl({}, { regionId, wyDriveId, fileId })` |
| `deleteWyDriveFile(ctx: ExecutionContext, req: DeleteWyDriveFileRequest): Promise<void>` | `regionId, wyDriveId`，`fileId/filePath` 至少一个；需删除权限 | `fileName, eTag, isSyncDisk, productType, parentFolderPath` | 删除真实云文件；不自动重试写入；INVALID_ARGUMENT、权限 / HTTP 错误；`await agents.deleteWyDriveFile({}, { regionId, wyDriveId, fileId })` |
| `listAgentKnowledgeSpaces(ctx: ExecutionContext, req: ListAgentKnowledgeSpacesRequest & ListOptions): Promise<Page<KnowledgeSpace>>` | `agentId, agentType`（业务服务确认的值） | 无其它业务字段 | 知识空间数组；INVALID_ARGUMENT、HTTP 错误；`await agents.listAgentKnowledgeSpaces({}, { agentId: businessAgentId, agentType: businessAgentType })` |
| `listKnowledgeFiles(ctx: ExecutionContext, req: ListKnowledgeFilesRequest & ListOptions): Promise<Page<KnowledgeFile>>` | `knowledgeSpaceId` | `categoryId, fileNameFilter, pageNumber, pageSize` | `{ requestId, files: KnowledgeFile[], totalCount, pageNumber, pageSize }`；INVALID_ARGUMENT、HTTP 错误；`await agents.listKnowledgeFiles({}, { knowledgeSpaceId, limit: 20 })` |
| `downloadKnowledgeFiles(ctx: ExecutionContext, req: DownloadKnowledgeFilesRequest): Promise<DownloadKnowledgeFileResult[]>` | `knowledgeSpaceId, files`，files 非空；每项 `fileId` 必选 | 每项 `fileName/filePath`；`uuid` 不传自动生成 | `{ taskId, fileId, fileName, url }[]`；逐文件初始化并启动下载任务；歧义任务 / 缺 URL 为 PROTOCOL_ERROR；`await agents.downloadKnowledgeFiles({}, { knowledgeSpaceId, files: [{ fileId }] })` |

所有未标类型的请求字段均为 string，`pageNumber/pageSize` 为正安全整数，`isSyncDisk` 为 boolean，`files` 为对象数组。productType 默认 `AIAgentProducts`。HTTP 返回结果有 requestId 的，记录 requestId 即可，不记录凭证、签名 URL 或正文。下载方法生成链接，不自动将字节保存到本机。

### 8.2 数据结构

| 类型 | 字段与类型 |
| --- | --- |
| `WyDrive` | string：`wyDriveId, createdTime, regionId, name, ownerId, status, botId, botIcon`；number：`totalSize, usedSize`（字节）；boolean：`deletable, enableAutoSync` |
| `WyDriveFile` | string：`fileId, fileName, path, fileType, status, fileFormatIconUrl, gmtCreate, gmtModified, eTag, parentFileId, parentFileName, creator`；number：`size`（字节）；boolean：`supportPreview`；`tags: { value, desc, style, type }[]` |
| `DownloadUrlInfo` | `url/expireTime/fileName: string; size: number`；当前 HTTP 结果额外有 requestId；expireTime 按服务返回格式处理 |
| `KnowledgeSpace` | `spaceId/spaceName/regionId/wyDriveId: string` |
| `KnowledgeFile` | `id/fileSize: number`；string：`fileId, fileName, fileType, fileIconUrl, fileMd5, categoryId, gmtCreated, gmtModified`；`failReason?, bailianFileId?, gmtCompleted?` 为可选 string；status 见下文 |
| `DownloadKnowledgeFileResult` | `taskId/fileId/fileName/url: string` |

KnowledgeFile.status 为 `INIT/PENDING/UPLOADED/PARSED/INDEXING/COMPLETED/PARSE_FAILED/INDEX_FAILED/FAILED`。解析失败时展示 failReason；COMPLETED 表示向量化完成。当前新版 AgentManager 不提供知识库上传 / 删除、云盘创建、把 OSS URL 加到旧 JVS 会话或旧 JVS 消息同步状态查询。

```ts
const drives = await agents.describeWyDrives({});
const drive = drives.drives[0];
if (drive) {
  const files = await agents.describeWyDriveFiles({}, {
    regionId: drive.regionId, wyDriveId: drive.wyDriveId,
    limit: 20,
  });
  const file = files.items.find(f => f.fileType === 'file');
  if (file) {
    const access = await agents.getDownloadUrl({}, {
      regionId: drive.regionId, wyDriveId: drive.wyDriveId, fileId: file.fileId,
    });
    // 将 access 交给应用下载组件；链接过期后重新请求。
  }
}
```

## 9. Skill、Credit 与 Model 复用接口

Skill、Model、ASP 保持 V1 Node 的公开参数与数据结构，不使用新版 Snapshot / writeVersion。独立 CreditManager 收紧作用域校验并调整套餐查询 fillAgent 默认值；保留 V1 可选参数/default 的兼容积分入口现位于 RuntimeManager。云服务权限和目标业务 ID 必须由接入方确认，SDK 不从新版 Agent 名称、UUID 或角色推导云端 Provider / Platform。

### 9.1 SkillManager

```ts
const skills = await client.buildSkillManager({});
```

| 签名 | 参数必选 / 可选 | 返回与前置条件 / 错误 | 示例 |
| --- | --- | --- | --- |
| `listCategories(ctx: ExecutionContext, req?: ListCategoriesRequest): Promise<Page<SkillCategory>>` | req 当前无字段 | `{ categoryId, categoryName }[]`；需用户登录与服务权限；云 API 错误 | `await skills.listCategories({})` |
| `listInstalledSkills(ctx: ExecutionContext, req: ListInstalledSkillsRequest & ListOptions): Promise<Page<InstalledSkill>>` | `runtimeId` 优先，或旧 `desktopID`，至少一个；可选 `categoryID/skillName` | 已安装列表；缺目标普通 Error，云 API 错误。这里 runtimeId 是旧公开字段名，传云技能服务确认的桌面 / 身份资源 ID | `await skills.listInstalledSkills({}, { runtimeId: skillTargetId })` |
| `setSkillEnabled(ctx: ExecutionContext, req: SetSkillEnabledRequest): Promise<OperationTask[]>` | `skillNames: string[]` 非空、`enabled: boolean` 必选；runtimeId/desktopID 可选，推荐明确目标 | 提交后任务等待默认 60 秒，取 ctx.timeout 与 60 秒的较小值，提交 HTTP 耗时另计；缺技能普通 Error、任务 / 云 API 错误；没有自动重放写入 | `await skills.setSkillEnabled({}, { runtimeId: skillTargetId, skillNames: [skillName], enabled: true })` |
| `listAgentAuthedSkills(ctx: ExecutionContext, req: ListAgentAuthedSkillsRequest & ListOptions): Promise<Page<AgentAuthedSkill>>` | runtimeId 必选；agentPlatform/agentProvider 可选 string | `{ skills: AgentAuthedSkill[], totalCount }`；缺目标普通 Error、云 API 错误 | `await skills.listAgentAuthedSkills({}, { runtimeId: skillTargetId, agentProvider, agentPlatform })` |
| `entInstallSkills(ctx: ExecutionContext, req: EntInstallSkillsRequest): Promise<OperationTask[]>` | runtimeId、非空 `skillIds: string[]` 必选；agentProvider/agentPlatform 可选 | 安装任务最终结果；等待机制同上；参数、权限、任务错误 | `await skills.entInstallSkills({}, { runtimeId: skillTargetId, skillIds: [skillId], agentProvider, agentPlatform })` |
| `entUninstallSkills(ctx: ExecutionContext, req: EntUninstallSkillsRequest): Promise<OperationTask[]>` | runtimeId、非空 `skillInfos: { skillId: string; skillName: string }[]` 必选；agentProvider/agentPlatform 可选 | 卸载任务最终结果；参数、权限、任务错误 | `await skills.entUninstallSkills({}, { runtimeId: skillTargetId, skillInfos: [{ skillId, skillName }], agentProvider, agentPlatform })` |

任务轮询对已验证的预发 POP 元数据差异做只读兼容：非空且至多 100 个真实任务 ID 的批量读取
返回 HTTP 400 / `Missing.TaskIds` 时，改用同凭据、同端点的 `GetOperationTask` 逐一查询并核对原 ID。
其他错误不触发此兼容；不会重放安装、卸载或启停技能请求。超时后仍须保存异常中的 `taskIds`，按原任务恢复查询。

当前 Node SkillManager 方法不接收 `...WithAsync`。`listSkills` 是 private 方法，即使 `ListSkillsRequest` 类型导出，也不能作为公开接口调用。

已安装列表、获权列表、安装、卸载、启停请求均支持可选 `subAgentProvider`，例如 `MindAgent`。
它表示桌面内原生技能 owner，与云产品的 `agentProvider: 'AgenticComputer'` 分开传递；SDK 不推断或覆盖服务端默认值。
旧调用省略该字段时保持原请求和默认行为。测试 MindAgent 桌面应显式指定此字段，并按同一 owner 读回状态。

runtimeId/desktopID 优先级、授权技能的 runtimeId、安装 / 卸载的 agentProvider/agentPlatform 在 V1 Node 中已存在，不是本次新增。任务超时为带 code/taskIds/completedTasks 的 TaskWaitTimeoutError，取消等待为 AbortError、不携带这些任务信息；两者均不取消服务端任务。该超时类没有根包具名导出，不通过不存在的具名导入判断它。

| 返回类型 | 字段 |
| --- | --- |
| `OperationTask` | string：`taskId, skillId, operationType, operationStatus, errorMsg, gmtComplete, skillName`；逐任务检查 operationStatus / errorMsg，Promise 成功返回不代表每项成功 |
| `InstalledSkill` | string：`skillId, skillName, slug, version, displayName, description, skillSummary, skillIcon, skillIconUrl, categoryId, categoryName, gmtInstalled, operationStatus, operationType, supplierType, author, sourceMarket, sourceLink, gmtCreated, taskId`；boolean：`userEnabled, adminEnabled, autoInstall`；`tags/supportOSList: SkillTag[]` |
| `AgentAuthedSkill` | 以上常用技能信息；另有 `channel/categoryIcon/identityResourceId: string`、`installed: boolean`、`supportOSList: string[]`、`triggerWords: string[]`、`tags: SkillTag[]`；授权不等于已安装 |
| `SkillTag` | `tagId/tagValue: string; tagType?: string` |

这些返回属性与 V1 Node 声明一致；属性存在不保证有效业务内容，缺失内容可被转换为 `''/false/[]`。不要把 Go 资料中的“非必填”误写成当前 Node 属性可选性变化。

### 9.2 CreditManager

```ts
const credit = await client.buildCreditManager({});
```

| 签名 | 参数 | 返回 / 错误 / 示例 |
| --- | --- | --- |
| `describeCreditPackageAgents(ctx: ExecutionContext, req: CreditPackageQuery & ListOptions): Promise<Page<CreditPackageAgent>>` | `agentType: string`、非空 `agentIds: string[]` **必选**；fillAgent 可选 boolean，默认 true；ID 为计费服务确认的实例 ID | 套餐数组；缺作用域普通 Error，云 API 错误；`await credit.describeCreditPackageAgents({}, { agentType: billingAgentType, agentIds: [billingAgentId] })` |
| `describeCreditUsageInfo(ctx: ExecutionContext, req: DescribeCreditUsageInfoRequest): Promise<CreditUsageInfo>` | `usageType` 实际必选，只有 `'User'/'Agent'`；Agent 模式需非空 agentIds；fillAgent 可选、默认 false；User 模式不向 POP 发送 agentIds/fillAgent | `{ usageInfoList: { usageInfoKey, usageInfo }[] }`；非法作用域普通 Error、云 API 错误；`await credit.describeCreditUsageInfo({}, { usageType: 'User' })` |

`CreditPackageAgent` 字段为 `agentId/usedCredit/totalCredit/expiredTime: string`。`CreditUsageData` 共有 number 字段 `totalUsedCredit/dayUsedCredit/weekUsedCredit/periodTotalCredit/periodUsedCredit`；Agent 可选 `totalCredit/warnPercent`；User 可选 `currentRemainCredit/remainCredit/currentTotalCredit/currentUsedCredit`、`currentInstanceId: string`、`creditTrendList: { usedCredit: number; timePoint: string }[]`。返回模型及积分换算与 V1 Node 相同，周期字段不再次除以 100000。V1、V3 Node 的公开请求均用 agentIds/fillAgent，内部才映射为 POP InstanceIds/FillInstance；历史文档中的 instanceIds/agentType 用量请求字段为陈旧描述，不是 V3 删除公开参数。新独立用量入口不接受小写或自定义 usageType。

## 10. AspManager：云桌面 / 云应用流化

ASP 是浏览器渲染能力，不能用它启动纯 Node 的桌面画面。接入前加载无影 WebSDK，准备可用资源、登录权限与浏览器 / 宿主支持。

CLI 可使用 asp open --desktop <id> --region <region> 启动本地浏览器宿主，再在浏览器中调用上述
统一 Client/AspManager。npm 制品包含 dist-browser；纯 Node 终端仍不渲染桌面。
传入 ExecutionContext.signal 取消尚在准备的 ASP 启动时，迟到的 WebSDK session 会停止而不再 start。
CLI 的登录态交接、profile 锁和生命周期边界见源码仓库 wuying-sdk-cli/README.md 的 ASP 章节。

| 签名 | 参数 / 前置条件 | 返回 / 错误 / 示例 |
| --- | --- | --- |
| `getAspStreamSession(): AspStreamSession \| null` | 无参数 | 当前会话或 null；`asp.getAspStreamSession()` |
| `startAspStream(ctx: ExecutionContext, req: StartAspStreamRequest): Promise<void>` | resourceId 必选；inline 需 containerElementId；其余见下表 | 启动流化；缺参数普通 Error，非浏览器 / 未加载 WebSDK / 服务异常；`await asp.startAspStream({}, { resourceId, containerElementId: 'desktop' })` |
| `stopAspStream(): Promise<void>` | 已创建会话可停止 | 停止渲染并释放资源；服务异常；`await asp.stopAspStream()` |

| StartAspStreamRequest 字段 | 类型 / 默认值 |
| --- | --- |
| `resourceId` | string，云桌面 / 应用资源 ID，必选 |
| `containerElementId` | string，inline 模式必选，实际 DOM 容器 ID |
| `streamType` | `AspStreamType.Desktop ('desktop') / Application ('application')`，默认 Desktop |
| `regionId` | string，默认 cn-shanghai；应与实际资源一致 |
| `openType` | inline / newTab，默认 inline |
| `containerUrl` | string，可选自定义容器页 URL |
| `width/height` | string，默认 100%，inline 使用 |

`AspStreamSession` 含 `id/streamType/status/resourceId/endUserId`，可选 `regionId/startTime/endTime/errorMessage`；startTime/endTime 为 Date。status 为 `creating/connecting/connected/disconnected/error`。高级输入控制、画质、文件传输和截图不属于上述精简 Manager 方法。

```ts
import { AspStreamType } from '@wuying-team/wuying-sdk';
// 页面中已存在 <div id="desktop"></div>，并已加载无影 WebSDK。
const asp = await client.buildAspManager({});
await asp.startAspStream({}, {
  resourceId, regionId,
  streamType: AspStreamType.Desktop,
  containerElementId: 'desktop',
  width: '100%', height: '600px',
});
// 页面卸载 / 用户停止时调用 await asp.stopAspStream()。
```

## 11. 错误处理与观察生命周期

### 11.1 新版 BusinessError

```ts
class BusinessError extends Error {
  code: BusinessErrorCode;
  outcome: 'not_started' | 'confirmed' | 'unknown';
  retryable: boolean;
  traceId?: string;
}
```

| code | 处理原则 |
| --- | --- |
| `INVALID_ARGUMENT` | 检查必选字段、未知字段、枚举、游标范围、Blob / 版本；不重试原参数 |
| `UNAUTHENTICATED` | 登录或换票失败；重新取得身份后创建 Client |
| `FORBIDDEN` | Runtime / 会话 / 附件不属于当前授权，或授权已变更 |
| `UNSUPPORTED` | 当前服务、Agent、资源 / 宿主能力不支持；不要伪造替代结果 |
| `SYNC_NOT_READY` | 必要目录、会话或配置尚未同步，或所选 Runtime 连接未就绪 |
| `STORAGE_UNAVAILABLE` | 本地存储缺失、失败、升级阻塞，或流消费缓冲超限；先恢复环境 / 消费能力 |
| `CURSOR_EXPIRED` | 投影代际变化，丢弃旧 cursor 从第一页读取 |
| `CONFLICT` | 版本 / 生命周期 / 已提交附件等冲突；读取最新状态再决定 |
| `NOT_FOUND` | 服务端实体不存在，或附件暂存 / 所有权未找到 |
| `RUNTIME_OFFLINE` | 只读 Gateway RPC 收到可信 Relay `PEER_OFFLINE` 时生成；scoped readiness 同时退休该精确连接及其就绪事实，后续读重新连接。普通连接失败仍可能为 SYNC_NOT_READY；unknown 或超时不能自行转换为离线 |
| `BUSINESS_REJECTED` | 服务端业务拒绝或 Agent Turn 执行失败 |
| `OUTCOME_UNKNOWN` | 写入结果未知；查询 / 观察后续状态，不立即重放 |
| `CANCELLED` | 本地调用 / 观察 / 流等待已取消；依据 outcome 判断是否可能已发出 |
| `TIMEOUT` | 本地等待超时；流等待超时仍可能有远端执行 |
| `PROTOCOL_ERROR` | 响应、身份、版本或关联数据不符合协议；记录错误码和关联标识 |
| `CLIENT_CLOSED` | Client 已关闭 / 登出；创建新身份上下文 |

上述是所有新版接口共用的错误集合，各方法表列出其额外常见条件，不承诺穷尽服务端拒绝原因。`not_started` 表示尚未开始业务写入，`confirmed` 表示已得到确定结果，`unknown` 表示可能已发出但最终结果未确认。取消 / 超时后也需看 outcome，不能一律展示成“发送失败”。当前跨重启的写入结果恢复能力受生产请求查询实现限制，SDK 不自动重放已记录请求正文。

scoped readiness 的只读 RPC 明确收到可信 Relay `PEER_OFFLINE` 后，立即沿用心跳的连接退休流程：
仅当失败请求的 Target 仍是当前精确连接且 SDK 未关闭时，退休该连接 scope 及相关就绪事实。
Runtime 授权目录、IM 持久历史和其他设备连接保持各自原有 owner；旧请求迟到不能退休替换后的连接。
本次读返回 `RUNTIME_OFFLINE / outcome=unknown / retryable=true`，不在内部重发。后续新读取会重新连接，
设备尚离线时仍可能得到 `SYNC_NOT_READY`；恢复后使用新的连接代际。并发写入继续保留原未知结果及
回执恢复语义，不能把该只读失败解释成“先前写入未执行”。legacy readiness 保留原心跳退休策略。

命令派发后若连接 scope 被退休、授权变化或 Client 关闭，等待以相应的 `FORBIDDEN` /
`CLIENT_CLOSED`（或无法重新核验时的 `OUTCOME_UNKNOWN`）结束，`outcome` 保持 `unknown`，
`retryable=false`，携带原命令 traceId。派发前的相同守卫仍为 `not_started`。原 pending 记录
不改为无副作用失败；重新获权后只能按原命令标识查询回执，不能据此再次发送命令正文。

明确收到 Relay `BUSY + acceptance=not_accepted + execution=not_started` 时，业务错误为 `SYNC_NOT_READY / outcome=not_started / retryable=true`；审批释放旧提交门禁，业务方可在重新核对当前授权和交互版本后明确发起新尝试。SDK 不自动重发审批或附件。失败回执的可选 `retryable` 会随原 operations 记录保留，旧记录缺失时仍按不可重试处理；使用 mutationId 的新尝试应使用新的标识，重复查询原标识不会重放。

内置 Relay 的新调用在本地未确认窗口或回包预算满时，也复用上述未受理错误映射；正常调用接口不变，但超载可能比旧版更早返回保护错误。已有重试信封若受理结果未知，不能因本地预算拒绝而重新认定为未执行。详见 [Node 中继独立预算说明](Node中继发送与回包独立预算-V1.0.md)。

真正 `unknown`、已受理或超时结果仍只查询原 operation / request，`unknown_or_expired` 不能当作未执行。imGroup 的查询失败只表示读取不可用，不改变原附件写入结果。同一 Client 内重连后的审批回执恢复要求当前授权有效且 tenant/user/runtime/installation 均一致，等待回执后再验证授权；写入仍要求完整 generation 隔离。附件已有前置副作用时，最终消息未受理不能把整项操作标记为无副作用失败。


```ts
try {
  await conversations.sendMessage({ timeout: 30000 }, { ...ref, text: '你好' });
} catch (error) {
  if (error instanceof BusinessError) {
    console.error({ code: error.code, outcome: error.outcome, traceId: error.traceId });
    if (error.outcome === 'unknown') {
      // 保留“确认中”状态，观察当前会话消息与 Turn；不要立即再次发送。
    }
  } else {
    // 初始化或兼容云接口也可能抛普通 Error / SDKError / APIError。
    console.error('调用失败');
  }
}
```

### 11.2 兼容云 API 错误

Skill / Credit / Model / ASP 及云 HTTP 除本地校验 Error 外，可能抛 `SDKError`、`NetworkError`、`TimeoutError`、`AuthError`、`PermissionError`、`RateLimitError`、`ServerError`、`APIError`。它们与新版 BusinessError 不同；根导出的旧业务错误名为 `LegacyBusinessError`，根 `ErrorCode` 是旧错误体系的字符串枚举（例如 NETWORK_ERROR、API_ERROR），新版错误字符串类型为 `BusinessErrorCode`。

旧 `SDKError` 提供 `code/message/cause?`；`LegacyBusinessError` 另有可选 businessCode，APIError 另有 `statusCode/rawBody/requestId?`，其 code 为旧枚举的 API_ERROR。不要把 rawBody 原样记入日志，不假设所有异常都有新版 outcome，也不要把全局 `isRetryable()` 的旧错误判定直接套到新版写操作。

FOTA 批准走单次资源写入错误合同：`RuntimeManager.approveFotaUpdate` 的传输/回执不确定性使用根导出的 `BusinessError.outcome`，不是以上旧错误重试判定。未知结果须保留原资源与请求观察，详见附录 A 的 FOTA 边界；普通云读取仍沿用各自旧合同。

### 11.3 释放观察句柄

```ts
const controller = new AbortController();
const subscription = await conversations.subscribeMessages(
  { signal: controller.signal }, ref,
  {
    onSnapshot: ({ data, projection }) => {
      for (const message of data.items) {
        // 以 messageId 替换显示项，按 blocks 渲染。
      }
      // projection.coverage 为 partial 时保留同步中 / 数据不完整提示。
    },
    onError: error => console.error({ code: error.code, traceId: error.traceId }),
  },
);
subscription.unsubscribe();
// 或 controller.abort()；两者均不取消远端 Turn。
```

## 12. 完整使用示例

### 12.1 新版会话：在已满足环境依赖的浏览器 / 渲染宿主中运行

以下 TypeScript 函数接收应用登录流程返回的 ClientOptions。它不是纯 Node 的开箱示例；运行前满足第 1 节环境与服务端条件。应用应在其登录完成后调用 `runConversation(loginOptions)`。

```ts
import { Client, BusinessError } from '@wuying-team/wuying-sdk';
import type { ClientOptions, ConversationRef } from '@wuying-team/wuying-sdk';

export async function runConversation(loginOptions: ClientOptions): Promise<void> {
  const client = Client.create(loginOptions, { clientId: 'my-app' });
  try {
    const runtimesAPI = await client.buildRuntimeManager({});
const agents = await client.buildAgentManager({});
    const conversations = await client.buildConversationManager({});
    const runtimes = await runtimesAPI.listRuntimes({});
    const runtime = runtimes.items[0];
    if (!runtime) throw new Error('没有授权设备');

    const catalog = await agents.listAgents({}, { runtimeId: runtime.runtimeId });
    const agent = catalog.items.find(a => a.enabled && a.availability === 'available');
    if (!agent) throw new Error('没有已确认可用的 Agent');

    const modelSnapshot = await agents.listAgentModels({}, {
      runtimeId: agent.runtimeId, agentId: agent.agentId,
    });
    const model = modelSnapshot.items.find(m => m.available);
    const ref: ConversationRef = await conversations.createConversation({}, {
      runtimeId: agent.runtimeId,
      agentId: agent.agentId,
      mode: 'single',
      name: 'SDK 示例会话',
      ...(model ? { config: { modelId: model.modelId, permissionPreset: 'ask' as const } } : {}),
    });

    const stream = conversations.sendMessageStream({ timeout: 600000 }, {
      ...ref, text: '请介绍你的能力',
    });
    const accepted = await stream.accepted;
    console.log({ messageId: accepted.messageId, turnId: accepted.turnId });

    for await (const chunk of stream) {
      if (chunk.kind === 'message') {
        const text = chunk.message.blocks
          .filter(b => b.kind === 'text')
          .map(b => b.kind === 'text' ? b.text : '')
          .join('');
        // 这里打印累计消息快照；实际 UI 用 messageId 替换，而不是追加。
        console.log({ messageId: chunk.message.messageId, text });
      }
    }
    const turn = await stream.result;
    console.log({ turnId: turn.turnId, state: turn.state });
  } catch (error) {
    if (error instanceof BusinessError) {
      console.error({ code: error.code, outcome: error.outcome, traceId: error.traceId });
    }
    throw error;
  } finally {
    await client.close();
  }
}
```

### 12.2 原生 Node：独立云 HTTP 查询

以下为可保存为 `.mjs` 的只读查询示例。运行前通过应用环境提供授权码与匹配的 ClientId；不向代码填入凭证。它不启用新会话消息连接或声明 Node 持久化支持。

```js
import { Client } from '@wuying-team/wuying-sdk';

const authCode = process.env.WUYING_AUTH_CODE;
const clientId = process.env.WUYING_CLIENT_ID;
if (!authCode || !clientId) {
  throw new Error('请提供 WUYING_AUTH_CODE 与 WUYING_CLIENT_ID');
}

const client = Client.create({ authCode }, { clientId });
try {
  const credit = await client.buildCreditManager({});
  const usage = await credit.describeCreditUsageInfo({}, { usageType: 'User' });
  console.log(usage.usageInfoList.map(item => ({
    key: item.usageInfoKey,
    used: item.usageInfo.totalUsedCredit,
    periodUsed: item.usageInfo.periodUsedCredit,
  })));

  const runtimesAPI = await client.buildRuntimeManager({});
const agents = await client.buildAgentManager({});
  const result = await agents.describeWyDrives({});
  console.log(result.items.map(drive => ({
    id: drive.wyDriveId, name: drive.name, region: drive.regionId,
  })));
} finally {
  await client.close();
}
```

## 13. FAQ 与接入检查

| 问题 | 说明 |
| --- | --- |
| build Manager 成功，为什么业务查询失败？ | 构建是轻量入口；实际查询才鉴权、连接、读存储，检查第 1 节环境和错误码 |
| list 返回空，能否当作没有消息 / 会话？ | 先看 coverage；partial 与尚未同步的 undefined 不证明远端不存在 |
| 不传 runtimeId 能否拉取所有设备的最新会话？ | 不会。它仅查询当前账号缓存；需要最新数据时显式选择并连接 Runtime |
| `state: unknown` 能否当作设备离线？ | 不能；目录未装配明确在线事实时会返回 unknown |
| 如何设置模型？ | 使用 Agent 模型目录返回的 modelId，通过 Conversation 或 Member 配置选择模型 |
| 写配置返回成功，是否立即生效？ | 返回证明命令结果，不证明 provider 已应用；观察 desired/applied/application |
| AbortSignal 或 break 能停止 Agent 吗？ | 仅停止本地等待；远端取消需 cancelTurn/stream.cancel 并观察结果 |
| 能否重试未知发送结果？ | 不直接重发。首次发送前保存可选 clientCommandId 与原会话作用域，再用 getCommandReceipt / subscribeCommandReceipt 对账；没有回执不能推断未执行。Node 的临时 fake-indexeddb 不提供跨进程操作日志恢复 |
| Skill 安装成功是否自动成为会话 Resource？ | 不会；Resource catalog/selection 当前生产未支持 |
| cloud fileId 能否作为附件 ID？ | 不能；会话附件通过 stageAttachment 取得，历史附件使用消息 Block 的 attachmentId |
| Node 中加 fake-indexeddb 后是否具备可靠持久化？ | 不具备跨进程持久化；还需检查 WebSocket、crypto 和服务链路，不能据此宣布生产 Node 全链路可用 |
| loginRegionId 是否填所选设备地域？ | 使用本次登录流程确认的登录服务地域；设备 / Runtime 地域不代替登录地域，缺省不猜测 |
| 新登录态换票和目录查询成功，是否表示原 NOT_LOGIN 已修复？ | 只覆盖该身份和请求链路；原异常未稳定复现，真实 Gateway 后续业务仍需单独验证 |

## 附录 A. 已退休入口与迁移边界

旧 OpenIM、Session/SingleAgent 与 Legacy Manager 已删除，属于不兼容变更。旧群 ID 不转换成新版 Conversation ID；归档不是解散。迁移背景见源码仓库 [OpenIM 退役说明](JS-OpenIM退役与迁移.md)，不随对客包附带。

| 入口 / 旧内容 | 当前状态与迁移建议 |
| --- | --- |
| Legacy / SingleAgent 类及 build 工厂 | 已删除，改为明确选择 Runtime/Agent 后使用新版 Manager |
| Session / LegacyMessage / LegacyConversationRef 与旧 Session 方法 | 不再导出，不提供旧群解散、合并消息或自动欢迎语的伪兼容 |
| imClient、全局 subscribeEvent/listSubscriptions、事件过滤器 | 已删除；使用各新版 observe 方法及其退订句柄 |
| ListAgentsOld、旧云实例资料/FOTA/场景 URL | 改用 RuntimeManager.listRuntimes 返回 Runtime 分页列表，保留每项 state；旧列表筛选、分页、FOTA 参数不再公开。资料/FOTA/场景操作仍由 RuntimeManager 提供，云状态不替代 IM 在线状态 |
| 旧积分可选参数/default | RuntimeManager.describeCreditPackageAgents/describeCreditUsageInfo 保留；独立 CreditManager 的严格作用域要求仍适用 |
| Client.resetInstance/getAuthCodeCredential | 仍为高级集成/测试入口；resetInstance 不负责释放资源，应先关闭现有 Client |
| LegacyBusinessError | 仅保留为 CloudBusinessError 的兼容别名，与退休 IM Manager 无关 |

新版 ConversationRef 的 ID 原样传递。RuntimeManager 的 FOTA / 资料 / 场景 URL 使用云 API 返回的实际 resourceId、地域与平台信息，不从新版 AgentRef 推断。

`RuntimeManager.approveFotaUpdate` 对原 resourceId、appVersion、uuid、targetStatus、regionId 的参数与 void 签名不变；Uuid 是客户端设备标识，不是幂等键。此写操作只提交一次，不使用通用 maxRetries 重试，也不自动跟随 HTTP 重定向。调用级别复用既有 resourceOperations 传输保护；同一 sales 客户端的普通读取不因此切换策略。已派发后的重定向、断连、超时、5xx、408、无法解析或缺少原 RequestId 的响应返回 `outcome: unknown`、`retryable: false`，不得因换 UUID 或重建 Client 重投。仅 HTTP4xx（排除408/429）、原 Code 精确为 InvalidParameter / MissingParameter / Forbidden / Unauthorized / NOT_LOGIN 之一，且含安全原 RequestId 时才为 confirmed；其他4xx、未知 Code 或缺失/不安全回执也为 unknown。仅此 FOTA 资源写入使用严格 UTF-8 解码，损坏字节不能被 replacement 解码合成为新回执；合法 UTF-8 的 U+FFFD 字符仍按原 Unicode 回执处理，其他读取/资源方法的解码政策不变。成功与拒绝都要求 RequestId 非空、UTF-8 不超过512字节、无 Unicode 控制字符且不回显当前 LoginToken/SessionId，原 Unicode 值保持不变。调用前已取消为 not_started；其他认证等待错误仍由原凭据 owner 返回，不伪造传输或受理事实。void 成功只代表原批准回执，不能代替独立查询原桌面的安装版本/Running/readiness，也不自动授权销毁或解锁资源。本次传输/回执错误使用固定消息，不带远端正文或凭据。SDK 不创建升级状态库或自动恢复任务。

旧模块结构和背景参考位于源码仓库，**不随本交付包附带**：`packages/js-sdk/无影SDK_NodeJS使用文档.md`，以及 `docs/design/client.md`、`docs/design/manager/` 和 `docs/design/model/` 下的 Client、请求与响应、Skill、Model、ASP、Agent、Session、消息、积分说明。这些参考包含旧版本 / Go 说明，与当前 Node 实现有差异；本文主接口不依赖阅读旧资料，签名和支持范围以本文及当前公开声明为准。

## 附录 B. 文档维护约定

### 中继时间诊断（2026-10-21）

根 Client 默认通过配置的 logger（默认 `console.debug`）输出 `mindcenter.relay_timing` 白名单元数据。设置 `relayRequestDiagnostics: false` 可在创建 Client 时关闭该逐请求诊断，不影响发送及其他错误诊断；修改该策略须先关闭现有单例。启用时 Web 复测可打开 DevTools 的 Verbose/Debug 和 Preserve log，Node 接入方可收集相应输出。内部 `advanced.relayDiagnostics` 仅是内部集成注入点，不是根包的公开构造参数。

同一次发送按 `requestId + sessionId + clientInstanceId + attempt` 检索：`created`（进入中继创建流程）→ `enqueued`（进入原写队列）→ `write_started`（实际调用socket send前）→ `write_finished`（写返回或失败）。显式 Retry 不改原请求ID、issuedAt或数据，但产生新 attempt。`not_enqueued / dropped_before_write` 区分未入队与排队后尚未写出的失败。诊断不增加自动重试。

`atMs/createdAtMs` 为本机墙钟，`elapsedUs` 为创建后单调耗时；排队时间由 write_started 和 enqueued 的 elapsedUs 相减，写调用时间由 write_finished 和 write_started 相减。`issuedAtMs` 是协议时间，不是网络发出时间。`writeBoundary=api_return` 只证明同步send API返回，浏览器仍可能缓冲；`async_completion` 只证明适配器Promise完成，两者都不是IM受理或目标收到的证据。`failed=true` 也不能证明IM未收到。

新版IM Gateway的 `relay request timing` 含 `frameReadAtMs / handlerStartedAtMs / handlerFinishedAtMs` 和前序处理耗时，通过 requestId/sessionId 对齐。跨机墙钟比较必须考虑时钟偏差；用户点击到中继创建之前、目标业务处理和UI渲染仍需业务侧日志，不在本次采样范围。

每个Client使用128条有界日志缓冲，每轮最多输出16条；回调不在发送栈内执行，异常被隔离，队列满只丢日志并累计 `droppedEvents`。JS日志输出仍共享事件循环，必须采用非阻塞出口，不能把同步重计算/死循环放进日志函数。Close不等诊断排空；缺日志不能证明没发。日志不含Token、data、完整帧或错误正文。不修改消息发送机制、群同步、热点Ready和老IM链路。本轮本地验证不替代配套Gateway发版后的真实端到端复测。

每次新增、修改或移除公开接口时，同时更新签名、字段必选性、返回类型、错误、前置条件、能力状态与示例。不得把规划接口、private 方法或内部集成注入方式标成公开可用；不得将类型存在、mock 通过或打包成功等同于真实服务 / Node 全链路通过。

当前维护源位于源码仓库 `wuying-sdk-nodejs/src/`，并非本交付包附带文件：`client.ts`、`index.ts`、`model/{business,web-workspace}.ts`、`manager/{agent-manager,conversation-manager,attachment-manager,workspace-manager,runtime-manager}.ts`、`internal/service/business/`、`internal/integrate/gateway/production-integration.ts`、`internal/storage/business-database.ts`、`internal/auth/business-authentication.ts` 和 `internal/service/cloud-resources.ts`；旧 manager/legacy 目录已删除。历史核验路径与行号只属于当时快照。

文档静态核验与离线包消费检查不等于真实服务验收。开发阶段已在新登录态下完成 IM 凭证兑换和授权 Runtime 目录查询，未在交付资料中附带真实身份、设备、请求标识或凭证。原 `NOT_LOGIN` 异常未稳定复现；不能据此宣称原线上异常已修复。真实 Gateway 的 Agent / Model 查询、会话创建、消息、审批、附件和长时恢复需在对应部署中继续验证，具体来源与边界见核验记录。

| 日期 | 变更 |
| --- | --- |
| 2026-10-09 | 建立 V3 独立维护文档；逐调用链复核校验、默认值、返回组装与生产支持，区分类型契约和当前实现；以 V1 Node 基线校正迁移接口与旧文档误差 |
| 2026-10-14 | 对齐唯一根入口和 Legacy 类型别名；更新重组后的维护路径；说明可选登录地域透传、历史测试来源和真实 Gateway 业务验证边界 |
| 2026-10-16 | 合并后修正已退休 OpenIM/Session/Legacy 导出及配置，说明 RuntimeManager 和新增 Web API 文档待同步边界；未据此声明本轮验证通过 |

## 引用云文件作为会话附件

`AttachmentManager.attachCloudFile(ctx, {runtimeId, conversationId, clientCommandId, file: {regionId, driveId, fileId, storageEnvironment?}})` 导入当前会话关联云盘中已完成上传的普通文件，返回 `Attachment`：`{attachmentId,name,mime,size,kind?}`。size 为十进制字符串，kind 缺失时不推测类型。返回后可将 attachmentId 传给同会话的 sendMessage。

调用方在第一次调用前生成并保存 UUID 格式的 clientCommandId、完整会话作用域和文件引用。结果未知时，由调用方使用同一请求再次调用 attachCloudFile。Gateway 在导入前查询原持久回执，已完成则返回原 attachmentId；同一标识换文件、会话绑定或存储环境会冲突。SDK 每次只发起一次导入请求，不自动循环重试、不重新上传文件或发送消息。 导入标识不用于 getCommandReceipt；消息发送是独立操作，使用发送请求自身的标识查询消息回执。旧的 attachImGroupFile / getImGroupAttachmentOperation 和专用 IM 请求/回执类型不再公开。

文件引用只接受 regionId / driveId / fileId，以及可选 online/pre 存储环境；不能传 URL、Blob、客户端文件元数据或身份覆盖字段。Gateway 继续重新鉴权、核对实际文件并物化附件；SDK 不接管云端上传任务。本入口只支持当前会话关联云盘中的已完成普通文件，1..10MiB；不支持任意个人盘、知识库、文件夹或 URL。需 Gateway 声明原有附件导入能力，未声明时返回 UNSUPPORTED。

`prepareConversationAttachmentTarget` 仍是独立上传集成使用的会话存储准备接口，不是 attachCloudFile 的新参数或新的授权来源。刷新或重建 Client 后，使用原请求再次调用 attachCloudFile 可恢复并重新核对附件归属。

2026-10-20：ready 结果可选 `kind: 'image' | 'text' | 'file' | 'folder'`，来自 Gateway 正式记录，旧响应省略时继续接受。SDK 保留 imGroup 和 draft commit 回执中的 kind/name/mime/size，并从同 scope、已证明归属的正式附件副本读取刷新后的展示字段；不按扩展名推断 kind。回执仍最多128条、10分钟，成功接受后释放，不保存路径/内容/URL。`sendMessage` 的 canonical `inputParts` 使用正式 ID 和这些展示字段，执行 content 沿用现有 prepare；缺少权威 kind 的旧 Gateway/旧副本不伪造分类，完整卡片需更新 Gateway 或恢复完整正式记录。未知发送沿既有 mutation 回执查询恢复，不重新 prepare 或重放同一操作，避免元数据晚到改变原始输入身份。

Web通用边界5文件、每文件1..10MiB；文本附件同时限制128Ki字符与UTF-8字节。现有ComposerCapabilities附件coverage可能partial，表示收件者额外限制未声明，不表示新入口可使用旧remote staging。客户端须遵守所有已声明数量/大小/MIME限制，并在接入权威MIME返回后复验。Gateway正式prepare/send仍是执行可用性的最终裁决；不将partial伪标complete。

新方法不改变旧stageAttachment/stageDraftAttachment/commit/discard语义。知识空间/其他个人云盘转存、文件夹、任意URL和虚拟AGMessage群不支持。局部取消/timeout不能撤回已发送接入命令；保存原请求，通过 attachCloudFile 恢复，不自动重发消息。真实云CORS、部署身份授权、模型/Agent文件读取仍需环境联调，本地测试只证明合同与失败边界。

取消边界（2026-10-19修正）：已取消或在Runtime就绪等待阶段取消/超时的请求不会派发新入站操作；prepare/attach开始后，本地取消、超时或关闭返回outcome=unknown，不能推断无副作用。query仅查询收据。

### Web storage routing update (2026-10-20)

The internal storage-context reader and `prepareConversationAttachmentTarget` accept ready responses without `storageEnvironment`. The optional online/pre field is advisory, not an authorization requirement. Present malformed values still fail decoding. Existing unavailable responses remain supported. User, runtime, conversation, credential-generation and cancellation checks remain intact. Old SDKs require upgrading before consuming ready responses without this field.

`attachCloudFile` accepts optional `file.storageEnvironment: 'online' | 'pre'`. Web supplies the environment used for upload/selection; recovery calls must retain it. Only this enum is accepted, never a URL or endpoint. Gateway maps it to fixed storage endpoints and independently verifies the current user, group, drive and file. Omission retains the legacy verified process route. Backend wire requests and omitted-route receipts are unchanged; public callers use attachCloudFile. Explicit environments are distinct receipt coordinates: changing pre/online/omitted with the same operation ID conflicts. Pending legacy drafts may need re-selection with a new operation ID; never automatically resend the message. Old Gateways reject the new field; SDK does not retry by silently removing it.

2026-10-23：新增根入口 `MessageCompletion` 与 `ConversationManager.sendMessageAndWait`。复用已有发送、同步、恢复与终态 owner，不新增协议或副本事实；完整用法见 [新版交互接入](JS-新版交互接入.md)。

### 大账号显式全量模式（2026-10-29）

仅当显式选择 `waitForAllGroups: true` 或全量目录路径时，SDK以每页50群沿游标读到结束；每20页让出事件循环后继续，不再因超过1000群而反复从第一页开始。循环游标、关闭或连接换代仍中止不完整扫描，保留此前完整目录。默认热点5群、首群Ready与其他群按需同步策略不变。


### IM 会话定位、离线只读历史与 AG 在线状态

`ConversationManager.resolveConversationRead(ctx, { conversationId, runtimeId? })` 通过增量 `resolve_virtual_group_v1` 定位当前登录人类 OWNER 有效权限内的群。业务 CID 唯一时忽略 Runtime 提示；多个不同群时才使用该 Runtime 对应的 AG UserID 消歧，仍不唯一返回 `CONFLICT`。返回真实 `groupId`、`controllerUserId`、`membershipGeneration` 与可唯一反查的 `runtimeId`。此调用不连接 AG 会话、不切换执行目标。

`listConversationHistory(ctx, { conversationId, runtimeId?, groupId?, cursor?, limit? })` 和 `subscribeConversationHistory(ctx, req, observer)` 独立读取 IM 持久化历史，AG 离线亦可使用。`groupId` 必须匹配已解析绑定。SDK 固定一次读取的 IM 快照水位，完整保留该群成员、消息、删除、工具过程及分块事实，再对可见消息分页；后续页复用群映射并重新鉴权。返回 `data.items` 为消息页，同时提供只读 `conversation? / members / turnItems / turns / activities / presentations`。`projection.controlReady=false`，可读 ready 不授予发送、配置、成员管理或执行权限。查询不推进 durable inbox/appliedSeq，不改变旧的 `listMessages / subscribeMessages` 语义。

读取缓存仅存在当前登录和消息连接内，最多 4 群、64 MiB 估算内存（包括未发布草稿与保留快照）；每群最多保留 2 个旧完整快照及当前快照，显示游标绑定其具体快照水位。超出快照数量、内存预算或群缓存被淘汰后，旧游标明确返回 `CURSOR_EXPIRED`，不会成功读取另一快照。单次读取最多 256 页/10 秒，超过预算明确返回 retryable `SYNC_NOT_READY`，不把半份历史当完整结果；后续重试可继续内部未完成快照。若冻结水位落在 outbox 分块中间，不发布半个业务事实；下一次重试从已验证连续位置继续，重新取得较新的完整水位，待分块齐全才发布。普通非业务 JSON 记录只推进读取序号，不进入 outbox 解码。撤权、成员代际变化、账号/消息连接结束均阻止旧缓存返回。历史观察只响应已有 IM 群更新事件，100 ms 合并，无正文定时轮询。旧服务端的成员可见目录不能证明 OWNER，缺少增量定位能力时明确返回 `UNSUPPORTED`，不回退弱化权限；旧 SDK 和旧接口语义保留。

`RuntimeManager.listRuntimes / subscribeRuntimes` 的 `Runtime.state` 在 scoped Web 集成中接入 IM `presence_get`，表示 AG Ready 中继连接的 `online / offline / unknown`，不是云电脑资源运行状态。最多监测 1000 个已授权且可唯一映射的 AG，单批最多 100、每 5 秒一次单轮在途查询。每轮最多 32 次真实控制查询、最多 2 个未结束请求；4 秒只结束本轮状态观察，实际未结束请求仍占许可，绝不跨轮堆积。仅 `FORBIDDEN` 批次可二分隔离旧身份；存储、网络、超时、协议失败不拆分，失败目标为 `unknown`，健康批次独立发布。事实使用本地单调请求耗时折算本地到期，最多 12 秒有效，不比较服务器与客户端墙上时钟；旧目录、登录主体、消息连接或控制代际回执不回写，查询失败或事实过期为 `unknown`。元数据无正文日志，不自动打开 AG 业务会话。这里的 online 只表示 IM 当前可路由的已注册 relay 会话及有效租约/节点，不表示业务正在执行、同步 handler 可用或资源空闲；既有 Runtime 能力仍按自己的就绪依据判断。

`SidebarGroup.runtimeId` 仍表示提供分页目录的 Runtime，不能作为“按电脑”分组的 AG presence 身份。电脑分组增量透传原生 `environmentId? / environmentType?` 展示元数据；接入方须在当前已授权环境/Runtime 目录中按明确环境 ID 唯一映射后查询 presence。缺失、重名或无映射显示 `unknown`，不按展示名猜测，也不因此赋予执行路由。

工作空间列表与创建通过 `const workspaces = await client.buildWorkspaceManager(ctx)` 调用；AttachmentManager 只负责会话附件与草稿附件，不能调用工作空间方法。

## 工作空间入口（WorkspaceManager）

`client.buildWorkspaceManager(ctx)` 返回 WorkspaceManager，提供 `listWorkspaces(ctx, { runtimeId, limit?, cursor?, parentWorkspaceId? })` 和 `createWorkspace(ctx, { runtimeId, name })`。列表沿用 items / nextCursor 分页；不包含附件上传接口。


JS业务传输的心跳失败仅对可信RelayError的RESPONSE_TIMEOUT、ACCEPT_TIMEOUT、BUSY、REQUEST_IN_PROGRESS保留仍相同的原Target，以便原命令继续只读对账；不立即重试、不把这些错误更新为健康成功，也不续期或增加授权事实。REQUEST_IN_PROGRESS表示本次收到的结构化Relay错误类别；仅凭该码不推断peer健康、原ping正在执行或服务端为什么返回此码。明确PEER_OFFLINE、授权错误、控制连接关闭/降级与其他未分类错误仍沿原连接退役规则，旧ping回调不能退役替换后的连接。该策略仅属于JS ProductionIntegration；Gateway架构第31篇记录的Go控制端15秒ping/10秒关闭策略保持原样。新增诊断每Client最多120条，只有Runtime、ping requestId、错误类别、retain/retire与非凭据连接代际；没有正文、持久状态或新增SLS投递。

控制中继断线后的 ready 等待绑定当前 welcome，而非首次连接已完成的 Promise。后续同 Client/Manager 的中继调用会等待原 transport 完成重连鉴权；并发等待不新建第二条中继。旧 scope 在断线时仍撤销，跨越该撤销的旧请求可能 fail closed；本修复不盲重试 FORBIDDEN、不重发旧写、不改写已有 unknown。调用方取消只结束本等待，Client.close 则停止连接并拒绝等待者。这里修复的是等待契约，不承诺断线永不失败或服务端已执行请求可自动重放。

中继内部现支持自动协商 `memory_wait_v1`，业务接口签名不变。非持久化离线等待、回包恢复与兼容边界见 [Node 中继内存投递接入与验证 V1.0](./Node中继内存投递接入与验证-V1.0.md)。

AG 消息传输现支持自动协商单条 256 KiB（`dataLimitMode: "256k_v1"`）、流式有序合批（`streamBatchMode: "ordered_v1"`）、网关平滑排空错峰重连（`drainMode: "v1"` 与 WS `1001`）、流尾静默探测补拉及老网关 0ms 同连接降级，公开业务接口签名不变；详情见 [AG 消息 256 KiB 扩容与传输优化接入指南 V1](./AG消息256KiB扩容与传输优化接入指南-V1.md)。

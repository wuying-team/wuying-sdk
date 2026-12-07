# 13 Node.js SDK API 定义：初始化、Agent 与 Conversation

> 版本：v0.1 评审稿，2026-09-13。受众：SDK 调用方、集成同事及实现者。本文定义目标公开 API，不是当前 npm 包可用性声明；实现必须遵守本文已确认部分。内部调用和字段映射见 [11 实现方案](./11-逐模块方案评审结论.md#8-逐接口下游实现链路)。
>
> 范围：初始化鉴权、Runtime/Agent 查询、Conversation 基础操作与审批配置。消息/附件/单次审批的范围已确认，完整 API 合同另行评审，见第 6 节。旧接口未列出的能力不代表删除。

## 1. 合同状态与通用约定

### 2026-10-08 新版 Manager 三部分实现增量（本地开发，未发布）

此增量对应当前默认 Client 的 `src/model/business.ts`，不改变旧 Legacy Manager。后续本文的早期目标签名与当前实现不同处，以本节及 [15 统一接口设计](./15-统一业务接口逐项详细设计.md) 区分状态；不要将历史提案直接当成 npm 已发布 API。

```ts
interface ConversationRef { runtimeId: string; conversationId: string }
const conversations = await client.buildConversationManager(ctx);
const resources = await client.buildAttachmentManager(ctx);
const skills = await client.buildSkillManager(ctx);
```

#### A. 消息附件

| Manager / 方法 | 入参（均先传 ctx） | 返回 |
|---|---|---|
| Resource.stageAttachment | ConversationRef + file: Blob、name: string | attachmentId、name、mime、size: Int64String、expiresAt? |
| Resource.discardAttachment（本次新增） | ConversationRef + attachmentId | `{ state: 'discarded' }` |
| Conversation.sendMessage / sendMessageStream | ConversationRef + text、targetMemberId?、attachmentIds? | 沿用 MessageAccepted / MessageStream，不新增另一套文件发送入口 |
| Resource.getAttachmentAccess | ConversationRef + attachmentId、purpose: 'preview' 或 'download' | url、expiresAt: Int64String |

- `stageAttachment` 限制为 1 字节至 10 MiB；Node.js 调用方提供 Blob，不接受本机路径或任意远程 URL。初始化仍用真实 LoginToken / authCode 登录。
- `stageAttachment` 返回的是本次 Client / Runtime 授权代际 / 会话内的暂存 handle。Commit 可能生成新的正式 ID，SDK 内部映射，不要求客户自行改写。
- `attachmentIds` 必须来自同一会话的当前暂存结果；纯附件可令 text 为空。消息成功受理后不能再次把原暂存 handle 当成新草稿使用。
- `discardAttachment` 只作用于未提交草稿；已提交返回 CONFLICT，不作为历史文件删除接口。
- 访问每次检查归属，并获取新 HTTPS 短时 URL；没有远程访问能力返回 UNSUPPORTED，不透出 `file://`。
- SDK 适配与测试已实现，但当前 Gateway IM Relay 未开放附件辅助 RPC，**尚不能宣称真实上传/发送已通过**。附件阶段未知结果的恢复、消息附件保存知识库另列缺口。

#### B. 单次工具审批与问题回答

| Conversation 方法 | 入参（均先传 ctx） | 返回 |
|---|---|---|
| listInteractions / subscribeInteractions | ConversationRef + state?: 'pending' 或 'all'；后者另传 observer | Snapshot&lt;Interaction[]&gt; / Subscription |
| respondPermission | ConversationRef + interactionId、optionId、expectedVersion | InteractionResponse |
| respondQuestion | ConversationRef + interactionId、expectedVersion、answer | InteractionResponse |

```ts
type QuestionAnswer =
  | { answers: { questionId: string; optionIds: string[]; text?: string }[] }
  | { skip: true };
interface InteractionResponse {
  interactionId: string;
  state: 'applied' | 'pending';
  status?: string;
  outcome?: InteractionOutcome;
  selectedOptionId?: string;
  resolvedAt?: Int64String;
  isAuto?: boolean;
}
```

- Interaction 增加可选 agentId、ownerConversationId、expiresAt；它们由 SDK 关联同步事实获得，不由客户提供来补权限。
- 只有取得公开问时帧里的完整选项/题目且尚可操作时才提供 writeVersion；权限 Store 生命周期行缺选项时可以展示，但不能答复。
- `expectedVersion` 校验 SDK 当前快照，不是远端 CAS。响应保留 Gateway 状态/结果；submitted / resolving 不等于批准或执行完成。
- 当前远端每题只有一个字符串槽位；支持逐题单选或文本、可选空题、明确允许的 skip。单题多选以及选项和文本同时提交返回 UNSUPPORTED，不伪造分组编码。
- 已结束 Turn、失效请求及已同步移除的成员不接受迟到回答。unknown 不重发；明确未受理的准入拒绝才允许重新提交。

2026-10-08 Qoder真实联调限制：Store.permission.agent_id目前可能是适配器标识（本次acp），Hub.agent_id则是产品实例ID。当前SDK将两者直接比较，导致合法卡片没有writeVersion、不能答复；该映射缺陷尚未修复，不将自动测试通过当作生产审批已可用。修复需核对授权会话/Turn/产品目录中的不同标识，不由客户硬填agentId或跳过校验。另有CONNECTION_LOST/SYNC_NOT_READY现象，长时恢复仍待验证，见19号实测记录。

#### C. 云技能生命周期

| SkillManager 方法 | 入参主要字段 | 返回 |
|---|---|---|
| listAgentAuthedSkills | runtimeId、agentProvider?、agentPlatform? | ListAgentAuthedSkillsResult（含 skills） |
| listInstalledSkills | runtimeId；兼容 desktopID，可选 categoryID、skillName | InstalledSkill[] |
| entInstallSkills | runtimeId、skillIds；本次新增 agentProvider?、agentPlatform? | OperationTask[] |
| entUninstallSkills | runtimeId、skillInfos；本次新增 agentProvider?、agentPlatform? | OperationTask[] |
| setSkillEnabled | runtimeId、skillNames、enabled | OperationTask[] |

- `runtimeId` 为该既有 Manager 的公开参数名；值必须是云技能服务认可的目标身份。已核对 Shell 云技能使用 desktopId，不能把 IM Runtime ID 或桌面内 Agent UUID 默认替代它。
- Provider / Platform 是服务合同值，不按 Agent 名称推断；下游启停没有这两个字段，因此不能执行 Provider 级启停。
- Task 数组是异步任务终态结果，包含 failed 时不能当作整体成功。等待超时错误带 taskIds、completedTasks；中止本地等待不撤销服务器任务。
- 修改类请求取消无幂等的网络自动重试；查询可重试。技能和知识库使用各自已有接口，不从安装状态推断额外授权。

完整依赖链、失败边界见 [19 本轮技术调研](./19-V1V2现状调研与V3开发规划.md#2026-10-08-三部分技术调研与本地实现)。

### 2026-10-01 文件空间与知识库迁移（本地开发，未发布）

以下方法挂载于新版 `client.buildAgentManager(ctx)`，采用 `method(ctx, req)` 形式。独立 HTTP 查询，不要求 Gateway/IM 在线；返回普通业务对象，不是副本 Snapshot。

| 方法 | 请求类型 / 必填条件 | 返回 |
|---|---|---|
| describeWyDrives | DescribeWyDrivesRequest，可省略；botId 只接受已确认的业务绑定 ID | drives、容量、requestId |
| describeWyDriveFiles | DescribeWyDriveFilesRequest；regionId、wyDriveId 必填；可选目录、搜索、正整数分页；拒绝 jvsSessionId | files、totalCount、requestId |
| getDownloadUrl | GetDownloadUrlRequest；regionId、wyDriveId、fileId/filePath 至少一个 | url、expireTime、fileName、size、requestId |
| deleteWyDriveFile | DeleteWyDriveFileRequest；同上，保留 eTag、isSyncDisk 等元数据 | void；错误抛出，不自动重试 |
| listAgentKnowledgeSpaces | ListAgentKnowledgeSpacesRequest；agentId、agentType 必填，指云服务业务实例而非桌面内 Agent | KnowledgeSpace[] |
| listKnowledgeFiles | ListKnowledgeFilesRequest；knowledgeSpaceId 必填，可选搜索、分类、分页 | files、totalCount、pageNumber、pageSize、requestId |
| downloadKnowledgeFiles | DownloadKnowledgeFilesRequest；knowledgeSpaceId、非空 files 必填；可选 uuid | DownloadKnowledgeFileResult[] |

- 文件空间默认 productType=AIAgentProducts。跨地域请求使用空间返回的 regionId。
- AuthCode 与 LoginToken 均复用 Client 凭证，不启动旧 IM；Client 关闭后保留的 Manager 不可继续调用。
- 知识库下载逐文件串联 Init/Start；每个文件使用同一个派生 UUID，按 taskId 获取 URL。中途失败抛错，不返回伪造完整成功，也不自动重试。
- AI 云电脑绑定 ID/agentType 尚未联调确认。新接口不默认 OpenClaw，也不将 conversationId 映射成 jvsSessionId。
- 本批不公开消息文件保存/同步状态接口，不包含本地上传或知识库导入。


### 2026-10-01 本地联调增补：与 AgentShell 对齐的配置入口

以下为当前 `src/manager/conversation-manager.ts` Manager 的本地开发接口，未发布。创建继续调用
`createConversation`；名称编辑继续调用 `renameConversation`。

```ts
setConversationConfigOption(ctx: Context, req: ConversationRef & {
  optionId: 'model' | 'runtime.permissionPreset';
  value: string;
}): Promise<ConversationRef>;
```

- `model` 的值为模型选择 ID；`runtime.permissionPreset` 仅接受 `ask`、`approve-for-me`、`full-access`。
- 一次只修改一个选项，与 AgentShell 的配置命令一致。没有 `expectedVersion`，不承诺 CAS 或多字段原子更新。
- 返回表示 Gateway 已成功处理该命令；通过配置订阅/查询核对同步状态，不以本地乐观更新代替事实。
- 网络超时或结果未知时不要自动重发。业务拒绝保留 SDK 标准错误及 traceId。
- 原 `updateConversationConfig({ config, expectedVersion })` 保留原版本校验合同，不静默替换其下游接口；V3 Demo 改用上述单项入口。
- 模型与审批模式同时改动时，Demo 要求分次保存，避免部分成功被当作原子成功。
- 创建当前仍是 Shell 创建参数的子集；本次不扩大环境、工作区、子 Agent 等公开入参范围。

### 上游调试交付原则

沿用正式Client初始化和同一套业务接口，不增加createMockClient或mock子入口。authCode初始化已实现并有真实换票验证；待接通业务的模拟应在内部下游依赖层完成，不替换真实登录过程。此前独立预览入口与包方案已撤销。

### 1.1 状态

| 标识 | 含义 |
| --- | --- |
| 兼容保留 | 已有接口继续可用；不擅自改变既有返回与回调语义 |
| 目标定义 | 本文给出明确推荐签名和行为，作为实现设计；不是“已发布”或“已经用户逐字段批准” |
| 待冻结 | 存在列明的合同缺口；只能开展独立校验/测试，相关接口不得发布 |

新增接口采用 Promise 单结果通道作为本版推荐约定，不接受 WithAsync。旧接口保留 CallOption[]：使用 WithAsync 时 Promise 返回 null，结果经 callback(result, error) 交付；该 null 不代表“没有数据”。此新旧约定差异为评审决策项 D01，确认后冻结。

### 1.2 公共类型

```ts
interface ExecutionContext {
  signal?: AbortSignal;
  traceId?: string;
  timeout?: number; // 毫秒，必须为正有限数
}
type Int64String = string; // 十进制整数字符串，禁止直接转为 JS number
type PermissionPreset = 'ask' | 'approve-for-me' | 'full-access';
interface ConversationRef { conversationId: string }
```

标识按不透明字符串使用：不解析前缀、不要求 UUID、不把登录 sessionId 当 conversationId。版本、未读数与下游 64 位时间采用 Int64String；本文件时间字段明确为 epoch 毫秒。凭据视为空仅用于校验，不擅自修剪或改写有效 token。

### 1.3 错误与取消

- 同步构造参数错误抛异常；异步方法通过 Promise reject 失败。不以空列表/null/void 吞掉网络、鉴权、协议或配置错误。
- signal/timeout 取消本次等待或可取消请求，不保证撤销远端已受理操作。写入结果不确定时不得当作明确失败后换 ID 重试。
- 错误应可区分参数、鉴权、超时/取消、无权限、未就绪、未支持、协议解析、网络不确定等类别；公共错误码及结构待 D02 冻结，本文不虚构已发布错误码。
- 错误与日志不得包含 LoginToken、authCode、IM token、ticket 或其前缀。可保留脱敏 requestId/traceId。
- 列表成功且无数据返回 []；详情查询无本地结果返回 undefined，不证明远端实体已删除。

## 2. Client 初始化与生命周期

### A01 Client.create / constructor

统一初始化接口：保留 authCode 登录方式，**LoginToken 直接登录能力为本次新增**。两种凭据使用同一 ClientOptions，不拆分接口版本；以下为本次开发目标合同。

```ts
interface ClientOptions {
  authCode?: string; // 既有参数；未提供 loginToken 时必填
  loginToken?: string; // 本次新增，优先使用
  sessionId?: string; // 本次新增配套入参
  endUserId?: string; // 本次新增配套入参
  loginRegionId?: string;
}
Client.create(options: ClientOptions, userConfig?: UserConfig): Client;
new Client(options: ClientOptions, userConfig?: UserConfig): Client;
```

| 参数 | 必填条件 | 说明 |
| --- | --- | --- |
| options | 必填 | 登录凭据，不是审批策略 |
| authCode | 未提供非空 loginToken 时必填 | 保留既有换票登录方式 |
| loginToken | 可选 | 本次新增；非空时优先使用，即使同时给 authCode 也不回退 |
| sessionId | loginToken 路径必填 | 本次新增配套入参；与 LoginToken 配套的登录会话标识；authCode 路径由 SDK 换票取得 |
| endUserId | loginToken 路径必填 | 本次新增配套入参；刷新登录态所需；authCode 路径由 SDK 换票取得 |
| loginRegionId | 按登录服务合同提供；需要登录地域的登录态不可省略 | 与 LoginToken 配套的登录地域；SDK 用于 IM 换票、授权 Runtime 目录及 RuntimeData 查询，不默认使用桌面地域或端点地域 |
| userConfig | 可选 | 现有配置继续兼容 |

第一个参数 options 仅放登录信息，第二个参数 userConfig 放 clientId、timeout 等配置。返回 Client 实例，不返回登录 token。同步返回不代表网络鉴权或 IM 连接已完成，await Client.create(...) 也不会等待认证。本次目标是业务方法自动等待所需初始化，无须调用额外公开 init/ready 方法；既有 Demo 的 getAuthCodeCredential().waitForReady(ctx) 用法按 A06 兼容，不宣称所有旧入口已实现自动等待。

IM 换票 `ConsumerUserGetExtToken / 2021-02-20` 的已发布 POP 配置支持可选 `LoginRegionId`（query/string）映射至后端 `loginRegionId`。Node SDK 与其他既有 RPC 参数一样进行表单编码；非空登录地域从统一 Credential 读取，初次/再次换票及 Legacy IM 调用均透传。未提供或空值维持原有省略行为；服务端要求地域时，调用方仍须提供真实登录地域。不能通过猜测地域、切换域名或回退身份绕过校验。V3 Demo 本机入口读取 Shell 登录态中的 `login.loginRegionId`，手工 LoginToken/authCode 入口提供可选地域输入；不保存登录凭据。

LoginToken 路径不调用 authCode 换票；缺配套字段或凭证无效时失败，不隐式切回 authCode。两类凭据均空时报参数错误。刷新由 SDK 管理，不把未知过期时间宣称为两小时；loginTokenExpiresAt 尚未纳入本版签名。

Client.create 沿用全局单例。已实现：选定路径的凭据字段（含 loginRegionId）不同则拒绝，要求先 close；LoginToken 路径忽略 authCode 差异。相同凭据复用实例，后续 userConfig 不覆盖首次配置；配置变更需 close 后重建。直接 constructor 不受 create 单例缓存保证，第一期不承诺多实例共享存储隔离已完成。

初始化实现状态（2026-09-13）：已支持上述两种入口。LoginToken 导入只做本地字段校验，不立即发请求验证有效性；服务端错误在首次业务调用或刷新时返回。复用现有定时刷新配置，通过 RefreshLoginToken 更新内部登录态。导入凭据的过期时间未知，旧 tokenInfo() 以 expiresAt=Date(0)、isExpired=true 保守表示，不表示已验证失效；loginTokenPrefix 仅返回脱敏标记。新 IM/V2 的连接装配不包含在本次初始化实现内。

### A02 UserConfig

兼容保留如下字段；未列出的 Node 新装配配置待 D04，不复用旧字段偷换含义。

| 字段 | 类型 | 当前默认/说明 |
| --- | --- | --- |
| timeout | number? | 30000，毫秒 |
| maxRetries | number? | 3；不表示所有写入均可安全自动重试 |
| logger | Logger? | 日志接收者，info/warn/error/debug(msg:string,...args:unknown[]):void |
| clientId | string? | sdk-client；应用客户端标识 |
| imDataDir | string? | /openim_db，旧 IM 配置，不等于 V2 数据库路径 |
| imPlatformId | number? | 1，旧 IM 配置 |
| skillMgmtEndpoint / salesEndpoint | string? | 原业务地址，保持既有含义 |
| accessKeyID / accessKeySecret | string? | 其他原有签名接口使用；初始化登录不要求 AK/SK |

### A03 获取 AgentManager

```ts
client.buildAgentManager(ctx: ExecutionContext): Promise<AgentManager>;
```

兼容保留。返回查询入口，构建成功不表示登录已完成；后续查询等待登录态。纯云查询不要求 IM 连接。

### A04 获取 ConversationManager

```ts
client.buildConversationManager(ctx: ExecutionContext): Promise<ConversationManager>;
```

目标定义，已有未发布骨架。返回会话入口，实际业务等待必要连接；不对外暴露底层连接凭据。本文统一使用该入口，不新增 RuntimeManager/PermissionManager，也不同时定义 AgentManager.conversations 别名。

### A05 释放 Client

```ts
client.close(): Promise<void>;
```

目标行为：完成刷新定时器、连接和订阅资源释放后 resolve；重复 close 安全。关闭后旧 Manager 不得继续发请求；重新使用需创建新 Client。close 不删除、归档或取消远端会话。

### A06 旧辅助入口

| 方法 | 返回 | 兼容说明 |
| --- | --- | --- |
| Client.resetInstance() | void | 先 close；不能替代资源释放 |
| client.logout() | Promise<void> | 保留旧实现；本版不承诺 logout 后同实例重登录，推荐 close/create |
| client.getAuthCodeCredential() | AuthCodeCredential | 保留旧名称；两种登录方式均可用，waitForReady/getLoginToken/getSessionId/getEndUserId 保持兼容；LoginToken 模式 getAuthCode() 返回空串，不作为新统一鉴权 API |
| client.imClient() | Promise<OpenIMClient或null> | 旧 OpenIM 入口；新 Conversation 不依赖它 |

### 调用示例（目标 API）

```ts
const client = Client.create(
  { loginToken, sessionId, endUserId },
  { clientId: 'your-client-id' },
);
try {
  const agents = await client.buildAgentManager({});
  // 调用已完成合同冻结及实现的业务接口。
} finally {
  await client.close();
}
// 旧登录入口仍是 Client.create({ authCode }, { clientId });
```

本地实现已支持此初始化示例；不表示已发布 npm 包，也不表示后续 Agent/Conversation 目标接口全部完成。

## 3. AgentManager

### B01 ListAgentsOld

状态：本地已实现改名，原名 listAgents。旧 Demo 与 Client 模型便利方法已迁移到 ListAgentsOld；旧入参、结果和 WithAsync 语义不变。新 listAgents 尚未正式导出，不能使用旧方法代替新查询。

```ts
ListAgentsOld(ctx: ExecutionContext, req?: GetAgentListRequest,
              ...opts: CallOption[]): Promise<AgentList | null>;
interface GetAgentListRequest {
  pageNum?: number; pageSize?: number; keyword?: string;
  agentPlatform?: string; queryFotaUpdate?: boolean;
}
interface AgentList { agents: Agent[]; total: number }
```

默认 pageNum=1、pageSize=20、keyword为空、queryFotaUpdate=false。页码/页大小保留旧语义，不补充新的服务端分页保证；total 保留旧计算口径，不宣称是过滤后全量总数。Agent 使用原导出类型，参见 [旧 Agent 定义](../../src/model/agent.ts)。WithAsync 返回 null 的规则见 1.1。新 listAgents 不自动回退此方法。

### B02 listRuntime

状态：待冻结。所属 AgentManager，能力必需，但 ListRuntimeData 完整请求与响应未取得；不发布虚构分页、过滤或 Runtime DTO。

| 已确定 | 待确定 |
| --- | --- |
| 查询当前身份可访问的 Runtime，供后续 Agent 查询选择 | 请求字段、排序/分页、Runtime 标识及展示字段、可用状态、错误码 |

D05 关闭后补充完整签名、每个字段和示例。不得以 req:any 或 unknown[] 作为正式合同。

### B03 listAgents

状态：测试版已实现以下SDK签名及最小展示模型；真实Payload映射仍待D06。businessDataMode=mock时可调试，live暂明确报解析器未配置，不自动回退。

```ts
listAgents(ctx: ExecutionContext, req: ListAgentsRequest): Promise<RuntimeAgentList>;
interface ListAgentsRequest { runtimeId: string }
interface RuntimeAgent { agentId: string; runtimeId: string; name: string }
```

runtimeId 必填非空。查询指定 Runtime 内的 Agent；不要求 getAgent/warmAgent 预调用。Schema 协商由 SDK 管理，本版不公开 maxSchemaVersion，避免调用方声明 SDK 无法解码的版本。keyword 尚不纳入新接口。

| RuntimeAgentList 字段 | 类型 | 说明 |
| --- | --- | --- |
| runtimeId | string | 查询资源 |
| schemaVersion | string | 数据模型版本 |
| dataVersion | Int64String | 数据版本，不是消息游标 |
| agents | RuntimeAgent[] | 测试版最小SDK模型，真实Payload转换待确认；不直接返回JSON字符串 |
| requestId | string? | 诊断标识 |

不新增无依据的 total/pageNum。空资源列表与 Payload 解析失败分开；未知 schema/损坏 Payload 报错。RuntimeAgent 的身份、名称、能力等字段待 D06，不能假造 imId 或旧在线状态。

### B04 listAgentModels

状态：测试版已实现listAgentModels(ctx, {runtimeId}): Promise<RuntimeModelList>。输出外层为runtimeId/schemaVersion/dataVersion/models/requestId?，类型与B03同义；RuntimeModel最小字段为modelId:string、name:string。真实Payload及模型与Agent关联仍待确认，不增加AgentId下游参数。

用于会话配置模型选择。已发布POP配置描述的数据类型为agent.models（早期截图为agent.modes）；不自动回退拼写。测试版允许先使用上述最小SDK模型，实际动态枚举、Payload映射及模型关联仍待D07。

## 4. ConversationManager

### 公共状态类型

```ts
type LinkState = 'pending_ag_binding' | 'active' | 'suspended' | 'dismissed';
type EffectiveState = 'pending_ag_binding' | 'active' | 'master_offline' | 'suspended' | 'dismissed';
type ProvisionState = 'pending' | 'succeeded' | 'failed';
```

这些是响应可能出现的状态，不代表本期提供删除/解散接口。是否可发送以 canSend 及发送操作的实时校验为准，不能只判断 linkState。

### C01 createConversation

状态：待冻结（身份映射、创建就绪及初始配置，D08/D09）。

```ts
interface CreateConversationRequest {
  runtimeId: string;
  agentId: string;
  name: string;
  clientRequestId?: string;
  config?: ConversationConfigPatch;
}
createConversation(ctx: ExecutionContext, req: CreateConversationRequest):
  Promise<CreateConversationResult>;
interface CreateConversationResult {
  conversationId: string;
  canonicalConversationId: string;
  linkState: LinkState;
  effectiveState: EffectiveState;
  provisionState: ProvisionState;
  provisionFailureCode: string;
}
```

runtimeId/agentId 来自查询结果，name 非空；首期针对一个 Agent。clientRequestId 用于同次创建重试，省略时 SDK 生成，同键重试不得换参数。ID 格式约束以最终合同为准。

推荐返回创建受理状态，不承诺返回时已可发送；需查询状态后发送。失败码空串表示当前没有失败码，不保证最终成功。不能通过重试创建来等待就绪。默认创建等待策略仍待 D09 确认，发布前必须选定一种语义。

config 是已确认的初始配置目标，不是当前可用能力。配置与创建是否原子尚未确定；无法保证首轮生效时不得静默忽略 config 或伪装整体成功。不开放 directory、parentConversationId、historyPolicy 等未确认参数。

### C02 listConversations

状态：目标定义，依赖 D08。

```ts
interface ListConversationsRequest {
  archive?: 'active' | 'archived' | 'all'; // 默认 active
}
listConversations(ctx: ExecutionContext, req?: ListConversationsRequest):
  Promise<ConversationSummary[]>;
```

active 表示未归档，不等同“Agent 正在运行”。返回当前同步可见列表，不承诺全量服务端结果；本版不公开尚未兑现的 limit/cursor/total。Agent 过滤和排序约定待补充，不让客户依赖偶然顺序。

### C03 getConversation

```ts
getConversation(ctx: ExecutionContext, req: ConversationRef):
  Promise<ConversationSummary | undefined>;
```

目标定义，依赖 D08。返回与列表同模型；不存在本地投影时返回 undefined，不用于证明远端删除。配置通过 C07 查询，不将可选未加载配置与“没有配置”混淆。底层来源会话的完整诊断对象不直接公开。

### C02/C03 返回模型

```ts
interface ConversationSummary {
  conversationId: string;
  canonicalConversationId: string;
  name: string;
  linkState: LinkState;
  effectiveState: EffectiveState;
  provisionState: ProvisionState;
  provisionFailureCode: string;
  canSend: boolean;
  isArchived: boolean;
  isPinned: boolean;
  unreadCount: Int64String;
  lastActivityAt: Int64String; // epoch ms
}
```

lastMessage 待消息 API 模型冻结后增加，不用未定义 Message 类型或纯字符串占位。conversationId 是调用 API 使用的不透明标识；canonicalConversationId 是关联标识，不与前者互换。公开 ID 编码待 D08；SDK 内部负责映射。

### C04 updateConversation

状态：待冻结（D10）。

```ts
interface ConversationConfigPatch {
  permissionPreset?: PermissionPreset;
  modelId?: string;
}
updateConversation(ctx: ExecutionContext,
  req: ConversationRef & { config: ConversationConfigPatch }): Promise<void>;
```

至少一个已支持配置字段；modelId 对应模型查询结果，映射待 D07。缺省字段保持原值；不接受 null 作为重置，不透传任意配置键。此版本 update 仅配置修改，不承诺重命名；归档使用 C05/C06。

Promise resolve 目标语义是执行方明确确认更新，不是仅中继接收。多字段失败/部分成功及生效时机必须在 D10 冻结；不能默认配置事务原子。正在执行且不支持修改时失败，不强制取消当前 Turn。

### C05 archiveConversation / C06 unarchiveConversation

```ts
archiveConversation(ctx: ExecutionContext, req: ConversationRef): Promise<void>;
unarchiveConversation(ctx: ExecutionContext, req: ConversationRef): Promise<void>;
```

目标定义，首期必做。修改当前用户的归档状态；不删除消息、不取消 Turn、不改变其他用户的归档状态。不宣称实现共享执行方会话归档。成功后后续本地查询可见更新；网络不确定时查询确认，不假报成功。重复设置相同目标状态不应产生相反动作。

### C07 getConversationConfig

状态：待冻结（D10）；独立方法为本版推荐接口布局，需确认。

```ts
interface ConversationConfig {
  permissionPreset?: PermissionPreset;
  modelId?: string;
}
getConversationConfig(ctx: ExecutionContext, req: ConversationRef):
  Promise<ConversationConfig>;
```

字段仅在执行方支持并返回时存在，不能将缺省 permissionPreset 直接解释成 ask。查询失败报错，不返回 {} 伪装成功。支持能力和“未设置”如何区分待 D10 补齐；返回对象只含正式支持字段。

## 5. Legacy Session 兼容

| 编号 | 方法（AgentManager） | 请求 | 返回 |
| --- | --- | --- | --- |
| L01 | listSessions(ctx, req?, ...opts) | agentID?:string、offset?:number、count?:number、keyword?:string | Promise<{sessions:Session[],total:number}或null> |
| L02 | createSession(ctx, req, ...opts) | agentID:string | Promise<Session或null> |
| L03 | dismissSession(ctx, req, ...opts) | sessionID:string | Promise<boolean或null> |

保留原 Session 类型、默认分页和回调语义，不重命名成 Conversation 的别名，不在新入口失败时回退旧链。dismissSession 是旧解散动作，不等于 archiveConversation。原 sessionSendImageMessage/sessionSendFileMessage 保留；新图片/文件接口属于 Conversation。

## 6. 已确定范围、未在本版冻结的 API

- Conversation文本六接口已按第9节实现测试版；图片/文件便利入口仍待扩展。
- respondPermission：属于 Conversation 操作，输入至少关联会话、审批请求与选择；Interaction 在消息/事件中展示，不是 approved 布尔字段。审批回执成功不等于最终批准。
- 附件独立暂存/提交/预览/下载/删除继续逐项评审。
- 不做 getAgent/warmAgent、Conversation 删除/关闭/清理；审批断线恢复暂缓。
- 尚无完整请求/响应模型的 API 不得作为准对外已完成接口发布。

## 7. 发布前冻结清单

| 编号 | 必须决定或补齐 | 影响接口 |
| --- | --- | --- |
| D01 | 新接口 Promise 与旧 WithAsync 的兼容规范 | 全部新增方法 |
| D02 | 公共错误码、错误结构、写入结果不确定表达 | 全部方法 |
| D03 | 单例重复输入/配置等价及旧凭证 getter 兼容 | A01/A06 |
| D04 | Node 运行版本、持久存储、安装身份和连接配置 | A01/A04/A05 |
| D05 | ListRuntimeData 请求与 Runtime DTO | B02 |
| D06 | agent.list Payload、RuntimeAgent DTO、目标身份映射 | B03/C01 |
| D07 | 模型数据类型、模型归属及完整 DTO | B04/C04 |
| D08 | 公共会话 ID 与 canonical/source/group 的映射 | C01–C07 |
| D09 | 创建受理/就绪语义、初始配置及失败时已建 ID 的暴露 | C01 |
| D10 | 配置查询/更新响应、能力表达、多字段原子性与生效时机 | C04/C07 |

本文与实现冲突时先修正实现或提交合同变更评审，不在代码中自行扩展字段。目标定义不是可随意变动的占位接口；待冻结项关闭后更新本文版本和示例，再进入对应生产实现验收。

## 8. 本地开发状态（2026-09-13）

此节区分“上层逻辑已实现”和“真实服务可用”，不改变前文待冻结项。

| 模块 | 本地实现 | 仍需补齐 |
| --- | --- | --- |
| Client 初始化 | 已提交 `5ac58e1`：LoginToken/authCode 双入口、旧路由消费与刷新 | 真实登录态联调 |
| ListAgentsOld | 保留原算法，旧 Demo/Client 调用已改名，保留 WithAsync | 发布前通知调用方迁移 |
| 新 Runtime/Agent 查询 | RuntimeHttpClient 已支持 GetRuntimeData POP；内部工厂装配 RuntimeAgentQuery → Reader → HTTP，Agent/模型独立 decoder，校验外层、schema、Payload JSON 与 int64 | ListRuntimeData 完整协议、真实 Payload decoder/DTO、公开 Manager 接线；listRuntime/listAgents/listAgentModels 尚未正式导出，真实成功响应未验证 |
| Conversation 查询/归档 | Manager → Service → Routes → V2 窄接口；列表筛选、摘要转换、详情缺失语义、归档/取消归档已实现 | Client 的生产 V2 装配和双向身份映射；默认调用明确报未配置，不走 OpenIM |
| Conversation 创建 | 入参校验、Agent 目标解析端口、createGroup 映射、幂等键传递、受理状态转换已实现 | Runtime→Agent/Gateway 身份映射；D09 仍需确认；初始 config 目前在创建前明确拒绝 |
| Conversation 配置 | 查询/更新入口、配置校验、执行方确认适配端口已实现；没有配置适配器时明确失败 | Relay namespace/action、模型映射、执行方响应与多字段语义；不是已完成线上审批配置 |
| 消息/附件/单次审批 | 本次未扩展不完整合同 | 第6节完整 API 模型和对应实现 |

Conversation 新方法使用 Promise，不提供 delete/close/clear 接口，不继承旧 Session 回调。timeout/signal 只结束本次等待，并阻止尚未派发的后续步骤；不能撤销已被下游受理的写入。创建错误保留 clientRequestId；写入等待超时/取消保守标记结果未知，不自动换键重试。上述错误附加字段是本地实现，正式错误模型仍需 D02 冻结。

内部依赖注入仅用于 SDK 装配与测试，不是新增 UserConfig 字段。当前单测使用模拟 Payload/底层 facade，不能当作生产联调或发布验收。

## 8. 2026-09-13 Runtime 查询合同补充

### 8.1 能力边界

- listAgents、listAgentModels共用GetRuntimeData，以DataType区分内容；没有独立Scene/Scenario入参。
- listAgents请求agent.list；listAgentModels按发布配置请求agent.models，实际枚举受后端动态配置限制。不自动尝试旧拼写agent.modes。
- 当前只有RuntimeId筛选，不承诺按AgentId/ModelId获取单项详情。列表是否含详情取决于待确认Payload。
- 不增加RuntimeManager；ListAgentsOld保留原逻辑，不在新查询失败时自动回退；listRuntime等待ListRuntimeData协议。

### 8.2 外部Get协议与SDK职责

| 字段 | POP配置 | SDK处理 |
| --- | --- | --- |
| RuntimeId | Query/string，必填、非空，最大64字符 | 由调用者选择；不由Conversation ID推导 |
| DataType | Query/string，必填 | 由Agent/模型查询方法决定 |
| MaxSchemaVersion | Query/int32，默认1、最小1 | 本期固定1，不公开无法解码的版本 |
| LoginToken、SessionId | formData/string | 等待登录就绪后从当前凭据读取，业务调用者不重复传 |
| LoginRegionId | formData/string | 原样传递已配置登录地域，不用桌面地域代替；办公网络登录条件由服务端校验 |
| SessionToken | Query/string，另一种鉴权方式 | 本期初始化不新增此入口，不与LoginToken混用 |

外部协议支持两种鉴权不代表SDK都已支持。POP字段 individually optional，二选一/成对/条件必填须由服务端保证，SDK不能认定POP已校验。

### 8.3 返回与失败

- Payload必须是合法JSON字符串，Agent和模型分别进行业务解码；未确认字段不直接扩充客户DTO。
- POP的SchemaVersion是整数。内部兼容历史字符串"1"并统一输出schemaVersion字符串"1"，其余版本明确拒绝。
- DataVersion在外部为int64，内部保留为十进制字符串，不经过不安全Number转换。
- HTTP失败、Runtime.NotFound、非法Payload不是空列表。内部错误仅保留statusCode、格式受限的serviceCode/requestId，不输出原始Message、正文或凭据。
- 最近真实Get返回404 Runtime.NotFound；尚未验证成功数据、模型枚举及权限归属，不据此断言桌面不存在。

## 9. Conversation 文本消息接口（测试实现，合同仍需复核）

2026-09-14纠正：本节原为实现时新增的文本草案，不能据此证明与开发前合同完全一致。文件/审批扩展暂停。本轮按17号原设计§7.2及11号方案恢复StreamHandle；其他消息DTO仍是测试版最小模型，真实V2/Gateway映射、富内容、完整工具/推理帧不宣称已冻结。上一版callback式sendMessageStream已撤回，不保留双重签名。

### 9.1 使用范围与公共约定

入口仍是Client.create → buildConversationManager。businessDataMode=mock仅替换业务下游，authCode换票保持真实；live未装配message adapter时明确报CONVERSATION_MESSAGES_NOT_CONFIGURED。

本版只支持文本。SDK消息模型不是V2 MessageModel的直接透传；不暴露groupID、内部数据库记录或任意JSON参数。消息ID、clientMessageId、turnId用途分离。位置及时间均为十进制字符串，不能用Number比较大整数。

### 9.2 发送：sendMessage

```ts
sendMessage(ctx, {
  conversationId: string,
  content: string,
  clientMessageId?: string,
  targetAgentId?: string,
}): Promise<SendConversationMessageResult>;
```

- content为非空文本，不自动trim正文；clientMessageId省略时生成UUID。targetAgentId是可选目标，本次模拟仅支持fixture-agent。
- 返回conversationId、clientMessageId、sendState，及可选messageId、turnId。sendState为processing/sent/unconfirmed/failed；sent不代表Turn完成，turnId可能尚未生成。
- 超时/取消等待可能标记outcome=unknown；错误保留clientMessageId（现有公共等待器也可能附带同值clientRequestId）。不自动换键重试，也不把请求超时当执行已取消。
- 模拟同会话同clientMessageId同参重用原消息和Turn，异参报冲突；不会因重试新增一轮执行。

### 9.3 列表：listMessages

```ts
listMessages(ctx, {conversationId, beforePosition?: string, limit?: number})
  : Promise<{messages: ConversationMessage[], hasMore: boolean, nextBeforePosition?: string}>;
```

limit默认50，范围1..100。beforePosition为正int64字符串，严格取更早消息；每页按position升序返回，未传游标取最新一页。hasMore为true时使用nextBeforePosition继续向前查询。不提供虚构total，也不保证跨页数据库快照一致性。

| ConversationMessage字段 | 类型/说明 |
| --- | --- |
| conversationId、messageId、clientMessageId | string，分别标识会话、展示消息及本次发送关联 |
| turnId | string?，尚无法确定时不伪造 |
| role | user / assistant（本期文本范围） |
| contentType、content | 固定text，正文string |
| status | streaming / completed / cancelled / failed，内容状态，不是sendState |
| position、createdAt | 十进制字符串；createdAt为epoch毫秒 |

### 9.4 详情：getMessageDetail

`getMessageDetail(ctx,{conversationId,messageId}): Promise<ConversationMessageDetail | undefined>`。

返回message、items、complete。文本TurnItem字段为itemId、turnId、messageId、kind=text、content、status、position。用户消息可能没有items；complete=false表示还在流式处理或数据不完整。不存在返回undefined；不同会话不能跨查。完整的权限、附件、工具结果详情后续扩展，不以空数组冒充其真实同步完成。

### 9.5 订阅：subscribeConversation

`subscribeConversation(ctx,{conversationId},listener): Promise<{unsubscribe():void}>`。

只订阅后续事件，历史使用listMessages；初始化前先等待真实登录。回调事件按会话隔离，异常隔离，unsubscribe可重复调用。ctx.timeout只约束订阅建立，signal在建立后仍可停止监听。unsubscribe/AbortSignal不等于cancelTurn。

| type | 主要字段及用途 |
| --- | --- |
| message.updated | conversationId、clientMessageId、message；完整快照，按messageId替换，不追加到delta正文 |
| message.delta | conversationId、clientMessageId、turnId、messageId、sequence、delta；文本增量，sequence为字符串 |
| turn.completed / turn.cancelled | conversationId、clientMessageId、turnId；轮次终态 |
| turn.failed | 同上，另有errorCode；执行失败，不是身份错误 |
| subscription.closed | conversationId、reason=client_closed；Client关闭 |

delta的sequence作用域是消息流，不是持久消息游标；本轮不承诺断线重放。真实V2表提交事件需由适配器重查本地数据后转换，不直接透传为上述事件。

### 9.6 流式发送：sendMessageStream

```ts
sendMessageStream(ctx, req: SendConversationMessageRequest): ConversationMessageStream;
interface ConversationMessageStream extends AsyncIterable<ConversationStreamChunk> {
  readonly accepted: Promise<ConversationStreamAccepted>;
  readonly result: Promise<ConversationTurnResult>;
  cancel(): Promise<void>;
}
```

同步返回句柄，无listener参数，也不再把发送结果命名为result。参数不合法同步抛错；异步失败传播到accepted（若未结算）、result及迭代器。内部处理未同时消费的Promise拒绝，客户await时仍收到错误。

- accepted：仅表示下游已确认的发送与Turn关联；当前归一化返回包含conversationId/clientMessageId/messageId/turnId/sendState。未确认的processing/unconfirmed或缺少ID时明确失败，不把IM受理冒充Gateway执行轮次已建立。真实适配器仍需补齐该确认过程。
- result：查询权威Turn快照后结算；字段包含conversationId/turnId/messageId/status，及可选outcome/errorCode。completed/cancelled resolve，error或RUN_ERROR对应事件reject。outcome.type=interrupt原样保留，不能作为正常完成；不以文本结束、静默或累计正文证明Turn完成。
- cancel：等待accepted得到Turn ID后调用取消端口；取消失败不伪造终态，requested也不能直接把result改为cancelled；随后仍查询Turn确认。
- 先注册局部监听并缓冲，再发送；确认后按conversationId+turnId过滤，不能只用clientMessageId路由。幂等重放可返回终态快照，不伪造完整历史delta。

当前文本StreamChunk如下（不是完整AG-UI原始帧合同）：

| kind | 字段与规则 |
| --- | --- |
| text（增量） | turnId、streamMessageId、sequence、delta，replace缺省/false；追加 |
| text（覆盖） | turnId、streamMessageId、content、replace=true；替换，不当增量 |
| lifecycle | turnId、phase、可选streamMessageId；文本投影的messageStart/messageEnd不代表Turn结束，不合成runStarted证明 |

本地每个文本消息的归一化delta序号从1开始，按序释放并去重；真实传输序号作用域必须由适配器明确转换，不能直接拿全局journal游标充当它。乱序有界缓冲，终态仍有缺口时显式报错；无断线恢复承诺。

单句柄单消费者。预受理缓冲与运行缓冲分别受256项、1MiB实现上限约束，慢消费者溢出报STREAM_BUFFER_OVERFLOW并释放监听，不静默丢失。iterator break/return释放本句柄，未完成result报STREAM_CONSUMER_DETACHED，不取消执行、不影响其他订阅。

ctx.signal中断本地消费，不取消执行。为避免永久挂起，本测试版ctx.timeout对流式调用覆盖整个句柄生命周期，缺省30000ms；超时result/iterator报STREAM_TIMEOUT（初始化等待可能先报公共TIMEOUT），不能报告远端已停止。Client关闭结算所有未完成通道。该期限与缓冲上限是实现策略，不冒充原文档已给定数值。

```ts
const stream = conversations.sendMessageStream(ctx, {conversationId, content: '你好'});
const accepted = await stream.accepted;
for await (const chunk of stream) {
  // 按streamMessageId归组；replace=true覆盖，delta追加。
}
const turn = await stream.result;
```

### 9.7 取消：cancelTurn

`cancelTurn(ctx,{conversationId,turnId}): Promise<{conversationId,turnId,status}>`。

status为requested/cancelled/already_finished。requested仅表示提交，必须等事件或查询确认终态；模拟实现能直接返回cancelled。重复取消已取消Turn返回cancelled，已完成返回already_finished，未知或不属于该会话的Turn报错。不删除消息，不关闭或归档Conversation。

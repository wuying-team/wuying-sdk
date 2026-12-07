# 17 — SDK 内部实现与接入清单

面向业务页面的新入口接入，请阅读 [MindCenter Web SDK 新增接口使用指南](../MindCenter-WebSDK-新增接口使用指南.md)，包含当前签名、示例和能力边界。

2026-09-23。本轮实现新SDK内部能力，不包含生产IM/AG服务端部署或完整建群与对话端到端验收；真实登录、目录和 Agent 查询的局部验收见下文。
设计依据：[15 公共接口](15-统一业务接口逐项详细设计.md)、[16 内部处理](16-SDK内部推送与执行设计.md)。

## 入口与使用

当前推荐统一根入口 `@aliyun/wuying-sdk`；`/mindcenter` 保留为同一个根 Client 的过渡别名。新业务模块为内部实现，复用根 Client 的登录凭据、配置和生命周期。
不提供旧会话签名兼容、不初始化OpenIM、不从失败请求自动回退旧链或mock。
39个业务方法及5个Client方法在这个入口的类型合同下实现；业务接口名称见15篇与发布声明。

```ts
import { Client } from '@aliyun/wuying-sdk';
const client = Client.create({ loginToken, sessionId, endUserId }, { clientId });
const conversations = await client.buildConversationManager({});
// 当前原生中继适配范围与验收限制见本文最后一节。
const subscription = await conversations.subscribeMessages(
  {}, { runtimeId, conversationId },
  { onSnapshot: snapshot => render(snapshot), onError: error => showError(error) },
);
// 页面退出
subscription.unsubscribe();
await client.close();
```

当前正式Client装配ProductionIntegration：构建Manager不触网；首次目录调用只执行真实登录、IM换票与授权目录查询，首次单设备业务调用才连接原生中继。鉴权失败返回UNAUTHENTICATED，授权目录可正常返回空列表；单设备中继不可达返回SYNC_NOT_READY且保留设备。当前接线范围与真实验收见最后一节。
2026-09-24 已在同一新建群完成建群→发送→回复→查询的真实浏览器验收，证据见 [18-20260924本地链路验收](./18-20260924本地链路验收.md)。生产就绪仍受历史快照、未接入业务命令和安全发送端部署验证约束。
公共配置不允许注入fixture、任意原始数据库行或通用RPC；内部测试直接构造Service及内部端口。

## 已实现

| 层 | 实现位置（相对SDK根目录） | 行为 |
|---|---|---|
| 公共Client/Manager/DTO | src/client.ts、src/manager/{agent,conversation,resource}-manager.ts、src/model/business.ts | 新合同、输入校验、三类Manager、关闭 |
| 业务服务 | src/internal/service/business/service.ts | 统一查询/订阅、游标分页、生命周期、命令编排 |
| 持久副本 | src/internal/storage/business-database.ts | IndexedDB数据+检查点事务、版本冲突检测、快照暂存/追平后切换 |
| 实时合并 | src/internal/service/business/replica.ts | 授权scope校验、实时完整文本视图、去重/连续序号校验、消息和详情合并、内存预算 |
| 操作跟踪 | src/internal/service/business/operations.ts | 内部稳定键、持久摘要、调用方取消隔离、有界结果查询、晚到失败通知、重开只查 |
| 实时回复 | src/internal/service/business/stream.ts | 受理和执行结果分开、流消费、背压、store Turn终态、关闭清理 |
| Relay适配 | src/internal/integrate/gateway/relay-command.ts | 显式continue，业务wire codec及授权目标解析留给内部装配；附件上传不会通过JSON序列化Blob |
| AG数据转换 | src/internal/service/business/ag-recipe.ts | 显式原始会话/消息/Item字段映射；身份/内容/公开跨度/目录等由已授权导出recipe绑定 |

内部文件按职责位于 src/internal/auth、src/internal/service/business、src/internal/storage 与 src/internal/integrate。它们不在package exports中，不属于接入方API。
原始AG行在IDB保留；对外DTO由recipe映射，未使用旧IM群模型作为第二事实源。
内存只接受经内部推送端口校验的来源数据，不把命令回执或页面乐观内容当同步事实。
无live覆盖证据的更新不能靠字符串猜测，缺关联/序号不连续时进入stale等待权威补偿。

## 后续生产接入项

1. 登录、换票、全类型授权设备目录、真实Relay和保留outbox接收已接入；各设备在首次业务查询时独立连接，不限制类型。不能把登录态的endUserId或IM用户ID自行拼成租户与Runtime授权scope。
2. 冻结push_outbox schema，绑定AGProjectionRecipe的sender/blocks/Item跨度、Turn关联、配置/交互/资源转换；Agent/模型目录从管控 GetRuntimeData 快照读取。

3. 将同步恢复、快照请求和live补偿接到实际wire；内部状态必须与服务端重放/确认语义对齐。
4. 实现typed CommandCodec和AG持久命令结果查询/CAS，不把Relay ACK当AG执行成功。
5. 受控附件上传需要专用实现；通用Relay适配器明确拒绝attachment.stage。
6. 正式 Demo 已接入；此前一次新建会话命令结果未知。2026-09-24 换用 AG 标记的主 Agent 后新群建成并完成往返，当前证据见第 18 篇。

### 2026-09-23：AG 虚拟群接收端

正式 `mindcenter` Client 在 Runtime 连接时启动同仓库的统一 `AgMessageClient`，不再另建 `RelayClient`。它复用当前用户 IM Token，一条内部控制连接执行 AG RPC，另一条内部群消息连接订阅虚拟群 durable 消息；业务 `data.type` 为 `gateway.outbox.agmessage.v1`，包含 `machineId`、`rootConversationId` 与原始 `row`。SDK 校验发送者 IM 身份、虚拟群绑定的 AG 根会话与 outbox 行后，将原始行和业务游标在同一 IndexedDB 事务提交，成功后才允许 ag-message 推进 `appliedSeq`。每个虚拟群及 source 使用独立业务游标。超大行的 `.chunk` 分片按群、来源、行 ID 和 SHA-256 持久保存，完整组装并校验后提交原始行，同时删除分片。现有 relay 接收入口在 AG 发送端切换期间保留；AG 不同时启动两种发送通道。历史旧通道行若与新通道重复投递且路由字段不同，仍需专项迁移校验。

AG 当前发送端合同见 Gateway `internal/outbox/agmessagepush/channel.go`。已连接 AG 发送者的未知 envelope 会拒绝应用并保留重试；其他发送者的虚拟群业务消息不作为 AG outbox 投影。公开 `hub_frame` 用 outbox 行 ID 存储每一帧，仅将 `visibility=public` 的 assistant 文本 START/CONTENT/END 合成为临时消息。通过根会话、执行子会话、run ID 和原生 message ID 对应到 Store `conversation_message.end_item_id`；正式摘要到达后只显示 AG 的产品消息，不重复显示临时气泡。Hub END 仅结束文本，不作为 Turn 执行终态。2026-09-24 新建群聊往返已验收；历史全量快照仍未接入。

消息链路状态由 `group_message` 连接驱动：未就绪显示 `initializing`，断线/初次连接失败显示 `stale`，连接失败后有界间隔重试。`control_relay` 状态不代替群消息状态。`transient` 未完成服务端验收，当前接收端只处理 durable；文本增量由 durable hub 帧驱动，实际延迟取决于 AG 归档与推送。尚无 Store/Hub 精确覆盖水位，临时文本仅在正式摘要为空时补充显示，不能宣称所有多 Item 交错场景已完成覆盖合并。

2026-09-23 历史实测：重新构建 `dist-browser/mindcenter/index.mjs` 并连接 `r-08u3mfednp8o0hlvm` 后，页面通过新虚拟群通道看到 7 条会话，并在已存在群聊中读到一条用户消息和对应 Agent 回复；刷新并重连后仍可查询。一次新建 `SDK-AGMSG-E2E-20260923-2333` 返回结果未知，本机 AG `conversations` 表暂未查到该名称，未重试该命令。2026-09-24 用户明确授权当前用户/会话范围内的内部 Hub 原始帧与 reasoning 正文同步到浏览器；AG 发送端和 SDK 原始副本保留这类行，公开会话 DTO 仍只按产品消息规则展示。

后续能力通过内部Integration/ProjectionRecipe/CommandPort扩展；未接入操作返回UNSUPPORTED，不猜测服务端协议。
消息撤回与多标签协调按用户决定不在本轮范围。

## 验证与范围

定向测试覆盖事务回滚、快照屏障、store/live合并、详情一致性、超大整数分页、独立状态变化、撤权、关闭、取消隔离、晚到失败和重开恢复。
前一内部能力批次的28项定向测试通过，包括覆盖锚点保留、落库后续接和权威新代次替换的回归验证。
前一内部能力批次使用fake-indexeddb与内部FixtureIntegration；本轮额外进行了下文所述真实浏览器联网验收。
前一批次的全 SDK 测试 390/390、Demo Node 31/31 和 CJS/ESM/声明构建是历史结果。本轮定向测试、严格类型检查、正式 Demo 浏览器 ESM 构建与真实往返证据见第 18 篇。
无新增正文或凭据日志；仅普通BusinessError及traceId关联，沿用15篇诊断边界。

### 前一内部能力批次验收记录

- 合同审查：PASS（SDK内部实现范围）；独立代码审查及文档读者审查：PASS。
- 独立复跑28/28定向测试通过；严格TypeScript检查、CJS/ESM与声明构建、两个发布入口导入及未就绪行为验证通过。
- 生产就绪：WARN。Runtime授权目录、IM推送wire、AG持久命令与CAS、附件受控上传和真实端到端测试尚待接入。
- 该批次当时未覆盖旧入口全量回归、大规模副本性能及真实浏览器端到端；这是历史验收记录，后续测试和提交状态以上文最新记录为准。

## 新入口鉴权接线（2026-09-23）

内部Authentication复用AuthCodeCredential与CloudAPI auth-api，不创建旧Client/ServiceContainer，不启动OpenIM。

- loginToken入口使用sessionId/loginToken/clientId调用ConsumerUserGetExtToken；authCode入口依次调用GetStsToken、RefreshLoginToken和ConsumerUserGetExtToken。
- Client.create保持同步，build三个Manager保持懒构造。首次业务请求触发鉴权；失败允许下一次业务请求重试，禁止匿名或mock回退。此为统一根入口之前的历史实现；当前公共入口复用根 Client 凭据、配置与生命周期，见下文“统一根 Client”，不另建登录事实源。
- 同一Client并发换票合并为一次；IM凭据仅在内存缓存，按服务端ExpireSeconds提前失效，最长30分钟。缺过期信息不缓存；登录态每30分钟在下一次使用时按需刷新，不启用后台轮询。当前不承诺连接存活期间自动重认证，后续Relay重连必须调用该内部provider，不能捕获旧token常量。
- IM用户ID在首个成功响应后固定；后续变化拒绝该Client继续使用。切换账号需close后新建Client。ClientOptions不是持续跟踪桌面登录态的订阅源；桌面退出/切号由接入方关闭旧Client，不自动猜测本机登录变化。
- 关闭中止CloudAPI网络请求并清空缓存与登录凭据；调用方取消只结束自身等待，不中止其他等待者共享的换票。底层AnonymousClient现在覆盖响应正文读取阶段的超时，并在finally移除监听和定时器。
- 失败只返回脱敏BusinessError，不透出服务端原始正文、Token或凭据日志。Token不进入业务DTO、IndexedDB、命令摘要或URL。新公共接口数量不变。

本次登录沿用现有AppStream默认端点及API版本；未新增自定义鉴权地址或测试注入的公共配置。
自动化通过受控CloudAPI响应验证请求字段、刷新、隔离与关闭行为。使用本机AgentShell登录态的真实ConsumerUserGetExtToken请求返回HTTP 400 / NOT_LOGIN；SDK返回UNAUTHENTICATED，没有形成鉴权成功证据。需更新桌面登录态后重测，不代表完整IM链路已验收。
一次性authCode换得STS后若后续刷新失败，内部保留尚未移交的临时登录态并重试刷新，不重复兑换已消耗的authCode；关闭时清除。

鉴权批次验证：新入口41项（含原28项与新增13项）及旧Client鉴权14项，合计55/55通过；新增验证包含一次性authCode部分成功恢复、响应正文阻塞时超时与关闭中止。严格TypeScript检查及Node CJS/ESM、浏览器ESM和声明构建通过。此为鉴权批次的历史结果；随后桌面重新登录，真实换票已成功，见最后一节。

## 2026-09-23 正式工作空间 Demo 与原生中继接线

入口：`examples/mindcenter-workspace/`，页面仅调用新 Client、AgentManager、ConversationManager、AttachmentManager。
SDK 内部 ProductionIntegration 完成登录 → ListAgentInstances 授权目录 → human Relay → AG 原生级联 open/listAgents。
2026-09-24 起，正式 Agent/模型目录另走 AppStream 管控 `GetRuntimeData`：以 ListAgentInstances 授权的 RuntimeId 分别查询 `agent.list` 和 `agent.models`，校验外层 RuntimeId/DataType/SchemaVersion/DataVersion 及 AG 上报 Payload 后，按类型版本写入 SDK IndexedDB。`listAgents` 优先使用管控快照；`gateway.listAgents` 保留为 AG 当前路由能力校验与暂时目录回退，不拿管控的静态 `routingRole` 猜当前群协调者。已选 Runtime 每 60 秒刷新管控快照和 AG 路由目录，失败保留最近一次成功快照；建群命令仍由 AG 实时重验。`listAgentModels` 只读管控模型快照，模型选择 ID 按 AG 的 `provider/modelId` 规则生成并对等价 ID 去重；尚未取得快照时返回 `SYNC_NOT_READY`，不把空数组冒充“没有模型”。模型目录仅用于选择展示，写入配置仍须 AG 命令及版本合同。
目录现已返回所有设备；中继仍使用目录中的 AgentImId，不推导 machine ID，不使用旧 OpenIM 或直连 AG 回退。

命令映射：单聊/群聊创建 `gateway.newSession`、文本发送 `gateway.sendMessage`、改名与归档/恢复 `gateway.updateSession`、成员增删改 `gateway.*ConversationMember`、配置保存 `gateway.updateConversationConfig`、停止 `gateway.cancelConversationTurn`。上述新增写入已有合同测试，尚待重启本地 AG 后逐项取得真实回执；附件和审批仍明确不可用。AG 会话 outbox 中的模型和权限预设投影为 `EffectiveConfig.desired`，`application=unknown` 不声称 Provider 已应用。内部结果查询使用同一 Relay requestId；无结果不自动重发，尚不能代替 AG 持久命令回执。
控制中继降级时撤销旧 Runtime scope；恢复 ready 后 SDK 自动重开已选 Runtime 并恢复订阅，失败每 15 秒重试，页面无须主动查询触发恢复。

接收 `gateway.outbox.relay.v1` 后校验已授权 sender/machine/scope，按 source 保存游标，原始行与游标在 IndexedDB 同一事务提交后才返回 ackId。
只投影 store 中已知的产品会话、成员、产品消息、turn 与消息区间内的 item；hub 公共文本帧可形成临时回复，agent 原始行保留。hub 临时文本尚无精确覆盖水位，多 Item 交错需进一步合同与验收。
text_delta/text_final 使用同一实体键，未知身份保留 unresolved，不将 `__user__` 伪装为真实用户 ID。
AG `turn_items` 的 `reasoning`、`user_message`、`interaction_card`、`error`、`interjection` 行也参与产品消息起止 Item 的定位；`reasoning` 正文不进入公开消息/Item。公开文本 Item 从 `data_json.content` 的字符串或文本片段读取，产品 Message 仍以 `summary_output_json` 为准。`getMessageDetail.complete=false` 表示同步覆盖范围仍为 partial，并非该消息的执行状态。
自然人虚拟群仅接收通过 AG 根会话/当前用户归属校验的 outbox 行，包含 `visibility=internal` 的 Hub 帧和 Store reasoning。SDK 在相同授权 scope 的 IndexedDB 保存原始行；公开产品查询只把符合会话 Message/Item 规则的内容组成页面 DTO，不把内部帧直接拼接为 Agent 回复。超大分片先持久化再组装，并在完整行提交后清理分片。
`gateway.listAgents` 的 `routing.role=primary` 且 enabled/available 的条目才声明可作为当前群聊创建入口；普通 Agent 仍列在目录中，但不提供建群按钮。现有 `gateway.newSession` 会拒绝非主 Agent 协调员；SDK 成员增删改已接线，正式 Demo 尚未完整展示这些操作。
连接丢失或逻辑会话保活失败即撤销本次 scope，下一次业务查询需重新握手授权；不复用旧逻辑会话继续写入，也不改变设备在线事实。
仅覆盖 AG 保留的 outbox 数据，**无全量历史快照、不保证新浏览器获得全部历史、不声称逐 token 流式已完成**。

以下为前一原生中继接线批次的历史验收：桌面登录、IM Token 交换、目录、原生中继握手与 Agent 列表通过；当时建群请求返回 ACCEPT_TIMEOUT，随后 REQUEST_IN_PROGRESS。
只读 listAgents 对照实验中空对象/中文/空数组成功，`members:[{agentId:"qoder"}]` 同样失败，定位到 IM persistence codec 消费数组开始 token 的缺陷。
当时的修复位于 ai-im-service `internal/relay/persistence/codec.go`，回归为 `nested_envelope_test.go`。当前建群结果仍未知，不能据此断言同一缺陷仍是卡点。
该历史批次没有以 mock 结果或 AG 本地直连替代真实验收。

该历史批次验证：新 SDK 47/47 测试通过，strict TypeScript、新入口 Node CJS/ESM/声明与浏览器 ESM 构建通过；正式页面真实登录与 8 个 Agent 展示通过。本机登录辅助入口非法 Host、跨站 Origin、缺少 Origin 和 GET 请求均返回 403，非白名单文件返回 404。
该历史批次独立审查：SDK 代码 PASS、IM codec 源码 PASS、文档 PASS；当时完整建群对话未验收。级联删除、AG error 状态及终态命令追踪释放问题已修复并回归。本次最新审查与实测以 AG 虚拟群接收端小节为准。


## 2026-09-23 设备目录与在线状态拆分

- 删除 RuntimeType/AgentProvider 客户端过滤及 AgentProviderList 请求过滤，保留现有 AgentPlatform 业务范围；完整分页获取目录，不再要求发现时每台 AG 握手成功，也不以 8 台限制整个列表。
- `listRuntimes` 仅读取登录主体内的目录缓存；新增 `subscribeRuntimes`。该目录不再从 AG 业务副本 runtime_directory 行推导。首次访问所选设备才尝试原生中继，服务内合并同设备的并发握手。真实 installationId 仍由 AG 握手提供，不生成虚假授权 scope。
- IM 在线状态 wire 尚未提供。内部 `RuntimePresencePort` 预留归一化的初始事实和事件入口；包含 runtimeId/state/revision/expiresAt，接入器负责将未来wire转换为同一设备可比较的修订与有效期。迟到低版本忽略、过期回到 unknown；关闭清理事件与计时器。此内部端口不作为公开配置注入。
- Demo 登录后显示所有设备及状态标签，需选择设备才加载 Agent/会话。缺中继地址/连接失败不删除设备；中继失败或成功均不产生 online/offline 事实。当前显示“状态未知”是预期行为。
- 本次状态只保存在主体内存缓存，退出即清理；AG 会话数据的 IndexedDB scope 与事务 ACK 合同不变。新增方法后共 39 个业务方法；没有新增对外 HTTP 接口。
- 该目录改造批次当时未处理 IM Server 部署，也未完成建群对话验收；当前状态见上文 AG 虚拟群接收端实测记录。

本次目录改造验证：52 项 SDK 回归、严格 TypeScript 检查、新入口 CJS/ESM/声明及浏览器构建通过。浏览器真实目录显示 11 台设备，全部 unknown；选择本地设备加载 8 个 Agent，选择不可达设备保留全部目录及 unknown 状态。设备同名时显示 runtimeId 辅助区分。
该批目录改造独立代码/合同审查 PASS，文档读者审查 PASS；审查者独立复跑 52/52。初始化失败清理、精确 scope 幂等撤权、页面刷新/失败状态与退出异步代次保护均已复核。

## Hub 归档与查询去重（2026-09-24）

Store 是 AG 表记录的事实来源；Hub 可继续作为 `native_outbox` 原始归档保存，查询时提供临时展示内容。查询合并不反写 Store 行，不修改归档，不把 Hub 的结束帧当作权威 Turn 完成。

- Hub 以根会话、源子会话、Run、原生消息 ID 隔离，组内按源 `sequence` 排序和去重。同一事件即使有不同 Outbox ID 也只合并一次；相同文本但不同序号仍是不同片段，不能按正文去重。
- 同一组同一序号内容矛盾时，不猜测文本、不显示该组临时内容；保留原始归档，等待 Store 权威结果。没有新增逐片段日志。
- Store 消息通过 `source_conversation_id`、`turn_id` 和起止 Item／已同步 Item 的 position 范围关联 Hub。已有摘要直接使用；同一消息不叠加 Store 摘要与完整 Hub 文本。
- Store 空的活动单 Item 消息可使用临时正文，但不由 Hub 改变执行状态；多 Item 缺少精确覆盖水位时不猜测合并。同一源子会话和 Run 已有 Store 消息，但 Item 位置或起止 Item 尚未同步、无法证明 Hub 文本位于已有消息范围之外时，暂不生成额外临时气泡，等待 Store 补齐。空的已完成、失败、取消等消息不被旧 Hub 重新填充。
- 可关联的 Store 删除记录阻止旧 Hub 内容重新出现。本次没有承诺缺失身份字段的删除记录、完整撤回协议或所有业务表的全量恢复。
- 多次查询从归档重新构造视图，不在上一次合并正文上重复累加。已有归档无需迁移或删除；无需修改公开 API。

验证：`npx vitest run src/internal/service/business`、`npm run typecheck`。新增 `hub-dedup.test.ts` 覆盖重放、相同序号冲突、Store 到达、空终态、删除和多 Item 边界；这些是本地回归，不代表本次新增真实服务端端到端验收。

## 统一根 Client（2026-09-24，本地改动）

用户明确选择新接口作为默认，旧试验接口迁移至 Legacy。根 Client 默认 buildAgentManager/buildConversationManager/buildAttachmentManager 装配新业务 Service；buildLegacyAgentManager/buildLegacyConversationManager 保留旧试验版签名。旧模型便捷操作和 SingleAgentManager 显式走 Legacy，不误接新方法。根入口同名 DTO/Manager/BusinessError 调整为新合同，旧名称增加 Legacy 前缀。

Authentication 通过内部注入引用根 AuthCodeCredential 和 Config；不创建第二份登录凭据，不设置/覆盖根 refresher，不自行 dispose 共享凭据。IM 取票缓存由该 Authentication 持有，getIMCredentials 与新 Service 共用它；根 ServiceContainer 保持登录刷新 owner。新业务仅一份 Service 与 ag-message Client。close/logout 先停止新链路与订阅，再清理旧容器；logout 后旧实例不得复用。

根工厂沿用 loginToken 优先与页面全局单例语义，配置 clientId 变化需关闭后重建。businessDataMode=mock 仅服务 Legacy，不能静默模拟新 Manager。内部旧独立业务 Client 仅用于隔离测试，不从包子入口导出。

Demo 的构建与 import 改为根 index.mjs。该变更不自动声明已完成真实浏览器端到端验收；核验根入口共享鉴权、关闭隔离、旧方法回归、类型声明和浏览器构建。

### 单聊 Hub 展示兼容（2026-09-28）

原始 Hub 帧缺少或为空的 `presentation_conversation_id`，仅当上报行 `RootConversationID` 与 `conversation_id` 相同且非空时，在查询投影副本中补齐展示 ID。子会话与根不一致时不猜测群映射；已有显式展示 ID 沿用原规则。归档帧和 AG 表镜像不修改，公开性、去重和最终 Store 消息收敛规则保持不变。

空的活动态 Store 消息若包含连续的 reasoning 前缀和一个末尾 assistant_message，查询投影允许将该文本项对应的公开 Hub 文本填入同一个 Store 消息。要求整个 Item 区间已同步、位置完整且唯一、无删除项，末项身份与 Hub 一致；不拼接 reasoning 正文。其他多文本/工具组合和缺失区间继续保守等待。非空 Store 摘要、终态或删除仍优先，重复查询/重放不重复追加。验证见 `hub-dedup.test.ts` 的逐片段、最终收敛及缺失/混合区间用例。

Demo 的 `debugStream=1` 诊断仅在本地控制台聚合阶段计数，每5秒最多一条、每页生命周期最多120条。不输出原始 IM 帧、SDK 快照、消息正文、错误正文或凭据，不持久化或上报；控制台写入失败隔离，不影响业务处理。

> 当前状态（2026-10-15）：旧 OpenIM、SingleAgent/Legacy 接口和 V1 单/多 Agent 页面已删除；下文提及保留旧页面的记录仅属历史。当前接入见 [迁移说明](../../docs/JS-OpenIM退役与迁移.md)。

# Multi Agent Workflow V3 — 第一阶段开发预览

沿用 V1 的多面板组织（Agent/会话、聊天、设置/技能/积分/桌面），业务调用使用新版统一 `@wuying-team/wuying-sdk` Client 及 Agent/Conversation Manager。V1/V2、旧 SDK 及项目整体 OpenIM 依赖保留；本 Demo 不调用 Legacy Manager 或初始化旧消息链路。不是完整 V3 交付。

## 2026-10-08 三部分实现增量（尚未发布）

后续真实Qoder验收补充：登录/同步、单会话创建、短文本收发、模型及ask配置读回、重命名、归档/恢复已通过；新工具审批实际出现，但Store.agent_id=`acp`与Hub产品实例ID的命名空间差异触发SDK禁用，尚不能答复。合成附件暂存返回BUSINESS_REJECTED，不能称为上传成功；云技能和知识库缺权威业务绑定。详细证据及未通过项见 [19 本地Qoder实测](../../docs/mindcenter-development/19-V1V2现状调研与V3开发规划.md#2026-10-08-本地启动与-qoder-实测)。本轮未使用Codex执行。

本节保留首次实现和自动测试状态；其后的真实Qoder验收增补优先。后面的旧日期章节保留历史记录，不能作为最新可用性声明。没有修改Gateway / AgentShell业务源码，也没有绕过真实Client登录。

| 模块 | 本次实现 | 仍需下游或真实联调确认 |
|---|---|---|
| 消息附件 | 选择/粘贴图片、多文件草稿、移除、发送引用、文件卡片、按需预览/下载；ResourceManager 的远程上传适配 | 当前 Gateway Relay 未放开附件辅助 RPC，上传仍会失败而非模拟成功；预览只有本地路径时不可用 |
| 工具交互 | Conversation 的实时审批/问题列表、合法选项、按题回答、过期/终态、回执、防重发 | 历史 Store 权限行没有选项，必须有授权的问时 Hub 帧才能操作；多值问题尚无远程 codec |
| 云技能 | 查询、安装、卸载、桌面级启停、任务结果及刷新核对；Provider/Platform 透传 | 需云技能服务确认的真实 DesktopId；本机磁盘技能不是此 HTTP 接口；Provider 级启停未提供 |

### 附件流程与限制

`ResourceManager.stageAttachment` → Gateway `stageAttachmentRemote` → 签名 HTTPS PUT → `completeAttachmentUpload`。
发送时先 `commitDraftAttachments`，再 `prepareAttachmentsForTurn`，最后 `ConversationManager.sendMessage`；所有控制调用走授权 IM Relay，字节不塞入 Relay JSON。

- 单文件 1 字节至 10 MiB，Demo 一次最多 8 个草稿。正式 Commit 会生成新 ID，SDK 以返回引用组成消息，不沿用草稿 ID。
- `discardAttachment` 仅移除未提交草稿，不删除历史消息文件。消息受理后释放本地草稿收据，访问改由授权副本的附件归属校验。
- 访问 URL 必须为 HTTPS 且可验证到期时间；不展示 Gateway 的 `file://` 路径，不把签名 URL 写入本地存储或诊断日志。
- **当前附件阶段发生超时后，尚不能从晚到 Relay 回执恢复上传流程。** Demo 保留“结果待确认”并锁定这一批附件发送/移除，不自动重传。刷新不会将它变为成功；需核对目标 Gateway 状态，不要靠切换会话重复上传来推断失败。
- Gateway 开放上传后，浏览器还需对象存储 CORS 暴露 `ETag`，并将明确的桶 HTTPS origin 配入 `DEMO_ATTACHMENT_ORIGINS`（逗号分隔）。服务器默认不开放任意 HTTPS 上传域名，禁止 `*`、凭据或带路径的配置。
- 保存消息附件到知识库、云盘文件直接转换为 Gateway 附件仍未接通，不能用 conversationId / IM groupId 冒充旧知识库业务绑定 ID。

### 交互行为

审批不受“正在等待 Agent 回复”按钮锁影响。刷新消息不再销毁审批答案或附件草稿；切换会话才取消旧视图订阅。

- 审批只发送当前请求给出的合法选择；不自动生成 allow/deny 或 Host 私有权限。
- `expectedVersion` 是 SDK 当前问时快照的版本栅栏，**不是 Gateway CAS**；服务端仍使用其现有授权检查。
- Gateway 的 `answers: string[]` 目前一元素对应一题。每题只支持一个映射后的选项值或一段文本；可选空题保留位置。同题多选、选项和文本同时回答返回 `UNSUPPORTED`，不会展平成多道题。
- 明确准入拒绝允许重新选择后手动提交；网络/协议不确定或可能已经执行的通用失败继续锁定，不自动重发。

### 技能目标身份

页面新增“云技能目标桌面 ID”必填输入。AgentShell 云技能页面使用真实 `desktopId`，当前 SDK 设备摘要只有 IM Runtime ID，因此不自动把 `r-…` 值传作云服务 IdentityId / DesktopId。明确目标为空时不请求；切换设备时清空目标。

安装、卸载使用查询时相同的 Provider / Platform；启停仅开放桌面级范围。返回 TaskId 后等待任务终态再刷新目录；部分失败、超时和未知不展示为已完成，也不自动重复提交修改。云端已装、磁盘已装、会话绑定是三个不同概念。

首次自动测试阶段没有重启服务或执行真实账号写入；随后已启动服务并进行了上面的Qoder实测。真实技能安装/卸载及附件完整上传仍未通过。API与技术链路见 [13 接口合同](../../docs/mindcenter-development/13-公开接口合同-初始化Agent与Conversation.md) 和 [19 现状与规划](../../docs/mindcenter-development/19-V1V2现状调研与V3开发规划.md)。

本轮自动验证：SDK完整511项、V3 Demo 54项通过；类型检查、ESM/CJS/DTS与V3 bundle构建、Node两种产物smoke通过。独立审查后的修正已纳入回归；测试使用合成凭据，不代表真实账号全链路通过。

执行过程中的思考、正文和工具结果使用前端打印效果平滑显示 SDK 已收到的增量；长段输出只保留少量待打印字符，收到完成状态时立即显示全文，避免动画落后于真实输出。历史快照直接呈现，替换或脱敏立即生效。用户停留在消息底部时随输出自动滚动，向上阅读时暂停跟随；系统减少动态效果设置下直接显示完整文本。此效果仅改变展示，不修改 SDK 数据或同步游标。

## 2026-09-30 会话补齐与下游依赖

### 登录刷新后实测（12:08）

- 恢复本地 3013 服务后，真实 Client 登录、设备目录、本机数据同步成功；可用产品为 Codex、Qoder，共 7 个产品。
- 当前账号 User 积分查询成功，累计使用 3,967。此前 SERVER_ERROR 本次未复现；其他范围与零值字段的业务含义未验收。
- 新建独立 Codex 会话 `df9d51e1-ce88-4a83-8628-53da5554e9c5`（SDK验收-20260930），创建、改名、归档、取消归档回执及目录变化通过；未修改原有用户会话。
- 模型目录与三种审批模式可查询。提交 gpt-6-astra + 每次询问失败，SDK 返回 FORBIDDEN，traceId `4479d0e1-c335-4324-b3da-7091dee53f61`。Gateway 对应日志在 12:08:36 报 `conversation owner does not match authenticated user`，traceId `fab86afd8dba19c148ff7fcab950471d`。
- 拒绝位置：Gateway `handlers_public_config.go` 的认证身份/owner 校验；relay 身份来自经过验证的 sender。该错误也涵盖认证信息缺失，需进一步核对命令 Auth 传递与会话 UserID，不能仅凭错误文本认定两者具体取值，也不能绕过权限校验。配置保存及实际模型应用未通过。
- V3 全部 23 项测试通过（server 测试需允许监听 loopback 端口）。文件、图片、知识库、技能写入和消息执行不属于本轮通过项。

### 积分查询补齐

2026-09-30 真实页面调试：账号连接与设备目录查询成功；User 积分查询返回 SERVER_ERROR，尚未验收成功。修正积分失败文案不再引导查看 Gateway 日志，CreditService 保留 HTTP requestId/statusCode 供关联诊断。所选本地 Runtime 同步返回 SYNC_NOT_READY；Gateway 端口仍在监听，但日志明确记录 credentials_unavailable、资源发现 NOT_LOGIN。需要刷新 AgentShell 登录态后继续验收；未创建测试会话或修改用户会话。积分失败是否与登录失效相关尚不能确认。

统一 Client 新增 `buildCreditManager(ctx)`，只复用既有 creditService/POP HTTP 链路，不构建 LegacyAgentManager 或启动 OpenIM。支持 `describeCreditPackageAgents` 和 `describeCreditUsageInfo`。V3 默认查当前账号（UsageType=User）；指定计费资源时必须明确输入 AgentType、计费资源 ID，先查套餐，再用返回的 AgentId 去重查询 Agent 用量。不能把桌面内 AgentId 或本地 runtimeId 猜作计费身份；AI 云电脑自动映射待服务合同确认。

展示套餐总额、已用、到期时间，以及各范围累计/日/周/周期用量、账号剩余和服务返回的趋势。周期积分由原 CloudAPI 层换算，页面不再次除以 100000。不同计费范围不直接求和，避免共享额度重复累加。沿用原 API 解析器的数值默认规则；这里是聚合信息，不是逐笔扣费流水。

失败不会显示为零消耗；套餐成功、用量失败时保留套餐并提示部分失败。查询结果按账号和请求序号隔离，退出/切换查询范围会丢弃迟到结果。不新增购买或充值。19 项页面辅助测试和 CreditManager 单测通过，V3 构建通过；真实服务返回及 AI 云电脑计费关联未验收。

- 已接配置实时订阅；编辑期间保留输入，检测版本变化后禁止覆盖，需刷新再编辑。保存后重新查询，不把 desired 配置等同于 Agent 已应用。
- 已接群聊添加成员、修改显示名、确认移除。写入使用打开弹窗时的版本；切换会话取消旧操作，失败或未知结果不重放。成员模型编辑仍待补齐。
- 消息新增执行状态查询；pending/streaming 消息提供停止入口，提交前读取 Turn，只有 active 才调用 cancelTurn。仅覆盖当前已加载消息，不等于全量活动 Turn 目录。
- 验证：18 项页面辅助逻辑测试通过，脚本语法及 JSDOM 初始化/断开状态写控件禁用检查通过。未操作用户现有成员或执行中的 Turn，真实写入仍待验收。

### 附件阻塞点

当前运行项目的 Gateway `internal/channel/httpapi/relay_session.go` 使用 `stdio.DecodeCommand` 放行远端 RPC。附件方法归属 channel-owned auxiliary，不在该解码表内（见 `internal/channel/stdio/decoder.go` 的 DecodeCommand 说明）。所以存在本地附件方法不代表 IM relay 能调用它们。需要下游提供经过授权校验的远端附件入口及传输/提交/访问协议，再接 ResourceManager，不能在 Demo 中绕过 IMServer 直连本机。

知识库和文件空间仍未定位对应的公开服务契约；保留独立待接入状态，不以附件或技能接口代替。工具交互、技能写操作、积分查询等不属于本批已完成内容。

## 2026-09-29 目录与版本更新

- SDK 更新到 `53ded34`，Gateway 更新到 `42768a2c`，Shell 保持 `1faf7b8dc`（分支无新提交，本地思考展示改动保留），MindAgent 联调依赖更新到 `148bcaa18`。
- SDK 的 Agent 产品成员集合改由 `gateway.listAgents` 决定，RuntimeData 仅按 ID 补充探测信息。空产品目录不回退为全实例目录；Hook、子实例、非主控 builtin 不作为普通产品。没有产品目录时仅保守保留明确的顶层 standard ACP 条目，不猜测主控。
- Agent 新增可选 `category: primary | agent` 和 `probeStatus`，保留未安装等原因；两种查询/订阅接口使用相同投影。只有 Gateway routing 声明的 primary 是主控，不按 Auto 名称归类。
- V3 单独展示主控；普通列表默认只显示启用且可用的产品，“显示全部”包含未安装产品而非全部内部实例。数量显示为“显示 N 项，共 M 项”，不计主控；搜索影响 N。
- 数据同步状态不等同于 Agent 可用性；会话状态中文展示。已有会话绑定不因产品目录过滤而删除或重建。
- V3 使用独立构建产物 `dist-browser/v3/index.mjs`，避免覆盖 V1/V2 的 bundle。原本的 `/mindcenter` 独立 bundle 不再被 V3 加载。
- 更新时的文档冲突保留归档入口，将远端 Legacy Manager 方法名同步到归档正文。更新前备份：`/tmp/sdk-v3-update-vSU43S`；文档 stash `e4d0794f37380653c6a5eaa3bbf3821a1eb68050` 保留，不提交、不推送。

## AgentShell 前端对齐（2026-09-28，第一批）

以 AgentShell 的运行环境限定、Agent 选择器、正文/工具过程分层为参考；不复制 Tauri IPC、桌面文件访问或其状态存储。所有业务仍调用公开 SDK。本批只修改本目录，不改 SDK、Gateway 或 AgentShell。

| 参考源（AgentShell 仓库） | V3 当前落地 | 尚有差距 |
| --- | --- | --- |
| `src/components/conversation/composer/ComposerAgentSelect.tsx`、`src/lib/agent-environment.ts` | 先限定当前 Runtime；默认显示可用 Agent；全部目录作为诊断视图 | SDK 尚无 envType/envId、产品隐藏标记等完整字段，不能按名称猜测内部 Agent |
| `src/lib/composer-agent-context.ts` | 选择与创建共享可用性约束 | SDK unknown 一律不可选，比 Shell 旧数据兼容规则更保守；不可用不等于未安装 |
| `src/components/conversation/transcript/renderers/ToolCallChip.tsx`、`AssistantTurn.tsx` | 正文与相邻工具调用分层；工具摘要可折叠；保留文本与工具顺序、展开状态 | 仅展示 SDK 已提供的 tool name/status/summary；不是 Shell 完整工具输入输出、审批结果或子任务视图 |
| `src/components/conversation/transcript/renderers/ThinkingPanel.tsx` | 明确不将 text 猜成 thinking | SDK Block 暂无 thinking 类型，需要先补公开模型与投影契约，再实现思考面板 |
| Shell 会话工作区组织 | 浅色聊天主区、用户/Agent 区分、可收起设置/诊断区 | 不复制语音、专家 Agent、任务中心等未约定功能 |

工具/正文一律按文本节点渲染，不执行返回内容中的 HTML。消息刷新在接近底部时跟随，阅读历史时保留滚动位置；更早历史加载的精确锚点与长列表虚拟化仍待优化。Agent 筛选变化不修改已有会话绑定。API 查询/订阅差异不变：listAgents 读取一次本地快照，subscribeAgents 订阅快照变化，不是额外的远端推送协议。

Agent 列表默认仅显示 `enabled=true && availability=available` 的普通产品；“显示全部 / 仅显示可用”按钮切换视图，切换设备或退出连接恢复默认。主控单列，全部视图中不可用项仍不能创建会话。数量由真实目录决定，不硬编码为两个。

后续顺序：先完成消息/TurnItem 到 Shell 展示结构的字段对照和缺口评审；再完善模型/审批配置联动；最后按独立契约接入工具审批、附件、知识库与积分。不能仅靠前端重绘宣称这些能力已完成。

## 启动

在 `wuying-sdk-nodejs` 下执行：

```sh
npm run demo:v3
```

`npm run demo:v3` 的 pre 脚本先构建独立 Node 浏览器模块，再启动服务。直接运行
`server.mjs` 会跳过构建；若缺少模块，登录窗口提示 `SDK_UNAVAILABLE`，请运行
`npm run build:demo:v3` 后刷新。该错误发生在本地模块加载阶段，未调用 Gateway。
`npm run demo:v3:go` 不强制构建 Node 模块；Go 模式可以独立使用，切到 Node 前需完成上述构建。

访问 `http://127.0.0.1:3013/examples/multi-agent-workflow-v3/`，不占用 V2 的 3012 端口。只监听 loopback；本机登录辅助要求同源 POST，不输出凭据。正式接入由宿主提供 authCode 或 LoginToken + SessionId + EndUserId，不依赖 AgentShell 本机文件。

需要登录地域的登录态还须传入登录服务返回的 `loginRegionId`，不能使用所选 Runtime 的地域代替。本机入口会读取 Shell 登录态的 `login.loginRegionId`；手工 AuthCode/LoginToken 入口有可选登录地域输入。SDK 从统一凭据透传到 IM 换票和授权 Runtime 目录；省略地域的旧登录路径保持兼容。`NOT_LOGIN` 可能包装不同的后端失败原因，不能仅凭此码认定 Token 过期或地域缺失；应使用真实请求 ID 核对。

## 当前验收状态（2026-11-07）

Node/Go 真实页面的单聊、群聊、消息流、历史复读、改名、归档恢复、ask 配置与积分查询已验收；
文件空间的字符串容量解码差异已修复并复测。首次 Go 页面立即取消曾被后端拒绝，稳定态的
公共 Go SDK 取消已核对终态；该异常保留 WARN。完整记录和未覆盖项见
[真实页面验收](../../../go-sdk/docs/DEMO_TEST_BRIDGE.md#2026-11-07-真实页面验收)。
以下旧阶段记录中的“尚未验收/尚未交付”用于保留演进事实，以该最新记录为当前验收口径。

## 初始接入范围（历史记录）

| 页面 | 公开接口 | 边界 |
| --- | --- | --- |
| 登录、设备目录 | Client.create / buildAgentManager / listRuntimes / subscribeRuntimes | 不模拟初始化；目录存在不等于在线 |
| Agent 搜索、详情 | subscribeAgents 的列表对象 | 无创建 Agent、无旧平台分类 |
| 单 Agent 创建 | createConversation(mode=single, agentId) | 可选可用 Codex/Qoder；真实执行待联调 |
| 群聊创建 | createConversation(mode=group, coordinatorAgentId, members) | 协调者限 group 能力，参与成员独立选择 |
| 会话查询、重命名 | subscribeConversations / listConversations / getConversation / renameConversation | 成功以回执及同步为准 |
| 消息、详情、流式、停止 | subscribeMessages / listMessages / getMessageDetail / sendMessageStream / cancel | 正文复用 SDK 投影，不累加旧消息格式 |
| 成员、模型、审批模式 | subscribeMembers / listMembers / listAgentModels / getConversationConfig / updateConversationConfig | 修改受 configure/writeVersion 限制，未放开底层能力 |

设备/会话切换会中止旧视图等待并取消订阅，不发送停止 Agent 的指令；显式“停止回复”才调用 cancel。创建弹窗展示等待、失败、traceId 和同步滞后状态。结果 unknown 锁定后续写操作，不自动重发；退出重连不代表未知操作已失败，仍须先核对服务端记录。

## 初始未交付项（历史记录）

- AI 云电脑严格筛选：公开 Runtime DTO 缺权威类型字段，当前列出授权运行环境用于本地联调，不能宣称仅展示 AI 云电脑。
- 成员编辑、附件、技能写操作、积分、ASP、场景、升级、知识库、工具审批：仍待接入，不使用旧 IM 兜底，不模拟成功。归档/恢复已接公开 SDK，但未操作现有用户会话做真实写入验收。
- 单聊、群聊、重命名、文本端到端尚须真实验收。现有本地 Gateway 模型初始化 HTTP 400 / missing agents、消息回执异常不会因页面迁移而被修复。
- 模型配置保存仅在 SDK 明确声明支持时开放；不能把配置写入当作实际模型切换成功。
- 尚未完成 V1 全量 UI/业务迁移（例如全部分割条、文件预览、辅助业务）。此阶段仅建立独立 V3 入口与核心链路。

## 早期验证记录（历史记录）

会话操作修复：归档/恢复与改名使用页面内确认/编辑弹窗，错误留在弹窗；新增独立“模型与审批设置”入口。模型目录与当前配置并行独立读取，模型目录失败不阻断审批查询。SDK 原固定 configure=false 已按 Gateway 公共 CAS 配置接口调整：有配置版本的非语音会话可保存，语音及缺版本群聊仍不开放。保存仅提交变更字段并携带 expectedVersion，回执只确认 desired 配置落库，不宣称 Provider 即时应用。真实页面已验证单聊模型目录、三种审批模式和保存按钮可用；未对已有用户会话执行写入。此前归档 BUSINESS_REJECTED 尚未查明具体原因，仍需真实写入复现，不能视为归档端到端修复完成。SDK 增加仅含关联号和结构化错误码的拒绝诊断，不记录自由文本错误或凭据。

UI/查询体验：统一工作台浅色样式、紧凑搜索栏、顶部业务导航、技能弹窗横向筛选与卡片结果；搜索框保留可访问标签。技能打开/切换范围时自动请求，刷新和重试仅锁定技能加载按钮，不锁聊天界面；按设备与请求序号丢弃旧结果。技能搜索/分类在成功结果内即时过滤；会话搜索按 Enter/搜索按钮提交，分页保留已提交条件。分别展示加载、空结果、无匹配和失败状态，未接通的业务不伪造内容。

展示范围调整：取消独立“主控入口”卡片，保留创建群聊时的协调 Agent 选择。页面顶部常驻“技能市场 / 我的技能、文件空间、知识库、积分消耗记录”四个入口，与会话设置分离。技能查询面板已接入但真实服务仍待验收；文件空间、知识库、积分目前仅为明确标注待接入的独立入口，不代表完整功能已交付。

2026-09-29 续验：此前自动化鼠标点击未触发动作，改用键盘 Enter 后，连接弹窗、本机登录、设备选择、Agent 筛选、会话搜索及历史消息读取均取得真实页面证据，不能将此前未验收误判为 SDK 模块加载失败。默认 Codex/Qoder 两项可用；全部产品共七项，其余五项未安装；Auto 独立展示。保留 bootstrap 模块失败提示。同步进入 ready 后清除过期的 SYNC_NOT_READY 提示，不清除其他业务错误。

本轮 V3 16 项测试通过，模块语法检查和 diff 检查通过。此前 SDK 112 项测试与类型检查通过；本轮未修改 SDK 核心或 Gateway/Shell 源码。V3 服务已重启，数据库及原有未提交代码保留。

### V1 功能迁移增量

| 功能 | 新实现及边界 |
| --- | --- |
| 会话搜索、独立刷新 | subscribeConversations(search)，单独管理列表订阅，翻页沿用已提交的查询条件，不受输入草稿影响 |
| 会话详情 | getConversation；只展示 SDK 返回值 |
| 消息刷新、回到最新 | 重新建立当前会话订阅；滚动到消息底部，不重新发送 |
| 归档、取消归档 | archiveConversation/unarchiveConversation → gateway.updateSession(extraPatch.archived)，已核对 Gateway handleUpdateSession；用户确认后执行，失败/未知不自动重试，列表以同步为准 |
| 授权技能市场、已装技能 | 同一个 Client.buildSkillManager，调用 listAgentAuthedSkills/listInstalledSkills；不构建 Legacy Manager，不启动旧消息连接 |
| 技能搜索、分类、详情 | 基于真实返回结果过滤；区分管理员禁用、用户禁用、已授权与已安装；不把失败当作空列表 |

技能 HTTP 实测在本地 Runtime 返回查询失败，具体服务/授权原因尚未确认；这部分仅完成接口接入，不能认定真实业务链路通过。旧 ListInstalledSkills 下游参数仍叫 DesktopId，而 SDK 公开参数为 runtimeId，不擅自推导替代 ID。安装/卸载/启停待 AI 云电脑目标身份确认后开放。知识库与文件消息仍独立；积分只规划查询，不加入购买。

```sh
node --test examples/multi-agent-workflow-v3/*.test.mjs
node --check examples/multi-agent-workflow-v3/page.mjs
./node_modules/.bin/vitest run src/internal/service/business
```

测试替身仅用于测试文件验证参数和订阅清理；生产 Demo 只调用真实 Client。人工验收：连接→选择 Runtime→查看 Codex/Qoder→创建单聊；另测协调者与成员不同的群聊；检查失败直接显示于弹窗、切换设备不串数据、重复订阅释放，以及真实收发和历史分页。

## 2026-09-30 重编译后：Qoder 配置失败与身份核验

### 1. 更新、编译和启动结果

- 四个仓库均完成 fetch，当前分支与跟踪分支 ahead/behind 均为 0/0，没有新增提交或需要合并的冲突；保留全部原有未提交变更，没有提交或推送。
- SDK：`feature/gateway-im-optimzie` / `53ded34`；Shell：`codex/group-conversation-handoff-mcp-design` / `1faf7b8dc`；Gateway：`fature/im-agentgateway-optimize` / `42768a2c`；MindAgent：`codex/session-capability-overlays` / `148bcaa18`。
- 停止旧 Shell/Gateway；仅删除 Shell 的 `src-tauri/target/debug/incremental`（约 6.7 GiB，可由编译重新生成），保留数据库、登录态和依赖缓存。Shell 重编译设置 `CARGO_INCREMENTAL=0`。完成后系统盘可用约 161 GiB。
- Gateway `pnpm provision:gateway`、Shell `pnpm dev:app`（Rust 编译约 4m13s）、MindAgent `npm run build:agent-server`、V3 独立 tsup bundle 均构建成功。Shell 使用本地 Gateway sidecar；没有下载覆盖为正式发行版本。
- Shell 前端 `127.0.0.1:1420`；Gateway PID 54949 / `127.0.0.1:29437`；MindAgent PID 57792 / `127.0.0.1:7331`；V3 PID 53488 / `127.0.0.1:3013`。Gateway 16:58:21 日志确认 MindAgent WebSocket 和 HTTP healthz 健康。
- 本次运行的 MindCenter 根目录：`/Users/liangdong/Documents/workspace/codex/MindCenter/Temp-SDKV2本地联调-01a08171-eba8-72c2-ad79-c464efc64abb`。Gateway 实际使用该目录的 `local-debug/agent-gateway.db`，没有切换到另一份历史数据库。

### 2. 身份与 Token 记录（不保存明文）

重启后的 Shell 沿用已有登录会话，没有强制退出或要求用户重新输入密码。当前凭据 obtainedAt 为北京时间 16:55:20.266；V3 通过本机 `POST /api/local-login` 读取同一份 Shell 登录态，Client ID 为 `sdk-v3-demo`。17:04 再核对，登录身份和两个登录凭据指纹未变化。

| 层次 | 本次证据 |
| --- | --- |
| Shell / SDK 业务用户 EndUserId | `tongxian` |
| LoginToken SHA-256 前 16 位 | `9fbf997cff896088` |
| SessionId SHA-256 前 16 位 | `19408b19674f273a` |
| ConsumerUserGetExtToken 返回 ImUserId | `ba4807ff67067ce4` |
| IM Token SHA-256 前 16 位 | `70a225ce57c83c04` |
| IM API / WS | `https://jvs-im-enterprise-test0.wuyinggw.com` / `wss://jvs-im-ws-enterprise-test0.wuyinggw.com` |
| 本机 RuntimeId / IM targetUserId | 均为 `r-08u3mes7h53p1v9we` |
| 新会话数据库 user_id | `tongxian` |

IM 凭据证据来自一次性诊断脚本使用相同 Shell 登录态和 Client ID 调用真实 SDK `getIMCredentials`，并非从浏览器抓包提取；两次独立换票返回相同 IM ID 和 Token 指纹。POP RequestId 分别为 `01A0F18A-93BC-1BD3-9F02-8755FF1CB569`、`01A0F18F-2627-185D-9BF0-4A6AD0F9C9B2`。返回的 `expireSeconds=7776000000` 仅按原值记录，单位/异常值仍需服务契约核对，不将其解释为已验证的有效期；Shell expiresAtMs 为 null。

该脚本首次尝试使用内存 IndexedDB 等待同步，90 秒内未到 ready，且未进入创建步骤；未绕过同步检查。实际创建和两次修改均由 V3 页面完成，不能把脚本尝试当作 Node 端完整验收通过。

### 3. 新建会话与两次独立修改

- 页面登录 → 选择本机 → 同步 ready → 新建单 Agent 会话，选择 Qoder。
- 会话名：`SDK-Qoder-身份复现-0930-1702`。
- conversationId：`92b0f35a-b962-4bcf-a763-835b473b8eb4`。
- Qoder agentId：`ag_7c9c150f-439e-5168-b61f-7d38ab104a1b`。
- Gateway 17:01:53 确认创建成功，耗时 7133ms，traceId `4505f0b0b95b6664251bb09351305e60`。页面随后显示新会话，数据库确认 owner 为 `tongxian`。
- Qoder 模型目录成功返回 17 项，包括 Auto、Efficient、Performance 等；查询不是本次阻塞点。

| 操作 | 模型设置 | 审批设置 |
| --- | --- | --- |
| 修改字段 | `modelId: efficient` | `permissionPreset: ask`（每次询问） |
| SDK 方法 | `updateConversationConfig` | `updateConversationConfig` |
| Gateway 方法 | `gateway.updateConversationConfig` | `gateway.updateConversationConfig` |
| IM relay / JSON-RPC requestId | `3f451d51-002d-480e-982a-74db877093d8` | `8de7513b-367f-43b3-847f-e76d4441eff0` |
| SDK traceId | `2a73adb3-90ef-4f4a-a389-645d620bfa73` | `5ed016a0-c882-4470-9771-dbf4e8110a6a` |
| Gateway traceId | `6481961e7168ea87ff375649b9a502ea` | `d0abf2686ddb58a03f0b75c2b5ece285` |
| Gateway 时间 / 耗时 | 17:02:29 / 4ms | 17:03:04 / 7ms |
| RPC / SDK 错误 | `-32004`, `unauthorized` / `FORBIDDEN` | `-32004`, `unauthorized` / `FORBIDDEN` |

两次保存分开提交：模型操作保持审批不变；审批操作选“不修改模型”。每次请求还携带 conversationId 和同步配置的 expectedVersion；本轮未抓取完整原始请求报文，不虚构 expectedVersion 值。RPC ID 来自浏览器 `mindcenter.rpc_rejected` 日志，Gateway trace 来自对应会话及时间窗口，两者不是同一种 ID。

Gateway 两次原始错误均为：`unauthorized: conversation owner does not match authenticated user`。只读查询确认 model、permission_preset 仍为空，updated_at 仍为 `1790758906350`，没有配置落库，也没有调用 Qoder 切换模型。该错误是 Gateway 返回的业务拒绝，不是 IMServer 传输失败，更不是模型 Provider 拒绝。

### 4. 代码定位与原因

以下 Gateway 路径相对上述活动根目录下的 `agent-gateway`：

1. `internal/pop/machine_login.go:32-47,85-86`：从同一冻结登录态取得 human IM ID（OwnerIMID）与业务 EndUserId（OwnerUserID），代码明确区分这两类身份。
2. `cmd/server/machine_relay_wiring.go:80-83`：Identity 同时包含 Owner、OwnerUserID，但 OpenRuntime 仅把 sender 传给 OpenRelay。
3. `internal/channel/relay/service.go:207-210,227`：先验证 sender 等于当前登录 Owner IM ID，再将 `req.SenderUserID` 传入 OpenRelay。
4. `internal/channel/httpapi/relay_session.go:38`：构造 `AuthContext{Method: AuthIMOAuth, Identity: sender, Verified: true}`，这里的 Identity 是 IM ID，而不是业务用户名。
5. `internal/core/engine/handlers_session.go:149-161`：创建会话优先采用 Shell CredentialHolder 的 EndUserId，因此实际落库 owner 是 `tongxian`。
6. `internal/core/engine/handlers_public_config.go:36-37`：直接比较 `cmd.Source.Auth.Identity != conv.UserID`；本链路把 IM ID 与业务用户名作等值比较，导致拒绝。第 42 行才执行 CAS 保存，本次尚未执行到该位置。

SDK `src/internal/integrate/gateway/production-integration.ts:194-199,521` 将配置调用转换为 relay JSON-RPC，`decodeRPC` 将 `unauthorized` 映射为 FORBIDDEN；本次返回明确业务拒绝，不再是此前的 OUTCOME_UNKNOWN。V3 的“请退出后重新连接”是通用提示，不能解决这一身份空间不一致的问题。

Gateway 日志文件：`/Users/liangdong/Library/Logs/MindCenter/plugins/agent-gateway/logs/agent-gateway-2026-09-30_16-55-21_54949.log`；模型拒绝第 1286 行，审批拒绝第 1343 行。

### 5. 修复边界与本轮未做事项

- 建议在 Gateway 受信任的 relay 身份边界，将已校验的 Owner IM ID 映射为同一冻结登录代际的业务 principal，再统一创建与配置鉴权口径；必须同时考虑租户、登录切换/失效及历史会话 owner。
- 不删除 owner 校验，不信任客户端额外填写的 EndUserId，不为了通过测试直接改数据库 owner，不用重试或重新登录掩盖根因。
- 本轮未修改 SDK/Gateway/Shell 的鉴权业务代码，未提交或推送。保留新测试会话和运行服务用于后续复核；没有发送聊天消息或调用付费模型。

## 使用同一 Demo 测试 Go SDK

在 Node 目录执行 `npm run demo:v3:go`（或 `node examples/multi-agent-workflow-v3/server.mjs --go`），
登录窗口选择“Go SDK（本机测试桥）”。首次 Go 连接自动编译同仓 Go SDK 的测试宿主；Go 模式
无需 Node 浏览器 bundle。切换 SDK 请退出后重新连接，页面顶部会显示当前已连接的 SDK。

该模式通过同源代理执行真实 Go SDK，覆盖现有 Demo 操作；方法清单来自 Go 的 113 个生成
入口。不会失败回退 Node、自动重发写操作或保存另一份业务状态。关闭连接会释放 Go Client
并清理该次临时缓存。原 Node 模式和原有登录方式仍可用。

启动前提、七个 Manager、订阅/流/附件转换、权限保护、预算及完整测试命令见
[Go 测试桥说明](../../../go-sdk/docs/DEMO_TEST_BRIDGE.md)。

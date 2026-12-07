# 01 接口、运行时、鉴权与 Agent

> 目标方案；来源：17 §2–4/§16、07、15/16。任务编号供实施与测试追踪。

## A. 对外接口与内部适配

### A1. 接口形态

- 复用 `Client → AgentManager` 入口，新增九个子命名空间；`connect/disconnect/getConnectionState` 在 AgentManager 本体。
- 保留 `Client.create/buildAgentManager/close` 生命周期；不另建独立 SDK 单例。
- 新域默认采用 Promise、StreamHandle、可注销监听。旧接口的 ExecutionContext/CallOption/回调模式不全局改写；共享 trace/timeout 基础设施，转换集中在边界。
- 协议描述使用 JSON Schema 2020-12 + Service Descriptor。`agw.v1.*` 是公共协议方法；`gateway.*` 是 Gateway 绑定，两者不是同一个名称空间。
- IM protobuf 仍是底层传输编码。不能用 protobuf 生成物替代公共 JSON 契约，也不能把 `agw.v1.*` 未经映射直接发送到现有 IM 命令端口。

### A2. 内部分层与五个 SPI

| SPI（17 §16 的职责名） | 业务职责 | 真实实现与边界 |
| --- | --- | --- |
| ConversationService | W1 建会：参数与幂等语义、响应解释 | SDK 构造 `gateway.newSession`，委托中继；不是本地造会话假装远端成功 |
| MessageService | W2 发送受理；取消的业务封装 | send 经中继；cancel 实际为 W5；不把 IM ack 当 Turn 完成 |
| GatewayDbReader | W3 会话、Turn、Item、气泡查询 | SDK 定义查询语义，接底层存储；无 DB 模式走远端查询，不把空读结果当不存在 |
| EventSubscription | W4 订阅句柄、离散帧、回放完整性 | 依赖底层帧能力；listEvents 逻辑可归此接口，但默认承载 W5 |
| GatewayRelay | W5 Gateway 命令与响应中继 | 依赖真实寻址/超时/错误/权限契约；不公开任意命令逃逸接口给客户 |

W0 表示“本地 API 编排、无 Gateway 业务命令”，不表示生产 `connect()` 无需联网。

现有 `internal/service` 已有同名/近名服务。落代码时沿用窄接口和依赖注入，不为凑五个名字复制业务层；内部 SPI 可加语义明确的命名后缀。定义 typed binding 表校验公共方法映射，底层 Relay 仍可用泛型字符串命令接口。

### A3. 任务与验收

| 任务 | 交付物 | 验收 |
| --- | --- | --- |
| A-01 | 公共 DTO、方法清单、错误码、事件 schema、黄金样本 | 39 项一一登记；必需字段缺失拒绝，新增未知可选字段可读 |
| A-02 | AgentManager 子命名空间与容器装配 | 同一实例共享连接和身份；close 后不再产生网络/事件 |
| A-03 | 五个 SPI、真实/Mock 注入点 | 测试替换 SPI 不改公共签名；未注册命令不返回通用成功 |
| A-04 | AgwError 转换器 | HTTP 大写/JSON-RPC data.code/网络错误可区分；保留 cause、trace、method，秘密脱敏 |

兼容规则：新模型与旧 Message/EventType 隔离导出，避免类型名冲突；暂不机械删除旧配置。对不兼容远端版本显式失败，不悄悄回退 OpenIM/直连。

## B. Node.js 运行时与生命周期

### B1. 需要新增/调整的能力

| 现有资产 | 复用方式 | Node 缺口 |
| --- | --- | --- |
| Client/Container/Manager | 保留装配和销毁模式 | 检查进程全局单例，防不同客户/用户共享 token 和缓存 |
| native-im transport/command/proto | 复用协议、请求关联、重连基础 | 注入 Node WS/fetch/时钟/随机源，验证二进制与 bigint 边界 |
| IndexedDB/Memory Store | 复用测试与缓存契约 | Node persistent 驱动未确定；Memory 不等价于持久化 |
| WebSDK/桌面流化集成 | 浏览器入口继续可用 | Node 入口不得在 import 阶段求值 DOM、window、CDN loader |

### B2. 开发任务

1. B-01：盘点入口到 OpenIM loader 的依赖图，隔离浏览器专用集成；Node 新入口只装配原生 IM。
2. B-02：确定最低 Node 版本与 ESM/CJS 发布范围；建立纯进程 import、创建、连接、退出测试，不用 jsdom 证明 Node 可用。
3. B-03：统一“已登录/连接已就绪/缓存可读/同步已追平”状态，避免仅 await 初始化就认为历史完整。
4. B-04：实现连接单飞、断开停止重连、销毁取消订阅/请求/定时器/写队列。WS 断线不得自动调用远端 conversation.close。
5. B-05：登录上下文隔离到租户/应用/用户/目标 Gateway；切用户令旧异步回调失效，清理对应 SDK 缓存，不清客户业务数据库。
6. B-06：persistent 支持注入适配器；Node 默认驱动选型作为决策项。选型未定可先完成 ephemeral 的真实闭环，不宣称双模式已验收。

验收：同进程两个身份不串消息；反复 connect/disconnect/close 不泄漏监听和活跃句柄；导入无浏览器全局时成功；断网恢复与正常退出均可测。

## C. Client 初始化鉴权（评审结论）

本次只扩展登录凭据入口，不重建鉴权体系，不新增账号密码登录或强制引入 AuthCenter。

### C1. 输入与优先级

保留 `Client.create(options, userConfig)`，options 新增 `loginToken`、`sessionId`、`endUserId`；`clientId` 沿用原配置。

| 条件 | 处理 |
| --- | --- |
| 有非空 LoginToken | 优先使用传入凭据，跳过 AuthCode 换票；同时提供 AuthCode 也不使用 |
| 没有 LoginToken | 原样沿用 AuthCode → GetStsToken → RefreshLoginToken |
| 两者都没有 | 参数错误 |
| LoginToken 分支缺 SessionId/EndUserId | 参数错误，不回退 AuthCode |
| LoginToken 无效或过期 | 按刷新逻辑处理或报错，不自动回退 AuthCode |

SessionId 用于匿名 CloudAPI 和 IM 换票；EndUserId 用于复用现有 RefreshLoginToken。这里的 SessionId 是登录会话标识，与业务 Conversation 无关。

### C2. 开发要点

1. 扩展初始化参数并实现上述分支；旧 AuthCode 调用方式与认证启动时序不变。
2. 两个分支统一得到 `SessionId + EndUserId + LoginToken`，供下游读取；解除对具体 AuthCodeCredential 类型的强依赖。
3. LoginToken 分支直接建立凭据状态，不调用 GetStsToken；后续复用 RefreshLoginToken，不把外部 token 的剩余有效期假定为完整默认时长。
4. Agent 查询继续使用登录凭据；IM token 仍通过换票获取，不能把 LoginToken 当 IM token 或 16 号 AccessToken。

验收：LoginToken 优先、仅 AuthCode 行为不变、空凭据/缺配套字段报错、LoginToken 失败不切换身份来源、两条路径均能供查询与 IM 换票使用。实现细节见 [I01](./10-内部业务算法与联调闭环.md#i01--凭据取得刷新与身份隔离)。

16 号的 AppKey/AccessToken/AuthCenter 是参考设计，不作为本次初始化改造的前置依赖；IM 新通道的真实握手仍须与底层实现对齐。

### C3. 刷新与可靠性补充

| 项目 | 实现规则 |
| --- | --- |
| 自动刷新 | SDK 复用 RefreshLoginToken，维护内部最新凭据；不修改调用方配置对象，失败不回退 AuthCode |
| 外部有效期 | 允许提供可选 `loginTokenExpiresAt`（拟定字段，Unix 毫秒）；未提供时有效期标为未知，不从初始化时刻假定还有两小时。保留周期刷新，并处理服务端过期响应 |
| 服务端有效期 | 换票/刷新响应若提供可信有效期则优先采用；当前解析器未读取该信息，不能宣称已支持。缺失时本地刷新策略不代表服务端真实有效期 |
| 就绪语义 | LoginToken 分支字段完整即可完成凭据 ready；ready 不等于服务端已验 token，也不等于 IM 已连接 |
| 并发刷新 | 同一凭据共享执行中的刷新 Promise；退出或身份变更后的旧响应不得覆盖新状态 |
| 响应校验 | 首次换票校验 SessionId/EndUserId/LoginToken；刷新结果必须含非空 LoginToken，校验通过后再替换内部值 |
| 日志 | 不输出 token、token 前缀或 Secret；诊断仅记录错误码、traceId 和必要的脱敏上下文 |
| 单例保护 | 当前 Client.create 会返回已有全局实例。新增入口不能悄悄忽略不同凭据或切换旧实例身份：同配置允许复用，不同凭据/配置建议明确报错，要求先 close 并按既有 resetInstance 流程重建；是否取消全局单例另行评审 |

代码落点：ClientOptions/Client 凭据工厂、统一 Credential 能力、ServiceContainer 装配、AuthCode 类型判断处、凭据 ready/refresh、测试和 Demo。旧 AuthCode 初始化方式保留，不为新增入口要求客户修改旧参数。

补充验收：有效期未知/临近过期、空刷新响应、并发刷新、刷新中销毁、不同凭据重复 create、日志无 token。不同凭据重复 create 的具体错误码与可选有效期字段在实现时统一登记。

## D. Agent 发现与运行目录

范围更新：旧 listAgents 计划改名 ListAgentsOld，新 listAgents 独立实现；不增加 RuntimeManager。getBySubId/getAgent/warmAgent 暂不需要，下表相关行仅为原设计来源。新增 listAgentModels 候选同走 GetRuntimeData，但用独立模型 decoder；`agent.modes` 的 schema、Agent 关联及实际取值待确认。当前范围以 [06-A0](./06-实施顺序决策与证据.md#a0-当前接口范围2026-09-11-评审收敛) 为准。

### D1. 两个接口用途，不能互相替换

| 能力 | 路径 | 输出用途 |
| --- | --- | --- |
| 现有 `AgentManager.listAgents`（需改造） | AgentService → AgentRoutes → AI 云电脑走 GetRuntimeData；旧场景保留 ListAgentInstances | 统一对外查询入口，返回指定 Runtime 的 Agent 列表；不要求客户调用底层数据接口 |
| 新 `agentMgr.agents.list` | W5 → `gateway.listAgents` / CmdListProductAgents | 目标 Gateway 产品目录、功能特性、可用性；不是运维完整实例清单 |
| `agents.getBySubId` | 文档为 HTTP-only `/agent/by-sub-id/{subAgentId}` | 子 Agent 详情；中继映射未确定，不能编造 gateway 方法 |
| `agents.warm` | W5 → `gateway.warmAgent` | 预热/取得可用信息，不等价于创建会话 |

“匿名接口”是不使用 AK/SK 签名，不是无用户鉴权。当前请求携 SessionId/LoginToken，固定 CloudDesktop；现有公开查询参数尚不足以证明指定桌面过滤已完成。

### D2. 开发任务

1. D-01：指定 AI 云电脑的查询接入 GetRuntimeData，传 RuntimeId 与 DataType=agent.list；请求及转换规则见 D3。旧场景保留 ListAgentInstances，不通过失败回退混合查询范围。
2. D-02：内部建立 `业务 Agent ID → Gateway agentId + desktopId + gatewayInstance + 承载路由` 的解析结果；区分产品目录 ID、实例 ID、IM 用户 ID。
3. D-03：从新响应解析 AI 云电脑 Agent 信息；缺路由返回明确错误，不按名称猜测或选列表第一项。
4. D-04：去掉新入口对 OpenIM 在线状态的强依赖；显示 available/disabled/unavailable 等能力状态，不将 IM 在线等同 Agent 可执行。
5. D-05：目录变更事件触发重新拉快照。目录缓存按 Gateway/桌面作用域隔离；不把 `agent.catalogChanged` 当作持久事件漏补。

兼容：旧查询字段仍可读；旧 Agent 的 imId 留在旧模型/路由适配器；新 DTO 不以 imId 为业务主键。无明确依赖证据时不计划“替换外部 Agent SDK”，当前代码使用项目自身 CloudAPI 客户端。

验收：同名 Agent 不误路由；同用户多桌面正确过滤；禁用 Agent 不被当成可执行；两类 list 的结果和用途在 Node demo 中明确区分。

### D3. GetRuntimeData 接入规则（2026-09-11 确认）

本能力归入现有 Agent 列表查询，不新增客户必须调用的 GetRuntimeData 入口。以下为开发方案，尚未实现。

1. **路由**：查询参数明确目标 RuntimeId；AI 云电脑分支调用 `POST /get_runtime_data`，固定 `DataType="agent.list"`，`MaxSchemaVersion="1"`。公开参数命名与现有接口统一，不能仅按 ID 前缀猜资源类型。
2. **鉴权**：复用初始化得到的 LoginToken+SessionId；登录上下文补充可选 loginRegionId，办公网络 ID 登录时必传。该接口不要求 EndUserId，但 SDK 刷新仍需要它。SessionToken 是服务端另一认证选项，本期不因此新增初始化方式。
3. **协议**：域名、Content-Type 和公共参数待确认；不能直接套用现有 POP Action/Version 和表单编码。
4. **解析**：读取 RequestId、Data；验证 RuntimeId/DataType，按 SchemaVersion 解码 JSON 字符串 Payload，再转换 SDK Agent。未知版本、无效 JSON、缺失数据不伪装成空列表。
5. **版本**：DataVersion 为事件毫秒数，按身份+RuntimeId+DataType 管理缓存版本，检查整数精度；不是 IM 消息游标，也不单凭版本号推断 Agent 在线。
6. **兼容**：旧查询继续原链路；新分支失败明确返回错误，不静默回退旧列表，不强制追加 Gateway agents.list。`agent.modes` 不混入本次列表查询。
7. **剩余门禁**：Payload 的 agent.list schema/样例，以及 Agent/Gateway/IM 身份关联字段；补齐后才能确定字段映射、列表完整性和后续建会寻址，不猜造路由或 total。

验收：RuntimeId 和鉴权透传、条件必填 LoginRegionId、双层 JSON 解码、空列表与缺失 Payload 区分、未知 schema、旧响应晚到、旧查询回归。请求/响应外层依据本轮用户提供的接口表及两张截图。

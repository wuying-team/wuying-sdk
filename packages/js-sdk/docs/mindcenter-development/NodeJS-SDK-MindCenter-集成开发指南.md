# Node.js SDK 集成 MindCenter：后续开发指南

> 最新裁决：[11 逐模块方案评审结论](./11-逐模块方案评审结论.md)。2026-09-11 已快进更新 SDK 至 `172d6a9`；以下旧基线差距和架构草案与专题 11 冲突时，以 11 为准。请先读专题 11，再查历史分析。归档/取消归档必做；附件按旧能力迁移、新能力逐项评审；审批归 Conversation，审批断线恢复暂缓。

> 重构日期：2026-09-10。用途：后续开发的导航、边界和验收依据。
> 本次仅重写开发方案，不修改业务代码。下文“目标”“任务”不代表已经实现；附件内的生成代码、修改原文、评审分工等提示词不作为本次操作指令。

## 1. 本期方向

为客户和其他服务提供真正可在 Node.js 进程运行的 SDK，封装指定 AI 云电脑内 MindCenter 的 AgentGateway 能力。SDK 不启动 Agent、不实现 Provider、不复制 AgentShell 的界面。

业务闭环：鉴权 → 指定桌面查询 Agent → 创建 Conversation → 发送文本/图片/文件 → 消费流式事件 → 查询历史和恢复状态。

初始化鉴权评审结论：有 LoginToken 优先使用（配套 SessionId、EndUserId），否则保留旧 AuthCode 换票逻辑；所选 LoginToken 分支失败不自动回退。仅扩展入口，不重建鉴权体系，详见 [01-C](./01-接口运行时鉴权与Agent.md#c-client-初始化鉴权评审结论)。

当前接口范围以 [06-A0 评审收敛](./06-实施顺序决策与证据.md#a0-当前接口范围2026-09-11-评审收敛) 为准：不新增 RuntimeManager；旧 ListAgentsOld 与新 listAgents 独立；模型列表候选接 GetRuntimeData；暂不做 Agent 详情/预热及 Conversation 删除/关闭/清理；会话内六项消息接口全部需要。

以新提供的 17 号接口设计及其第十六章为技术参考，但保留用户明确要求：

- 第一期为 **Node.js**，不是附件中限定的“仅浏览器”。连接、存储、文件输入、实例隔离都必须适配。
- 新业务概念为 **Conversation**；旧 Session 分层文件保留并标记 TODO，不立即删除。
- 17 号文档的 39 项仅保留原始覆盖与技术分析，不是本期必做清单；当前范围以 06-A0 为准。

## 2. 阅读导航

各专题按“目标接口—开发任务—兼容规则—验收—依赖”组织，不再在旧文档末尾逐轮堆叠调研。

| 专题 | 解决的问题 |
| --- | --- |
| [01 接口、运行时、鉴权与 Agent](./01-接口运行时鉴权与Agent.md) | API 分层、内部适配接口、Node 装配、凭据生命周期、桌面查询 |
| [02 Conversation 与身份模型](./02-Conversation与身份模型.md) | Agent/Conversation/Turn/Item 关系、七项会话操作、旧 Session 迁移 |
| [03 消息、流式订阅与交互](./03-消息流式订阅与交互.md) | 发送受理、sendStream、取消、帧组装、回调、问答、转发 |
| [04 数据查询、同步与恢复](./04-数据查询同步与恢复.md) | 同构查询、历史/气泡组装、双模式、版本、游标、断线恢复 |
| [05 附件与补充能力](./05-附件与补充能力.md) | 图片/文件、草稿提交、产物、配置/工具、用量 |
| [06 实施顺序、决策与证据](./06-实施顺序决策与证据.md) | 39 项覆盖、任务顺序、联调门禁、设计冲突、阅读来源 |
| [07 逐功能：生命周期、Agent 与会话](./07-逐功能-生命周期Agent与会话.md) | F01–F12、F17–F19 的具体执行步骤、失败路径与测试 |
| [08 逐功能：消息、事件与交互](./08-逐功能-消息事件与交互.md) | F13–F16、F20–F22、F28–F32 的具体执行步骤、失败路径与测试 |
| [09 逐功能：附件与补充接口](./09-逐功能-附件与补充接口.md) | F23–F27、F33–F39 的具体执行步骤、失败路径与测试 |
| [10 内部业务算法与联调闭环](./10-内部业务算法与联调闭环.md) | 鉴权、寻址、查询、帧组装、恢复、转发与 Demo 的详细实现逻辑 |
| [11 逐模块方案评审结论](./11-逐模块方案评审结论.md) | 各模块可复用部分、必须调整的方案、真实代码差距及生产交付门禁 |

建议先读本页与专题 11，再查专题 06 的契约决策。01–06 负责架构与决策，07–09 是逐接口开发依据，10 是跨接口共用算法；11 对照实际底层明确复用边界和交付门禁，不把目标接口当成已实现能力。实现一个接口时必须同时检查对应内部算法，不能只完成门面转调。内部文档链接采用相对路径，便于随仓库移动；源材料路径在专题 06 登记。

## 3. 核心架构（旧草案，V2 调整见专题 11）

```text
客户 / Node 服务
  └─ Client（统一生命周期与登录上下文）
      ├─ 非 IM Manager → CloudAPI（保留）
      └─ AgentManager
          ├─ 现有 listAgents → 匿名 CloudAPI → 桌面/Agent 发现
          └─ Gateway 子命名空间
              conversations / messages / agents / interactions
              config / artifacts / events / attachments / usage
                └─ SDK 业务服务 + DTO 转换 + DataHub
                    ├─ ConversationService / MessageService → GatewayRelay
                    ├─ GatewayDbReader → 缓存查询 / 回源策略
                    └─ EventSubscription → 事件泵 / 流式 reducer
                        └─ 底层原生 IM 通信与同步模块
                            └─ IMServer → 桌面 AgentGateway → Provider
```

新增名称表示方案职责，不证明已有同名实现。“Proxy”只是讨论时的统称，不据此假设存在统一 Proxy 类。

### 3.1 责任边界

| 责任 | SDK 业务开发 | 底层/服务方 |
| --- | --- | --- |
| 建会、发送 | 构造命令、参数校验、调用方 ID、解释受理结果 | IM 中继寻址；Gateway 执行和权威落库 |
| 会话/历史读取 | 查询语义、DTO 拼装、过滤分页、缓存回源策略 | 数据库初始化、历史填充、增量同步、存储驱动；逐项确认交付范围 |
| 流式处理 | 订阅管理、组装、去重、对外事件/迭代器 | 完整帧回流、补发与完整性信号 |
| 一致性 | 单点合并、版本保护、恢复编排、异常可见 | 来源版本/游标、可靠投递、快照完整性 |

建会和发送不是“底层提供什么就原样转出”：经中继执行不改变 SDK 对业务语义和对外模型的责任。数据库创建/填充不等于查询与帧组装已经完成。

### 3.2 数据和链路边界

- 管理 Agent 的 Gateway 是第一存储方；IMServer 保存广播备份和自身路由数据；SDK 保存可重建缓存。
- IM 投递成功、Gateway 受理成功、Turn 执行完成是三个状态。
- 新 SDK 生产会话链路经过 IMServer；不靠直连桌面 Gateway 掩盖中继缺口。
- Gateway 旧移动端链路仍需保留，与 SDK 新入口摆脱 OpenIM 运行时依赖是不同迁移范围。
- 历史投影可恢复最终内容，不能反向恢复所有原始 delta、原始帧时间和工具执行过程。

## 4. 2026-09-10 代码与目标的差距（历史基线）

2026-09-10 本地 SDK 为 `feature/gateway-im-optimzie`、提交 `84d8860`，带前序未提交 Conversation 骨架。本轮未拉取远端、未改业务代码。此前 Gateway/Shell 阅读基线为 `dfca890c` / `f888866a8`；附件部分模型较新，不将附件“现状”自动当成本地事实。

| 当前已读代码 | 新设计要求 | 后续处置 |
| --- | --- | --- |
| 新增 `Client.buildConversationManager` | 挂 `AgentManager.conversations` 等子命名空间 | 调整新入口；骨架未发布，不制造长期双入口；先检查本地调用方 |
| 新 Conversation 主键为 IM ID，公开 group 字段 | Gateway UUID 为业务主键，承载身份私有 | 重做模型和显式映射，不仅修改注释或删除 ID 前缀 |
| 创建要求传 `agents[].imUserId/gatewayInstance` | 客户提供业务 Agent/桌面上下文 | SDK 解析路由 |
| update 是 IM 置顶/归档，delete 是解散承载群 | Gateway 会话更新/删除/关闭独立命令 | 不以 mark/dismiss 冒充完整业务操作 |
| 新路由仍等待 `initOpenIMClient` | Node 新入口无 DOM/CDN/WASM | 接原生连接就绪接口；旧 Session 单独保留 |
| 302 五类简化消息，303 气泡更新 | W4 完整 AG-UI 帧，W3 同构四表查询 | 按能力核对，不能猜造缺失帧和字段 |
| MessageStore 是 IM item/bubble 缓存 | Conversation/Turn/TurnItem/ConversationMessage + 同步元数据 | 评估扩展或适配，不宣称已是完整 Gateway 数据库 |

源码主要落点：`src/client.ts`、`src/manager/legacy/agent-manager.ts`、`src/internal/container/container.ts`、`src/internal/integrate/agentapi/client.ts`、`src/internal/native-im/`。注意 native-im 实际不在 integrate 目录下。

现有测试基线不能证明 Node 原生端到端、鉴权服务或 39 项接口已可用。

## 5. 统一兼容原则

1. **旧入口隔离，新契约干净**：保留旧 Session/Message 文件与行为；不将旧 Elem、IM 群字段加进新 DTO，不做无法保证语义的双向转换。
2. **读取容错，写入严格**：已知旧载荷走版本化 decoder；新建会话按对外 UUID v4 校验；缺必需身份/不兼容版本不得静默成功。
3. **三类身份分离**：IM group/sg ID、Provider sessionId、Gateway conversationId 不互换，靠服务端权威映射关联。
4. **三类输入分离**：delta 追加、累计全文覆盖、实体 upsert/delete 各有语义；最终进入同一数据视图，不共用一个字符串拼接器。
5. **序号分域**：Hub、journal、IM item、IM bubble、中心同步、outbox 的序号作用域不同。
6. **Mock 不是生产首期**：附件“全 Mock 第一期”作为工程验证阶段，不等价于用户要求的生产 Node 首期；线上不得鉴权放行或假成功。
7. **不出现人名**：新增代码、TODO、日志、开发文档以模块和职责命名。

## 6. 下一步

可先开展：协议/DTO 样本、身份映射契约、Conversation 门面、Node 隔离测试、帧 reducer、历史转换器、严格 Mock、恢复状态机测试。

需联合确认：真实鉴权报文、Relay 寻址/响应、完整帧范围、同构表查询、来源版本与游标、附件限额、HTTP-only 能力的中继方式。优先级和关闭条件见专题 06。

以上用于安排后续开发，不构成对所有代码变更、服务端改造或发布操作的自动授权。

# 14 Proxy 层实现检查与推进清单

整理日期：2026-09-20。检查依据：2026-09-19 更新后的 `feature/gateway-im-optimzie`，提交 `d06c848`。本次整理未重新拉取远端、未修改业务代码。

用途：逐项推动底层协议确认、SDK 适配和联调。以下待办与验收标准是推进建议，不自动扩展已确认的 API 范围；公开接口仍以 [13 号合同](./13-公开接口合同-初始化Agent与Conversation.md) 为依据，内部方案见 [11 号文档](./11-逐模块方案评审结论.md)。不记录个人姓名，责任按模块划分。

## 0. 使用口径纠正（2026-09-23）

**下方未勾选表示尚未完成 SDK 接入确认与验收，不表示底层全部未实现。** 第 1、2 节保留 d06c848 时的检查记录，不能当作最新底层能力清单。当前已更新到 c6dd641，新增独立 Node/Go Relay；架构与最新职责约定集中见 [11 号文档第 0 节](./11-逐模块方案评审结论.md)。

| 分类 | 内容 | 我们的动作 |
| --- | --- | --- |
| 底层已有，直接复用 | 通信、设备/ticket 处理、发送状态、数据库及同步、查询投影、提交通知；新增独立 Relay request/send | 阅读接入文档并调用，不重写 |
| SDK 上层待适配 | 正式 Client 装配、资源/身份映射、公开 DTO、Gateway Action、消息/流事件转换 | 属于我们的开发与验收范围 |
| 先核实，不判缺失 | Node 正式持久化/初始化配置、IM 凭据接入、Turn 查询取消、配置动作 | 查已有公开入口及 Gateway 协议；确认不足后交由底层模块补齐 |

P01/P02 以复用和接入确认优先，不是开发新鉴权、数据库驱动或网络锁的任务。P06/P09/P10/P11 的具体调用方式须结合新 Relay 和 Gateway 接口文档重新核实；不能把历史 createGroup 路径当成唯一方案，也不能把 Relay cancel 直接当作 cancelTurn。

最新事实补充：Relay 使用 targetUserId 寻址、data 承载业务；ecdId/runtimeId 到目标身份的映射待确认。Relay 不自动更新 V2 数据库。内部数据监听持续运行，客户订阅只是业务事件消费。Node 联调 fake-indexeddb 不落盘；持久化与存储位置须向底层确认。

## 1. 检查结论（2026-09-19 历史基线）

1. “Proxy”是职责约定，不是代码中一个统一的同名类。Node 端对应的主要入口为 `@wuying/agent-im-v2` 的 `AgentIMClient` facade。
2. 底层已提供通信、发送状态管理、本地同步、查询投影和提交事件，不只是 HTTP 转发。
3. SDK 上层真实适配仍未装配。业务模拟可调试，不证明生产链路已接通。
4. 底层订阅通知表示数据提交，SDK 需要重查数据并转换事件，不能直接当作客户消息帧转发。
5. facade 没有独立的 `cancelTurn`、`getTurn` 或会话配置接口。通用 Relay 不等于具体业务协议已确认。

### 实际分层

```text
客户 → SDK Client / AgentManager / ConversationManager
          → 业务 Service / Routes / SDK DTO 转换
          → ConversationDependencies / ConversationMessageBackend
              [真实适配待装配；目前有业务模拟]
          → AgentIMClient facade（Node V2 子包）
          → HTTP / WebSocket、发送队列、同步、本地数据和查询投影
          → IMServer → 桌面 AgentGateway
```

Go 库 `agent-im-client-go` 服务于执行端链路，不能当作 Node SDK 中已经接入的依赖。上下游虽然仍使用 group 标识，但 SDK 对外的 Conversation 不能直接混用这些标识。

## 2. 本次远端更新记录

从 `b3a9411` 快进到 `d06c848`，新增 6 个提交，日期为 9 月 15—18 日，全部在 Go 底层库，Node V2 子包无新增改动。

| 能力 | 新增实现 | 边界 |
| --- | --- | --- |
| EnsureGroup | 冻结请求、校验快照与指纹、接通路由、交叉校验响应绑定 | 不修改调用者请求；不等于 Node createConversation 接线已完成 |
| SyncUntilApplied | HTTP 202 后轮询 checkpoint，核对批次处理结果 | 超时结果未知，不能换 batch ID 盲目重发 |
| PoisonClassifier | 区分确定性内容失败、临时失败、绑定过期；连续失败分类 | 标记异常不等于 SDK 已实现持久化隔离队列 |
| SeqAllocator | 待发送、已发送未确认序号管理及重排 | 持久化状态与恢复由调用方负责 |
| Watermark | 解析连续应用水位、缺失区间和暂存记录 | 用于补发和推进判断，不是客户消息分页游标 |

验证记录：2026-09-19 `agent-im-client-go` 的 `go test ./...` 通过；没有执行真实 IMServer/Gateway 联调。上次 Node V2 子包生命周期测试的 Web Locks 问题未因本次 Go 更新而解决，不能沿用 Go 测试结果宣称 Node 环境验证完成。

## 3. 推进总表

勾选规则：只有完成该项上层接入验收并附证据后才标记完成；“未勾选”不代表底层未开发，“底层已有 API”也不等于 SDK 已接通。下表为历史检查形成的推进索引，具体实现方式按第 0 节更新核实，不作为 Proxy 层新开发任务。

| 完成 | 编号 | 推进项 | 当前状态 | 主要协作模块 | 前置 |
| --- | --- | --- | --- | --- | --- |
| [ ] | P01 | V2 身份与端点接入 | 未装配 | 登录服务 / IM / SDK | 无 |
| [ ] | P02 | Node 运行时与生命周期 | 适配待确认 | Node 底层 / SDK | 可与 P01 并行 |
| [ ] | P03 | Runtime、Agent 与会话身份映射 | 协议待补齐 | Runtime 服务 / Gateway / SDK | 可独立确认协议 |
| [ ] | P04 | 真实 V2 Client 装配 | 只有注入端口及模拟 | SDK / Node 底层 | P01、P02 |
| [ ] | P05 | 会话查询与归档 | 底层可复用，缺真实接线 | SDK | P03、P04 |
| [ ] | P06 | 创建会话 | 底层可复用，身份和就绪语义待确认 | SDK / Gateway | P03、P04 |
| [ ] | P07 | 历史与消息详情 | 底层有查询投影，缺 DTO 适配 | SDK | P03、P04 |
| [ ] | P08 | 会话消息订阅 | 底层有提交通知，缺业务转换 | SDK / Node 底层 | P07 |
| [ ] | P09 | 发送与流式消费 | 上层文本模拟已实现，真实关联待补 | SDK / Gateway | P06、P07、P08 |
| [ ] | P10 | Turn 查询与取消 | 无独立 facade 入口，协议待确认 | Node 底层 / Gateway / SDK | 先确认协议，再接 P09 |
| [ ] | P11 | 会话模型与审批模式配置 | 只有上层端口和通用 Relay | Gateway / SDK | 模型映射、P04 |
| [ ] | P12 | 真实端到端验收 | 未完成 | SDK / 各依赖服务 | 对应链路完成 |

## 4. 逐项推进内容

### P01 V2 身份与端点

**已有：** Client 支持 authCode 换票与 LoginToken 导入；V2 接受 CredentialProvider 和 EndpointProvider。

**需推动：**

- [ ] 明确现有登录态如何取得 IM userID、V2 access token，以及刷新/失效规则。
- [ ] 明确 V2 HTTP 与 WebSocket 地址来源、环境选择和权限要求。
- [ ] 区分 LoginToken、IM access token 与 WS ticket，不假定可以互换。

**验收：** 两种 Client 登录入口均可进入 V2 连接流程；身份失败明确返回且不落入模拟；日志不泄露凭据。记录接口协议、脱敏请求标识与验证环境。

### P02 Node 运行时与生命周期

**已有：** 底层提供存储选择、WebSocket 工厂、网络锁注入以及设备安装身份配置。

**需推动：**

- [ ] 确认 Node 存储方案；内存模式不得被描述为持久化数据库已交付。
- [ ] 确认设备安装身份、generation 的持久化和重启行为。
- [ ] 确认 WebSocket 实现、锁策略和单实例/多实例范围；不静默绕过锁要求。
- [ ] 定位并解决或明确隔离生命周期测试中的 Web Locks 环境问题。

**验收：** 目标 Node 版本无需浏览器 DOM 即可连接、查询和关闭；close 释放连接、定时器和监听；测试明确覆盖选定存储与锁方案。

### P03 Runtime、Agent 与会话身份映射

**已有：** GetRuntimeData HTTP 封装及最小测试 DTO；ConversationIdentity 定义了转换端口。

**需推动：**

- [ ] 取得 agent.list / agent.models 的成功 Payload 和字段定义，完成真实 decoder。
- [ ] 明确 runtimeId + agentId 如何解析为 agentIdentityID、masterGatewayEndpointID。
- [ ] 冻结公共 conversationId、groupID、canonicalConversationID 的双向映射。
- [ ] 单独跟进 ListRuntimeData 协议，未确认前不发布 listRuntime 占位接口。

**验收：** 使用真实查询结果可唯一定位创建目标；会话返回 ID 可用于后续查询/发送；错误不回退旧 Agent/Session 链路，不靠解析前缀猜 ID。

### P04 真实 V2 Client 装配

**已有：** ServiceContainer 的依赖注入入口；当前自动装配的是业务模拟。

**需推动：**

- [ ] 基于 P01/P02 创建并管理实际 AgentIMClient，完成 connect 与必要同步。
- [ ] 将真实 ConversationDependencies / ConversationMessageBackend 接入 ServiceContainer。
- [ ] 统一关闭、初始化失败和并发首次调用的资源管理。

**验收：** live 模式使用真实依赖；未配置时明确失败；mock 仍只替换业务下游、不替换 Client 鉴权。不得从 SDK 导入 V2 私有 store/transport 绕过 facade。

### P05 会话查询、归档与取消归档

**已有：** listConversations、getConversation、updateGroupUserState。

**需推动：**

- [ ] 查询结果转为 ConversationSummary，保留状态、canSend、归档及 int64 字段语义。
- [ ] archive/unarchive 映射为当前用户 archived 状态，不映射为解散。
- [ ] 明确首次同步范围，区分本地无投影、同步未就绪和远端不存在。

**验收：** 查询真实会话并归档、取消归档后可读回；不删除消息、不取消 Turn、不影响其他用户；错误不返回空列表伪装成功。

### P06 创建 Conversation

**已有：** createGroup 和 waitUntilGroupActive；上层有参数、幂等键与受理结果转换。

**需推动：**

- [ ] 基于 P03 构造目标身份和成员信息。
- [ ] 确认公开 API 是返回受理还是等待就绪，冻结超时及失败时已建 ID 的表达。
- [ ] 保持 clientRequestId 同次重试稳定；初始 config 暂不支持时继续在创建前拒绝，不静默忽略。

**验收：** 同键同参不重复创建；返回状态可用于判断下一步，未就绪不假报可发送；不通过重复创建等待就绪。

### P07 历史与消息详情

**已有：** listConversationMessages、getConversationMessageDetail；详情已关联正式 Turn/Item、实时覆盖及附件/审批等底层记录。

**需推动：**

- [ ] 复用公开查询投影，转换 SDK 文本消息和 Item，不重复实现底层数据库查询。
- [ ] 实现 beforePosition、limit、hasMore、nextBeforePosition 的准确映射。
- [ ] 保留 complete 和缺失语义，不把部分数据当成完整详情。

**验收：** 历史页无重复/错序；大整数无精度丢失；不同会话不能串读；文本测试模型不冒充完整工具和富内容模型。

### P08 会话消息订阅

**已有：** subscribe、observeConversationMessages、observeConversationMessageDetail，通知主要为事务已提交。

**需推动：**

- [ ] 建立“提交通知 → 重查消息/详情 → 转换 SDK 事件”的处理链。
- [ ] 明确快照替换与 delta 追加、重复通知、顺序和事件合并规则。
- [ ] 实现会话隔离、回调异常隔离、unsubscribe 与 close 清理。

**验收：** subscribeConversation 能接收真实后续消息；历史另查；多次通知不重复追加文本；取消监听不取消执行、不影响其他监听。不能从已合并的快照伪造完整原始帧历史。

### P09 发送与流式消费

**已有：** sendMessage、getSendResult、resolveUnconfirmed；SDK 已有 accepted / AsyncIterable / result / cancel 文本句柄。

**需推动：**

- [ ] 完成发送 DTO 与可选目标 Agent 的映射。
- [ ] 确认 messageId 与 turnId 的权威关联来源，不把 IM 受理当成 Gateway 已创建 Turn。
- [ ] 保持先订阅缓冲再发送；确认后按 conversationId + turnId 路由。
- [ ] 基于实时投影输出文本流，等待权威 Turn 终态；取消与查询依赖 P10。

**验收：** 重试不重复创建执行；processing/unconfirmed 不伪装已确认；流式覆盖、乱序、超时和慢消费者可验证；result 不返回发送回执，interrupt 不冒充普通完成。

### P10 Turn 查询与取消

**已有：** 消息详情可能关联 Turn；通用 Relay 存在。facade 无独立 getTurn/cancelTurn 方法。

**需推动：**

- [ ] 确认仅凭 conversationId + turnId 查询权威记录的支持方式；评估公开查询扩展或可验证的详情关联，禁止猜测。
- [ ] 确认取消动作的 Relay namespace/action、参数、幂等和响应含义。
- [ ] 明确 requested、cancelled、already_finished 以及取消失败的转换规则。

**验收：** 取消受理不立即伪造 cancelled；通过权威状态确认停止；取消失败保留真实结果；本地 abort、退出迭代器不等于远端取消。

### P11 会话模型与审批模式配置

**已有：** 上层 getConversationConfig/updateConversation 端口与通用 Relay。

**需推动：**

- [ ] 确认配置查询/修改的具体协议、字段及执行方响应。
- [ ] 明确 modelId 映射、permissionPreset 的支持和未设置语义。
- [ ] 确认多字段部分成功、执行中修改及生效时机。

**验收：** Promise 成功代表执行方确认而非中继受理；修改可读回；失败不返回空配置假成功。这是会话配置，不是 Client 鉴权，也不启动单次工具审批回复开发。

### P12 真实端到端验收

- [ ] 使用真实身份完成连接、Agent 查询、创建、查询、归档及取消归档。
- [ ] 发送文本，订阅真实消息，查询历史和详情，确认 Turn 终态与取消结果。
- [ ] 检查超时、凭据失效、重复请求、跨会话隔离和 close 清理。
- [ ] 验证最终 Node 打包产物的 CJS/ESM 接入，而不只测试源码。

**交付证据：** 提交号、Node 版本、环境、脱敏请求标识、测试结果、尚未覆盖场景；不得含真实 Token/AK/SK。断线恢复、文件及单次审批仍不因本清单而自动纳入本轮。

## 5. 推进记录模板

每完成或阻塞一项，追加记录并更新第 3 节状态，不覆盖历史结论。

| 日期 | 编号 | 结论/决策 | 协议或代码证据 | 验证结果 | 剩余阻塞及下一步 |
| --- | --- | --- | --- | --- | --- |
| 2026-09-20 | 基线 | 已建立推进清单，尚未开始本清单的新实现 | d06c848 | 沿用 9 月 19 日检查记录 | 从 P01/P02/P03 开始确认 |

## 6. 代码定位

以下为当时的代码依据；已不存在于本仓的路径保留为文字，不表示当前接入位置。
- Node V2 facade：`../../packages/agent-im-v2/src/client.ts`；配置与注入契约：`../../packages/agent-im-v2/src/config.ts`
- 消息详情投影：`../../packages/agent-im-v2/src/query/detail-repository.ts`；底层事件定义：`../../packages/agent-im-v2/src/event/event-hub.ts`
- [SDK 容器装配](../../src/internal/container/container.ts)；Conversation 依赖端口：`../../src/internal/interfaces/conversation-runtime.ts`；消息业务适配端口：`../../src/internal/interfaces/conversation-messages.ts`
- Go EnsureGroup：`../../../agent-im-client-go/groups.go`；同步批次轮询：`../../../agent-im-client-go/sync_poll.go`；异常分类：`../../../agent-im-client-go/poison.go`；序号分配：`../../../agent-im-client-go/seq_allocator.go`；水位解析：`../../../agent-im-client-go/watermark.go`

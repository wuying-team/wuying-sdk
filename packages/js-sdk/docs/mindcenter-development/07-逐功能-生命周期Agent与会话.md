# 07 逐功能开发：生命周期、Agent 与 Conversation

> 目标设计，非已实现清单。接口编号对应 [06](./06-实施顺序决策与证据.md) 的 39 项覆盖。源契约以 17 号文档 §4、§16 为主；与本地代码的差距见 [主指南](../NodeJS-SDK-MindCenter-集成开发指南.md)。本篇不批准新增代码。

## 共用执行约束

范围更新：F10 删除、F12 关闭、F18 子 Agent 详情、F19 预热暂不纳入本期，下文保留技术参考。当前范围见 [06-A0](./06-实施顺序决策与证据.md#a0-当前接口范围2026-09-11-评审收敛)；不要仅按 F01–F39 顺序实施。

- 每次远端操作捕获当前登录身份、桌面/Gateway 路由和连接 epoch；返回时身份或 epoch 失效的结果不得写入新上下文。
- 对外 DTO、Gateway wire 和 IM 信封分别转换。下文命令名是目标 Gateway 能力，须由真实中继适配器承接，不代表当前 IM HTTP 客户端已支持。
- 数据更新统一经过 DataHub；门面不直接操作存储驱动。具体查询、身份和错误算法见 [10](./10-内部业务算法与联调闭环.md)。
- 下文测试是需要新增的验收用例，不表示已经运行通过。

## F01 — 初始化：Client.create / buildAgentManager

**契约**：保留 `Client.create(options, userConfig)`；有 LoginToken 优先使用，否则沿用 AuthCode。完整规则见 [01-C](./01-接口运行时鉴权与Agent.md#c-client-初始化鉴权评审结论)。异步构建 AgentManager，挂载九个能力域。

1. 校验凭据分支：LoginToken 路径要求 sessionId/endUserId；无 LoginToken 时要求 authCode。IM 地址可由换票取得，不强迫旧调用方新增地址配置。初始化后禁止原地切换 storage 模式。
2. 实例内部隔离容器、事件分发器和身份上下文。当前 create 有全局单例；先按 [01-C3](./01-接口运行时鉴权与Agent.md#c3-刷新与可靠性补充) 防止不同凭据被静默忽略，不在本次鉴权扩展中暗自改为多实例。
3. `create` 保持同步返回；保留旧 AuthCode 路径在构造时启动异步认证的行为，不将“不联网”作为本次改造要求。异步认证/存储通过 readiness 等待，不改变同步签名。
4. persistent 模式通过 Node StorageAdapter 打开身份隔离缓存；失败切为 ephemeral 并记录/发出 `system.storage_degraded`，不伪造持久化成功。
5. 构建 Manager 时注入已有原生 IM 能力、业务服务、Reader 和事件泵；同上下文重复构建是否复用沿用现有容器规则，不混用不同身份。

**兼容与失败**：保留非 IM Manager；新入口不得加载 OpenIM WASM、DOM 或 CDN。保留 Session 文件及 TODO，不从新入口隐式构建 SessionManager。

**验收**：纯 Node import 不依赖浏览器；LoginToken 优先且不执行 AuthCode 换票；旧 AuthCode 认证正常；两个身份无数据串用；非法凭据不进入业务连接。

## F02 — connect

**契约**：连接、握手、鉴权并恢复订阅；重复连接幂等。

1. destroyed 时拒绝；connected 时直接返回；正在连接时复用同一 Promise，防止并发握手。
2. 状态转 connecting，取得有效凭据，等待存储就绪后通过原生 IM 建连；凭据流程见 I01。
3. 校验握手响应和必要能力，安装接收泵；连接可用与历史恢复完成分别记录，不能将 socket open 直接视为业务就绪。
4. 进入 connected 后按既有订阅意图恢复订阅并执行 I06；各订阅维护自己的恢复结果，历史补齐未完成不可宣称已追平。
5. 初次失败结算共享 Promise、清理半开连接并发状态通知；瞬时断线走 reconnecting，拒绝鉴权不无限重试。

**兼容与验收**：不用 `initOpenIMClient` 充当新链路就绪条件。测并发 connect 只握手一次、错误凭据、握手超时、恢复中主动 disconnect。

## F03 — disconnect

**契约**：主动断开并保留可重用实例与数据，不等于关闭远端 Conversation。

1. 标记主动断开，撤销重连计时器并递增 epoch，阻止旧异步响应回写。
2. 关闭传输和当前事件泵；保留订阅“意图”供后续 connect 恢复，不保留旧 socket handle。
3. 所有等待中的请求按“未发送/已发送但结果未知”结算；发送结果未知不得标记远端未执行。
4. 流句柄收到明确断连结果或进入已定义恢复策略，不能永久悬挂；保留缓存和本地业务监听器。
5. 转 disconnected，仅发一次状态变化；再次调用 no-op。

**验收**：断开不删除会话、不 cancelTurn；无自动重连复活；重连后不重复注册回调。

## F04 — destroy：Client.close

**契约**：销毁全部 Manager 资源；不删除远端数据或持久缓存。

1. 设置销毁标记，阻止新操作；并发 close 共享清理 Promise。
2. 停止刷新、重连、补拉任务和事件泵；远端可用时尽力退订，但远端超时不得阻止本地释放。
3. 结算请求、流的 accepted/result、迭代器等待者；清空本地 handler 和订阅注册表。
4. 等待已进入提交阶段的存储事务结束，再关闭句柄；不执行数据库清空。
5. 将状态置 destroyed。重复 close 成功，其余 API 按销毁契约拒绝；清理错误可记录但不泄露 token。

**验收**：初始化未完成时 close、断网 close、多次 close；进程无遗留 timer/连接，缓存下次可重新打开。

## F05 — getConnectionState

**契约**：同步读取状态机快照，不发请求、不触发连接。

1. 读取实例状态而不是底层 socket readyState。
2. 状态迁移由唯一状态机写入；`connectionStateChanged` 只在实际改变时分发。
3. 销毁后的读取按 17 号“其余调用抛 sdk_destroyed”约束处理；若希望允许读取 destroyed，须先修订契约，不实现两种行为。

**验收**：idle → connecting → connected、被动断线 → reconnecting、主动断开 → disconnected；读取无副作用。

## F06 — conversations.create

**契约**：输入 agentId、可选 conversationId/directory/model/subAgentId，返回 ConversationResult；业务 ID 是 UUID，不是 IM sg ID。

1. 补默认 directory；缺 conversationId 时只生成一次 UUID v4，重试复用。校验 Agent 与当前桌面归属，解析内部路由，不能要求客户传 imUserId/gatewayInstance。
2. 将业务请求交给 ConversationService，经中继执行 `gateway.newSession`。如需创建 IM 承载，使用底层编排结果，不自行把建群当建会完成。
3. 等待 Gateway 权威结果，验证返回业务 ID/Agent/目录匹配；保存业务 UUID 与 IM 承载映射，Provider sessionId 留内部。
4. 权威 Conversation 经 DataHub 合并，裁剪返回 conversation/state/created/idempotent；不伪造 turns/sessionConfig。
5. 超时保留原 UUID，按同 ID 查询或重试确认，不再生成第二个会话。

**幂等冲突**：17 号表格“同 agentId+directory 自动复用”与较新的身份规则冲突；实现按同 conversationId、同归属复用，不合并两个不同 UUID。跨归属或删除 ID 复用返回 conflict；联调前确认服务端行为。

**验收**：同 ID 重试不重复创建；不同 ID 同目录不合并；已删 ID 不复活；IM 成功但 Gateway 失败不能返回成功。

## F07 — conversations.get

**契约**：输入 UUID，返回 ConversationResult，可能包含权威 turns 和 sessionConfig。

1. 校验身份与 ID，按作用域查询缓存 Conversation、Turn 和可用配置投影。
2. persistent 模式仅在缓存覆盖满足本次返回契约时命中；只有会话行但缺要求的状态/配置时回源 `gateway.getSession`，不返回伪完整对象。
3. 缓存命中可先返回并后台校正；回源结果经版本检查合并，必要时广播本地实体变更。
4. 将业务字段投影到 DTO，区分 Conversation.status、运行时 state 和 Turn.status，不互相推断。
5. 本地 miss 不等于远端不存在；只有权威 not_found 才返回对应业务错误。

**验收**：缓存 miss 回源、旧快照不覆盖新终态、字段缺失回源、跨用户隔离；ephemeral 不依赖数据库。

## F08 — conversations.list

**契约**：limit 默认 100、offset 分页，返回 conversations 和权威 total。

1. 校验非负 offset、合法 limit；过滤范围来自 Manager 身份/桌面上下文，不擅自扩展公开筛选参数。
2. 查询缓存的同范围列表及覆盖记录；必须先过滤、按约定稳定排序，再分页。
3. 缓存未覆盖请求窗口或没有可信 total 时回源 `gateway.listSessions`；不能用已缓存条数冒充 total。
4. 合并返回页及其覆盖范围；单页未出现的会话不能全局删除。
5. 返回独立 DTO 数组；并发更新导致跨页变化的语义由服务端分页契约约束，不声称快照一致。

**验收**：空页仍有正确 total、置顶更新后排序、部分缓存、重复页、同时间记录稳定次序。

## F09 — conversations.update

**契约**：patch 仅 name/model/pinned；不把当前骨架 archived 自动纳入新 API。

1. 校验 ID 和非空 patch，逐字段检查类型；保留 pinned=false，不用 truthy 判断过滤。
2. 禁止修改 id/agentId/归属等只读字段；未知字段按严格策略拒绝，避免透传任意配置。
3. 调用 `gateway.updateSession`；以返回快照更新 DataHub，若返回仅确认，失效并回读 get。
4. 不将 IM mark/pin 的成功当 Gateway 更新成功；若需同步承载元信息，由内部适配器明确补偿。
5. 同值 patch 可重放，但过期请求不能在更新请求之后自动重试覆盖新值；串行化或使用服务端版本能力。

**验收**：空 patch、false 值、模型无效、并发改名、远端拒绝后本地不假更新。

## F10 — conversations.delete

**契约**：删除业务会话；不是解散 IM 承载群的同义词。

1. 校验作用域，调用 `gateway.deleteSession`，失败前不删除本地历史。
2. 成功后写 tombstone，失效会话及关联查询覆盖，结束对应流和订阅资源；不让晚到历史复活实体。
3. 仅将确认的“目标会话已不存在”归一为幂等成功；授权失败、路由错误仍报错。
4. IM 承载清理由底层明确协调，不能先 dismiss 导致命令失去路由。
5. 17 号注记提到 strict 和删除结果扩展，但公开完整签名未闭合；先明确返回类型后实现，不能文档注记直接变成隐式参数。

**验收**：重复删除、删除期间有帧、超时后重试、无权限删除不清缓存。

## F11 — conversations.enter

**契约**：进入/登记运行时，调用 `gateway.enterSession`；不等于监听本地事件或远端订阅。

1. 解析业务会话路由并执行 enter，采用服务端状态机，不本地模拟已激活。
2. 合并返回的状态/配置；响应缺字段时按需 get，不拼造 Provider 会话。
3. 调用方需要流时另外 subscribe/on；Demo 显式展示三者区别。
4. 重复 enter 按服务端幂等处理；会话不存在时不自动 create。

**验收**：enter 不增加本地 handler；重复调用不创建第二个 Conversation；运行时失败保留历史可查询。

## F12 — conversations.close

**契约**：释放远端运行时，保留会话与历史；活跃 Turn 的取消由 Gateway 执行。

1. 调用 `gateway.closeSession`；不复用 delete 或 Client.disconnect。
2. 若有活跃 Turn，等待权威取消结果/事件；close 失败时不能把 Turn 本地改为 cancelled。
3. 合并返回状态，必要时 get 校正；Conversation.status 不新增设计中不存在的 closed。
4. 释放该运行时关联的 SDK 临时状态，不清历史，不影响其他会话和 Client 连接。

**验收**：close 后仍能 list/get/history；有活跃 Turn 时取消失败不假成功；后续 enter 能重新使用。

## F17 — agents.list

**契约**：指定 Gateway 的产品 Agent 目录，返回 `{agents}`；与匿名桌面发现接口不同。

1. 先用已有发现链路确定桌面/Gateway；本方法通过 `gateway.listAgents` 获取产品投影。
2. 核对服务端落到产品命令 CmdListProductAgents，而不是返回基础设施 catalog 的同名近似接口。
3. 转换 agentId/name/features/status；保留 unavailable/disabled 状态，不能过滤后假装不存在。
4. persistent 可返回已知目录并刷新；收到 catalogChanged 合并并发刷新为一次请求，以新快照替换同范围目录。
5. features 缺失不默认为支持；产品角色信息只按已确认契约映射。

**验收**：基础设施格式误接可检测、禁用项保留、目录变更连续通知不风暴、两个桌面同名 Agent 不混淆。

## F18 — agents.getBySubId

**契约**：subAgentId 查询 Profile 实例详情，返回 AgentDetail。

1. 校验 subAgentId 非空，携带当前 Gateway 路由，不将其当 Conversation ID。
2. 目标为 HTTP `/agent/by-sub-id/{subAgentId}` 对应能力；当前无已确认的 stdio 同名方法，必须先补齐中继映射。
3. 有能力才调用并映射 models/configOptions/最终 features；无能力明确返回不支持，不生产直连绕过 IMServer。
4. not_found 按 Agent 不存在映射；不能退回父 Agent 假装详情成功。

**验收**：路径值正确编码、未支持中继的错误、同 subId 跨 Gateway 隔离、子实例 features 不套用父实例。

## F19 — agents.warm

**契约**：预热指定 Agent，不创建 Conversation；返回模型/配置能力。

1. 校验 agentId 并调用 `gateway.warmAgent`；可对同身份/Gateway/Agent 的并发预热 single-flight。
2. 透传 disabled/unavailable，不循环预热到成功，不本地启动 Provider。
3. 核实 wire 响应：17 号存在 `{agentId,models,configOptions?}` 与 `{agent:AgentDetail}` 两种写法；统一 decoder 后才能确定公开结果。
4. 若响应不足 AgentDetail，结合已确认同版本目录补齐或回读详情；不能生成缺失 name/status。
5. 更新只读能力缓存并返回，不改变已有会话选用模型。

**验收**：重复调用不重复启动；预热失败不把 Agent 标 available；两种样本差异有契约测试。

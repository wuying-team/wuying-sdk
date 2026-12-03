# 16 — SDK 内部推送与执行设计

实现进度与正式接入限制见 [17 实现清单](17-SDK内部实现与接入清单.md)；设计目标不等于生产链路已就绪。
2026-09-23，内部设计合同，实施范围见第17篇。接续[公共接口详细设计](15-统一业务接口逐项详细设计.md)与[公共类型](contracts/unified-api.proposal.d.ts)。
原始设计假设 AG push_outbox 与中继共用通道。2026-09-23 新增 `AgMessageClient` 后，目标数据通道改为虚拟群 `agmsg/v1`；中继继续承载控制命令，迁移期间保留旧 outbox 接收。AG 已定义 `gateway.outbox.agmessage.v1` 及超大行分片合同，SDK 已按该合同落库；Hub 与 Store 的精确覆盖水位、多 Item 交错仍待补齐，详见第17篇。
本篇冻结SDK内部处理职责和测试边界，不声明生产wire、IM接口或AG能力已经实现。
回执、操作查询、恢复保持内部；页面只使用业务Manager、业务结果和订阅。
最新范围：查询/订阅合并内存实时数据与IndexedDB；增加同步状态通知；暂不考虑消息撤回及多标签页协调。

## 1. 分层与装配

```text
AG push_outbox → IM虚拟群 durable → AgMessageClient → PushWireAdapter
                                  ↓ 已鉴权、已解码的内部输入
                           PushIngress / SyncCoordinator
                             ├─ store → ReplicaWriter → IndexedDB
                             │                           ↓ CommitBus
                             │                     QueryRepository → MergedQuery → 业务observe
                             └─ live → LiveBuffer → MergedQuery / StreamAssembler
SDK Manager → BusinessService → OperationTracker → CommandAdapter → Relay → AG
```

Container装配一个身份上下文及一个统一 AgMessageClient；它内部维护独立的控制中继和虚拟群消息连接，复用凭据与稳定实例 ID。控制命令走 relayRequest/relayGetRequest，虚拟群负责持久投递与补拉；群链路未就绪不阻断控制 RPC。业务层仍须验证 AG outbox envelope，不能把通用虚拟群消息直接当作AG事实。
物理复用不等于混用消息语义：命令回执、store批次、live帧分别解码、授权、排队和限流。
公共Manager不导出端口、不让接入方传原始表或构造同步包。测试注入只能通过内部工厂，正式初始化不能静默选择fixture。

## 2. 预留端口

[内部类型草案](contracts/sdk-internal-push.proposal.d.ts)使用泛型ValidatedRows保留AG行类型，后续由明确的导出schema生成。
它是SDK内部归一化合同，不要求服务端照此JSON字段发送，也不是npm公共出口。

- PushWireAdapter：连接鉴权、wire解码、原始int64无损解析、允许字段校验，映射为内部StoreBatch/LiveFrame。
- PushIngress.acceptStore：完成校验与提交后resolve；失败reject，不能向上游确认该检查点已消费。
- PushIngress.acceptLive：校验当前授权、安装代际及精确消息关联；进入内存实时视图，参与查询/订阅合并；不直接改IndexedDB权威行。
- SyncControl：恢复、请求快照、请求补偿；具体使用推送控制帧还是服务端拉取由wire适配器决定，不另造HTTP接口。
- DirectorySource：提供已授权Runtime→安装实例→中继目标映射及能力目录。来源未接好时业务报SYNC_NOT_READY，不用页面传地址替代。
- CommandPort：typed业务命令与内部查询结果；字段授权由AG复验，不允许泛型公网RPC透传。

store行仍保留AG业务结构；envelope与派生索引是SDK元数据，不成为第二份业务事实。
所有结构都须运行时校验。TypeScript类型不能证明鉴权、schema或跨表关联成立。

## 3. Store应用与恢复

1. Scope验证tenant/user/runtime/installation及认证generation；旧连接、撤权后帧立即丢弃。
2. 解码检查表、主键、entityVersion与字段白名单，按原始AG recipe处理，不使用旧IM group模型。
3. 批次排队；增量与快照写入不同目标代。单次IndexedDB事务写行、派生索引、tombstone和checkpoint。
4. 事务提交后发布CommitBus；业务observe重读依赖表并合并同scope内存视图。只有提交成功才通知适配器确认消费。
5. 快照begin记录覆盖范围；chunk进入暂存代；end校验完整性后仍不立即切换。快照期间增量持久暂存，先应用到新代并追平至不早于当前已发布进度的切换屏障，再原子切代和发布通知；后续增量继续应用，避免普通数据回退。
6. 断开后携已提交checkpoint恢复；重复批次可确认但不重复发布。游标过期请求新快照，磁盘满停止确认并报告错误。

checkpoint是opaque token，不做数值加一；批次顺序/连续性由适配合同的predecessor提供。
需要跨表关联才能显示的数据先暂存，coverage=partial，不能把未到达父记录等同已删除。
默认入站队列最多128批/8MiB，每批最多500行/1MiB；超限暂停可持久store消费并从已提交检查点恢复，绝不静默丢行。
若实际协议不能暂停或重放，适配器需关闭并报PROTOCOL_ERROR，不把这条通道标为可恢复同步。
上述为SDK预算，可因协商进一步降低；超大记录生产适配前需明确分片或外部对象机制，不截断正文。

非负int64字段仅用于索引时生成20位十进制sortKey；原始值仍为字符串。
校验0..2^64-1（具体AG字段有更小范围时用其范围），不接受负数或指数格式；版本比较用BigInt。
索引必须包含完整scope/会话维度；游标边界用相同sortKey，覆盖9/10/100、最大安全整数以上及同序号不同ID用例。

## 4. Live与Store汇合

live不是独立的持久化事实源，但属于当前可读视图。list/get/普通observe与MessageStream共享同一合并器，直接返回IndexedDB与授权内存内容合并后的业务数据；页面不自行拼接。
每帧关联根conversationId、messageId、turnId、itemId、liveEpoch、sequence与baseEntityVersion。
baseEntityVersion是该流开始时已知的store版本，不是可推断最终覆盖范围的游标。
流只有在关联已授权且可验证时才开放；未到store的关联可暂存最多5秒、128帧/512KiB，超限清空并请求补偿。
已经收到且经AG验证的发送业务结果可提供用户消息关联，但不能凭它授权未知Agent/子Turn。

每个Item/liveEpoch独立排序、去重；首次须由权威replace或明确覆盖锚点建立基线，只有连续delta才拼接。缺号停止追加并请求权威replace/快照，不用重复文本猜去重。
store版本较新不必然覆盖所有live delta：适配器必须提供该store内容覆盖的liveEpoch/throughSequence证据。
覆盖已知时以store文本替换并仅续接严格更新的delta；无覆盖证据时不得猜测新store覆盖了多少delta：只接受具有可验证版本关系的完整replace；否则保留最近可信合并视图、标记stale并请求补偿，不拼接不确定片段。
重复序号不同内容报协议错误；旧epoch不回流；断线丢弃未确认live覆盖并等权威replace。
内部归一化端口增加epochRevision：由已授权适配器提供同一Item的单调代次，不能比较opaque epoch字符串推断新旧。相同代次对应不同epoch报协议错误；新代次必须从权威replace开始。
store覆盖锚点与其原始行基线一起持久化，后续无覆盖的更新不能清除旧锚点。退役内存后，throughSequence+1的delta从该锚点对应的基线续接，不能从无覆盖关系的新正文拼接。每行最多64个Item锚点，原始行与锚点合计不超过2MiB；超限事务回滚，检查点不前移。
普通delete清理关联内存视图和详情缓存。消息撤回/redaction本次不设计、不声明支持。

流result只由store中的权威Turn终态兑现，live end不是执行成功。
恢复历史对话通过observeMessages/subscribeTurn，不要求重新调用sendMessageStream，更不能为了监听而重新发送。
尚未接入live时合并视图自然等于store视图；接入后同样通过统一查询读取内存最新内容。缺少必要元数据时暂存或标记stale，不生成不可校验的新消息。

### 4.1 对外统一合并查询

MergedQuery按scope + conversationId + messageId + itemId关联store与内存；所有业务查询都经过此层，没有实时覆盖的实体原样返回。
内存保存从已校验推送构建的完整Item文本视图及版本关联，不是把delta数组交给页面。
对同一Item，已被store覆盖的内存片段剔除，剩余连续片段叠加；同一消息只返回一个气泡，详情和列表使用同一Mapper。
内存到store的迁移不能让正文变短、重复或消息排序跳动；不能用字符串前缀猜覆盖关系。

只有live带有经授权校验的messageBase（稳定messageId/position/sender/createdAt等）时，尚未落库的新消息才进入列表。
messageBase必须与帧的scope/会话/Turn/消息ID一致；缺字段的孤立delta暂存，等待store或权威补偿，不猜发送人/排序。
尚未落库的Item还须有经校验的itemBase（源position/state/revision等），且itemId/turnId/messageId与帧一致；已有store Item可提供该基线。
缺Item基线时对应delta不进入可见正文，详情complete=false，等待补齐；列表仅保留已有可信摘要。多Item按源position/itemId排序，不按到达顺序组装。
已有消息允许内存覆盖更新其正文；执行终态、成员关系、权限及配置仅采纳其owner定义的权威推送，不从文本推断。
先合并所有相关候选主键，再按查询条件排序、去重和分页；历史游标固定上界，新内存消息仅在该范围内参与。
跨内存与IDB读取使用viewVersion校验：捕获内存不可变快照→读IDB事务→校验scope/代际/版本；变化则在deadline内重读。
持续变化不得无限循环，超时返回TIMEOUT而不交付混合代际视图。

每个Client实时内存预算16MiB/1000个Item（达到任一上限即触发补偿与背压），已被store覆盖的条目优先释放。
不能静默丢弃仍未持久化的可见内容并声称ready；无法补偿时报stale/错误，普通查询保留最近可信视图直至close或明确重同步。

## 5. 命令、超时与取消

OperationTracker在发送前持久化稳定内部键/主体/安装代际/目标引用/参数摘要；不持久化正文或凭据。
CommandAdapter使用Relay timeoutPolicy=continue，公共ctx.signal不直接传给Relay请求。
已发出后signal仅结束调用方等待，内部连接和有界对账继续；未发出且已abort不得发送。
显式cancelTurn是业务操作，不能用Relay.cancel替代；Client.close停止SDK本地工作，不发送批量取消Turn。

普通ctx.timeout单位ms，默认30000、范围1000..120000；包含依赖就绪及内部恢复等待，不逐阶段重置预算。
MessageStream同一字段表示整个流生命周期，默认600000、范围1000..3600000。
其发送受理阶段预算=min(30000,整个流剩余时间)，不足Relay最短等待时停止本地等待并查询已发出结果，不向Relay传非法超时。
流迭代return只停止该订阅；signal关闭该句柄，未完成Promise按可确认的业务状态reject。
若受理阶段已报未知，accepted/result/迭代均结束，不留下孤立Promise；后台恢复仍由OperationTracker接管。

AG执行成功返回业务结果，IDB同步单独追踪；各操作可重试性依据权威幂等合同，不以网络错误判定未执行。
重新打开只能按内部键查询，不因缺正文重放；AG无记录/过期保持unknown，不能推断可以新建同一操作。

## 6. 业务订阅与后台失败通知

增加observeTurn、subscribeInteractions、subscribeConversationConfig，复用快照+提交订阅算法。
它们分别依赖turns、permissions、配置及配置应用投影；不等待conversation_messages变化。

后台对账确定成功时，触发相关业务查询失效；若同步未追上，保持现有数据与stale状态，不伪造成功行。
若原Promise已经reject，而后台最终确定失败且没有业务行变化：将普通BusinessError送至相关业务Observer.onError。
不新增公开Recovery/Receipt接口，不向页面传操作状态机或内部幂等键。
SDK在业务调用入口为未提供traceId的请求生成唯一traceId，原未知错误、后台对账和晚到错误复用同值；诊断标识不接受为查询或重试凭据。
错误携该traceId关联原调用；outcome=confirmed，retryable由权威业务错误决定，不能因完成恢复就一律可重试。
创建失败路由到同Runtime的会话列表订阅；其他失败优先到对应会话/成员/配置/交互/资源订阅，无对应订阅时进入内部待通知队列。

待通知队列按已认证主体和安装代际隔离，保存脱敏错误/业务引用/traceId，不保存正文；最多100条、每条2KiB、保留24小时。
恢复查询与队列有界持久化；同主体下次建立匹配订阅时补送。无订阅、过期、客户端存储被清理时不承诺用户必达。
每次页面会话内去重；跨刷新允许至多重复通知，不承诺UI消费exactly-once。多个匹配订阅只挑选最具体的一个，无匹配才延迟。
同步数据通知与错误通知分别计数，回调抛错隔离；onError不会自动停止正常业务订阅。
失败信息限定在当前用户和 Runtime 作用域，永不跨用户广播。

### 6.1 同步状态通知

连接建立、断开、恢复、重同步及coverage变化均由PushIngress.setStatus进入SyncStateStore（SDK状态，不是AG业务行）。
控制中继重连时撤销旧 Runtime scope；链路恢复后内部自动重开已选 Runtime 并恢复订阅，失败后每 15 秒重试，不要求页面重新查询。
状态内容变化才递增statusVersion并触发统一ViewBus；不依赖新的store批次或业务行写入。
store事务完成更新commitId，内存可见内容变化递增viewVersion；查询Snapshot携带这三类版本及当前phase/coverage。
observe以generation/commitId/viewVersion/statusVersion联合去重，使用与数据查询相同的scope隔离和订阅前缓冲规则。
即使data完全不变，断线也发布stale快照；连接恢复但尚未补齐数据仍保持resyncing，不能仅凭socket连接设ready。
所有业务observe按其查询依赖范围判断coverage；某个Runtime断线不应把其他Runtime一起标为stale。

## 7. 单页面生命周期（多标签页后续考虑）

本次每个页面使用一个Client上下文，拥有自己的通道连接、内存视图、命令发送与内部恢复任务。
暂不设计leader选举、跨页RPC、广播转发和多标签页恢复接管，也不增加Web Locks前置要求。
不声明并发打开多个页面的协调能力已验收；后续按实际需求补充。
认证generation变化先中断旧回调/查询、使授权失效，再关闭网络并清理内存与投影；新主体不能恢复旧主体命令。
close释放连接、内存视图和订阅，重开先读已授权store再接续实时推送，不承诺未落库live在刷新后保留。
租约/目录投影仍由认证与目录适配端口提供，未交付时不声称支持浏览器重开离线访问。

## 8. 开发切分与验证

现在可实施：内部端口、ReplicaWriter、QueryRepository、MergedQuery、LiveBuffer、StreamAssembler、OperationTracker、业务订阅、Container装配与正式Demo业务调用。
单元/契约测试使用内部FixturePushAdapter，严格区分生产构建；不以fixture证明IM通道已通。

| 组件 | 最小验收 |
|---|---|
| Store | 原子cursor、快照切换、乱序/重复、断线恢复、磁盘满、撤权 |
| Query | store/live合并及落库无重复、大整数索引/游标、跨Runtime隔离、缺关系partial、审批/Turn独立变化 |
| Status | 无业务写入时断线/恢复仍通知、重复状态去重、Runtime隔离 |
| Live | delta缺号、重复、store覆盖边界、无覆盖补偿、store落库后无重复/回退、终态来自store |
| Command | 超时不发取消、signal不透传、同键恢复、跨刷新只查、晚到失败通知 |
| Lifecycle | 单Client关闭/重开、旧认证响应丢弃、close释放、观察者异常隔离 |

接入同事实际通道时补齐的边界：wire字段/类型标识、表schema与授权导出、快照重放检查点、live覆盖证据、Runtime目录、AG内部命令回执/CAS。
这些属于生产适配与端到端验收门禁，不再列为SDK内部设计开工阻塞。未提供的能力在真实运行时明确未就绪或不支持。

本文列出完整设计目标，各模块当前完成度以第17篇为准。沿用15篇OBS预算，不记录正文，不扩展生产遥测范围。

## Hub 归档与查询去重（2026-09-24）

Store 是 AG 表记录的事实来源；Hub 可继续作为 `native_outbox` 原始归档保存，查询时提供临时展示内容。查询合并不反写 Store 行，不修改归档，不把 Hub 的结束帧当作权威 Turn 完成。

- Hub 以根会话、源子会话、Run、原生消息 ID 隔离，组内按源 `sequence` 排序和去重。同一事件即使有不同 Outbox ID 也只合并一次；相同文本但不同序号仍是不同片段，不能按正文去重。
- 同一组同一序号内容矛盾时，不猜测文本、不显示该组临时内容；保留原始归档，等待 Store 权威结果。没有新增逐片段日志。
- Store 消息通过 `source_conversation_id`、`turn_id` 和起止 Item／已同步 Item 的 position 范围关联 Hub。已有摘要直接使用；同一消息不叠加 Store 摘要与完整 Hub 文本。
- Store 空的活动单 Item 消息可使用临时正文，但不由 Hub 改变执行状态；多 Item 缺少精确覆盖水位时不猜测合并。同一源子会话和 Run 已有 Store 消息，但 Item 位置或起止 Item 尚未同步、无法证明 Hub 文本位于已有消息范围之外时，暂不生成额外临时气泡，等待 Store 补齐。空的已完成、失败、取消等消息不被旧 Hub 重新填充。
- 可关联的 Store 删除记录阻止旧 Hub 内容重新出现。本次没有承诺缺失身份字段的删除记录、完整撤回协议或所有业务表的全量恢复。
- 多次查询从归档重新构造视图，不在上一次合并正文上重复累加。已有归档无需迁移或删除；无需修改公开 API。

验证：`npx vitest run src/internal/service/business`、`npm run typecheck`。新增 `hub-dedup.test.ts` 覆盖重放、相同序号冲突、Store 到达、空终态、删除和多 Item 边界；这些是本地回归，不代表本次新增真实服务端端到端验收。

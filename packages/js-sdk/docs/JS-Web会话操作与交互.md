# Web 会话操作、成员配置与交互恢复

本能力通过 `@wuying-team/wuying-sdk` 根 Client 的 `buildConversationManager` 和 `buildAgentManager` 使用，无需导入私有命令端口。原有调用参数兼容；新增可选字段没有权威来源时保持缺省或 unknown。

## 能力与入口

| 需求 | 正式接口/字段 | 语义与限制 |
|---|---|---|
| S1 写入恢复 | `MutationOptions`，`getCommandReceipt` / `subscribeCommandReceipt` | addMember/updateMember/removeMember/renameConversation/setConversationPinned 的可选第三参；同一 mutationId 的重复调用只查询原操作，不重新执行 |
| S2 置顶 | `setConversationPinned(ctx, {...ref,pinned},options?)` | 设置布尔目标值，经 gateway.updateSession；属于 Gateway 会话属性，随 Store 跨端同步。列表已有置顶优先排序；不把 revision 当 CAS |
| S3 职责 | `updateMember` 的 responsibility；`Member.configuration` | override 写 agentCard.description；inherit 映射为空字符串删除群覆盖；省略不修改。desired 不等于 Provider applied，当前 application 为 unknown |
| S4 资格 | `listMemberCandidates`；`Member.capabilities` | 来自授权 Runtime 目录和成员事实；ACP 支持多个 memberId，native Profile 只允许一个且配置只读，协调者不可移除/改职责。不是按品牌名推断；写入仍经 Gateway 校验 |
| S5 操作栏 | `getConversationHeaderMetadata` / `Conversation.header` | 路径来自 directory/remoteWorkspace.displayPath/workspace；platform 未声明为 unknown。复制路径不授予浏览器文件访问权。定时会话不可归档；其他写入能力不是授权凭据 |
| S6 提及 | SendRequest.mentions | sendMessage/sendMessageStream 共用编码；不与 targetMemberId 混用，详见下节 |
| 交互详情恢复 | `refreshPendingInteractions(ctx, ref)` | 按真实 owner 查询已存在的待处理交互，短时内存缓存；不会修改原表、同步游标或交互生命周期 |
| S7 集合与模型 | `getMemberSnapshot` / `getAgentModelCatalog` | 成员完整性证据不足时 complete=false、knownTotal 缺省。缓存生产增量链路仍是 partial；consistency=refresh 可以取得 Gateway 明确完整的当前成员快照；不得用缓存 partial 显示权威“0人”。模型 providerName 透传 provider，isDefault 映射 Gateway 的 isPrimary 默认声明，仅使用已声明事实，唯一声明默认才返回 defaultModelId，不选第一项 |

新建群允许空参与者和同一普通 ACP Agent 的多个身份；每个身份使用独立 memberId。原有 addMember 的 modelId 与返回 memberId 应由 Web 透传，无需另造接口。隐藏或缺失候选不是“所有 Agent 不存在”；候选与字段能力随目录更新，旧目录不能授予新权限。旧 Gateway 不提供所需事实时，不补造版本或配置已应用状态。

## 读取操作栏与成员能力

```ts
const conversations = await client.buildConversationManager({});
const agents = await client.buildAgentManager({});
const header = await conversations.getConversationHeaderMetadata({}, ref);
const candidates = await conversations.listMemberCandidates({}, ref);
const roster = await conversations.getMemberSnapshot({}, ref);
const catalog = await agents.getAgentModelCatalog({}, {
  runtimeId: ref.runtimeId, agentId: selectedAgentId,
});
// 对应 get/subscribeConversation(s)、subscribeMembers 持续更新原字段。
// complete=false 时展示“已同步 N 人”，而非宣称“总共 N 人”。
```

这些新增接口需要本次源码构建的 SDK；构建与交接清单见 [六项接入能力交付说明](./JS-Web六项接入能力交付说明.md)。置顶和成员操作复用已有 Gateway RPC；CUSTOM 问题类型修正与定时会话归档保护需要包含本次修复的 Gateway。旧端缺少事实时返回 unknown、不支持或未就绪，不承诺与新端同等能力。

## 可恢复写入

```ts
import type { Client, ConversationRef } from '@wuying-team/wuying-sdk';
async function addReviewer(client: Client, ref: ConversationRef, mutationId: string) {
  const conversations = await client.buildConversationManager({});
  // 调用前由应用保存 mutationId + ref。每个独立步骤使用不同 ID。
  return conversations.addMember({}, {
    ...ref, agentId: 'selected-agent-id', displayName: '审阅者', modelId: 'provider/model',
  }, { mutationId });
}
async function reconcile(client: Client, ref: ConversationRef, mutationId: string) {
  const conversations = await client.buildConversationManager({});
  return conversations.getCommandReceipt({}, { ...ref, clientCommandId: mutationId });
}
```

mutationId 为 1–128 个 ASCII 字符，首字符字母/数字，余下可含 `._:-`。绑定当前账号、Runtime、安装代及操作参数；同 ID 不同方法/参数返回 CONFLICT，授权撤销期间不可查询旧结果。新增成员 ID 由该 mutation 身份稳定生成；不使用同名成员或列表变化推断成功。

结果为 pending/succeeded/failed/unknown，成功含精确引用和 memberId（成员操作）。failureEffect=none 只用于 SDK 能证明未派发的失败；其余失败默认 unknown，不代表无副作用。Abort/超时只结束本地等待，后台可继续查询原请求。未知结果不自动重发。subscribeCommandReceipt 在同一恢复 owner 上按 1s 起、最大30s退避查询，终态自动退订；调用方仍须在页面退出时 unsubscribe。它不会自动推进多步骤保存。

回执只存引用、哈希、状态与 trace，不存职责/答案/Prompt。每账号最多保留10000条带 mutationId 的元数据，容量满时在派发前拒绝新增；不通过淘汰未决记录来解锁重试。元数据随该 Client IndexedDB 生命周期保留。浏览器清理存储、安装变化、服务端查询结果过期或从未记录时，查询返回 unknown 或作用域拒绝，不能证明“从未执行”；应用必须保持原未知结果锁定。跨浏览器/清库后的业务 exactly-once 不在此客户端回执契约内，不应重新生成 mutationId 重发未知步骤。

结果恢复查询复用中继的原 request key，并携带持久化的最小结果解码引用，解决刷新后内存请求表丢失的问题；查不到远端结果仍是 unknown。SDK 接受成功和配置在下一轮已应用是两层事实，不能互相替代。

## 成员职责与应用状态

```ts
await conversations.updateMember({}, {
  ...ref, memberId, expectedVersion,
  responsibility: { mode: 'override', text: '负责安全审阅' },
}, { mutationId: 'save-responsibility-1' });
// 去除群覆盖；不是写空职责，也不修改原生 Profile：
await conversations.updateMember({}, {
  ...ref, memberId, expectedVersion: freshVersion,
  responsibility: { mode: 'inherit' },
}, { mutationId: 'inherit-responsibility-2' });
```

每次更新读回新的 writeVersion；版本缺失先同步，不拿 revision 代替。configuration.responsibility.source 是 group/profile/none；未同步到 Profile 正文时不推算继承文本。configuration.applied 只在有独立权威应用事实时才能提供，当前未提供；application=unknown 不表示失败，也不表示成功。协调者及原生专家的字段受公开能力限制；服务端仍拥有最终成员资格与配置策略。

## 结构化成员提及

```ts
await conversations.sendMessage({}, {
  ...ref, text: '请协作检查这个方案',
  mentions: [{ memberId: firstMemberId }, { memberId: secondMemberId }],
});
```

成员 ID 必须来自该群的当前 active 成员，重复引用去重，最多64项；提及不会独立触发发送。SDK 编码为现有 `<member-mention member-id="..."/>` 标记；本模式的 text 作为普通文本转义尖括号和 &，避免意外注入路由标记。已有只传 text 的调用保持原 Gateway 文本标记语义，UI 不应自行拼接标记。

一个提及沿原 Gateway 规则直接选择该成员；多个提及交由协调者处理，不是 SDK 广播多个请求。Gateway 再检查成员是否仍有效。targetMemberId 是另一种显式单目标发送，与 mentions 同时提供会拒绝。历史回显由已有消息正文和成员引用投影负责。

## 提问与审批卡片

`Interaction.unavailableReason` 区分 IDENTITY_CONFLICT、MISSING_AGENT、EXECUTION_UNAVAILABLE、DETAIL_NOT_SYNCHRONIZED、AMBIGUOUS_REQUEST。deliveryState=unknown 本身不等于已经提交；没有 writeVersion 的卡片不得伪造版本提交。

历史 permission.agent_id 可能承载 Hook/协议路由标识。SDK 仅在相同 Runtime 的权威目录唯一证明适配器别名，且该请求的 owner conversation + Turn 唯一 Agent 与 Hub 完全一致时，使用规范 Agent 身份构造版本。目录缺失、其他 Turn、其他 Runtime 或真正不同 Agent 仍拒绝。不改写原始 Store 表，不硬编码 genericws/acp 到单个 Agent。新旧单聊/群聊使用同一判断，回复继续调用真实执行 owner。

Store permission 未包含题干/选项时，只有 Store 行而无详情保持 DETAIL_NOT_SYNCHRONIZED。调用 `refreshPendingInteractions(ctx, ref)` 显式恢复详情，再调用 listInteractions/保持 subscribeInteractions。此方法使用 Gateway 已有的 listPendingInteractions，按当前 Store 的真实 owner 查询；仅接纳同请求、同 owner/Turn/kind 的结果，Agent 仍需 Turn/目录唯一映射。最多32个 owner、每 owner 512个响应、单详情 256 KiB（262144 字节，随 `256k_v1` 扩容由 32KB 放宽），总展示缓存最多2048项、120秒过期；没有新轮询或逐帧日志。结果 recovered=0 仅表示本次未恢复详情，不能当作 Store 交互已解决。

恢复详情进入独立 interaction_details 内存展示投影，不写 IndexedDB 原表、不伪造 Hub 帧/sequence，不推进 Store/Hub 游标。该查询可重复；回复校验读取同一获权、未过期的内存详情，仍必须用当前 writeVersion。连接/授权代际变化会拒绝迟到结果，过期详情需要重新恢复；终态 Store 会压过旧详情，不使已答卡片复活。多选每题多个值的 Gateway codec 仍不支持，SDK明确返回 UNSUPPORTED。

accepted/pending 只是交互提交回执，不能代表 Agent 续答完成。终态应通过 Store/Hub 观察确认；已结束的旧请求不重新开放。

## 本次范围与未完成验收

反馈服务、原生截图/日志打包、工作区 I/O、终端及右侧工具面板不在本次 SDK 责任域。Web 需升级源码构建的 SDK 并透传新字段与 mutationId；本次不修改 Web 业务 UI；交接产物与真实环境证据见六项交付说明。Provider 应用确认、独立成员集合全量证据、未明确提交的颜色答案调用来源，均不以本次 API 存在宣称已闭环。

### 附件提交后的立即发送

`commitDraftAttachments` 成功返回正式附件 ID 后，可以立即用这些 ID 发送到同一会话，无需等待 Store 消息同步到 IndexedDB。SDK 仅保存经过认证的 AG 提交成功回执：按完整登录/Runtime scope 与会话隔离，最多 128 条，10 分钟失效，消息受理成功或 SDK 关闭时清理。回执不写入 IndexedDB、不建立附件目录；正式 ID 与会话的绑定来自 AG commit 的确认结果。发送前仍调用 `gateway.prepareAttachmentsForTurn` 解析正式附件，该接口本身不重新校验会话归属。刷新、回执失效或被容量淘汰后，正式附件需要 Store 副本证明归属。未知附件、其他会话和旧登录态的 ID 不能借用该回执。

### Web 消息文件卡片（2026-10-20）

新增 `conversations.getMessageFiles(ctx, {...ref, messages:[{messageId,cursor?}]})`，返回独立 `Snapshot<MessageFilesResult>`，显式查询认证owner的 `gateway.readMessageFiles`。旧消息/Presentation/Agent执行读取不会自动增加RPC。最多20个互异消息，每消息页5个文件；nextCursor必须来自该消息当前resourceRevision，冲突从第一页重读。资源失败仅影响文件区，不阻断正文/过程。

文件包含refId、sourceKind、name、可选十进制int64字符串size、state；attachment另有正式attachmentId。ready含群组/Drive/最终fileId（可选regionId），仅代表确认过的云来源；临时地址仍由Web当前配置的POP鉴权取得，不提供本地路径或长期URL。关闭、账号/Runtime代次变化须丢弃迟到结果。通过当前群盘及精确文件身份解析，禁止同名回退。云端文件删除、失权或无来源时保留不可用卡片，不重传文件。

原attachment Block增加可选size、attachmentKind，用于已发送用户附件名称和大小；仍只读取canonical inputParts及正式ID，不从自由文本猜文件。非imGroup本地附件无Web云访问能力。源对象可能变化：附件云预览应标注“网盘源文件（当前版本）”，不承诺Agent导入时字节重放。


### 远端 RPC 内部错误与超时的操作结果

JSON-RPC `completed` 错误信封只确认收到了远端回复，不证明写操作未产生副作用。
SDK 对数值 `-32603`（内部错误）和 `-32005`（服务端超时）保留
内部 RPC 解码的 `outcome: 'unknown'`；`-32603` 的结构化
`error.data.code: 'timeout'` 或 `-32005` 在该内部解码层使用 `TIMEOUT`，
其他 `-32603` 使用 `OUTCOME_UNKNOWN`。公开 mutation 仍经过既有 Operations
操作层，以 `OUTCOME_UNKNOWN` / `outcome: 'unknown'` 及原 pending/unknown
回执呈现；不能把内部 `TIMEOUT` 当成公开创建调用的最终错误码承诺。
这里不匹配远端 `message` 正文，也不自动重试 mutation。

会话创建等操作沿用原操作 owner：保存原请求与会话关联，回执保持 pending/unknown，
仅查询原 request key；调用方结束本地等待、重开数据库或再次使用同一 mutationId
均不触发第二次创建。后续只有原请求的权威结果才能使回执进入成功/失败终态。
明确的参数、权限、冲突等已有拒绝映射不变；`confirmed` 失败仍不等同于
`failureEffect: 'none'`。历史运行记录不会因本规则被改写或证明无副作用。

本变更的回归通过实际 `ProductionIntegration` 的 RPC 解码、创建命令、原请求只读
查询以及 `Operations` 的 IndexedDB 持久化/重开路径验证；传输端口使用合成回复，
不构成真实云环境验收。错误分类规则不改变协议参数、目录准备或传输重试策略。

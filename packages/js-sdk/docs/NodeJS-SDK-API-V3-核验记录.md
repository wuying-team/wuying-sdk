# 无影 Node.js SDK V3 API 核验记录

最近更新：2026-10-16。第 1～5 节保留 2026-10-09 的完整历史核验：V3 业务源码 dfee2d3，V1 Node 对照源码 3afbfc3。第 6～7 节保留 2026-10-14 的入口和交付历史，路径、行号、导出与测试结论只对应当时快照；最新退休边界见第 8 节。本轮合并没有重新完成逐方法核验或构建/包/服务验收，历史 PASS 不作为当前代码结果。

历史核验检查公开签名、请求类型、逐方法校验、下游调用和返回值组装；本轮没有重新执行全部逐方法、逐字段核验，不把历史清单当作新的实证，也不把“方法名称存在”当作真实业务通过。

## 1. 历史文档来源与核验结论（2026-10-09）

V3 API 文档是新建文件，不是修改 V1 正文。V1 的模块结构和复用接口被用于参考；当前正文已经对照两版实际 Node 代码修正。V1 使用 origin/master 的 2026-09-10 快照，而不是陈旧本地 master 的 2026-06-29 快照。

在当前支持的成功返回路径中，没有发现公开类型要求的必填字段被生产组装遗漏。发现并修正的是：生产未保证的可选字段、仅有类型而没有生产返回分支、错误发生顺序、超时配置消费边界，以及直接迁移接口被误写成新增 / 删除。未落地的通用资源目录与选择设计已移除，不属于当前公开合同。

完整参数、返回和示例在 [V3 API 文档](NodeJS-SDK-API-V3.md)，两版迁移差异在 [迁移接口对照](V1-V3-迁移接口对照.md)。下面源文件路径均相对 wuying-sdk-nodejs，不随交付包附带源仓库。

## 2. 历史核验方法与范围

每个接口依次检查：根导出与工厂返回类型、公开参数声明、Manager 本地校验和默认值、Service / 适配调用、响应组装和异常传播。复用接口还对照 V1 Node 的相同层次；旧文档中的 Go 伪码不代替实际 Node 签名。

| 文件族 | 核验内容 |
| --- | --- |
| src/index.ts、client.ts、config/config.ts、internal/container/container.ts | 实际导出、别名、登录优先级、单例、工厂、配置是否消费、关闭资源 |
| mindcenter/model.ts、managers.ts | 新版全部 50 个 Manager 方法、请求和响应声明、枚举、必选与可选字段 |
| mindcenter/internal/service.ts、operations.ts、common.ts | 查询 / 观察 / 命令的共同执行阶段、Context、分页、版本、操作结果 |
| production-integration.ts、native-projection.ts、runtime-directory.ts、message-blocks.ts、stream.ts | 实际 Gateway 调用和生产投影、状态与能力、消息 / Turn / Block、流生命周期 |
| native-interactions.ts、attachments.ts | 审批、提问、授权版本、附件上传、访问与草稿关联 |
| manager/skill-manager.ts、credit-manager.ts、model-manager.ts、asp-manager.ts | 13 个复用 / 新独立实例方法的参数、默认值和返回 |
| internal/service/cloud-resources.ts、云盘 / 知识库 API、Skill/Credit Service 与 Router、task-poller.ts | 七个迁移 HTTP 接口、请求映射、响应包装、重试与任务等待 |
| V1 manager、model、service、router 和 API 快照 | 与迁移功能逐项比较，区分不变、兼容扩展、实际收紧与历史文档错误 |

## 3. 历史文档问题与已完成修订

| 项目 | 修订前问题 | 2026-10-09 代码事实与正文修订 | 当时实现依据 |
| --- | --- | --- | --- |
| A01 Context 范围 | 把普通业务 timeout 范围套到所有 SDK 方法 | 限定业务查询 / 命令；三 build 当前忽略 ctx；getIMCredentials 默认 90 秒、等待范围不同 | client.ts:47、71–78；authentication.ts:52；common.ts:48 |
| A02 未知参数 | 泛称所有新版请求都拒绝未知字段 | 仅同步业务使用 fields；ClientOptions 与复用 HTTP 不共享这个保证 | client.ts:397–413；cloud-resources.ts:33–80 |
| A03 Runtime 状态 | 用“可能 unknown”暗示已经接入在线状态 | 当前 state 固定 unknown，三 capability 固定 false/AG_CAPABILITIES_UNKNOWN；没有主动目录 / presence 刷新 | runtime-directory.ts:32–38；service.ts:95–128；production-integration.ts:48–53 |
| A04 流超时 | 只说明 600 秒默认流生命周期 | 初始同步默认 30 秒，发送确认 min(30000, 流 timeout)，三个阶段不同 | stream.ts:32、49 |
| A05 取消状态 | 暗示当前三种类型分支都会返回 | 类型保留 already_finished，生产仅 requested/cancelled，结束状态回读 Turn | production-integration.ts:532 |
| A06 Block 组装 | 声称未知内容会 unsupported 占位 | 当前只组装 text/attachment，其它输入可能跳过；工具 / 交互另查活动和交互 | message-blocks.ts:4–23；native-projection.ts:25 |
| A07 可选响应字段 | 类型字段与实装差别未提示 | clientMessageId、Turn.errorCode、Item.outcome 当前不保证填充 | native-projection.ts:140、143、164、263–264 |
| A08 配置应用 | 软描述“通常 unknown” | 当前 application 固定 unknown，不填 applied/errors，不显示成提供方已应用 | native-projection.ts:124–125、148–152 |
| A09 详情 complete | 容易等待 complete=true 结束加载 | 生产 coverage 固定 partial，因此 complete 当前不变为 true | production-integration.ts:247、302；managers.ts:80 |
| A10 Resource 错误 | 声称五方法一定立即 UNSUPPORTED | 校验 / 鉴权 / 连接 / DB 可先失败，前置成功后才到未实现判断 | managers.ts:114–121；service.ts:60–62、172–178 |
| A11 kind 空字符串 | “其它 kind”一律 INVALID_ARGUMENT | 非空非法值才本地拒绝；空字符串当前按未指定，但不是合法类型值 | managers.ts:114 |
| A12 离线错误码 | 把 RUNTIME_OFFLINE 当当前生产保证 | 仅声明，当前无直接生成分支，连接失败可为 SYNC_NOT_READY | model.ts:19；production-integration.ts:193–195 |
| A13 交互卡片 | 未充分区分 Store 状态和可响应交互 | Store-only 可无选项 / writeVersion；卡片存在不代表可提交 | native-interactions.ts:190、219、229、244 |
| A14 skillMgmtEndpoint | 文档暗示可直接切换客户端端点 | Config 保存字段但客户端未消费，V1 同样由内部 appStreamEndpoint 推导 | container.ts:109–118 |
| A15 积分伪差异 | 把 instanceIds 写成 V3 删除的 V1 参数 | 两版 Node 都是 agentIds/fillAgent，InstanceIds 为内部 POP 字段 | V1 model/credit.ts:59–63；credit-routes.ts:100–114 |
| A16 Skill 等待 | 用“最多约 60 秒”忽略请求阶段和 ctx | 提交耗时另计；任务等待 min(ctx.timeout, 60000)；取消不会取消服务端任务 | task-poller.ts:19、37、63 |
| A17 迁移参数 | 泛称云复用接口全都没有变化 | Skill/Model/ASP 参数保持；独立 Credit 与 Cloud 的真实收紧逐项列出 | 各 Manager；cloud-resources.ts:33–80 |
| A18 HTTP 超时 / 重试 | 暗示统一消费 Config.timeout/maxRetries | Cloud 直接适配无旧重试链；云盘默认 10 秒、知识库默认 Config.timeout | container.ts 的 salesClient 与 skillMgmtClient；cloud-resources.ts |
| A19 TypeScript 工厂类型 | 容易把工厂接口注解成带私有成员的导出类 | 使用类型推断或 Awaited<ReturnType<Client['build...']>>；完整示例据实际包编译 | client.ts:71–78；包声明与消费验证 |

这些是文档和迁移说明修订，不是本次新增业务能力。未通过改枚举或放宽权限判断来让文档“看起来一致”。

## 4. 历史新版接口逐方法核验清单

通用路径：查询先校验 Context、连接指定 Runtime、读取并组装 Snapshot；观察要求两个回调，初始失败可能 reject，也可能在 ready 之后的首次读取进入 onError，后续异常走 onError；命令先校验与连接，再生成关联标识、记录操作和提交。capability 和 availability 并不是这些公共执行层对所有命令的本地拦截条件。

### 4.1 AgentManager 十二方法

| 方法 | 入参 / 返回核验重点 | 源码位置 |
| --- | --- | --- |
| listRuntimes | Context；授权目录 Snapshot；不打开 DB/WS；状态现状 A03 | managers.ts:16；service.ts:95 |
| subscribeRuntimes | 两回调、初始与后续异常；非主动设备刷新 | managers.ts:17；service.ts:109 |
| listAgents | runtimeId 非空、拒绝额外字段；产品目录而非内部 Hook 列表 | managers.ts:18；native-projection.ts:72 |
| subscribeAgents | 同目录投影与观察生命周期 | managers.ts:19；service.ts:130 |
| listAgentModels | 两个路由 ID；未同步报错；未知 agentId 可空列表 | managers.ts:20；native-projection.ts:99 |
| describeWyDrives | 请求默认空；ProductType 默认；HTTP 结果 | managers.ts:9；cloud-resources.ts:33 |
| describeWyDriveFiles | regionId/wyDriveId，分页，拒绝非空 JVS 过滤 | managers.ts:10；cloud-resources.ts:37 |
| getDownloadUrl | 地域 / 盘 / 文件定位；只返回链接 | managers.ts:11；cloud-resources.ts:44 |
| deleteWyDriveFile | 同文件定位；返回 void；不自动重放 | managers.ts:12；cloud-resources.ts:48 |
| listAgentKnowledgeSpaces | 业务 agentId/agentType；数组返回 | managers.ts:13；cloud-resources.ts:53 |
| listKnowledgeFiles | 空间 ID、正安全整数分页；对象返回 | managers.ts:14；cloud-resources.ts:58 |
| downloadKnowledgeFiles | 每文件 ID、uuid 后缀、taskId/URL 关联；数组返回 | managers.ts:15；cloud-resources.ts:63 |

### 4.2 ConversationManager 三十方法

| 方法 | 入参 / 返回核验重点 | 源码位置 |
| --- | --- | --- |
| createConversation | single/group 条件必填、非重复成员、非空 config；返回 Ref | managers.ts:24；production-integration.ts:544 |
| listConversations | archive 默认 active、limit50、搜索；账号缓存 stale/partial | managers.ts:35–40；service.ts:65 |
| subscribeConversations | 条件与列表相同；账号范围不连接所有设备 | managers.ts:41；service.ts:82 |
| getConversation | 引用必选；当前投影缺失返回 undefined | managers.ts:42 |
| renameConversation | name 非空、manual title；返回 Ref | managers.ts:43；production-integration.ts:579 |
| archiveConversation | archived=true，不是删除 | managers.ts:53；production-integration.ts:580 |
| unarchiveConversation | archived=false；返回 Ref | managers.ts:54；production-integration.ts:581 |
| getConversationConfig | 未同步报错；desired/application 实装 A08 | managers.ts:51；native-projection.ts:118 |
| subscribeConversationConfig | 同配置选择及观察契约 | managers.ts:52 |
| updateConversationConfig | 非空 patch、model/preset、expectedVersion；CAS 转发 | managers.ts:44；production-integration.ts:582 |
| setConversationConfigOption | 两种 optionId、对应 value；无 CAS 字段 | managers.ts:45；production-integration.ts:583 |
| listMembers | includeRemoved 默认等效 false；没有本地 boolean 运行时检查 | managers.ts:55；native-projection.ts:131 |
| subscribeMembers | 同成员选择与观察契约 | managers.ts:56 |
| addMember | agentId 必选，memberId 内部生成；可选 patch 下游处理 | managers.ts:57；production-integration.ts:584 |
| updateMember | memberId/version、至少一 patch；返回成员 Ref | managers.ts:58；production-integration.ts:586 |
| removeMember | memberId/version；返回成员 Ref | managers.ts:62；production-integration.ts:588 |
| sendMessage | text 字符串、附件可使空白有效、不重复附件；接收结果 | managers.ts:63；production-integration.ts:527、571 |
| sendMessageStream | Ref 同步检查、内容稍后检查、message/turn、阶段超时 A04 | managers.ts:69；stream.ts:20 |
| listMessages | 最新一页、页内升序、更早游标、limit 默认50 | managers.ts:70–71；service.ts:202 |
| subscribeMessages | 同分页窗口完整快照，不是新增事件批次 | managers.ts:72 |
| getMessageDetail | messageId、独立 itemCursor、缺失 undefined；complete A09 | managers.ts:75 |
| getTurn | turnId 必选、当前缺失 undefined；可选 errorCode A07 | managers.ts:83 |
| subscribeTurn | 同 Turn 查询与观察 | managers.ts:84 |
| cancelTurn | turnId 必选、生产返回分支 A05 | managers.ts:85；production-integration.ts:532、589 |
| listExecutionActivity | 会话内聚合活动，必填字段齐全 | managers.ts:73；hub-activity.ts:54–78 |
| subscribeExecutionActivity | 活动持续快照 | managers.ts:74 |
| listInteractions | state 默认 pending；Store-only 条目 A13 | managers.ts:86–87；native-projection.ts:266 |
| subscribeInteractions | 同交互选择与观察 | managers.ts:88 |
| respondPermission | 交互、选项、版本、生命周期；版本本地绑定 | managers.ts:89；native-interactions.ts:229 |
| respondQuestion | answers/skip、必答、文本、多编码值限制 | managers.ts:90；native-interactions.ts:244 |

### 4.3 AttachmentManager 八方法

| 方法 | 入参 / 返回核验重点 | 源码位置 |
| --- | --- | --- |
| stageAttachment | Blob、1字节到10MiB、文件名；返回五个必填字段；MIME 缺省 | managers.ts:123；attachments.ts:28、63 |
| discardAttachment | 暂存定位、未提交；只丢弃草稿 | managers.ts:128；attachments.ts:94 |
| getAttachmentAccess | purpose、所有权、HTTPS；实际预览适配、毫秒 expiresAt | managers.ts:129；attachments.ts:102 |

## 5. 历史数据结构与字段完整性

| 结构 | 必填字段核验 | 可选字段或实装限制 |
| --- | --- | --- |
| Runtime | 齐全 | state/capability 当前固定未知 |
| Agent | 齐全 | category/probeStatus 按目录；能力为本地推导 |
| Model | 四个公开字段齐全 | 实际额外路由字段不是公开必选字段，不伪造继承关系 |
| Conversation / EffectiveConfig | 齐全 | applied/errors 未填、application unknown；availability unknown |
| Member / Actor / Sender | 齐全 | writeVersion 来自配置修订；用户 actor 可能 unresolved |
| Message / Item / Turn | 齐全 | clientMessageId/errorCode/outcome 不保证提供，状态子集见正文 |
| Block | 完整类型联合存在 | 当前只组装 text/attachment，不承诺未知占位 |
| ExecutionActivity | 齐全 | result 仅特定工具结果提供 |
| Interaction / InteractionResponse | 齐全 | Store-only 可能无可响应选项或版本；可选结果按条件提供 |
| StagedAttachment | 齐全 | expiresAt 可缺省 |
| WyDrive / Knowledge / Skill / Model / Credit / ASP | 保持的字段和包装已与 V1 比较 | Cloud requestId 扩展、其它真实校验变化见迁移对照 |

## 6. 历史入口、鉴权与验证边界（2026-10-14）

当前 package.json 仅导出 `.`，Node 构建仅以 src/index.ts 为入口。CJS、ESM 与 TypeScript 均使用 `@wuying-team/wuying-sdk`；旧 `/mindcenter`、`/ag-message`、`/relay` 及包内 dist 子路径不再公开。离线包验证器检查真实安装包的唯一根入口、Legacy 别名、旧子路径拒绝、消费者类型、.d.mts 和 API 完整示例；验证器与 ZIP 构建均不请求真实服务。

根导出的 AgentManager、ConversationManager、AttachmentManager 是新版类，Client 工厂返回业务接口；调用方使用类型推断或 `Awaited<ReturnType<Client['build...']>>`。旧兼容合同通过 LegacyAgentManager、LegacyConversationManager、LegacyMessage、LegacyConversationRef 表达。Agent / Session 仍是旧数据接口，没有把 Session 重命名为 LegacySession，也没有把旧 Message 留作新版默认。BusinessError / BusinessErrorCode 为新版错误体系，LegacyBusinessError / ErrorCode 为旧体系。文档本地 IMCredentials、QuestionAnswer、InteractionResponse 等不声明为根包具名导出。

ClientOptions.loginRegionId 仍为可选字段；有值时以 LoginRegionId 透传至 IM 凭证兑换 ConsumerUserGetExtToken（2021-02-20）、授权 Runtime 目录 ListAgentInstances（2021-09-03）及 RuntimeData 查询。RuntimeData 原已透传，本次新增仅涉及前两个 SDK Action；GetStsToken / RefreshLoginToken 本次未新增该参数。未提供时保持省略，不从设备或 Runtime 猜测。它对应本次登录服务地域，不由目标 Runtime 的设备地域决定。此项是请求参数透传，不能保证无效或过期登录态恢复。

开发阶段已有 SDK 相关自动测试 57 项、Demo 自动测试 60 项及 Node 构建通过记录；本轮交付是否复用或重新执行，以 validation/repository-validation.json（若包含）的命令、源码版本和执行时间为准。实际安装包的本轮离线验证结果见 validation/package-validation.json。不同来源的测试不能互相替代，Demo 自动测试也不等于真实 Gateway 业务验收。

真实服务仅记录新登录态下 IM 凭证兑换与授权 Runtime 目录查询成功，返回 6 个目录项；资料不附带真实用户、设备、ClientId、RequestId、Token 或内部调试日志。原 NOT_LOGIN 异常未稳定复现，该成功结果不能证明原线上异常已修复。真实 Gateway 的 Agent / Model 查询、会话、消息、审批、附件和长时恢复仍需分别验证。

2026-10-09 的文档核验没有修改业务实现或进行真实云服务调用。本轮可选地域透传不补齐 Node IndexedDB 生产适配、Resource 目录与选择、在线 presence、消息 Block 扩展或取消结果扩展。静态核验、自动测试和离线包检查均不能证明纯 Node 会话全链路可用；本次交付是本地测试包，没有发布到 npm。

## 7. 历史维护路径（2026-10-14）

下表是入口重组后的当前相对源路径；不沿用历史行号，也不随交付包附带源码仓库。

| 合同 / 实现 | 当前路径（相对 wuying-sdk-nodejs） |
| --- | --- |
| 唯一根导出与 Client | src/index.ts、src/client.ts |
| 新版公共模型 | src/model/business.ts |
| 新版 Manager | src/manager/agent-manager.ts、conversation-manager.ts、resource-manager.ts |
| 旧兼容 Manager | src/manager/legacy/agent-manager.ts、conversation-manager.ts |
| 业务查询 / 投影 / 流 / 交互 / 附件 | src/internal/service/business/ |
| Gateway 生产集成 | src/internal/integrate/gateway/production-integration.ts |
| 业务存储 | src/internal/storage/business-database.ts |
| IM 凭证兑换、授权目录与 RuntimeData | src/internal/auth/business-authentication.ts、src/internal/integrate/cloudapi/auth-api.ts、src/internal/integrate/cloudapi/runtime-http-client.ts、src/internal/router/session_routes.ts |
| 云 HTTP 与复用 Manager | src/internal/service/cloud-resources.ts、src/manager/{skill-manager,credit-manager,model-manager,asp-manager}.ts |

## 8. 合并后的退休边界（2026-10-16）

根入口仍唯一，但 LegacyAgentManager、LegacyConversationManager、SingleAgentManager、Session、LegacyMessage、LegacyConversationRef 及相关 Client 工厂、imClient、全局事件订阅已删除。第 6 节中的 Legacy 保留说明现仅是历史事实，不能用于当前接入。RuntimeManager 接管纯云实例列表、资料、FOTA、场景 URL 和保留旧可选参数/default 的兼容积分查询。CloudBusinessError 是云错误类，LegacyBusinessError 仍是同一类的兼容别名；这不恢复旧 IM 能力。

imDataDir、imPlatformId、businessDataMode 会报告退休配置错误。Node 专用配置继承当前唯一根构建与 SDK build metadata；离线包校验改为断言退休导出/工厂缺失并检查 RuntimeManager 和当前 Web 类型，不恢复旧接口，不放宽凭证扫描。

新增 Web 操作、回执、侧栏、草稿与工作区能力的完整 V3 文档同步尚未完成，请查源码仓库的 [Web 会话操作](JS-Web会话操作与交互.md)、[Web 六项接入说明](JS-Web六项接入能力交付说明.md)、src/model/{business,web-workspace}.ts 和 src/manager/。这些内部资料及其真实环境证据不随对客包附带；本轮未重建历史 ZIP，也没有把远端历史验收移记为本次合并 PASS。

## 2026-10-18 imGroup增量核验

新增三方法、请求白名单/精确身份/schema解码、旧Gateway能力拒绝、正式ID短期收据路径。定向 im-group-attachments.test.ts 验证无SDK fetch、stage和Blob；旧attachment/draft与全量源码测试仍需同次构建验证记录配套。当前分支源包含未提交imGroup增量，最终ZIP必须携带dirty patch和SHA，不可只标HEAD为完整源。此记录不宣称真实云API或Agent读取已验收。


## 2026-10-29 Relay 未受理与审批、附件结果核验

本地合成真实 `RelayError(BUSY, not_accepted, not_started)`：修复前审批返回 unknown 并保留提交门禁，imGroup 写入返回 OUTCOME_UNKNOWN，retryable 在命令结果和 operations 存储中丢失；同一安装重连后旧审批回执也被 authGeneration 比较阻断。新增回归首次为 10 失败、5 通过，明确复现这些 SDK 缺陷；不能据此认定线上两个 requestId 对应某次审批或附件，也不认定页面截图根因。

修复只将有双重事实的真实 Relay BUSY 转为 `SYNC_NOT_READY / not_started / retryable=true`，保留失败回执元数据；不升数据库版本、不新增 ObjectStore。当前授权下的同 tenant/user/runtime/installation 审批回执可只读恢复，写路径仍比较完整授权代次；未知或过期查找、已受理与附件前置副作用继续按 unknown 处理。imGroup 查询失败只表示读取不可用。

本地验证：`tsc --noEmit`、`git diff --check` 通过。以下 8 个文件合计 133 项通过，其中新增 `relay-admission.test.ts` 为 21 项；覆盖明确新尝试、伪造/不完整 BUSY、读取失败、重连及中途撤权、跨账号/安装隔离、附件前置副作用、retryable 初次/查询/恢复/持久化重开。执行命令为 `vitest run <以下文件> --no-file-parallelism`：

- `src/internal/service/business/relay-admission.test.ts`
- `src/internal/service/business/interactions.test.ts`
- `src/internal/service/business/im-group-attachments.test.ts`
- `src/internal/service/business/question-receipts.test.ts`
- `src/internal/service/business/scoped-attachment-outcomes.test.ts`
- `src/internal/service/business/scoped-readiness.test.ts`
- `src/internal/service/business/mindcenter.test.ts`
- `src/internal/service/business/web-capabilities.test.ts`

以上均使用本地模拟 Relay / IndexedDB。未访问云环境、未发布、未据此宣称真实浏览器或线上业务验收通过。

### 2026-10-29 提交前复审

追加回归确认：旧审批A的拒绝回执再次到达时，不能解除已开始的新审批B的门禁；重复点击仍共用B，不产生第三次执行。新增两端1,302群公开Connect冷启动用例，覆盖第21页断线重连、最后一群未恢复前不Ready、每群消息恰好恢复一次。Node完整回归为85文件/1,113项，另4项构建信息测试、类型检查、构建及CJS/ESM/Browser冒烟通过；Go消息/中继/公开传输三包race与vet、追加1,302群冷启动race通过。

全量目录的完成条件仍是服务端结束游标，保留重复游标检测和生命周期取消。若服务端持续返回不同游标却永不结束，不会伪造完整Ready；此类服务端违约不在正常大账号完成验收之内。默认热点5群不走这一全量目录路径。以上仍为本地验证，现场审批/附件闭环需要端侧更新后复测。

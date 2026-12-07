# 2026-11-09：审批详情直传与预览失效恢复

本轮修复浏览器审批卡退化为通用标题、无详情/选项的两处适配缺口。原 Shell 前端页面、组件、样式、store、选择和提交逻辑继续零修改；本轮源码只在 SDK demo 的派生 SDK 与 Host 适配中变更，没有修改生产 SDK/Gateway/MindAgent 源码或远端部署。

SDK 的公开 Interaction 增加可选、只读 displayDetails。详情直接来自同一已授权公开 asked 帧，绑定确切 owner/Turn/请求/kind，不再完全依赖额外 pending 查询。共享解码器下沉到 SDK 内部业务层，Manager 依赖其公开投影，不建立反向依赖。Node/Go/Java 同样保留原有展示白名单、规范化 approvalRequest 及编码 metadata/context；不公开完整 lookup、grant、receipt 或未知字段。displayDetails 限32KiB，继续原解码预算，且不参与写版本、生命周期或选项授权。Host 只消费公开 SDK DTO，核对身份，保留真实选项 ID；不读副本数据库、不建立第二事实源。

原 Host 将“已恢复过”永久绑定当前 watch，SDK 的短期预览再次失效后无法恢复。现仅在 SDK 返回完整、可写版本且无 unavailable/unknown 的真实 pending 数据时结束一次恢复周期，后续预览再次失效可发起新的只读恢复。每 watch 累计至多32次；同一失败周期不反复重试，不加定时器、轮询或业务写重放。会话恢复的可选 pending 查询仅在 UNSUPPORTED/TIMEOUT/SYNC_NOT_READY 时允许使用同一 SDK 的 ready/complete/controlReady 公开交互快照，而且必须非空、身份和版本完整、owner历史明确为 active/interrupted。空、partial、foreign、授权错误或已完成/缺失 owner Turn 不得回退复活旧审批；成功的空 owner 查询仍是权威结果。

自动验证：37文件528项 TypeScript 测试通过；Go业务层、Manager、宿主三包通过；Java23项通过。类型检查及完整生产构建通过。测试调用原未修改审批 reader 的 contextRows，检查参数、访问、复用范围真正产生“详情”所需行，覆盖实时与恢复消费者、预览再次失效/失败周期/32次预算和回退准入的正反例。固定原始源码3214文件（Shell2795 + Node SDK419）保持零修改。OBS复用现有CID/Turn/交互/operation关联，不新增正文、参数、凭据、逐事件日志、采集频率或SLS通道。

现场边界：通过公开 SDK 对用户会话 7f1186cc-6250-4728-8bc1-383d7003f909 只读核对，当前18条交互均 resolved、待处理0、6轮均 completed；其中5条permission为cancelled，包括此前截图 f40e3953-7cf0-4937-b4bb-aa33dc67d326。这只说明查询时状态，不能倒推截图当时原因。没有代为审批、取消或执行删除。隔离浏览器在自己的新会话发送一次无文件操作的安全测试，Turn完成但没有触发审批卡，因此真实pending卡现场展示及审批提交均 NOT_EXERCISED，不能称全流程验收通过。

本轮隔离浏览器认证/刷新保留身份与path、退出后刷新保持登出成功；记录到1条“Conversation hydration remains pending”控制台告警，未计为零错误浏览器通过，且不把认证结果当作审批验收。源码delta、只读元数据、测试日志、构建指纹及独立审查记录在 evidence/approval-detail-recovery/。现有用户审批不提交，不编造缺失详情或终态；未提交、暂存、推送或部署远端。

# 2026-11-09：审批展示对齐原桌面（实时与恢复）

用户要求修复浏览器审批卡与桌面不同：原始 allow-once/allow-session/allow-persistent/deny、缺少命令/参数/访问/复用范围，以及SDK内部ID/版本JSON。只修改SDK demo派生契约和Host展示适配；原Shell源码/组件/样式/store/选择和提交逻辑零修改，不添加服务端未提供的选项，不改真实optionId、身份、期限、权限、版本/CAS或回执。

SDK公开单会话pending快照只读增加message/command与原桌面使用的approval*/risk/detail字段，并提供有界approvalRequest展示子视图：精确permission子请求的command/toolCallId/cacheability/proposedRule、intent的toolName/arguments/accesses/sessionScope.description、evaluation的risk/reasons。优先metadata.request，再lookup.request/request；不输出完整lookup、grant、receipt或其他未知请求字段。lookup/metadata内的review/escalation映射到approvalReview/approvalEscalation。Go/Java原生公开投影与Node解码器保持同一字段边界，继续原每项32KiB、总1MiB/512项与Node 8192节点/深32校验；未知字段不用于授权。

Host复用一份permissionPresentation，覆盖实时watch与agent_runtime_get_conversation的pending恢复。它按固定桌面Rust优先级从已核对owner/Turn/请求的详情生成标题、命令、cwd、路径、风险/依据、参数、访问和复用说明，仅为已有选项补原UI可识别kind。原组件负责本地化和提示。SDK版本仍由响应路径实时读取，不塞入UI context.extra；同时移除恢复路径中的整包sdkPendingInteraction，原机器字段仅保留原组件识别的rpcRequestId/runtimeConversationId/toolCallId。审批范围不由展示文字建立；不猜缺失数据、不跨子请求或父执行借用命令、不授予host-only能力。

同一恢复路径顺带应用此前已批准的问答expiresAt=null，保持与实时路径及桌面一致，不改问答提交或生命周期事实。OBS复用已有CID/Turn/interaction/operation关联，无新增日志、正文、答案、凭据、周期或SLS采集。验证包含原未修改reader的选项本地化/持续时间提示/范围/技术JSON过滤、原会话恢复消费者、公开字段白名单与三语言投影。不得对用户现有审批作答或扩大授权；实际现场验证、自动检查和独立审查结论另列于本轮evidence/approval-display。未提交、推送或部署远端。

最终自动检查：37文件523项TypeScript、类型检查及完整生产构建通过；Go业务层/Manager/宿主三包通过，Java22项通过。固定源3214文件（Shell2795+SDK419）校验零修改，最终原生运行指纹 `c5d654b0c0980a8380d003831235b7a269fa20d26b9d76990c764d8cf3b4f4a3`；3016/3020/3021分别为Node/Go/Java新版本。独立补跑4个相关TS文件181项通过。16条实际delta（14个已有文件+2个新文件），其余tracked/index/HEAD不变。

现场仅在隔离Node浏览器登录并只读打开此前用户给定会话 `7f1186cc-6250-4728-8bc1-383d7003f909`，50秒内没有待审批卡，未能核验截图卡的实际展示，也没有对用户或测试会话提交审批/发送消息。live-readonly-ui.json保留not_exercised_or_failed/超时，不把它计为实际审批流程成功；展示由原未修改reader及恢复consumer回归覆盖。浏览器认证/刷新/退出收尾状态另见node-login；不据静态展示测试声称授权执行完成。

隔离Node浏览器认证及收尾PASS/exit0：原登录、刷新保留身份/path、原菜单退出和退出后刷新保持登出均true，runtime/console/browserLog错误均0；本轮没有复现此前hydration告警。仅证明这次认证/刷新/退出链路，不替代待审批卡现场展示或实际授权验收。隔离profile/Client已关闭，三主服务保留。

独立终审：代码/合同 PASS（MEDIUM），DOC-002 PASS，16条delta逐项审查；三项发现均已修复，无未决阻断。独立4个相关TS文件181项通过。现场审批卡/执行验收仍为NOT_EXERCISED，0审批/0消息，不把认证检查当授权执行成功。详见 `evidence/approval-display/independent-review.json`。

# 2026-11-09：问答截止时间对齐桌面端（用户明确授权）

用户明确要求“sdk 不应该拒绝，以桌面端为主”。本节替代此前仅凭本地 expiresAt 判断问答必须重新发起的结论。固定 Shell `78dab66a9663030e80595c346a23aed29dcd83a5` 的 Rust `build_question_interaction` 使用 `expires_at: None`，`respond_interaction` 不做本地时间拒绝，直接把已绑定的问答提交给 Gateway。Gateway 的 pending/终态和实际回执才决定是否接受。此前 Node 卡的本地期限已过，但 SDK 仍 pending；这只能证明旧 demo 的预检会拒绝，不证明 owner 已拒绝。

仅修改 demo Host 与三语言 SDK 导出适配：Host 问答卡 expiresAt=null；Host/Node/Go/Java 的提交校验不再单凭一个有效、已过去的问答期限拒绝。保留原 SDK 期限元数据及既有写版本计算方式，不清洗原事实或重新签发版本。审批（permission）仍按原本地期限拒绝。格式非法期限仍按原 SDK validity/协议校验失败，不将未知、resolved、expired、resolving、缺版本、旧版本、身份冲突或撤权变成 pending/可答。未知回执和服务端 expired/rejected 不当作成功，不自动重放。每题单值合同不变。原 Shell 3214 文件零修改，不涉及 Gateway/MindAgent 写入、远端部署或第二事实源。

测试覆盖过期但pending的问答进入原 Gateway 命令路径、审批到期拒绝、终态/旧版本/缺版本/身份与回执门禁。现场只读核对用户卡，绝不代答或重放；如作真实问答提交，仅在独立受控测试会话中进行。OBS复用已有 CID/Turn/interaction/operation 关联，不新增正文、答案、凭据、周期或SLS日志。基线及完整验证/独立审查记录见 `evidence/question-deadline/`；未提交/推送。测试与现场验收状态在本节后续记录，不能由构建或预检通过推断远端答复成功。

验证：36文件/518项Node与Host测试、类型检查、完整浏览器构建通过；Go业务层/Manager/宿主测试通过，Java原生21项通过；3214固定来源零改动。独立追加Go负期限race回归通过，修复前失败证据保留。Go/Java最终运行指纹为 `57168faa37ca480ece325693bfa61e2a877316873a9348dfadd2d0fbbeb634ec`，Node3016/Go3020/Java3021均提供正确后端。用户原卡只读；独立新测试卡的实际提交和收尾结果单列于本目录证据，未触发卡时不宣称远端提交成功。

现场 Node 原前端验收通过：仅新建本任务会话 `eebf9d67-d33d-4703-b84d-6636e752cd13`，发送1条无文件/命令/联网/委派的问答验收消息；原问题卡生成后仅提交1次DemoA，卡片消失、正式Turn `aafeb0c8-5422-4cc4-a49a-95674b9af570` completed、预期回复匹配，无用户会话应答或重放（fixture-response.json）。首次harness在问题卡尚未完整填充时过早判定不匹配，保留original-fixture.json的failed_or_unknown；当时0应答，待同一自建卡完整且精确匹配后才单次提交，未另建或重发消息。真实通过仅指Node新卡应答链路；已过去的期限路径由三SDK/Host专项回归覆盖，不声称现场等待超过期限或三后端都做了真实应答。

Node隔离浏览器收尾中认证、刷新保持身份/path、原菜单退出及退出后刷新判断均true，但再次出现既有 `[agent-runtime] Conversation hydration remains pending:` console1，harness整体exit1/WARN；这不改变单次问答正式完成/回复匹配证据，也不能宣称浏览器整段零错误。记录 node-login/live-password.json。隔离浏览器profile和Client已关闭，自建Turn已completed无需取消；三主服务保留。

独立终审：代码/合同 PASS（MEDIUM，用户明确授权），DOC-002 PASS，无未关闭阻断发现；整体集成验收保留既有 hydration console WARN。独立核对 12 路径delta与原工作区归属，36文件518项及Go负期限race复查通过。详见 `evidence/question-deadline/independent-review.json`。

# 2026-11-09：Java 问答同步、回填和错误展示修复

用户会话 `e6ad7f32-a7ce-4a41-ad2a-3a2855b3c447` 提交问答显示 `[object Object]`。只读复现确认四个适配缺口：Java `Interactions.list/respond` 使用恒 partial 的账号视图；已有 `refreshPendingInteractions` 把 owner 的3个问题装进嵌套 props，而实际投影器读取平面字段，结果0问题、无 writeVersion；回填缺少 payload.agent_id 的精确 Turn 来源；Java Wire 反射还忽略 DTO 可选空字符串的 JsonInclude，可能把无过期时间传成空字符串。原问答组件 String(error) 又把结构化 native error 显示成对象文本。

本轮仅 demo SDK 导出模板/传输与平台适配修改。Java交互读取/应答复用现有 `conversationView` 的当前授权群/代际/完整性校验，不硬改 partial 位；回填仍先匹配 Store pending permission、真实 owner/Turn/alias 与唯一执行 Agent，再以平面 props 复原原 SDK Hub 形状。缺详情的pending卡仅声明已有DETAIL_NOT_SYNCHRONIZED，触发Host既有有界只读回填，不放宽unknown。源权限/生命周期与指纹写版本仍由 SDK 生成，元数据跨 owner 被原 projector 拒绝；不建立第二套交互记录或保存答案。回填和普通Hub投影同时验证显式期限的类型/范围/格式；坏期限拒绝或标记validity=unknown且无写版本。Wire仅对 DTO 明确 NON_EMPTY 的空字符串省略，保留零时间、非法非空值、必需空数组及原 Map 键值，不能把坏时间当未设置。平台仅为两种交互响应命令加非枚举 toString，保留 native错误code/detail/JSON形状及未知结果语义，原解析器和原问答错误reader均能消费；不修改Shell。

516项/36文件测试、类型检查、完整浏览器构建通过，Java原生20项通过；新增真实 Interactions.project 的回填/来源/写版本/跨owner回归、Wire可选字段和原 localizeInteractionResponseError 消费者。Java新构建指纹 `5d63d4f3368d02d96401a92e7973bbec03157460ad5ef26d256c3969d2fcdffa`。未修改生产SDK/Gateway或部署远端，原前端/SDK固定源继续校验。

所有用户问答核对均只读，0次对用户会话应答。另建独立fixture `79f67b5f-e6fe-4ba2-a229-b676ee6ff6fb` 发1条无文件/命令/联网的问答请求，但150秒内未出现交互卡，owner仍active，0次应答；这不是真实问答提交通过，见 `evidence/question-reply/original-fixture.json`。没有重发未知写。当前Gateway逐题标量合同每题最多一个值，原有多选上限不在本轮放宽，也不把多个值拼成一个答案。只读复验确认原卡 scope=ready/complete、3题和写版本恢复，但 state=unknown 且 expiredAtRead=true，不能说原卡可提交，也不能把unknown仅归因于过期。禁写预检返回CONFLICT，SDK mutation尝试/真实响应/答案值均0（readonly-preflight.json）。自建fixture仅取消1次，最终SDK读回cancelled（final-runtime-owner.json），未取消/回答用户会话。Java最终登录harness虽认证/刷新/退出检查通过，仍记录既有hydration pending console1（recovery-final-login），整体WARN/exit1。远端新问答实际应答未验收；不得据单测、scope完整或写版本存在宣称提交成功。

独立终审：代码/合同 PASS（MEDIUM），DOC-002 PASS；期限校验P2已关闭，无未关闭代码发现，独立补跑22项通过。功能验收仍WARN：新鲜问答远端应答未覆盖，既有hydration告警保留；原卡unknown且过期，不属于成功应答证据。见 `evidence/question-reply/independent-review.json`。

# 2026-11-09：刷新恢复应用登录会话

用户要求优化每次登录的凭据告警及刷新丢失登录态。仅修改 demo bootstrap、Auth Host、本机认证服务和构建/验证脚本，Shell 前端零修改。原 `processMemory/application` 警告和强制 `/login` 是旧适配的实际限制；本次采用真实 `file/application` 会话存储，不改原枚举/告警或退出可见性。未使用会隐藏退出菜单的 parent ownership，也不声明 OS Keyring。

本机服务用独立内存密钥、随机 nonce、端口/会话ID/期限 AAD，将已验证的最小登录材料以 AES-256-GCM 保存于私有临时目录（0700/0600）。浏览器仅持按端口区分的 Host-only、HttpOnly、SameSite=Strict、Path=/api/auth 的随机 Cookie；不把令牌写浏览器存储，不保存密码。每服务最多32条、每条64KiB、8小时绝对期限，读前验期限，每分钟清过期，退出删除，正常关闭清目录/密钥；异常强杀可能留密文，新服务不读也无法解密。SDK负责实时验证和续期，文件仅是刷新重新导入的材料；不承诺跨服务重启恢复，远端撤销/材料失效仍需重新登录。其他已打开页面的独立 SDK Client 不由本机 Cookie 删除跨页强制关闭。

bootstrap在挂载原Shell前恢复所选SDK；只有SDK重新认证成功才发布安全身份/主窗口角色，保留当前页面path。无会话/过期/验证失败回原登录页。重复读取合并，退出/到期撤销先于迟到密码响应生效；退出成功须确认本机会话撤销，失败仍本页断开SDK但不冒称成功。原菜单和确认框保持。新增私有 /api/auth/session 与 /logout，继续同源、loopback、Host/Origin/Fetch-Site、marker/nonce、no-store边界，不增加远程入口或业务写重放。服务停止同步清理Auth会话；便携包脚本纳入新模块。

当前源码36文件515项测试、类型检查和完整构建通过，固定3214源码零补丁。加密文件权限/密文/篡改、上限/过期/服务重启隔离、登出先于迟到登录、恢复先于SDK验证、读合并和撤销失败均有回归。证据 `evidence/session-restore/`。原生业务源码未变，Go因共享native模板指纹变化重新构建既有相同源码，不重跑无关业务全套。

最终 Go/Java 原密码登录→刷新保留身份/path→原菜单退出→刷新仍登出均通过（go-final、java-final），各 runtime/console/browserLog 为0；每个测试仅1次密码提交、无业务发送。Java只读原侧栏打开用户 `e6ad7f32-a7ce-4a41-ad2a-3a2855b3c447` 后刷新保留该path，未回答问答。Node 同一认证布尔检查全true，但一次整段harness因既有 `[agent-runtime] Conversation hydration remains pending:` console=1 而exit1（node-hydration-warning），不能报零错误；单独复验仍为同一条console告警，Node整段harness保持WARN/exit1，不宣称零错误；正式 /session、/logout HTTP均200，认证行为检查全通过，详细请求元数据见 node-final/live-password.json。独立审查源代码P2已修并经原消费者通过，最终独立代码/合同 PASS（MEDIUM）、DOC-002 PASS，无未关闭发现；见 `evidence/session-restore/independent-review.json`。独立复跑40项通过。新Node-only便携运行载荷在无node_modules独立目录通过原登录/390px smoke，三类错误0、未提交密码或业务消息；该载荷验证不代替三后端真实认证证据。包摘要与最终载荷一致性记录见 package.json/portable-runtime.json，不声明原生模式可用便携包启动。本轮首次 Java 只读重开了用户会话，实际第三轮已有用户问答 pending，原界面正确以问答替代Composer；旧harness错误地要求Composer存在，故刷新检查超时（不能计PASS），已修正为原安全角色/登录/原退出菜单判断。未回答该问答或发送消息。首次隔离profile清理后重启Java清除测试会话，单独保留 java 证据，最终复验写入 java-final。另有菜单驱动与可选确认的旧harness问题，以及本轮真实web角色导航适配缺口，均保留在 `harness-corrections.json`；未把失败尝试计为通过。原web角色导航现显式targetWindowLabel=web，原过滤器消费者回归通过。独立审查发现的退出未确认误报亦已修复：本页断开SDK但不发布signedOut，权威读回在撤销未确认期间reject，原AuthProvider因此返回失败，只有确认重试才返回成功；使用未修改的原AuthProvider+useAuth实际消费者验证。

# 2026-11-08：Java 原回复身份修复

截图会话 `e6ad7f32-a7ce-4a41-ad2a-3a2855b3c447` 的回复显示裸 Agent ID 和通用机器人图标。根因是固定 Java SDK 的 `BusinessService.agents` 将已完整拉取的授权目录始终标记 `ready/partial`、版本 `0`；既有 `NativeRuntime` 因完整性门禁跳过精确 sourceEnvironment 身份展示投影。新增 demo 自有 `NativeAgentCatalog` 模板，仅在 SDK owner Target 当前、控制代际非零、目录 loaded 且为数组时，返回 `ready/complete` 与目录内容版本；否则仍 `SYNC_NOT_READY`。构建脚本只在固定导出源码上接入该模板。无硬编码品牌、无前端/TS适配改动、不写回执行身份、不改变账户或会话的其他完整性判断。现有按 Runtime/Agent/源环境精确匹配、重复目录拒绝匹配及账号代际隔离保持不变。

Java 新构建指纹 `010229ed26509a155cfc1baae8e27d41936815777ff559d84b9856787d9ea8d8`。Java 原生 15 项测试通过（新增 loaded/current/断链/类型/内容版本门禁），既有原身份解析及 NativeRuntime 两文件 123 项通过。原密码登录后只读重开用户截图会话，两张原回复卡均为 `MindCenter`、`主 Agent`、已加载 `/agent-icons/mindcenter.webp`；回首页并从原侧栏再次打开仍相同。完整回复展开、复制通过，0 次发送、0 次配置写入。登录收尾 runtime/console/browserLog 均 0，隔离浏览器回原登录并清理；3021 保留新 Java 服务，3016/3020 不重启。原生目录数量不由该密码登录脚本的 HTTP 计数器推断（其 runtimeCount 为 null），实际已打开会话。

本次证据：`evidence/java-identity/native-tests.log`、`resolver-tests.log`、`original-identity.json`、`reopened/chat-recovery.json`、`login/live-password.json`、`upstream-verification.log`。这是 Java 目录完整性修复和既有会话原 UI 验证，未发送新消息；不扩大此前审批/MCP/steer/远端分叉验收范围，也不改 Node-only ZIP。独立代码/合同 PASS（MEDIUM），DOC-002 PASS，无发现；见 `evidence/java-identity/independent-review.json`。原 SDK 196 项内容与完整 tracked/index diff 未变，详见 `unchanged-and-services.json`。

# 当前增量：Node / Go / Java 按启动方式切换（2026-11-08）

此节覆盖下文历史版本的“仅 Node”运行说明。demo 仍在已有 `feature/gateway-im-optimzie` 工作区；远端分支重新 fetch 后为 `a34bc46d4efc544ffdc5dfcb1a2665879acd88c6`，原生构建固定到该提交。未合并或覆盖工作区原有 196 项修改，未暂存、提交、推送或更新远端 Gateway。

实现：`npm run start:node` / `start:go` / `start:java`（默认 3016），或 `npm start -- --sdk=go|java`。选择在启动时固定，切换须停止服务、重新启动并登录。Go/Java 首次自动编译；Java 构建需 JDK 11。三者使用同一份原 Shell 页面、组件、store、登录和样式；3214 份固定上游文件零修改。Node 模式继续固定 v14；Go/JVM 使用 demo 自有 `native/` 模板生成 SDK 增量与 stdio 宿主，不修改生产 SDK 源码。原生模式的 Node 仅提供密码身份验证、本机预览 HTTP 与有界传输，不创建 Node 业务 Client、数据库或回退链路。

实现文件：`src/sdk/backend-client.ts`、`native-sdk-client.mjs`、`native-contract-facade.ts`；`native/go/`、`native/java/`、`native/prepare-sdk.mjs`；`scripts/start-demo.mjs`、`build-native.mjs`、`native-backend-server.mjs` 和启动装配。宿主按连接隔离 SDK Client/临时库，断开清理；固定 origin/Host、活动请求/字节/超时预算；不可变构建目录避免运行 JVM 被重编译覆盖。已补齐调用方 CID/Turn/clientMessageId、收据核对、当前群代际与完整性、附件时间合同、summary 产物、精确撤回与 Hub 归一化、工作空间/预览及统一有界错误。Java 补 Runtime 租约；Go 只在首个业务 RPC 前有界重查就绪；新会话 resolveConversationRead/syncConversation 的 IM 目录/只读回填最多六次重查、500ms/1s/2s 退避（最多 7.5s 等待），仍使用同一权限、引用和期限，未知写不重试。

最新验证记录见 `evidence/native-backends/`。Java 原密码登录/创建工作空间/会话/消息回复、完整详情和复制通过（`java-lease-chat`、`java-final-artifact`）；附件选择/暂存/提交/读取 Marker/用户原附件渲染通过（`java-final-attachment`，CID `decfe196-f25f-4845-af27-2462492d53dc`）。新产物 CID `968ed546-aa62-461c-8aa4-eaaceea477eb` 原助手区可见 1 张文件卡；原工作空间 tree/search/文件点击和产物标签无加载错误（`java-final-workspace`）。该文本预览测试未比对文件内容，不作内容校验通过声明；原生 HTTP 由 JVM 发起，浏览器 Network 没有 SceneKey/资源请求是正常边界，不算缺请求或成功证据。

Go 最新原页面原密码登录、工作空间创建、会话创建、单次消息/回复/终态、完整回复和复制已通过（`go-owner-login`、`go-final-artifact`，CID `fb12600f-74d8-41b4-af0b-cb9e613a2261`）。原助手区可见 1 张新产物卡；原工作空间 tree/search、产物标签以及点击新文本文件的内容 Marker 比对通过（`go-final-workspace`）。附件严格复验通过（`go-owner-attachment`，CID `db4cd765-d831-4be4-a273-352fa6ee7406`）：1 次原发送、原用户气泡附件可见、canonical user/attachment 各 1、Marker/终态匹配；`go-owner-login` 原密码登录及收尾 reload 均通过，runtime/console/browserLog 错误各 0。早期 `go-binding-attachment` 的旧 stage=passed 只覆盖 Marker/终态，实际原附件不可见，已另记 reassessment 为 WARN，不能作为完整 UI 通过；已补 SDK commit owner 在 RPC 前后同一 Target 核对、正式引用元数据整批回写既有 uploads、所有已存在 ID（含未提交项）碰撞保护，并强化脚本条件。此前失败记录保留，不能把 workspace_created / message_submitted / unknown 算通过。

审批边界：原 OpenCode 审批控件已因真实 adapterType 投影恢复；SDK 的配置/交互/响应契约均接通并有回归。Java `ask` 配置 owner 读回成立，但本次只读 printf 与 question 用例均未触发卡片，标为 `not_exercised`，未提交任何审批决定，不宣称真实审批/问答验收通过。Java 冷启动出现 1 次原页面 hydration pending 控制台错误，后续侧栏及核心链路可用；保留为已知 WARN，不能说登录 smoke 全零错误。

原前端零修改的既定限制继续保留：远程 MCP、未知回执 steer、远端修复部署前的 fork 不开放；不宣称所有桌面原生功能已在浏览器实现。便携 ZIP 仍只提供 Node 模式；Go/JVM 使用源码启动。

验证：34 文件 502 项前端测试；Go business / manager / stdio 宿主测试；Java 14 项增量回归（含慢目标不饿死健康租约、关闭/代际替换、一小时流观察及父取消）；实际 HTTP/WS 边界 2 项测试、类型检查、完整构建、3214 上游验证均通过。此前中间构建或远端测试的失败/未知不作通过依据。代码/合同独立增量 PASS，DOC-002 当前内容核对 PASS；最终 UI/清理事实的独立增量核对见 `evidence/native-backends/independent-review.json`。跨仓权威合同见 Gateway `docs/architecture/41-AgentShell浏览器Demo适配边界.md` v1.17。

本次服务：Node 3016、Go 3020、Java 3021，均为同一源码 demo。隔离测试 Chrome 与临时 SDK Client/库已收尾，服务保留供测试。Node 便携 ZIP 已独立解压、无源码仓库和 node_modules 启动，并通过原组织/密码页面与 390px smoke（0 外部请求、0 密码提交、0 浏览器错误）；Go/JVM 仍从源码启动。审批/问答没有触发卡片及 Java 冷启动 hydration 事件保留为验收 WARN，不冒称全部页面/原生能力全通过。

# 当前增量：源码放入 SDK 已有 IM 分支（2026-11-08）

唯一 demo 源码位置为本 SDK 仓库 `demos/agentshell-web-demo/`，已有分支 `feature/gateway-im-optimzie`，迁入时分支 HEAD e220a5601df1511de93ddeacf70d2314ffd66ba7；固定 SDK 导出仍为 f8b6dd4f86753af3777c7eb707d33c6b4c7a4a87。迁入114源文件，排除10字节码缓存；业务/Host/SDK适配/变换源码未变，原Shell前端零修改。仅迁移文档、忽略规则及两个与现有rsbuild一致的tsconfig源码alias有修改。旧Gateway目录只留迁移索引与忽略的历史证据，Go分叉修复仍在Gateway，远端未部署。

首次迁入临时 im 工作区时重新导出固定Git源码：3214文件（Shell2795+SDK419）校验通过；SDK v14为10变换源/22派生，419基线不改。32文件497测试、完整生产构建、最终类型检查均exit0。569个dist文件与迁移前产物逐字节一致；三个Node服务脚本及认证源码也未改变。最初typecheck因独立导出缺少外部包dist类型及未生成routeTree失败，已记录；补源码alias、按README先build后最终typecheck通过，不修改上游文件。

隔离Chrome使用新目录构建验证原品牌、原组织/密码两步表单和390px布局通过，runtime/console/browserLog错误均0，无外部请求；未提交密码、未重复真实登录/发消息或远端功能验收。本次只改变目录，先前远端失败与受限入口保持原状，不把旧验收记录当作本次成功。迁移参数、日志和浏览器结果见 `evidence/relocation/validation-summary.json`；目录说明见 MIGRATION.md。首次迁移时3016已切到临时 im 工作区，当时PID/cwd/HTTP200及index字节校验见旧relocation的 server.json；该阶段3016原登录smoke再次exit0。当前服务位置以本次branch-placement报告为准。

按用户后续明确回复，已从临时im工作区移到 `/Users/zhaowenqiang/.ag-im/wuying-sdk/demos/agentshell-web-demo/`。不切换、重置或合并已有工作区的修改。此前 `evidence/relocation/` 证明首次迁移；本次已有分支放置的核验另见 `evidence/branch-placement/`，不能把旧server.json的cwd当作当前位置。新位置32文件497项测试、类型检查、3214上游与v14校验均通过；3016原登录表单/390px隔离smoke零错误，无密码提交或消息发送。196个既有dirty文件哈希、staged/unstaged diff逐字节未变；115个demo源文件仅4份文档变化，90个依赖链接无旧demo路径，详见本次validation-summary.json。 本轮独立终审 REV-002 代码/合同 PASS、DOC-002 PASS，无阻断；见 `evidence/branch-placement/independent-review.json`。

下文是迁移前历史记录：旧相对 `evidence/` 及 Gateway路径指迁移前仓库，不代表这些证据已提交进SDK。历史Go测试和Windows候选不是本次重跑结果。不提交、不推送、不部署。

最终独立审查：REV-002 代码/合同 PASS，DOC-002 PASS，无新增阻断。审查者独立复算迁移文件/产物、依赖链接、固定来源与服务证据；结论见 `evidence/relocation/independent-review.json`。本次交付仅源码迁移，未重新生成历史 ZIP。

# 历史记录（Gateway 原目录）

# 当前增量：用户确认范围及 Gateway 分叉 owner 修复（2026-11-08）

最终本地审查与运行包：REV-002 PASS（MEDIUM）、DOC-002 PASS，完整分片竞态和Windows候选来源已独立复核。Demo ZIP为580项/26918301字节，SHA-256 3ecb437133794059e220529242b05c1fcbea96e12cf2987cebef00eb95ffe835，CRC/579清单/575载荷逐字节一致，实际密码扫描0匹配；runtime/Node载荷同前包，仅VALIDATION更新，Windows候选exe单独保存未部署。最终ZIP已独立复核PASS，结论保存于 evidence/gateway-fork-owner/independent-review.json；未暂存、未提交、未推送。

最终验证：修复前真实回归检出负序号；最终定向 Store race 测试通过（含最终SQL和最终Outbox失败两子例）。全仓 go vet -mod=vendor ./... 及最终Store增量vet均exit0。全仓race首轮77包通过，Engine/Store触及默认10分钟包级超时，没有断言失败或竞态报告；为缩短大包验证时间，采用Go官方runner、同一最终源码、-race/-count=1/-timeout=30m，Engine16片、Store8片，最多8进程完成全部1601+980个顶层测试。24片全部exit0，2575项PASS、6项沿原条件SKIP、0 FAIL；同包race binary hash一致，实际执行集合0遗漏/0额外/0重复，全部子测试保留。首轮超时如实保留，不冒称该命令exit0；中间未完成的长跑已取消，结果未复用。首次自编译测试binary直接列举曾被本机SIGKILL，未执行用例或计入通过；最终清单和执行全部走官方go test。

本地Windows/amd64候选构建通过Makefile build-windows（CGO=1、MinGW静态链接）完成，147522813字节，SHA-256 9b1d177f9943e1cd92c852cce70d3d64e31e1ef43f2501585b72eacf163665d7；PE机器0x8664及当前Go/test源hash经独立核验。文件 evidence/gateway-fork-owner/agent-gateway-fork-fixed.exe，详情 build-artifact.json；未在Windows执行、未部署，不等于远端链路通过。原前端/SDK冻结来源3214文件再次校验通过（Shell2795+SDK419）；v14浏览器运行代码未变，复用此前32文件497项、类型/构建及原登录smoke有效证据。独立本地代码/合同PASS（MEDIUM）、DOC-002 PASS；最终验证记录与候选来源已独立增量核验；独立逐片复算确认2575顶层PASS、6原条件SKIP及2330子测PASS，实际集合无遗漏、额外或重复，24个exit0和同包二进制来源均一致。完整证据 evidence/gateway-fork-owner/validation-summary.json、shards-plan.json、shards-summary.json及各片日志。Demo ZIP仅含原浏览器/Node运行载荷，不包含Gateway候选exe；更换浏览器包不会更新远端。

用户确认：前端代码继续零修改，MCP/技能远程选择、steer/选择式上下文等受限入口暂不开放；允许修改并验证 Gateway fork owner，远端更新前再次确认。因此此前这些前端范围问题已由“等待决定”变为明确排除，不再重复询问。冻结来源共3214文件（Shell导出2795 + SDK419）均不变，demo运行代码/能力仍为此前已审v14，fork/steer关闭。

本地已修复 internal/store/conversation_fork.go：原重排事务的临时负 message_sequence 用同一writer事务的raw UPDATE，不进入注册model Outbox回调；每行最终正值仍经原model回调发布完整事实，Error继续传播并原子回滚。无DDL/RPC/owner/权限或SDK序号语义改变。旧异常Outbox/远端归档不修写，不清库、不跳过ACK、不重放。远端未部署，所以浏览器分叉历史尚未重新验收，入口不开放。

新增真实Store+已注册Outbox回归：修复前 TestForkOutboxPublishesOnlyPositiveMessageSequences 检出第36行非法序号；修复后分叉相关测试通过，覆盖四气泡含steer边界、最后发布事实与持久序号/span一致、原幂等Prepare不追加事实，以及注入最终正序号SQL失败时目标/Turn/Item/成员/映射/Outbox整体回滚。最终全仓分片race、vet和审查结果见本节顶部；未把补丁当作远端已更新。原 evidence/session-tools/gateway-fork-proposal.patch 是上阶段未应用提案的历史记录，当前实际实现以本仓Go diff和测试为准。

合同预检复用 review-project-contracts skill，补读02/04/10/11/23及Outbox09；该raw写仅事务内唯一键占位，不批准其他raw捕获盲区，不解除Outbox整体rollout门禁。OBS复用原CID/Turn/OutboxID与低频错误，不新增日志/正文/SLS。基线HEAD 9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7；生产Go/10/09原干净以HEAD为基线，既有任务文档备份于 /var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/gateway-fork-owner-baseline-frz3nbek。不提交、不推送、不部署。

# 历史增量：会话操作接线及未完成范围（2026-11-08）

独立终审：受限源码/合同 REV-002 PASS（MEDIUM）；DOC-002 PASS。完整用户请求仍 BLOCKED，未完成的 steer/技能/MCP/选择上下文和分叉历史不计入已交付能力。最终无凭据登录两步/返回组织页/390px smoke PASS、0错误/0凭据提交/0外部来源，仅验证最终构建原登录页面，不替代候选forkharness的FAIL。

最终受限构建检查：32 文件 / 497 项测试、TypeScript、完整生产构建通过；SDK v14 为10变换源/22派生，419基线不改。原固定来源3214哈希验证通过；Node宿主三脚本与认证bundle逐字节同前包，host-unchanged.json保留证据。当前dist已重建并关闭未验收的fork/steer能力；之前fork实测发生在临时开放的候选构建，不能把成功创建目标当作最终入口开放。3016服务保留。隔离浏览器已回原登录并清理profile；本轮live-password.json记录runtime/browserLog均0、console有1条未保存详情的错误，因此该整段浏览器harness最终为FAIL（exit 1），不宣告零错误，也不擅自断言该条的具体原因。受控文本的回复由正式SDK记录确认，分叉错误由单独SDK诊断确认。未处理用户审批或修改用户历史。

**当前是受限增量，完整用户请求仍 BLOCKED。** 原 Shell 3214 固定来源文件保持不改，SDK overlay v14 增加公开删除、分叉、转群聊、上下文构建封装和 Host 同名命令映射。调用先核实际方法广告，所有权/权限/幂等/仅查询恢复不变，源会话与派生目标身份分开。确认目标后复用原有界就绪等待，不自动重放业务写入。SDK 新增可选 steer caller messageId 与精确消费来源；原队列对未知结果可能普通重发，Host steer capability 仍 false。技能/MCP/选择式上下文入口未完成，不作支持声明。

本轮候选浏览器验证及后续独立SDK复查：原登录→新建本任务会话 `1ed3c00f-5619-468c-a41d-2009a8f76c56`，只发送1次无工具文本，正式1个完成Turn、1条回复匹配。原分叉按钮只点击1次，正式返回目标 `73076659-be27-4fa6-9f78-d9eb8c0ccced`；fork-ui.json 的 target_ready 仅表示 owner 创建成功，随后 fork-readback.json 证实消息仍 initializing/partial、0张回复卡，**完整分叉失败**。公开SDK同步水位与隔离Client复查均失败；既有SDK闭集错误为 apply_durable / PROTOCOL_ERROR / invalid_int64，首批 appliedSeq=0。隔离临时 esbuild 诊断只记录静态栈位置、字段名和 negative 布尔，证实 message_sequence 为负；未保存值、正文或凭据。Host sessionFork 已恢复 false，待 owner 修复并重新验收后才能开放。不得由新会话ID或 completed Turn 推断消息完整。

隔离公开SDK真实验证（不是原UI全部操作）：text→voice 上下文回执 schema1/source/handoff/hash确认；另建空fixture `baeccbc2-1f45-4030-8aaf-1439a7e6f6be` 后正式删除确认；源fixture转群返回 `56cf9cb0-a930-455d-b79b-7e5b80b2dfb8`，正式摘要 ready/group。只操作本任务fixture，未改用户会话。当前固定原前端转群入口自身为 false 常量、删除没有现成可见消费者；不据SDK成功声称已经增加UI入口。Node隔离harness使用临时内存IDB，密码仅无回显stdin，不落脚本/argv/证据。验证证据 `evidence/session-tools/final-build/{lifecycle-ui,fork-ui,fork-readback,fork-sync-owner,fork-sdk-sync-diagnostics,live-sdk-lifecycle}.json`。

基线 HEAD `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`；任务前82文件备份 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-session-tools-baseline-kf4u47zi`。已有未提交内容仍归本任务，不吸收其他修改，不暂存、不提交、不推送。合同预检复用02/10/11/23/41，补读实际生命周期API及26远程MCP限制；OBS复用既有operation/relay/Turn关联，不新增常驻日志或SLS。

范围决策待用户回复：原前端零修改与安全 steer/远程技能选择冲突；MCP 第26篇 v1 明确只支持本机authority，Gateway也拒绝远程本机authority，需要正式远程契约；分叉 owner 临时负序号需修复上游 Outbox 发布。已准备未应用的 `evidence/session-tools/gateway-fork-proposal.patch`，未修改Gateway生产源码、未部署远端，也未放宽SDK数字合同。架构41 §10与sdk-compat/README记录细节。受限代码审查与最终检查结果见后续记录，不能把本文件历史各阶段PASS当作本轮全请求完成。

# 当前增量：原审批模式菜单缺失（2026-11-07）

用户截图桌面有 Ask / Approve for me / Full access 下拉，demo 显示禁用 Agent Default。`evidence/permission-control/before/original-control.json` 从原侧栏只读打开用户会话确认：permission 按钮 0、禁用 Default pill 1、输入框空闲，0 次发送。固定 Shell 快照本身已包含这套原菜单。缺口为 SDK AgentSummary 丢弃 Gateway 产品目录 `features`，Host descriptor 又将 approval/thinking/steer 固定 false，原 discovery/session-control gate 无法启用这些能力。

本次只在 SDK 派生扩展 v13 只读保留 canonical `features` 中真实布尔 approval/thinking/steer；明确 false/缺失/异常不能增权，管理 inventory、主 Agent 角色及名字不补事实。Host 透传审批/思考，steer 因未接 invoke 仍保持不可用；交给原前端决定菜单、标签和 Full access 确认。配置写入/CAS/unknown outcome、原选项及 owner readback 不变；显示能力不表示已经选中或实际应用审批模式。

编辑前基线 HEAD `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`，80 个任务文件备份 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-permission-control-baseline-jrq397i1`；原已有修改不覆盖，不暂存、不提交、不推送。预检复用合同 skill 与未变 02/10/11/23，补读实际目录 features producer 和原控制 reader。无新 owner、RPC 删除或权限绕过；仅恢复正式能力元数据，审批仍由原 owner 执行，不新增正文/逐 token 日志。

自动验证：31 个文件 / 477 项通过；TypeScript、完整生产构建、3214 固定来源与419 SDK基线核验通过，v13为8变换源/21派生文件。日志 `.cache/{test-permission-control-all,typecheck-permission-control,build-permission-control,verify-permission-control}.log`。独立定向129项通过，steer未装配P2已关闭；代码/合同独立确认无阻断。

验证目标：真实 SDK 目录投影/observer及原 AgentDiscovery → session-control gate、三种持久值读回及原 Full access 确认；真实只读用户会话，模式写入仅在新建受控会话，Ask/Approve for me 切换后恢复 Ask，不选择 Full access 或处理用户审批。真实结果、测试数量与独立审查在本节补充。

真实最终构建验收：`evidence/permission-control/final-build/user-original-control.json` 记录从原侧栏只读打开用户 `269f836c-e4d2-4e68-8658-9c58e656a972`：原“替我审批”按钮启用，三档原菜单均出现且 auto 被选中；0 次发送/0 次配置写入。自建受控会话 `29d5acd9-8c17-40ad-8562-101ffa760267` 只发 1 条文本 fixture，回复匹配并完成。第一轮 `controlled-switch.json` 的重开采样早于权威读回，已标为 `UI_CONFIRMED_OWNER_READBACK_PENDING`，不把乐观菜单当持久证据。随后 `owner-confirmed-switch.json` 不再发送，从原菜单切 auto/ask 各一次，原侧栏重开后等待 UI preset 与正式 `extra.sdkConfiguration.persisted.data.desired.permissionPreset` 同时匹配，两个阶段均通过，最终恢复 ask。两轮合计 4 次创建后 preset 选择，未选择 Full access、未响应审批、未修改用户会话。Runtime application 仍为 unknown，不据 desired 或标签声称运行端已应用；本轮不声称实际审批放行/拒绝通过。

最终 `live-password.json`：原登录成功、1 个 Runtime；关闭前 runtime/console/browserLog 均 0，回到原登录且临时 profile 已清理。3016 持续服务最终构建。Node 三脚本与认证 bundle 未变，沿用独立启动证据；`evidence/permission-control/final/host-unchanged.json` 已逐字节比较此前包。独立代码/合同 PASS（MEDIUM），已关闭 owner steer 支持但 Host 未装配的 P2；DOC-002 独立读者 PASS，已核对能力来源、原角色缺省、Full access 确认、steer 未装配边界及真实/fixture 结果。

当前运行包已更新：`evidence/agentshell-web-demo.zip`，580 项 / 26,911,866 字节，SHA-256 `3ac125a31741ec2873182c9fd088b423cd36e5975d64642734041d6f1e8cb9ab`。`evidence/permission-control/final-build/package-verification.json` 的 CRC、579 清单项、575 当前载荷、v13 的8源/21派生均核对一致；实际密码值经无回显 stdin 扫描匹配0，摘要 `evidence/package-credential-scan.json` 与最终SHA一致。源码/合同 REV-002 PASS（MEDIUM），DOC-002 PASS；独立审查者已读取最终 ZIP 复核字节、完整清单、来源、当前文档和扫描绑定，交付包 PASS。

# 前一增量：桌面文件产物卡片在浏览器缺失（2026-11-07）

用户会话 `269f836c-e4d2-4e68-8658-9c58e656a972` 桌面显示 `Welcome.java` 卡片、demo 只有正文。只读 before 证据 `evidence/summary-artifact/before/owner-ui.json`：3 个 completed Turn、6 条消息，原 UI 没有 group_message 摘要，独立产物列表为 0。正式回复文件卡片来自消息 `summary_output_json.artifacts`，不要求独立产物列表有行；固定 SDK 把该摘要转成文字时丢弃文件字段，Host 也未传原 reader 需要的元数据。

SDK 派生扩展 v12 增加只读 committedSummary；Host 历史、实时及展开详情投影给原组件。保留实际来源会话、预览路径、修订和消息身份，禁止从正文推断路径；撤回清空正文/文件摘要，同版本晚到撤回用既有有界精确读回，不伪造 revision、执行结论或持久产物。相同文件名不同目录/来源不合并。原 Shell 全部前端文件、生产 SDK/Gateway 仓库不修改。

HEAD 仍为 `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`；本次编辑前 75 个任务文件保存在 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-summary-artifact-baseline-wupc4agd`。SDK 7 个变换源 / 21 个派生文件，419 基线不变。预检按合同 skill、第 22 篇 §6.5 和架构41执行：只增只读字段和 Host 展示，无 owner 转移、RPC 删除或写入。OBS 复用消息/Turn 精确关联与有界恢复诊断，不增正文或逐 delta 日志。

自动检查：30 个文件 / 459 项测试通过，完整 TypeScript、全前端及服务端认证构建通过；3214 固定来源文件和 419 SDK 基线校验通过。`src/sdk/sdk-summary-artifacts.test.ts` 使用真实 SDK 投影/Service/observer 加原 Shell 摘要 reader；NativeRuntime 测试覆盖原 reducer 的历史/实时、展开原消费者，以及真实恢复 Observer → Native → 原 readback 消费者的同版本撤回（10 个重复快照仅 1 次读回）。`.cache/test-summary-artifact-all.log` 保存测试结果。缓存回归使用实际 QueryClient/QueryObserver 和原详情 query/copy/scheduler：已加载、在途旧读取、未挂载新鲜缓存均不能保留或复用撤回正文/文件；只清精确 CID/MID，不扩大 Turn 撤回。正式摘要撤回也优先于较旧的 full-detail Item。最终实测和独立审查在下方补充，不能把 fixture 结果当作真实预览通过。


真实只读验收：最后源码构建后以全新隔离 Chrome，通过原组织 ID/密码登录、原侧栏打开 `269f836c-e4d2-4e68-8658-9c58e656a972`。`evidence/summary-artifact/final-build/original-card.json` 记录 3 个完成回复，仅最新回复正式摘要含 1 个文件，原 `Welcome.java` 卡片可点击；`original-preview.json` 记录原预览实际 Java 类名匹配、无预览错误；`original-expanded-reopen.json` 记录展开、收起和回首页后原侧栏重开均保留 1 张卡片，无详情失败/加载/partial 提示。0 次消息发送、0 次文件写入，不测试编译/运行 Java。`live-password.json` 记录原登录成功、1 个 Runtime、收尾回原登录及 runtime/console/browserLog 均 0；临时 profile 已清理，3016 服务保留。未变 Node 宿主四文件与前包逐字节相同，复用其独立启动验证，见 `evidence/summary-artifact/final/host-unchanged.json`。

代码/合同独立结论 PASS（MEDIUM）：已关闭恢复 observer 同版本撤回不可达、原详情缓存残留、refresh 旧 Item 覆盖撤回三个 P2，并拒绝矛盾来源。DOC-002 独立读者结论 PASS，已核对原因、来源归属、预算/授权、撤回缓存及真实/fixture 验证边界。实时文件摘要路径由真实 SDK observer 和原 reducer fixture 证明；本次用户会话的真实证据是历史/展开/重开/预览，不冒称新建实时产物、所有类型保存/编辑或 SLS 已验收。

交付运行包已更新：`evidence/agentshell-web-demo.zip`，580 项 / 26,910,725 字节，SHA-256 `b85922ea1ae985ac8c3c01cb0b1a042c5fc26c1cada737870fa9edebddd49412`。`evidence/summary-artifact/final-build/package-verification.json` 核对 CRC、579 清单项、575 当前载荷字节与 v12 清单（7 源 / 21 派生）一致，无额外依赖/缓存/凭据文件；`evidence/package-credential-scan.json` 通过无回显 stdin 扫描实际密码值，匹配 0，SHA 相同。独立审查者已逐项复核最终 ZIP 字节、当前载荷/文档、清单及扫描摘要，包核验 PASS。3016 已服务最终构建，用户刷新后按原登录页重新登录可查看本会话；未暂存、未提交、未推送。

# 前一增量：一次发送出现两张卡片（2026-11-07）

此前将截图直接判断为不同轮次的说法撤回。对照附件会话 `6cda38b8-173d-4048-ad54-02fd740158bc` 仅提交一次，服务端只有一个 Turn，原 UI 记录到两张同 Turn 卡片，其中一张为空等待卡。证据 `evidence/duplicate-reply/attachment/{attachment-smoke,bubble-identities}.json`；普通文本对照 `6c166679-bf0b-43ad-b12d-bdfa7c53c679` 的最多卡片数为 1，不能据此排除附件竞态。

定位到 Host 漏发原 `user_message` 准入回显，原用户气泡保留 `_optimistic`；规范助手 sequence 把回复排到该用户气泡之前，原 renderer 在其后再显示等待卡。修复只在 SDK accepted、精确 ID 与账号代际检查通过后回显受理输入，供原 reducer 在原位置清理 optimistic；不冒充规范消息落库，不改原前端、不按内容去重、不重发输入。SDK overlay 仍 v11，生产仓库未改。范围基线 HEAD `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`，编辑前 76 文件备份 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-duplicate-card-baseline-nooi1f2o`；不提交、不推送。

自动验证：28 文件 / 436 项通过；TypeScript、完整构建和 3214 固定来源文件校验通过，SDK v11 的 419 基线不变。日志 `.cache/{test-duplicate-all,typecheck-duplicate,build-duplicate,verify-duplicate}.log`。原 reducer+原排序器覆盖有/无历史、规范用户记录先/后到及标准/自定义 SDK caller ID 共 8 种组合；准入前、错误回执、撤权不产生回显。基线代码的历史有/无两项顺序回归均失败，证据 `.cache/test-duplicate-regression-before.log`。未变 Node 宿主三脚本与认证 bundle 逐字节核对，复用先前独立启动证据；见 `evidence/duplicate-reply/final/host-unchanged.json`。最终构建的全新隔离 Chrome 登录后，原 UI 真实验证：

- `evidence/duplicate-reply/final/text/single-send.json`：文本会话 `081bbb82-8273-43e5-a8e3-0ded0db11e8a` 首条只发一次，owner 一个 completed Turn，DOM 变更观测最多一张同 Turn 回复卡片，输入框恢复空闲。
- 同一会话第二条只发一次，`final/second-text/single-send.json`：owner 两个 completed Turn，各 Turn 最多一张卡片。两次发送对应两张不同 Turn 卡片，不把合法历史合并为一张；汇总 `final/text-summary.json`。
- `final/attachment/{attachment-smoke,bubble-identities,summary}.json`：新建受控项目，选文件、提交和发送各一次，会话 `269f836c-e4d2-4e68-8658-9c58e656a972` 的 owner 一个 completed Turn、一个规范附件，原回复 marker 匹配；DOM 变更观测同 Turn 最多一张回复卡片，无停止按钮。
- `final/attachment/readback.json`：从原侧栏重开上述附件会话，0 次发送，原回复、完整详情及一次非空全文复制通过。复制仅使用隔离页面 spy，不触碰系统剪贴板。

修复前复现采用 100 ms 元数据采样，修复后使用 DOM childList 变更观测；只存有界 ID、类型、状态、顺序与计数，不记录用户正文或凭据。未向用户原会话发送或处理审批。本次修复不表示此前 `runtime.protocol_mismatch` 的具体字段已定位，也不表示所有其他功能通过。代码/合同独立复核 PASS（MEDIUM），规范用户先到时的自定义 ID 重复输入 P2 已关闭。最终登录收尾 runtime/console/browserLog 均为 0，已回原登录并清理临时 profile；运行包核验记录位于 `evidence/duplicate-reply/final/package-verification.json`，实际凭据值扫描摘要见 `evidence/package-credential-scan.json`。DOC-002 独立读者 PASS：已核对一发双卡证据、初始回显与规范 ID 的区别、附件/乱序/撤销、合法多轮保留、实测与未解决协议异常的边界；此前增量的证据不自动视作本次验证。

# 当前增量：SDK_RECOVERY_UNAVAILABLE 与恢复全流程（2026-11-07）

用户截图会话 `1720c9ca-ef72-4bb1-96ed-85e251feca0c` 只读核对：owner completed、2 条消息；全新登录在原侧栏重开后可读且输入框空闲，没有向此会话发送。证据 `evidence/recovery-unavailable/before/{user-owner,user-open}.json`。这证明检查时执行已完成，不足以还原原标签页具体的底层错误码或发生顺序。普通问候的自建会话 `31942d7c-0a93-4bbd-9e07-c18b615c4d1c` 也正常完成，未声称自然重现同一异常。

已修复可解释截图的确定缺陷：原恢复回调不区分原因，统一发全局 Agent error，使原 UI 把 Agent 标为 error；流失败又可能只按 Turn 状态封口而遗漏正文。现在由 SDK 保持暂时读错误后的订阅，并以原精确 renderer-local readback 请求原历史重建；完整消息覆盖前不提交 terminal revision。认证/代际/取消和协议围栏保留，未知输入不重发。readback 限整个文档每秒一次、每 Turn 每 60 秒窗口三次；不同会话有界排队（最多 32 条/单 timer），执行前重验授权与撤销，reset 清理；内存闭集诊断最多 32 条/5 分钟/ID 256 字符。发送流观察改为 SDK 原有一小时上界，其内部准入仍最多 30 秒，详见架构 41 v1.8。

当前增量基线 HEAD `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`、已有任务修改未覆盖；编辑前 96 个文件备份 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-recovery-baseline-id7gr9ts`。只改 demo Host 适配和验收脚本，不改原前端、Go 生产代码或 SDK 源仓；SDK overlay 仍 v11，419 基线不变。不提交、不推送。独立终审与最终真实浏览器证据在本节补充。


本轮自动验证：28 文件 / 425 项通过，独立恢复增量 3 文件 / 116 项通过；TypeScript、完整构建、3214 个固定来源文件和 419 个 SDK 基线校验通过。日志为 `.cache/{test-recovery-all,test-recovery,typecheck-recovery,build-recovery,verify-recovery,verify-recovery-sdk}.log`。浏览器验收脚本经 Python 语法检查；未变 Node 宿主三脚本与认证 bundle 的原独立启动/移动端证据按 VAL-001 复用。

真实浏览器结果（均使用原 UI；运行源码最后一次变化后以全新 profile / 登录完成 final-queue 复核）：

| 路径 | 结果与证据 |
|---|---|
| 用户原会话恢复 | `final-queue/user-readback.json`：原首页直接点击侧栏，0 次发送，owner completed / 2 messages；原详情与非空完整复制一次通过。`--no-screenshot` 没有保存用户正文截图。 |
| 普通问候新建/发送 | `final/greeting.json/png`：`027a64c1-48c8-4113-86f2-3eedd0c590b6` 只发一次“你好”，真实非空回复、终态、原全文与复制成功。 |
| 网络暂停与刷新重登恢复 | `final/network.json`：`08818b53-effa-4528-8b56-946cb7ca6004` 只发送一次数列任务，暂停前 busy，Chrome offline 8 秒/online 已确认，owner completed 且 UI 空闲。`recoveryCallbackActuallyObserved=false`，不等于 SDK 底层连接断开或精确复现原恢复报错；该回调的失败模式只由 116 项故障注入/合同测试验证。`final-queue/network-readback.json/png` 在最终构建的新登录中从原侧栏 0 次发送重开，详情和非空全文复制通过。 |
| 停止 | `final-queue/cancel.json`：`84042a04-80f2-48cd-b6a3-906ad4c3995b`，一次发送/一次 Stop，实际 owner cancelled、原 Composer 空闲。 |
| 工作区创建、文件选择/附件提交、回复 | 原 UI 已创建受控新项目；初轮脚本在消息发送前误操作菜单，`attachment.json` 不作为上传 PASS。修正验收脚本的原菜单打开状态、按键和可见控件操作后，`attachment-final.json/png` 为同项目上传、一次发送，`8563beb7-ae4d-4f94-8564-c65d30142c6a` 的 owner canonical input/attachment 各 1，marker 回复和终态通过。`attachment-readback.json/png` 再从原侧栏 0 次发送重开，原全文/非空复制一次通过；不是凭初次 loading 截图认定全文成功。 |
| 工作区文件与预览、产物入口读取 | `final-queue/workspace-final.json`、`workspace-preview-png.json`：已有受控项目 `098228f7-1fa5-4539-95f4-6da5e5e63f6b`，tree/search GET 200，PNG 实际渲染、Range 206，产物 tab 读取无加载失败。初轮 `workspace.json` 误查询缓存的隐藏侧栏，不计 PASS；脚本只改为读取当前可见原面板，页面与文件字节未修改。本项不证明新产物创建/保存。 |
| 问答/审批卡片 | `final-queue/interaction/approval-smoke.json`：OpenCode 测试会话 `72f879f9-c53e-401d-af01-a20789c2de0b` 实际完成、UI 空闲，但本轮未观测到问题卡片/实际应答，结果 `not_exercised`。不冒称问答、手动审批或自动决策已实测通过；此前合同验证和实测缺口继续保留。 |

上述证据均在 `evidence/recovery-unavailable/` 下。仅受控自建 fixture 保存正文截图；JSON 无正文、凭据或错误原文。末轮登录收尾 runtime/console/browserLog 均为 0；刷新回原登录，临时 profile 清理，3016 Node 服务保留。用户原输入没有补发，未替用户清未知队列。

独立代码/合同审查 PASS（MEDIUM），两个 P2（虚构全局 gap 语义、限流丢弃其他会话唯一触发）均已关闭；DOC-002 读者核对通过，最终交付及 ZIP 摘要以 `evidence/recovery-unavailable/final-queue/package-verification.json` 绑定。完整运行包仍为 `evidence/agentshell-web-demo.zip`。本轮修复位于 Host/SDK 消费适配；原前端、SDK 源仓和 Go Gateway 未改，未提交/推送。刷新并重新登录加载新构建；整体 demo 仍保留以下原生能力与未实测项目的既有边界。

# 上一增量：历史回复的 Agent 名称与头像（2026-11-07）

针对用户截图的原始 Agent ID / 通用机器人回退，SDK v11 增加只读来源环境元数据，Host 精确关联实际会话 owner 的云桌面后投影历史 Turn 展示作用域。名称和图标交给原前端解析，不改前端页面，不更改生产仓库、路由或 SDK/Gateway 存储。未提交、未推送。

编辑前基线：HEAD `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`；已有任务修改未覆盖；93 个任务文件保存在 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-identity-baseline-2c3mdh1j`。SDK 固定基线 419 文件不变，仍为 6 个变换源 / 20 个派生文件。

合同前检：允许的只读适配范围；所有权仍由原 owner 持有，未知来源不映射、不强制品牌。代码与文档独立终审和实际浏览器证据在本节记录。

自动验证：27 文件 / 414 项、TypeScript、构建、3214 个固定源码及 419 个 SDK 基线校验通过。新增测试覆盖原前端解析器、同 ID 跨 Runtime、来源不符/缺失、重复目录、partial 与退出代际围栏。

真实验收：`evidence/agent-identity/final/history.json/png` 为已有自建会话，只读 0 次发送；`fresh.json/png` 为新回复重开，两个原 header 均显示 MindCenter、真实 img 已加载、无 UUID / 通用 Bot。底层 owner readback 仍保留 `local/y350eidts6179rr`，产品目录声明完全匹配，证明未改远端原记录。导航为已知归属 URL 的 warm 读取，不冒充冷侧栏发现。

`new-conversation.json/png` 记录从原首页新建会话 `8ba43973-8d1e-4231-80e9-f8d3ff38b09e`，仅一次发送，实际 owner Turn completed、2 条消息，原 UI 正文、详情展开、完整回复复制均成功，Composer 空闲。密码只通过无回显 stdin；未向用户原会话重发。 最终可选目录降级修正后重新构建并换全新登录，只读复核两个头像；`final-readback.json/png` 再经原侧栏重开新会话，0 次发送、详情与复制均通过。

独立终审：代码/合同 PASS（MEDIUM），DOC-002 PASS；可选目录错误阻断历史的 P2 已关闭，独立 3 文件 / 126 项与 v11/419 校验通过。普通读取失败只放弃名称/头像富化，认证/退出/取消仍拒绝。JSON 仅闭集元数据；截图包含受控自建测试会话正文，不是生产消息正文采集。当前任务只修此显示问题，原 demo 其他功能的既有实测缺口仍见下表。

最终包来源与核验记录为 `evidence/agent-identity/final/package-verification.json`（生成后绑定当前 ZIP 摘要）；未变 Node 服务器、密码服务、预览桥及认证 bundle 按 VAL-001 复用上一轮独立启动验证，前端使用本轮最终构建的真实浏览器结果。当前服务仍为 `http://127.0.0.1:3016/`，刷新并重新登录加载新版；无提交、推送。

# 上一增量：消息未落地与发送前失败反馈（2026-11-07）

用户报告会话 `fc6eee52-7704-4b0a-8064-a1019e0c6e1d` 显示思考、没有回复。本轮两次独立登录下只读查询该会话，owner 均为 idle、0 Turns、0 messages；没有向用户会话重发消息。检查结果只能证明当时没有可读取的远端回复，不能还原原标签页失败的具体前置步骤。证据 `evidence/missing-reply-fc6/{before.json,after/owner-readback.json}`。

HEAD/status 及既有本任务改动归属不变；本轮编辑前备份 103 个任务文件至 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-missing-reply-baseline-e74n_u26`。修改 Host 与 SDK 兼容变换及回归测试、对应文档；原前端、SDK 固定基线与生产三仓均未修改，未暂存、提交或推送。

发现并修复的适配缺口：Native send 的 reference、同步、订阅、配置、摘要或过程观察可在消息准入之前失败；原封装未提供本次消息未调用 SDK 工厂的证明，原 commandId 队列因此保留 indeterminate 和乐观思考占位。新增进程内专用证明只针对本次消息；不改变配置写入 outcome。SDK 工厂调用前立即切为 attempted，构造器同步异常、accepted 拒绝、回执身份不符及 accepted 后发布失败都不能复用旧 preflight 证明，也不自动重发。既有鉴权错误、私有错误正文隔离和未知结果核对保持不变。合同已同步架构文档 41 v1.6。

一条自建真实对照 `2efb0cee-b487-45b5-8133-a3dbd6267673` 捕获到发送前 NOT_FOUND、远端无消息/Turn，新失败反馈使原 Composer 恢复空闲。其失败阶段细分当时尚未保留，不能称已锁定用户原标签页具体失败的 SDK 方法。新增闭集 failedStage 后的三条独立测试会话正常往返，证据在 `evidence/missing-reply-fc6/stage-probe/`。

补充 SDK 创建后就绪屏障：Operations 成功回执之后，把局部实际 receipt 交给既有 groupSync owner，在创建剩余总期限内最多等 5 秒、8 轮、20 页，只重读目录与实际同步，不重发创建或消息、不复制回执或 Host 映射。创建普通预热失败保留 durable 成功回执，账号/lifetime撤销仍按 unknown 隔离。普通同步不能获取创建证明；并发等待的单独取消不会取消他人，最后等待者取消后的新调用等旧真实 I/O 退出后重新核验。目录真实 preparing 才允许等待，closing/closed不升格为ready。SDK 变换来源为 6 个文件，419 基线不变、20 个派生文件，manifest 全部绑定。

验证：作者全量 **26 文件 / 407 项通过**；独立发送/就绪增量 **3 文件 / 121 项通过**（Host 99 + SDK 22），后续详情 Native **90 项独立通过**。覆盖 6 个前置故障点 send=0、4 个调用后边界 send=1、前置未知配置结果不升格、原 parser/dispatch 实际函数，以及真实 Service/Operations/ProductionIntegration 的就绪/取消/预算/授权回归。详情回归执行原 load/partial/answer/copy 消费者，精确正文/归属/版本/预算与普通分页边界均覆盖。TypeScript 和生产构建通过，3,214/419 来源校验通过；未变 Node 桥及独立宿主证据按 VAL-001 复用。日志 `.cache/{test-missing-reply-all,typecheck-missing-reply,build-missing-reply,verify-missing-reply,verify-missing-reply-sdk}.log`。修复前成功对照 `b65e199a-0ae9-4f79-9d4a-cead8d3f4b16` 只证明普通文字路径，未冒充复现。

就绪修复构建的新登录下，原首页只发送一次、创建测试会话 `64e0f31f-32e5-48a6-a46f-45abf2f79ec0`，owner Turn `0e6b4629-4e73-4165-a16c-95851b4cc02f` completed、2 条消息，原助手文字呈现且 Composer 空闲。早期 `evidence/missing-reply-fc6/final/control.png` 仍含“完整回复加载失败”红字；原 smoke 只核文字/idle/owner，独立人工复核识别该 P2 后未作为详情成功交付。

现已接通原 `conversation-message:<messageId>` 单消息控制游标，经公开 SDK refresh presentation 投影真实全文与过程；有 opaqueCursor 的普通列表页优先保持原路由，不误伤带该前缀的真实消息 ID。正文不取摘要，partial 与预算仍由原复制消费者拒绝。原前端不改；SDK 这一步也未修改。最终增强 smoke 必须原详情展开有内容、无 retry/loading/partial，再经原复制按钮校验完整正文；仅在临时浏览器拦截 clipboard 并保存 match/count，不读写系统剪贴板。

最终真实只读详情/复制通过：`evidence/missing-reply-fc6/full-detail-final/control.json` / `control.png`，该会话 0 次发送，详情已加载、错误/加载/截断提示均不存在、原复制匹配且仅一次。先按已知归属 URL 导航，再点击原侧栏，不作为冷侧栏证据。两次末轮登录及关闭前的 runtime/console/browserLog 错误均为 0，刷新回原登录页，临时 profile 已清理。没有对用户旧会话重发，也不自动释放原标签页的未知队列。

独立代码/合同增量审查 **PASS（MEDIUM，无阻断）**；两处 SDK 并发/协议状态，以及消息详情/opaque 游标的 P2 均经独立增量复查关闭，最终截图和原复制结果亦通过独立核对。DOC-002 读者检查 **PASS**，来源、owner、就绪与未知结果、详情完整性、预算阶段及验收范围均已准确说明。整体 demo 的原生能力及审批等旧实测缺口不因此消失，继续见 VALIDATION.md。

本轮最终包 `evidence/agentshell-web-demo.zip`：**579 条目、26,901,309 字节**，SHA-256 `82ab1e262b54c7141c46633dea89f9d12168a0793fbc1d7551606c28537a38de`。CRC、578 项清单哈希与 dist/server/scripts 字节核验通过；原 Node 服务器、密码服务、预览桥及认证 bundle 四文件与上一轮已隔离运行验证包逐字节相同，因此按 VAL-001 复用其独立启动/390px/HTTP 证据，浏览器 SDK 则使用本轮最终构建的真实详情/复制证据。见 `evidence/missing-reply-fc6/full-detail-final/package-verification.json`；凭据值扫描对应新摘要，见 `evidence/package-credential-scan.json`。不把旧浏览器执行或旧 ZIP 摘要代替本轮结果。

本轮 3016 服务已提供最终产物；旧标签页需刷新并重新登录。此前未知输入仍须用户核对后明确发送，不自动恢复成“未提交”或替用户发送。未修改生产 AgentShell、SDK 源仓或 Gateway，未提交或推送。

## 历史：原前端功能盘点与 v10 适配（2026-11-07）

用户要求原 AgentShell 全部前端复用、无隐藏/文案/路由改动、不运行 Rust；使用原密码登录，并逐项验证审批、附件、产物、工作空间和其他功能。此轮继续既有授权，不提交、不推送。生产 Shell、SDK 源仓及 Go Gateway 均未修改。

HEAD 仍为 `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`。demo、docs41 和索引均为本任务已有修改；本轮编辑前备份为 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-functional-baseline-jc7y2ugt`，记录了 55 个任务文件及状态。未覆盖其他人的修改。

本轮适配：授权云桌面侧栏名称、附件暂存/提交/规范输入恢复、审批/问答/真实自动事件、同 Turn 多次中断及重开恢复、工具和思考、标题/置顶/归档/成员操作、远程文件/Office预览、产物保存、浏览器下载、54 个封闭云动作与原页面前置目录/驱动接口。所有业务事实仍由同一 SDK/Gateway 拥有；Node 预览桥只持短期队列，不接触 SceneKey。

实际发现并修复：新会话附件提交前未同步；canonical inputParts 未投影到历史；恢复后再次审批没有清除忙碌状态；重开待答会话没有恢复文本订阅；预览 release 失败未清本地句柄；合法 Scene HTTPS 端口被拒；分片版本头被 CORS 隐藏；新增含登录材料请求默认跟随重定向。预览续期读取正式 owner manifest，聚合字节读取共享不超过 45 秒的账号关联预算；产物保存前同步实际 owner。版本证明未伪造 HTTP 头或降低校验。早期启动 reset 403 已修为未知连接的安全幂等清理，不作为最终缺口。

已取得真实通过：原密码登录/文本往返与文本历史、云桌面名称、附件拖入到 Agent 读回复、附件历史卡及预览、重命名/置顶/归档/取消归档、停止后 owner cancelled、项目创建/选择、工作空间树/搜索/文本读取，以及 PNG、PDF、DOCX 和 HTML 的原界面实际预览。DOCX/HTML 的测试 marker 在 iframe 内显示，并保持与父页面隔离。`attachment-recovery.json` 的原侧栏打开标记为 false，该证据只证明附件卡恢复；末轮另以 `final-cold-recovery/cold-pinned-recovery.json` 证明冷置顶：原首页先显示置顶 row，无直达路由或 SDK 诊断预热，点击原 row 后恢复文件名/附件标签、助手与空闲态，canonical 附件数为 1、owner 确认 pinned。

原云页面真实只读验证为 `cloud-pages-isolated/finalbuild1643/cloud-pages-summary.json`：8 个原页面、15 次 HTTP / 11 种 action 均 200，浏览器/业务错误为 0，未提交写操作；10 种 action 的 payload schema 已核对。企业应用页无 fixture，仅验证入口，不能将此结果扩大为 54 个动作全部实测。测试仅写自建会话/项目，未知写入不重发；逐项证据和缺口见 [VALIDATION.md](VALIDATION.md)。

另一次新登录验证冷归档：原设置归档页直接显示自建测试会话，没有预加载该会话；仅一次取消归档，实际 owner 的 archived 从 true 变为 false。证据 `evidence/final-archive-recovery/cold-archive-recovery.json`；测试会话已恢复为未归档并保持置顶。

末轮 48 入口检查又发现用量页的具体适配缺口，已补三个企业只读查询并按固定原协议拆分 appstream 与中央 SalesEndpoint。`evidence/usage-final/cloud-pages.json` 记录原企业用量页的 3 次查询均 HTTP 200、业务成功、schema 匹配、该页浏览器错误为 0。个人用量页的 2 个查询要求 SDK 尚未持有的独立 SessionToken，明确在网络前拒绝，仍有 2 条 console 错误；不借企业登录令牌消除错误，也不算个人账单读取通过。

验证日志为 `.cache/test-functional-all.log`、`typecheck-functional.log`、`build-functional-final.log`、`verify-functional-upstream.log`、`test-preview-service.log`。末轮为 **25 个文件、356 项测试通过**，完整 TypeScript、生产构建及 **6 项 Node 真实 HTTP 测试通过**；固定 3,214 个上游文件和 419 个 SDK 基线校验通过。SDK v10 清单绑定全部变换源及派生文件。真实报告为 `evidence/attachment-smoke.json`、`attachment-recovery.json`、`attachment-preview-smoke.json`、`conversation-actions-smoke.json`、`cancel-smoke.json`、`workspace-preview-{png,pdf,docx,html}.json`、`approval-isolated/` 及上述云页面报告。末轮新 profile 登录 `final-cold-recovery/original-home.json` 的 runtime/console/browserLog 错误均为 0；冷置顶和原侧栏重开证据见同目录报告。凭据仅无回显 stdin，不进入源码、日志、报告或运行包。

独立审查：新增重定向 P1 与恢复/释放 P2 均修复并复查；独立全量 354 项回归与 TypeScript 通过，后续用量 delta 的 22 项测试及 SDK 基线校验独立通过，作者末轮全量为 356 项。Node HTTP/opaque Office 桥、canonical、manifest 证明、聚合读取预算、冷 owner 索引及用量路由增量均已独立复核，无未关闭 P1/P2 或硬边界违规。代码/合同结论 **WARN（MEDIUM）**，原因是已明示的功能和真实操作验收缺口；DOC-002 读者结论 **PASS**，覆盖七类独立读者问题及 163 个本地链接。

最终 48 个静态入口逐一导航均呈现、无页面错误边界，见 `evidence/routes-smoke.json` 和 `.cache/routes-functional-final.log`。80 个命令的观测包含原生功能与 SDK 缺口的明确拒绝，不把入口通过当作这些操作成功。真实用量报告按 route 区分企业查询成功与个人 SessionToken 缺口；全页面扫查后的累计 console 计数也不冒充纯登录计数。

新独立运行包 `evidence/agentshell-web-demo.zip` 已重新生成：**579 个条目、26,896,332 字节**，SHA-256 `90fa4c5aa0a69c0a39c5def99c271c1d0afb8e969429ec44f5478170e46585c6`。CRC、578 项运行清单的大小及哈希、当前 dist/server/scripts 载荷逐字节核验独立通过；包含 Node 预览桥，不含 Rust、node_modules、浏览器 profile、缓存、数据库、map 或 .env。对应最终摘要的实际凭据值扫描匹配为 0，见 `evidence/package-credential-scan.json`。

独立解压到源码仓外、剥离凭据环境，Node 20 启动及服务端认证 bundle 加载通过；附加文件权限限制只允许读取包内文件，读取源码仓会被拒绝。HTTP 首页/同源认证配置均 200、旧 AK 404、无同源证明的密码请求 403。原登录页和 390px 两步登录普通 smoke 通过：异常 0、外部请求来源 0、密码提交 0、组织及密码两步均无横向溢出。证据为 `evidence/package-final/{package-verification,browser-smoke}.json`；测试服务、临时目录和浏览器 profile 已清理，3016 主服务保留。

原前端哈希验证通过，生产三仓未改；只更新独立 demo 和文档。3016 服务保留运行，凭据不持久化，刷新后通过原组织 ID / 用户名 / 密码表单重新登录。未暂存、提交或推送。

保留的真实验收缺口：两次审批测试任务均 completed，但没有产生审批、问题或自动决策事件，因此允许/拒绝/问答/自动决策未覆盖；浏览器下载仅有 helper 合同测试，没有 live 下载；群成员修改、子 owner 产物保存与布局写入未真实测试。不能以 fixture、completed 回复或页面入口呈现替代这些操作的通过证据。Cron/Sense、原生 OS 能力以及缺正式 SDK 方法的会话删除/fork/promote/context 仍是能力缺口，没有通过假数据补齐。

## 历史：上一阶段原密码与文本会话基线

用户最终要求：所有前端页面及对应 TS/React 代码完全复用，不隐藏入口或修改文案，缺少的能力补在底层；取消 AK/SK 测试，采用本地端相同的组织 ID/用户名/密码登录。用户已授权使用指定测试账号完成真实登录、创建会话和发送消息，并要求继续完成改造与验收。测试凭据不写入本文件、源码、命令参数或日志。

本增量基线仍为 HEAD `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`；上一阶段未提交的 demo、docs41 和索引均为本任务所有。完整编辑前备份为 `/var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/agentshell-native-login-baseline-9jyv5foe`。未吸收生产仓库并行修改；未暂存、提交或推送。

已恢复原 AuthProvider、登录方式推荐、错误解析、全部文案、store 和 Full 产品策略；构建仅替换 Tauri/SDK 底层。原品牌 JSON/PNG 通过 Host 文档初始化投影，原 reader 消费。AK 入口、服务、worker 和浏览器文案覆盖已删除；旧 AK 进程已停止，新 Node 服务移除密钥环境，仅提供原协议密码适配。

已实现独立 SDK overlay `agentshell-frontend-contract-v9`，保留 caller Conversation/Turn/Message ID、真实只读时间、名称、路由和角色/父子元数据、原侧栏过滤，并读取 Gateway 权威主 Agent、完整 owner 控制记录和单会话 pending。具体字段、预算及派生文件以 sdk-compat/README.md 和生成清单为准。固定基线和生产 SDK 不变。v1 remote-selection 与 implementation 标签表达 Gateway 执行合同族；真实浏览器 Host 为 embedded/in_process/typescript，不伪造 stdio 或原生进程。

真实验收：原组织 ID/用户名/密码表单登录、原首页和真实账号、1 个授权 Runtime、原首页创建会话、首条消息及助手回复、Turn completed、原侧栏自动新增、重新登录后从原侧栏打开历史，均通过。历史恢复同时验证原 assistant DOM 真正显示回复与停止按钮消失，未发送新消息。证据为忽略目录的 `evidence/{live-password,chat-smoke,chat-recovery}.json` 及对应截图；新会话 `c8768452-2398-48f2-91f9-c7a6cf849347`、恢复会话 `0bf84c0a-6efb-4123-97dc-1b80a6994552`。测试会话和工作区保留供复查。凭据仅通过无回显 stdin 输入，不进入源码、命令参数、URL、日志或包。

同一会话第二轮真实发送亦通过：新增独立 Turn completed，累计 4 条消息/2 条助手回复，第二条预期回复在原 UI 显示并结束运行态；证据 `evidence/chat-continuation.json` 与截图。没有重投未知写入。

全量回归 **193 项 / 10 文件通过**，完整 TypeScript、生产构建、3,214 个上游源文件及 419 个 SDK overlay 基线校验通过。日志为 `.cache/{test-final,typecheck-final,verify-final,build-chat-v9}.log`。独立代码/合同审查 **PASS（MEDIUM）**，覆盖 Native 49 项、SDK 29 项及错误解析等增量，无未解决 P1/P2。独立 DOC-002 读者审查 **PASS**，复用、启动、认证、owner、验收限制、固定升级六问可独立回答，162 项本地链接有效；两类结论不扩展到未验收能力。

当前浏览器版本仅将上述密码与文本会话链路标为真实通过。所有原页面入口保留；附件、审批响应、群执行/停止及原生托盘、插件、屏幕采集、本地 Agent 安装管理、语音等尚未取得完整真实验收，不冒称全能力可用。单会话 pending 不能证明全群审批完整，既有 Gateway pending 降级错误空数组无法由客户端识别。历史 owner Turn 的 local/host 环境字段保持原值，缺乏足够来源证明时不重标为当前桌面；原 UI 可能因此按其规则显示 Agent ID。

运行方式、当前支持范围见 README.md / VALIDATION.md。独立包由 `python3 scripts/package-demo.py` 生成，路径 `evidence/agentshell-web-demo.zip`，579 个条目、约 26.9 MB；包括固定版本、SDK overlay、运行文件哈希清单、原第三方通知和验收范围。已验证候选包 CRC/逐文件哈希及载荷与 dist/server 字节相同；独立解压目录没有 node_modules/Rust，Node 20 独立启动、server-only bundle 加载、同源密码配置 200/旧 AK 404/无同源证明 403、原登录页及 390px smoke 均通过，浏览器异常/外部请求来源/密码提交均为 0。实际测试凭据值扫描 0 匹配。最终仅说明文档与对应哈希清单更新，不改变已验收运行代码；最终 ZIP 摘要以打包输出和独立复核记录为准。

最终 ZIP 独立核验 **PASS**：579 条目、26,859,912 字节；SHA-256 `0d9d00d94ea37e485bc32bc063caca3484f425f0e1e6aad2f8861b24c71c5edf`。CRC、清单和全部运行载荷逐字节一致，无缓存、源码 map、数据库、浏览器 profile、.env 或凭据文件。该最终摘要对应的实际凭据值扫描亦为 0，记录在 `evidence/package-credential-scan.json`。用户测试服务保留于 `http://127.0.0.1:3016/`。

以下旧阶段记录仅作历史，不构成当前页面、认证、计数或 ZIP 的交付声明。

## 历史：原页面基础访问版本（已替换认证及 Runtime 适配）

用户明确纠正实现方向：完整复用原 AgentShell 前端，只在底层加 SDK 适配。此前局部组件复用方案被替换；下方旧版记录仅保留历史验证，不构成当前功能声明。

当前入口直接动态加载固定原 `main.tsx`，原 router / 完整路由树 / 登录页 / MainLayout / 会话页 / Composer / 样式均保持快照原文件。删除自写登录表单、WebShell、router 与会话外壳状态。alias 只承接 Tauri、认证 context 和登录 provider 推荐 hook；后者复用原按钮，明确文案为本机 AK/SK 测试登录，无 OAuth 协议声明。

SDK 登录成功即进入原基础首页，0 运行端不作为登录门禁。浏览器 `web → main` 是单 renderer 的宿主角色，非 native privilege；SDK 凭据只在内存，刷新回原登录页。认证投影不造 accountId / aliUid / wyId / isPersonal。新增 Runtime 只读兼容仅覆盖 SDK 已认证且授权执行目录为空的范围；Host IDs 是 `browser-sdk-host:*` 自身身份。目录非空、所有未实现写入和 native 契约都明确拒绝，不造空投影或桌面/region。

**剩余会话合同缺口：**原 Shell 的 store/页面预分配 Conversation/Turn ID，SDK 创建/发送只接受其公开字段并分配服务端 ID。没有新增持久 alias map。原前端的创建、发送、停止、附件、事件回放等尚不可用；SDK helper 单元测试不是这些 invoke 契约接通的证据。后续须补受支持的 ID/回执契约，再验收真实运行端。

增量基线：HEAD 仍为 `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`；本任务已有 docs41、架构索引和 demo 的未提交内容，未吸收其他任务修改。编辑前备份为临时目录 `agentshell-full-frontend-baseline-khfrwpfy` 与 `full-frontend-build-baseline-apls0nwm`。仅生成缓存路由树，不修改上游固定源码。当前生产 Shell 原仓的并行 dirty 不归本任务。

本增量验证：6 个测试文件共 **65 项通过**；完整 TypeScript 检查、全量前端及服务端认证生产构建、3,214 固定源码哈希验证通过。初次浏览器检查定位到 `cds-identity-scope.ts` 的相对 auth import 绕过 alias，已在底层解析统一到同一 context；原页面不改。构建扫描不再含原双 context 的错误字符串。

独立 Chrome 验证原登录页、390px 窄屏、无自写 UI 和外部 HTTP/WS 来源 0、未捕获异常 0。真实 `fengyu001` 流程已完成原登录页 → 换票 → SDK 登录/只读目录 → 原首页；运行环境 **0**，原 Composer 呈现，刷新回到原登录页。未创建会话或发送消息。证据为 `.cache/test-full-frontend.log`、`typecheck-full-frontend.log`、`build-full-frontend-resolution.log`，`evidence/browser-smoke.json`、`live-auth.json`、`original-login.png`、`original-home.png`。普通浏览器检查不取得凭据；真实检查仅保存脱敏计数和状态，不保存网络正文。

新独立运行包 `evidence/agentshell-web-demo.zip` 为 **581 个文件，26,818,424 字节**，包括完整浏览器产物、服务端认证 bundle、loopback 服务器/worker、固定版本和许可证。压缩包完整性、载荷与当前构建逐文件字节一致、实际 AK/SK 扫描与无 Rust/node_modules 检查通过。已在临时目录独立解压，剥离凭据环境、无源码仓或开发依赖，在本机 3017 启动并用独立 Chrome 验证原登录页/390px/异常 0/外部来源 0；见 `evidence/package-browser-smoke.json`。生产本机服务仍为 3016；刷新旧页面即可看到原登录页。

独立审查：代码 CR **PASS**；整体合同 **WARN（MEDIUM，无阻断）**；DOC-002 读者 **PASS**。审查者独立复跑 65 项测试、TypeScript 和 3,214 哈希检查，核对完整构建、真实登录 JSON/截图，以及复用范围/启动/0runtime/功能限制/升级/上游影响六类文档问题。新运行包证据已通过独立增量核验。

全新依赖安装、非空运行端原生 DTO 投影、会话 ID/回执合同与 Agent/停止/附件功能仍未完成，构成剩余 WARN。旧页面版本的通过证据不能用于声称这些能力已接通。未暂存、未提交、未推送。

## 历史：局部复用版本（已替换）

本任务范围：独立浏览器 demo，固定 AgentShell 和 SDK 的已提交源码，通过构建别名替换宿主接口；不修改两个上游仓库，不修改 Gateway 生产代码，不提交、不推送。

基线：Gateway HEAD `9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7`，开工工作区干净。Shell HEAD `78dab66a9663030e80595c346a23aed29dcd83a5`，开工工作区干净。SDK HEAD `e220a5601df1511de93ddeacf70d2314ffd66ba7`，开工存在 80 个 tracked dirty 路径，全部不归本任务所有；仅通过 git archive 读取固定 commit，不读取工作区改动作为实现输入。

实现期间为使用公开持久幂等及 Composer 能力接口，SDK 最终固定为已提交的 `f8b6dd4f86753af3777c7eb707d33c6b4c7a4a87`，见 upstream.lock.json。未采用旧 SDK 工作区新增字段。Shell 原仓在任务中途出现其他并行任务的 dirty 文件；本任务没有写入、回退、暂存或吸收这些内容。生产 Shell 的当前 status 不能再作为本任务修改归属的依据；导出快照的 3,214 个文件哈希验证通过。

所有权：SDK 拥有连接、授权及只读业务副本；Gateway 拥有执行和持久业务事实；demo 持有页面展示、文件选择临时句柄和非凭据设置。新增 AK helper 仅在服务端内存持有用户明确指定的环境凭据与固定换票上下文，不拥有产品账号或执行事实。Web UI 的登录投影不声明原生 Host 或本地信任。

验证范围：固定快照校验、demo 构建、适配边界单元测试、浏览器启动与无凭据失败路径。未经用户另行指定，不自动读取本机桌面凭据、不向真实远端发送消息；真实登录/执行/附件结果单独记录，不把 fixture 当作真实链路验收。

实际复用范围：MessageRow、消息分组、AssistantBlock、ComposerFrame、Button/Input 与原主题；demo 自己编排启动、登录、侧栏及会话。完整富文本 Composer、全部 Shell 页面、原生运行时、MCP/审批和桌面功能未迁移。列表与消息各显示最近 100 条并标记截断；SDK 的 partial/stale 与不可用能力保留展示。

最终验证（2026-11-06，修复后内容）：4 个文件共 38 项针对性测试通过，完整 TypeScript 检查通过，生产构建通过，3,214 个固定源码文件校验通过。独立临时 Chrome 配置验证空凭据被拒绝、只读预览、深色主题、390px 窄屏无横向溢出；未捕获异常 0、外部 HTTP/WebSocket 来源 0。证据位于忽略的 `.cache/{test,typecheck,build}.log` 与 `evidence/{browser-smoke.json,preview.png,preview-dark.png,preview-mobile.png}`。构建包仅包含 dist、静态服务器、固定版本标识及许可证，不包含 Rust 或本机开发依赖。

此前首版未验收真实账号登录、Gateway/IM 部署兼容、CORS、实际 Agent 往返、停止、附件上传/预览/下载；登录的新增真实证据见下方 AK/SK 增量记录。网络全新依赖安装、原生平台与 SLS 不属于本任务通过证据。真正断流触发未知围栏后，本页不自动解除，即使后来读取到终态；须运行端核对后断开重连。

独立审查：由未参与实现的审查者检查代码/合同及文档读者问题。发现的 SDK 明确失败被误报未知、别端运行会话终态未消费、unresolved 发件人丢失/乱序、误用 unknown 可用性/资源能力作为发送与附件门禁，以及仅切主题 class 未切色板，均已修正、增加相应回归并经原审查者增量复查关闭。

最终代码/合同结论：**WARN（MEDIUM，无剩余阻断，独立 CR 通过）**。文档读者审查：**PASS**。剩余 WARN 为上述真实链路及全新网络安装证据缺口，不代表生产验收。独立读者已用固定版本/更新、实际复用范围、启动交付、owner 及验证范围五类问题检查文档。未发现未解决的架构例外或安全降级。当前仍为基线 detached HEAD，未暂存、未提交、未推送。

此前首版交付：本机静态服务 `http://127.0.0.1:3016/`；独立包当时为 342 个文件，约 21 MB，不含 node_modules 或 Rust 层。新增换票后的当前包清单见下方增量记录。解压包内可直接用 Node 运行 `scripts/serve.mjs`。

## 历史：2026-11-06 AK/SK 登录测试增量

用户明确授权使用 fengyu 的 AK/SK、已有无影用户 `fengyu001`，Client ID 使用已说明的默认 `sdk-client`。凭据来自本机已注入的 `FENGYU_QUANXI_ALIBABA_CLOUD_ACCESS_KEY_ID/SECRET` 环境变量；不读其值到聊天、源码、浏览器或诊断。增量前内容备份于临时目录 `agentshell-ak-baseline-qwp82gn4`，上次实现的未提交内容仍属本任务，不吸收上游并行工作。

本次新增范围：受限 loopback 换票接口、worker 隔离的 SDK 公开 GetAuthCode 调用、服务端认证构建、登录页 AK 模式、失败模式测试及显式真实认证检查。生产 Shell/SDK/Gateway 不变。目标固定、禁止自动建用户或扩充策略，POST 仅接受空对象；仅短期 AuthCode 回到同源页面。

已实测 `GetAuthCode → GetStsToken → RefreshLoginToken → ConsumerUserGetExtToken → ListAgentInstances`，浏览器 SDK 目录查询正常返回，当前可见运行环境数量 **0**。未创建会话、未发送 Agent 消息；不能把这次认证测试当作会话、停止或附件的验收。无秘密证据为 `evidence/live-auth.json` 和 `live-auth.png`。

本增量最终验证：5 个测试文件共 **64 项通过**，包含 26 项新增服务端/SDK 参数、单一总期限与超时竞态、断连/worker 清理、隔离及重定向限制回归；完整 TypeScript 检查和生产构建（含 `build:auth`）通过。真实认证和普通离线/空凭据浏览器验证分别通过；证据为 `.cache/{test,typecheck,build}-ak.log`、`evidence/live-auth.json`、`evidence/browser-smoke.json`。SDK/Shell 固定快照 3,214 文件校验通过，生产仓库未修改。

独立审查结论：**AK 增量代码/合同 PASS（MEDIUM）；DOC-002 文档读者 PASS**。已修复并回归父 deadline 被同步取消错误抢先、body/签发两段预算累计超过总期限的问题。整体会话 demo 仍保留 WARN：当前授权目录返回 0，未验证 Agent 往返、停止或附件链路；这不影响本次换票与 SDK 登录通过的结论。当前无未解决的审查阻断。

当时独立运行包 `evidence/agentshell-web-demo.zip` 为 **345 个文件，约 21 MB**，包含 `dist/`、`dist-server/auth-sdk.cjs` 和必要服务器/worker 脚本。已检查压缩包完整性、运行载荷与产物一致，并确认不含实际 AK/SK、node_modules 或 Rust。该旧页面包已移除，不能作为当前完整前端的交付。未暂存、未提交、未推送。

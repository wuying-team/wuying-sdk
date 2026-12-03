# 2026-11-09：首次源码发布范围

用户授权把当前 demo 推送到 SDK 的已有 `feature/gateway-im-optimzie`。发布仅集成 `demos/agentshell-web-demo/`，从远端 `6856410ed07cdfc229485ac72342ee307ba14194` 建立干净隔离工作区；原工作区其他 SDK 修改与 Gateway 仓库不在本次发布范围。提交包含源码、测试、文档、准备/构建/验证脚本、固定来源和依赖锁，排除 `.cache/`、`.tanstack/`、`node_modules/`、`dist/`、`dist-server/`、`evidence/`、凭据及机器配置。源码中的 Shell/SDK Git 锁不随集成基线升级。

此前有效验证按源码摘要复用，隔离工作区另检查精确暂存内容和准备/构建链路；发布记录保存在本机忽略目录 `evidence/publish/`。这些现场证据、历史审查记录与便携 ZIP 不随源码提交，新检出可以运行源码中的验证脚本，但不能把缺失证据解释为新增现场验收。审批真实pending卡/提交仍 NOT_EXERCISED，已有1条hydration告警仍为 WARN。历史章节中的“不提交、不推送”由此次用户明确授权覆盖；实际推送结果以远端 ref 和交付报告为准。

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

最终验证：修复前真实回归检出负序号；最终定向 Store race 测试通过（含最终SQL和最终Outbox失败两子例）。全仓 go vet -mod=vendor ./... 及最终Store增量vet均exit0。全仓race首轮77包通过，Engine/Store触及默认10分钟包级超时，没有断言失败或竞态报告；为缩短大包验证时间，采用Go官方runner、同一最终源码、-race/-count=1/-timeout=30m，Engine16片、Store8片，最多8进程完成全部1601+980个顶层测试。24片全部exit0，2575项PASS、6项沿原条件SKIP、0 FAIL；同包race binary hash一致，实际执行集合0遗漏/0额外/0重复，全部子测试保留。首轮超时如实保留，不冒称该命令exit0；中间未完成的长跑已取消，结果未复用。首次自编译测试binary直接列举曾被本机SIGKILL，未执行用例或计入通过；最终清单和执行全部走官方go test。

本地Windows/amd64候选构建通过Makefile build-windows（CGO=1、MinGW静态链接）完成，147522813字节，SHA-256 9b1d177f9943e1cd92c852cce70d3d64e31e1ef43f2501585b72eacf163665d7；PE机器0x8664及当前Go/test源hash经独立核验。文件 evidence/gateway-fork-owner/agent-gateway-fork-fixed.exe，详情 build-artifact.json；未在Windows执行、未部署，不等于远端链路通过。原前端/SDK冻结来源3214文件再次校验通过（Shell2795+SDK419）；v14浏览器运行代码未变，复用此前32文件497项、类型/构建及原登录smoke有效证据。独立本地代码/合同PASS（MEDIUM）、DOC-002 PASS；最终验证记录与候选来源已独立增量核验；独立逐片复算确认2575顶层PASS、6原条件SKIP及2330子测PASS，实际集合无遗漏、额外或重复，24个exit0和同包二进制来源均一致。完整证据 evidence/gateway-fork-owner/validation-summary.json、shards-plan.json、shards-summary.json及各片日志。Demo ZIP仅含原浏览器/Node运行载荷，不包含Gateway候选exe；更换浏览器包不会更新远端。

用户确认：前端代码继续零修改，MCP/技能远程选择、steer/选择式上下文等受限入口暂不开放；允许修改并验证 Gateway fork owner，远端更新前再次确认。因此此前这些前端范围问题已由“等待决定”变为明确排除，不再重复询问。冻结来源共3214文件（Shell导出2795 + SDK419）均不变，demo运行代码/能力仍为此前已审v14，fork/steer关闭。

本地已修复 internal/store/conversation_fork.go：原重排事务的临时负 message_sequence 用同一writer事务的raw UPDATE，不进入注册model Outbox回调；每行最终正值仍经原model回调发布完整事实，Error继续传播并原子回滚。无DDL/RPC/owner/权限或SDK序号语义改变。旧异常Outbox/远端归档不修写，不清库、不跳过ACK、不重放。远端未部署，所以浏览器分叉历史尚未重新验收，入口不开放。

新增真实Store+已注册Outbox回归：修复前 TestForkOutboxPublishesOnlyPositiveMessageSequences 检出第36行非法序号；修复后分叉相关测试通过，覆盖四气泡含steer边界、最后发布事实与持久序号/span一致、原幂等Prepare不追加事实，以及注入最终正序号SQL失败时目标/Turn/Item/成员/映射/Outbox整体回滚。最终全仓分片race、vet和审查结果见本节顶部；未把补丁当作远端已更新。原 evidence/session-tools/gateway-fork-proposal.patch 是上阶段未应用提案的历史记录，当前实际实现以本仓Go diff和测试为准。

合同预检复用 review-project-contracts skill，补读02/04/10/11/23及Outbox09；该raw写仅事务内唯一键占位，不批准其他raw捕获盲区，不解除Outbox整体rollout门禁。OBS复用原CID/Turn/OutboxID与低频错误，不新增日志/正文/SLS。基线HEAD 9dd3ab7ef020e99df8d2edc80944eeb1f886d5a7；生产Go/10/09原干净以HEAD为基线，既有任务文档备份于 /var/folders/9c/0myttztd39v7l27m9qb964jm0000gp/T/gateway-fork-owner-baseline-frz3nbek。不提交、不推送、不部署。

# 历史增量：会话操作接线及未完成范围（2026-11-08）

最终受限构建检查：32 文件 / 497 项测试、TypeScript、完整生产构建通过；SDK v14 为10变换源/22派生，419基线不改。原固定来源3214哈希验证通过；Node宿主三脚本与认证bundle逐字节同前包，host-unchanged.json保留证据。当前dist已重建并关闭未验收的fork/steer能力；之前fork实测发生在临时开放的候选构建，不能把成功创建目标当作最终入口开放。3016服务保留。隔离浏览器已回原登录并清理profile；本轮live-password.json记录runtime/browserLog均0、console有1条未保存详情的错误，因此该整段浏览器harness最终为FAIL（exit 1），不宣告零错误，也不擅自断言该条的具体原因。受控文本的回复由正式SDK记录确认，分叉错误由单独SDK诊断确认。未处理用户审批或修改用户历史。

**当前是受限增量，完整用户请求仍 BLOCKED。** 原 Shell 3214 固定来源文件保持不改，SDK overlay v14 增加公开删除、分叉、转群聊、上下文构建封装和 Host 同名命令映射。调用先核实际方法广告，所有权/权限/幂等/仅查询恢复不变，源会话与派生目标身份分开。确认目标后复用原有界就绪等待，不自动重放业务写入。SDK 新增可选 steer caller messageId 与精确消费来源；原队列对未知结果可能普通重发，Host steer capability 仍 false。技能/MCP/选择式上下文入口未完成，不作支持声明。

本轮候选浏览器验证及后续独立SDK复查：原登录→新建本任务会话 `1ed3c00f-5619-468c-a41d-2009a8f76c56`，只发送1次无工具文本，正式1个完成Turn、1条回复匹配。原分叉按钮只点击1次，正式返回目标 `73076659-be27-4fa6-9f78-d9eb8c0ccced`；fork-ui.json 的 target_ready 仅表示 owner 创建成功，随后 fork-readback.json 证实消息仍 initializing/partial、0张回复卡，**完整分叉失败**。公开SDK同步水位与隔离Client复查均失败；既有SDK闭集错误为 apply_durable / PROTOCOL_ERROR / invalid_int64，首批 appliedSeq=0。隔离临时 esbuild 诊断只记录静态栈位置、字段名和 negative 布尔，证实 message_sequence 为负；未保存值、正文或凭据。Host sessionFork 已恢复 false，待 owner 修复并重新验收后才能开放。不得由新会话ID或 completed Turn 推断消息完整。

隔离公开SDK真实验证（不是原UI全部操作）：text→voice 上下文回执 schema1/source/handoff/hash确认；另建空fixture `baeccbc2-1f45-4030-8aaf-1439a7e6f6be` 后正式删除确认；源fixture转群返回 `56cf9cb0-a930-455d-b79b-7e5b80b2dfb8`，正式摘要 ready/group。只操作本任务fixture，未改用户会话。当前固定原前端转群入口自身为 false 常量、删除没有现成可见消费者；不据SDK成功声称已经增加UI入口。Node隔离harness使用临时内存IDB，密码仅无回显stdin，不落脚本/argv/证据。验证证据 `evidence/session-tools/final-build/{lifecycle-ui,fork-ui,fork-readback,fork-sync-owner,fork-sdk-sync-diagnostics,live-sdk-lifecycle}.json`。

范围决策待用户回复：原前端零修改与安全 steer/远程技能选择冲突；MCP 第26篇 v1 明确只支持本机authority，Gateway也拒绝远程本机authority，需要正式远程契约；分叉 owner 临时负序号需修复上游 Outbox 发布。已准备未应用的 `evidence/session-tools/gateway-fork-proposal.patch`，未修改Gateway生产源码、未部署远端，也未放宽SDK数字合同。架构41 §10与sdk-compat/README记录细节。受限代码审查与最终检查结果见后续记录，不能把本文件历史各阶段PASS当作本轮全请求完成。

# 当前增量：原审批模式菜单（2026-11-07）

固定前端已包含原审批模式菜单。SDK/Host 原先未传递产品目录声明的 approval/thinking/steer，导致原页面显示禁用 Agent Default。本轮 v13 仅保留 canonical features 的真实布尔值并将审批/思考透传原 descriptor；steer 未接 invoke，Host 仍声明不可用。管理 inventory 不提供此事实；原前端和生产仓库不变。

配置/CAS/未知结果和 owner readback 保持原义，原三种菜单与 Full access 确认不改。菜单显示不等于自动选中或模式已在 Runtime 生效。缺省当前值沿原 Shell 角色默认展示，不据此声明已持久或应用。31 个测试文件 / 477 项通过，TypeScript、构建、3214 固定来源文件校验通过；419 SDK 基线不变，v13 为8变换源/21派生文件。真实浏览器与独立审查结果见下方记录。

真实最终构建验收：`evidence/permission-control/final-build/user-original-control.json` 记录从原侧栏只读打开用户 `269f836c-e4d2-4e68-8658-9c58e656a972`：原“替我审批”按钮启用，三档原菜单均出现且 auto 被选中；0 次发送/0 次配置写入。自建受控会话 `29d5acd9-8c17-40ad-8562-101ffa760267` 只发 1 条文本 fixture，回复匹配并完成。第一轮 `controlled-switch.json` 的重开采样早于权威读回，已标为 `UI_CONFIRMED_OWNER_READBACK_PENDING`，不把乐观菜单当持久证据。随后 `owner-confirmed-switch.json` 不再发送，从原菜单切 auto/ask 各一次，原侧栏重开后等待 UI preset 与正式 `extra.sdkConfiguration.persisted.data.desired.permissionPreset` 同时匹配，两个阶段均通过，最终恢复 ask。两轮合计 4 次创建后 preset 选择，未选择 Full access、未响应审批、未修改用户会话。Runtime application 仍为 unknown，不据 desired 或标签声称运行端已应用；本轮不声称实际审批放行/拒绝通过。

最终 `live-password.json`：原登录成功、1 个 Runtime；关闭前 runtime/console/browserLog 均 0，回到原登录且临时 profile 已清理。3016 持续服务最终构建。Node 三脚本与认证 bundle 未变，沿用独立启动证据；`evidence/permission-control/final/host-unchanged.json` 已逐字节比较此前包。独立代码/合同 PASS（MEDIUM），已关闭 owner steer 支持但 Host 未装配的 P2；DOC-002 独立读者 PASS，已核对能力来源、原角色缺省、Full access 确认、steer 未装配边界及真实/fixture 结果。

# 前一增量：正式消息中的文件卡片修复（2026-11-07）

固定 SDK 仅保留正式摘要文字，漏掉其 artifacts；本次派生扩展 v12 及 Host 保留已有文件摘要，交由原 Shell 文件卡片组件展示。历史、实时完成与展开详情均覆盖；没有从回复文本猜文件路径，没有新增持久产物或修改原前端。文件列表与独立产物列表是不同读模型，不能因后者为空就丢弃正式消息内的文件摘要。

30 个测试文件 / 459 项测试、TypeScript、生产构建和 3214 固定源文件检查通过；419 SDK 基线不变，v12 为 7 变换源 / 21 派生文件。新增合同验证包括来源绑定、同名不同路径、缺失/异常预算、撤回清除，以及同版本撤回只触发既有有界读回；真实 QueryClient/QueryObserver 配合原 copy/query 消费者，验证精确缓存清理、旧在途结果不能重新写入、安全空结果不会循环重置，正式撤回标记不会被旧详情 Item 覆盖。真实浏览器结果与独立审查在源码 TASK.md 记录。此修复不代表代码已在桌面编译运行，也不补齐所有产物类型的编辑/保存能力。

真实只读验收：最后源码构建后以全新隔离 Chrome，通过原组织 ID/密码登录、原侧栏打开 `269f836c-e4d2-4e68-8658-9c58e656a972`。`evidence/summary-artifact/final-build/original-card.json` 记录 3 个完成回复，仅最新回复正式摘要含 1 个文件，原 `Welcome.java` 卡片可点击；`original-preview.json` 记录原预览实际 Java 类名匹配、无预览错误；`original-expanded-reopen.json` 记录展开、收起和回首页后原侧栏重开均保留 1 张卡片，无详情失败/加载/partial 提示。0 次消息发送、0 次文件写入，不测试编译/运行 Java。`live-password.json` 记录原登录成功、1 个 Runtime、收尾回原登录及 runtime/console/browserLog 均 0；临时 profile 已清理，3016 服务保留。未变 Node 宿主四文件与前包逐字节相同，复用其独立启动验证，见 `evidence/summary-artifact/final/host-unchanged.json`。

代码/合同独立结论 PASS（MEDIUM）：已关闭恢复 observer 同版本撤回不可达、原详情缓存残留、refresh 旧 Item 覆盖撤回三个 P2，并拒绝矛盾来源。DOC-002 独立读者结论 PASS，已核对原因、来源归属、预算/授权、撤回缓存及真实/fixture 验证边界。实时文件摘要路径由真实 SDK observer 和原 reducer fixture 证明；本次用户会话的真实证据是历史/展开/重开/预览，不冒称新建实时产物、所有类型保存/编辑或 SLS 已验收。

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

只修改独立 demo 的 SDK 派生扩展和 Host 显示投影，固定 AgentShell 前端及 Go 生产代码未改。来源为 Gateway 产品目录实际 `envType/envId`；同 Runtime、Agent、来源环境精确匹配后，原 UI 可在正确桌面目录解析名称/头像，SDK/Gateway 原执行事实不改。未知来源、跨桌面同 ID、歧义或 partial 目录不套用品牌。目录普通读取失败时仅放弃可选身份富化，历史仍可打开；鉴权、代际、关闭和取消围栏继续传播。

自动验证：27 文件 / 414 项通过；TypeScript、完整构建通过；3214 个固定 Shell/SDK 文件和 419 个 SDK 基线文件校验通过。原生 descriptor 转换、历史恢复和 scoped identity resolver 都以原源码执行验证。真实浏览器和最终包核验见本节后续记录。

真实验收：`evidence/agent-identity/final/history.json/png` 为已有自建会话，只读 0 次发送；`fresh.json/png` 为新回复重开，两个原 header 均显示 MindCenter、真实 img 已加载、无 UUID / 通用 Bot。底层 owner readback 仍保留 `local/y350eidts6179rr`，产品目录声明完全匹配，证明未改远端原记录。导航为已知归属 URL 的 warm 读取，不冒充冷侧栏发现。

`new-conversation.json/png` 记录从原首页新建会话 `8ba43973-8d1e-4231-80e9-f8d3ff38b09e`，仅一次发送，实际 owner Turn completed、2 条消息，原 UI 正文、详情展开、完整回复复制均成功，Composer 空闲。密码只通过无回显 stdin；未向用户原会话重发。 最终可选目录降级修正后重新构建并换全新登录，只读复核两个头像；`final-readback.json/png` 再经原侧栏重开新会话，0 次发送、详情与复制均通过。

独立终审：代码/合同 PASS（MEDIUM），DOC-002 PASS；可选目录错误阻断历史的 P2 已关闭，独立 3 文件 / 126 项与 v11/419 校验通过。普通读取失败只放弃名称/头像富化，认证/退出/取消仍拒绝。JSON 仅闭集元数据；截图包含受控自建测试会话正文，不是生产消息正文采集。当前任务只修此显示问题，原 demo 其他功能的既有实测缺口仍见下表。

最终包来源与核验记录为 `evidence/agent-identity/final/package-verification.json`（生成后绑定当前 ZIP 摘要）；未变 Node 服务器、密码服务、预览桥及认证 bundle 按 VAL-001 复用上一轮独立启动验证，前端使用本轮最终构建的真实浏览器结果。当前服务仍为 `http://127.0.0.1:3016/`，刷新并重新登录加载新版；无提交、推送。

# 浏览器 Demo 功能验收记录（v11）

固定原 AgentShell 的完整 main、路由、页面、组件、登录、store、样式与文案均直接参与构建，没有页面替换或隐藏。改造位于浏览器 Host 和 SDK 兼容适配层；生产 Shell、SDK 源仓、Gateway 未修改，不需要 Rust。

## 发送前失败反馈增量

2026-11-07 对用户报告的 `fc6eee52-7704-4b0a-8064-a1019e0c6e1d` 进行了两次独立登录下的只读检查，均为 owner idle、0 个 Turn、0 条消息，没有向该会话补发。证据为 `missing-reply-fc6/before.json` 与 `missing-reply-fc6/after/owner-readback.json`；这证明检查时没有可读取的回复，不能单独还原原标签页当时在哪个步骤失败。

已修复一处能够造成该现象的 Host 缺口：同步、配置等前置失败时，只有本次调用确实尚未进入 SDK 消息工厂，才给原前端“消息未提交”的私有证明，走原失败/暂停队列流程；一旦调用消息工厂就撤销该证明，后续未知结果仍保留核对，不自动重发。前置配置写入的 outcome 和鉴权代际围栏保持原语义。故障注入覆盖 6 个前置阶段、4 个调用后边界及原错误解析/dispatch 实际函数；这属于合同测试，不冒充已复现用户原标签页故障。

真实对照会话 `2efb0cee-b487-45b5-8133-a3dbd6267673` 也出现发送前 NOT_FOUND、owner 0 Turn / 0 消息；修复后页面已恢复空闲，不再保留思考。证据 `missing-reply-fc6/after/{failed-control,progress}.json`。该轮诊断尚未保留 failedStage，不能据此把用户原故障精确归因于某一个 SDK 方法。随后诊断补充闭集失败阶段，并在 SDK 内加入实际创建成功后、最多 5 秒的只读同步就绪等待，次数和分页有界；取消不会私有取消其他等待者，也不重复创建或发送。22 项确定性 SDK 测试覆盖目录暂不可见、真实 preparing 状态、并发取消和授权隔离。旧标签页的未知队列不能由新证明追溯解锁或自动重发。

详情修复前，通过原首页新建 `64e0f31f-32e5-48a6-a46f-45abf2f79ec0`，只发送一次测试消息，owner 确认 1 个 completed Turn、2 条消息，原助手文字呈现、输入框恢复空闲。`missing-reply-fc6/final/control.png` 同时含“完整回复加载失败”提示；原检查漏掉此提示，不能把零 console 或文字出现当作详情加载通过。

已补齐原单消息详情控制游标，通过 SDK 正式消息详情读取完整正文与过程，不拿摘要冒充完整内容，普通 opaque 分页仍由 owner 校验。最终 `missing-reply-fc6/full-detail-final/control.json` / `control.png` 只读打开该已有会话，0 次发送，实际原展开面板加载成功、无 retry/loading/partial 提示；原复制按钮读取完整正文，隔离浏览器的 clipboard spy 只记录一次调用及匹配布尔值，不触碰系统剪贴板。原回复、空闲和 owner completed 状态均保留。此次先以已知归属 URL 导航再点击原侧栏，不声明为冷侧栏测试。登录及关闭前 runtime/console/browserLog 错误均为 0；不冒称用户旧会话已产生回复或其具体失败步骤已还原。

## 真实账号与原界面操作

| 操作 | 结果 | 证据范围 |
|---|---|---|
| 原组织 ID → 用户名/密码登录 | PASS | 真实接口成功、原首页和账号菜单显示、查询到 1 个授权 Runtime |
| 侧栏云桌面名称 | PASS | owner 相对 local 分组映射为已授权桌面；原查询键不变，聊天侧栏不再显示“本地” |
| 原首页创建会话并发送首条文本 | PASS | SDK/远端 owner 确认 Conversation 与 Turn 标识，1 条用户消息、1 条助手回复，Turn completed |
| 原消息 UI 显示回复并结束运行态 | PASS | 真实 Chrome 中助手气泡显示预期测试回复，停止按钮消失，可继续输入 |
| 完整回复展开与复制 | PASS | `missing-reply-fc6/full-detail-final/control.json`：原详情面板已加载、无错误/加载/截断提示；原复制动作取得完整正文，不读写系统剪贴板；0 次消息发送 |
| 刷新后恢复原登录页 | PASS | 凭据不持久化，原登录表单恢复，无凭据写入证据 |
| 重新登录、原侧栏重开文本历史 | PASS（文本基线） | 本次没有发送，原助手气泡和完成态恢复；不以此扩大附件记录或冷置顶的侧栏验收范围 |
| 原侧栏自动显示新会话 | PASS | 新会话完成后原侧栏出现其真实 Conversation ID |
| 同一会话连续发送第二条 | PASS | 新的独立 Turn 完成，共 4 条消息、2 条助手回复；原 UI 显示第二条回复并结束运行态 |
| 原附件拖入、暂存、提交、发送及 Agent 读取 | PASS | `attachment-smoke.json`：仅发送一次，回复附件独有 marker、原助手 DOM 显示、Turn completed |
| 附件历史卡片恢复与预览 | PASS（卡片/预览） | `attachment-recovery.json`：重新打开测试会话后，原附件卡和文件标签显示；该记录 `originalSidebarOpened=false`，不证明原侧栏重开通过。`attachment-preview-smoke.json`：原预览显示附件独有 marker、无错误提示 |
| 重命名、归档、取消归档 | PASS | `conversation-actions-smoke.json`：真实 SDK 写确认、原界面标题、归档列表及返回聊天后的读回 |
| 置顶与冷侧栏重开附件会话 | PASS | `final-cold-recovery/cold-pinned-recovery.json`：新登录原首页先显示置顶 row，未直达会话路由、未用 SDK 诊断预热；点击原 row 后恢复附件卡/文件标签、助手和空闲态，canonical 附件数为 1、owner 确认 pinned |
| 冷启动归档列表与恢复 | PASS | `final-archive-recovery/cold-archive-recovery.json`：重新登录后，未预加载会话，原归档页显示自建测试会话；仅点击一次取消归档，owner 读回 archived 从 true 变为 false |
| 原停止按钮 | PASS | `cancel-smoke.json`：仅发送/取消各一次，owner Turn cancelled，原 Composer 恢复可用 |
| 原项目创建与选择 | PASS | 原项目命名弹窗 → owner 创建 → 原 Composer 选中远程项目 |
| 工作空间树、搜索和文本预览 | PASS | `workspace-smoke.json`：实际 `/files/v1` 200、原远程标识/搜索/预览正常 |
| 原产物面板 | PASS（呈现） | 原产物 tab 和列表可呈现、无加载错误；不等于所有类型保存/编辑已实测 |
| PNG / PDF 分片预览 | PASS | `workspace-preview-png.json`、`workspace-preview-pdf.json`：真实 owner Range 206 与同 session manifest 200，原图片实际渲染、PDF canvas 出现，分片读取无失败。保留真实 Content-Range 和初始 sourceVersion 校验，未伪造 CORS 响应头 |
| DOCX Office 预览 | PASS | `workspace-preview-docx.json`：真实 owner 会话 201、资源 200、原 iframe marker 显示、与父页面 origin 隔离 |
| HTML 文件预览 | PASS | `workspace-preview-html.json`：真实文件预览 200、原 iframe 显示测试 marker、与父页面隔离 |
| 浏览器下载 | helper 合同测试 PASS；实测未覆盖 | save/write 的单次临时下载 capability、字节/文件名预算及账号撤销/任意路径拒绝已测；没有真实浏览器下载结果，不标实测 PASS |
| 审批允许/拒绝、问答、自动决策 | 合同测试 PASS；实测未覆盖 | 两次真实任务均 completed，但 Agent 未产生审批/问题/自动决策；没有发生放行/拒绝，不标真实 PASS |
| 54 个封闭云动作与原云页面读取 | 合同测试 PASS；8 页只读验证 PASS | `cloud-pages-isolated/finalbuild1643/cloud-pages-summary.json`：8 个原页面、15 次 HTTP / 11 种 action 均 200，无浏览器或业务错误，未提交写操作；10 种 action 的 payload schema 已核对。企业应用页无 fixture，仅验证入口；不代表 54 个动作全部实测 |
| 企业用量、积分统计与趋势 | PASS | `usage-final/cloud-pages.json`：原企业用量页触发 3 个实际查询，均 HTTP 200、业务成功且数据结构符合原消费者；该页浏览器错误为 0，无写操作 |
| 个人版用量 | 未支持 | 同一报告的个人用量页有 2 个查询错误；缺少独立 SessionToken，请求在本地明确拒绝，未调用个人账单后端 |
| 群成员修改、子 owner 产物保存与布局写入 | 合同测试 PASS；实测未覆盖 | 正式 SDK 方法及原消费者 fixture 覆盖；没有真实账号下的群成员修改、子 owner 产物保存或布局写入证据 |

48 个静态页面入口逐个导航，均能呈现；这是入口检查，不代表其下每种业务操作已通过。登录页另测 390px 和两步交互，未登录检查无外部请求、异常或密码提交。三个动态资源路由必须依实际资源另测。

真实操作使用用户明确授权的测试账号；凭据不写入源码、运行包、命令参数、日志或验收记录。失败的未知写入不自动重试。测试创建的会话保留在测试账号中。

## 构建与来源

固定版本见 upstream.lock.json。Shell 和 SDK 基线共 3,214 个文件通过哈希验证；SDK 扩展只在独立派生目录中生成，原 SDK 的 419 个文件保持不变。SDK 兼容扩展及构建清单记录实际生成版本和哈希，不跟踪上游未提交修改。

末轮 26 个测试文件、407 项测试通过，完整 TypeScript 和生产构建通过；此前未变 Node 预览桥的 6 项真实 HTTP 测试继续复用。固定 3,214 个上游文件和 419 个 SDK 基线校验通过。独立代码审查已复核新增重定向、审批恢复、附件 canonical、预览版本证明、冷 owner 索引、用量接口路由、聚合读取预算、消息准入失败证明、创建后就绪等待及完整消息详情；最终代码/文档审查结论与交付包证据由源码工程的 TASK.md 统一记录。本文件不把 fixture 通过当作真实业务操作通过。

## 实际边界

所有原页面入口保留。Cron/Sense 图谱缺正式 SDK owner 接口；删除会话、fork、promote 和会话上下文等缺公开 SDK 方法；本机托盘、原生插件、屏幕采集、本地 Agent 安装管理及语音等仍需对应宿主能力。未适配的操作明确报不支持，不用空数组、示例数据或第二套数据库伪造成功。文件 HTTP 合同为读取；原界面的 Gateway 编辑流程本来返回 405。

个人版用量的两个查询要求独立 SessionToken，当前 SDK 没有该凭据入口，适配层在请求前明确拒绝并返回 SESSION_TOKEN_REQUIRED；个人用量页因此仍可能显示查询失败。不以 LoginToken 或登录 SessionId 代替，也不把该页面入口呈现算作账单读取通过。

审批允许/拒绝、问答、自动决策、群成员修改、子 owner 产物保存及浏览器下载等未取得真实结果的项目仍是验收缺口。本轮不能声称“所有功能全部通过”。早期启动时未注册预览连接的 reset 403 已修为安全的幂等清理；末轮新 profile 真实登录的 runtime、console、browserLog 错误均为 0，见 `final-cold-recovery/original-home.json`。

SDK 与 Gateway 继续拥有授权、业务副本、会话/Turn 和执行事实。诊断仅含有界 ID、状态和匹配布尔值，不含消息正文或凭据。现有 Gateway pending 降级返回的空响应无法由客户端识别，单 root 会话的响应不证明全群审批完整性。

旧源的审批终态若缺少实际 selectedOptionId、resolvedAt 或 isAuto，适配器不会补造决策；已显示的待审批卡可能保留到重新加载，SDK 仍会拒绝对失效审批的响应。该兼容限制未取得真实终态事件验收。

历史 Turn 仅在同 Runtime 产品目录的唯一 Agent ID 与来源 local 环境完全匹配、且 owner 唯一关联授权桌面时进行显示投影，原来源保留在本次响应 extra；未知、跨环境或歧义记录仍保持原值，可能显示 Agent ID。没有根据当前选择、名称或 ID 后缀猜测身份。

本地运行：`node scripts/serve.mjs`，浏览器访问 `http://127.0.0.1:3016/`。要求 Node.js 20.19+；独立包不需要源码仓库、node_modules 或 Rust。刷新后重新使用原登录页登录。

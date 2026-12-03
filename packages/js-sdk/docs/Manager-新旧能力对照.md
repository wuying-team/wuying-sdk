> 历史设计记录：本文类型与路径保留当时口径；当前首版已取消 ResourceManager，附件（含草稿）使用 AttachmentManager，工作空间使用 WorkspaceManager。以根公开声明与《对外接口边界》为准。

> 状态更新（2026-10-15）：旧 OpenIM 与 Legacy/SingleAgent/Session 接口已经退役。本页相关旧接口描述只作历史对照；当前入口及云 API 迁移见 [JS OpenIM 退役与迁移](JS-OpenIM退役与迁移.md)。

# Manager 拆分与新旧能力对照

核对基线：SDK feature/gateway-im-optimzie，HEAD dfee2d3，加本任务未提交的目录调整。
本次按类拆分文件，不新增/删除业务方法，不改变请求、事件、存储、日志或权限。
方法存在只代表代码提供入口，不表示目标 Gateway/IM 已支持或真实环境已验收。

## 目录与导出

- manager/agent-manager.ts：新版 AgentManager，Runtime/Agent/模型查询与云资源。
- manager/conversation-manager.ts：新版 ConversationManager，会话、成员、消息、Turn、交互。
- manager/resource-manager.ts：新版 ResourceManager，附件与工作空间。
- manager/legacy/agent-manager.ts、conversation-manager.ts：既有实现及其直接测试。
- internal/service/business/manager-validation.ts：共享纯校验函数，不持状态。

根 Client 的 buildAgentManager、buildConversationManager、buildResourceManager 继续返回新版。
根导出的 LegacyAgentManager、LegacyConversationManager 和 Client 的 buildLegacy* 保留。
manager/index.ts 同样明确区分新版与 Legacy，旧请求类型继续从 legacy 实现导出。
buildSingleAgentManager 仍委托旧 AgentManager；并未完成新 IM 迁移。
其他 Skill/Credit/ASP Manager 保留原实现；独立 ModelManager 已退役。本次移入 legacy 不等于删掉它们。

## 对比结果

| 旧入口/能力 | 新版路径 | 判断与边界 |
| --- | --- | --- |
| Agent 列表与模型列表 | AgentManager.listAgents/listAgentModels，新增 listRuntimes/subscribeRuntimes/subscribeAgents | 已有对应能力；请求与返回按 Runtime 分区，旧云实例列表及 FOTA 元数据不是相同 DTO |
| listSessions/createSession | ConversationManager.listConversations/createConversation | 已替换为业务 Conversation；不兼容旧 GroupID/sg_ 标识 |
| dismissSession | 新版只有 archiveConversation/unarchiveConversation | 缺少等价删除/解散入口；归档不等于删除，不能以归档代替 |
| sendTextMessage | ConversationManager.sendMessage | 已有；返回受理标识，不是已完成的 OpenIM Message |
| sendTextMessageWithSync | sendMessageStream 的 accepted/result + getTurn/subscribeTurn | 执行结果等待已有；没有原同步方法签名，终态按 Turn 而不是 roundId/is_run_final |
| sendImageMessage/sendFileMessage | ResourceManager.stageAttachment + ConversationManager.sendMessage(attachmentIds) | 已有附件流程，非完整等价；Blob 方式，当前接受非空 Blob（1 字节至 10 MiB），Gateway 上传支持仍需验收，不承诺所有旧本地路径/媒体语义 |
| sendMergerMessage/sendCompositeMessage | 没有相同输入结构的新版入口 | 尚未覆盖；普通文本/附件块不等于转发合集或旧组合消息 |
| getSessionHistoryMessageList | listMessages/getMessageDetail | 已有业务历史；游标、覆盖状态和 DTO 不同，旧历史不会因此自动迁移 |
| subscribeEvent 的通用过滤订阅 | subscribeMessages/subscribeTurn/subscribeExecutionActivity 等 | 业务订阅已有；旧关键字、发送者、时间范围及任意事件过滤选项未一一迁移 |
| updateConversation | renameConversation/updateConversationConfig/setConversationConfigOption | 拆成具体操作；不能宣称所有旧更新字段都有对应能力 |
| describeCreditPackageAgents/describeCreditUsageInfo | Client.buildCreditManager | 整个 SDK 中仍保留，不依赖新 IM；调用约束不同：CreditManager 要求显式 agentType 与非空 agentIds，fillAgent 默认 true，旧入口默认空参数及 false；用量查询需显式 User/Agent 范围，Agent 范围必须给 ID |
| approveFotaUpdate/generateSceneUrl | LegacyAgentManager 的同名入口 | 新 AgentManager 尚未覆盖，FOTA/场景 URL 与 IM 迁移不是同一能力 |
| 云 Skill 安装/卸载与模型配置 | buildSkillManager；模型目录使用 AgentManager | 云 Skill 安装管理继续使用独立接口；旧云模型配置读取和 ModelManager 已移除，旧 Channel Group 模型写入入口现已移除；新版会话使用 setConversationConfigOption 的 model 选项 |
| 云电脑连接与流 | buildAspManager | 保留独立 ASP 能力，不能随 OpenIM 删除 |
| SingleAgentManager 自动找/建会、欢迎语、旧事件接口 | buildSingleAgentManager | 仍在旧链路，没有新的独立便捷封装；不能宣称已迁移 |

新版还提供群成员管理、审批/问题答复、执行活动、附件访问、同步快照状态等能力；
这些是新增能力，不能抵消上表未覆盖的旧能力。

## 后续退役条件

本次拆分本身没有能力删除。若后续删除 Legacy/OpenIM，必须先处理或明确停止支持：
删除/解散、合并/组合消息、SingleAgent 便捷接口、旧事件过滤和标识/历史迁移；
实例资料、FOTA、场景 URL 应从 Legacy 迁至明确的云 API 管理入口。
对附件、Skill/Model 配置逐项核验语义，不使用“同名”或“都有接口”作为等价证据。

本次不擅自补齐能力或模拟成功，也不执行旧数据迁移。移除旧入口属于后续公开不兼容范围。

## 源码证据与验证

代码证据：src/manager/legacy/agent-manager.ts、legacy/conversation-manager.ts；
src/manager/{agent,conversation,resource}-manager.ts；src/model/business.ts；
src/client.ts；src/manager/{credit,skill,model,asp,single-agent}-manager.ts。

验证包括类型检查、完整离线源码测试、Node CJS/ESM 与浏览器隔离构建、类型声明及根入口冒烟。
本地测试不等于对比表中所有功能的真实服务端验收。现有低频日志保持，无新增采集。

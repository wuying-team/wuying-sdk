# 首版对外 API 边界

客户入口为 WuyingClient、ClientOptions 的 AK/SK / 用户态配置和领域 Manager。本次首版不保留独立 CloudClient/doRPC、AuthApi、IM Admin 和会话中的管理扩展别名。管理员业务能力（create/wait/getAuthCode 及桌面操作）保留。

- internal.admin 拥有内部 IM 管理身份、目录、群历史、原始投递、订阅及游标合同，不与普通用户身份或 AK/SK 管理员权限混用。
- internal.cloudapi 拥有 POP 签名传输；内部构造注入和区域端点调用用于根 Client 装配，不是新增客户入口。
- IMCredentials 与根 Client 的手动刷新入口是内部能力。根 Client 的 getIMCredentials/refreshLogin 为包内方法；自动续期沿用原认证 owner、取消、关闭、脱敏及失败语义。
- Java 的 internal 命名空间和使用 internal 类型的装配方法不属于支持的客户声明/文档。TypeScript @internal 方法从交付声明中剔除，SDK 自带 CLI 仍可使用内部预检，不复制认证状态或刷新策略。

内部命名空间是支持合同边界，不代替服务端鉴权。HTTP/RPC 请求、IM 消息协议及服务端权限没有删除或放宽。SDK 源码首版公开面调整不承诺旧低层 Java 包路径或 TS 根导出的源码兼容；底层实现与单元/模拟测试保留。


会话同步和 Transport 的跨语言收敛以[首版对客边界](../../../docs/design/对外接口边界.md)为准；Java 的 internal.transport 和 Manager 私有同步方法不属于客户声明。

## 旧 Channel Group 模型写入接口移除（2026-11-17）

`setChannelGroupModel` 及其请求、结果类型和移动桥入口已删除，不保留兼容别名。新版会话模型切换使用 `ConversationManager.setConversationConfigOption` 的 `model` 选项；成员模型通过成员配置接口设置。

## 旧云模型配置读取入口移除（2026-11-17）

`getAgentInstanceModelConfig`、专用请求及 ModelConfig/Provider/LLM/价格 DTO 已删除；不再导出独立 ModelManager 或 buildModelManager 工厂，也不保留移动桥兼容入口。模型目录使用 AgentManager.listAgentModels 或 getAgentModelCatalog；默认模型按目录返回的 defaultModelId 读取。会话和成员模型选择继续使用各自的配置接口。云端模板、价格和旧 Channel Session 模型配置不再作为本 SDK 的对客能力。

## Agent 目录入口（2026-11-17）

查询可调用的 Agent 统一使用 `AgentManager.listAgents`（Go：`ListAgents`），按 Runtime 返回分页目录。`listAgentProducts` 及专用 ProductCatalog/ProductPage（Go/Java 另含 Product）已移除，不保留兼容别名；Android/iOS 移动桥也不再接受 `agent.listAgentProducts`。内部 Agent 展示元数据与实例标识仍由原目录维护，此变更不改变 Agent 路由、可用性或会话创建规则。

## 云文件附件导入

2026-11-17：对外统一为 ResourceManager.attachCloudFile（Go：AttachCloudFile），接收 AttachCloudFileRequest：runtimeId、conversationId、UUID clientCommandId 和嵌套 CloudFileRef，返回 Attachment。旧 attachImGroupFile / getImGroupAttachmentOperation、IMGroupFileRequest / IMGroupAttachmentResult 及原生常量退出客户公开面。IM 群、operationId、schemaVersion 和回执状态留在内部适配层。

clientCommandId 仍映射到原 Gateway operationId；请求坐标、认证作用域、服务器持久回执及原 RPC 完全不变。结果未知时保留同一 UUID、Runtime/会话、文件与存储环境，由调用方再次执行 attachCloudFile；Gateway 已有的先查回执逻辑返回原附件，未完成才继续幂等导入。SDK 不增加自动重试循环，不承诺消息已发送，不通过普通命令回执伪造附件状态。仅支持当前会话关联云盘中已完成的普通文件，1..10MiB；不开放任意云盘、知识库或 URL 导入。

## 内部存储上下文读取

2026-11-17：getConversationStorageContext（Go：GetConversationStorageContext）退出对客 Manager、移动方法表和 API 文档，不保留兼容别名。底层 Gateway 只读 RPC、SDK 内部读取与解码、鉴权和绑定校验继续保留；既有附件暂存、attachCloudFile 和 prepareConversationAttachmentTarget 不变。ConversationStorageContext 作为剩余附件目标模型的共享基类/字段依赖保留，不代表仍有公开查询入口。普通附件集成无需自行读取存储上下文。

## 移除旧云实例资料更新（2026-11-19）

移除无当前业务调用的 RuntimeManager.updateAgentInstance（Go：UpdateAgentInstance）、专用请求类型及 SDK 内部云调用封装，不保留别名。Node、Go、Java、Android/iOS 同步移除；移动注册表当前为七个 Manager、94 项方法。Runtime 查询、创建/生命周期、FOTA、ASP、远程脚本和端口服务保持原合同。本次不修改服务端云 API、Gateway RPC、持久化或权限规则。

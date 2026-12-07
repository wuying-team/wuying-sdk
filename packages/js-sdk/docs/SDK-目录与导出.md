# SDK 目录与导出

应用从 `@wuying-team/wuying-sdk` 根入口导入 Client、业务模型和订阅类型，通过根 Client 获取业务 Manager。包仅声明根入口，不提供底层传输子路径。

消息查询、订阅、任务与执行过程使用 ConversationManager 和 MessageStream。流式配置仅控制是否启用业务流式更新；原始传输帧、连接、虚拟群与同步游标由内部适配器管理。普通会话读取与发送自动按需激活历史，不需要应用先调用同步方法。

当前可调用签名见 [公共 API](NodeJS-SDK-API-V3.md)，实现与宿主测试的边界见 [首版对客 API 边界](../../../docs/design/对外接口边界.md)。

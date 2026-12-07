# 远端 RPC 内部错误的操作结果

JSON-RPC completed 错误信封只证明收到回复，不能证明原写入未产生副作用。数值 error.code=-32603 或 -32005 保留 outcome=unknown；-32005 和 -32603 的结构化 error.data.code=timeout 分类为 TIMEOUT，其余 -32603 为 OUTCOME_UNKNOWN。不解析远端 message 文本。既有参数、权限、冲突等非内部拒绝映射保持；confirmed 也不单独证明 failureEffect=none。

对经过既有 mutation/CommandReceipt 路径的写入，原操作 owner 保存原调用方标识、原 wire requestId 和已记录的绑定。未知错误不得把原 pending 记录改为 failed；只读对账必须沿原请求、原响应 sender/requestId/JSON-RPC id 和当前 target 校验，不能生成新 ID 重发。稍后的原请求权威成功结果可以收敛原回执；未知或不匹配的响应不能。关闭并重开原状态库、再次使用同一 mutation 标识均不授权第二次写入。代码不改任何已有 failed 记录或旧运行结果，也不据此宣称过去的副作用已清除。普通直接 RPC 方法仅调整错误分类，不会因此获得新的持久命令回执能力。

Java 沿用 BusinessService/OperationService：RPC 内部错误成为 unknown，原 OperationService pending 记录不进入 failed；getCommandReceipt 仍只读查原 wire requestId。创建操作的回执查询按本 SDK 已保存的 runtime+clientCommandId 原范围消费；不能把其他语言的必填 conversationId 套入此处。其他操作若原记录已有会话范围，仍须匹配原范围。TIMEOUT/OUTCOME_UNKNOWN 是本语言实际 BusinessException 分类，不保证跨语言最终错误码相同。既有 BusinessException 构造器会使 TIMEOUT 的 isRetryable() 返回 true；这项通用提示不授予结果未知的 mutation 重发许可，仍只能使用原标识只读对账。

离线回归使用真实公开 WuyingClient/ConversationManager 和正常可信的 localhost TLS/WSS 对端，验证原 create 只发一次、未知回执、同 mutation 不重发、关闭并重开原数据库后原请求对账、稍后原成功结果，以及明确参数/冲突拒绝不因正文含 timeout 而改变。测试使用合成凭据和服务回复，不代表云端创建、状态持久恢复或原资源清理已通过。未修改通用生命周期、定时器、权限或 scope 门禁。

现有有界请求/错误元数据足以定位分类；本变更不新增日志、正文采集或轮询。原失败与未知结果均保留。

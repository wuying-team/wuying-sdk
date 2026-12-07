# 远端 RPC 内部错误的操作结果

JSON-RPC completed 错误信封只证明收到回复，不能证明原写入未产生副作用。数值 error.code=-32603 或 -32005 保留 outcome=unknown；-32005 和 -32603 的结构化 error.data.code=timeout 分类为 TIMEOUT，其余 -32603 为 OUTCOME_UNKNOWN。不解析远端 message 文本。既有参数、权限、冲突等非内部拒绝映射保持；confirmed 也不单独证明 failureEffect=none。

对经过既有 mutation/CommandReceipt 路径的写入，原操作 owner 保存原调用方标识、原 wire requestId 和已记录的绑定。未知错误不得把原 pending 记录改为 failed；只读对账必须沿原请求、原响应 sender/requestId/JSON-RPC id 和当前 target 校验，不能生成新 ID 重发。稍后的原请求权威成功结果可以收敛原回执；未知或不匹配的响应不能。关闭并重开原状态库、再次使用同一 mutation 标识均不授权第二次写入。代码不改任何已有 failed 记录或旧运行结果，也不据此宣称过去的副作用已清除。普通直接 RPC 方法仅调整错误分类，不会因此获得新的持久命令回执能力。

Go 的即时 RPC 解码与原请求恢复共用同一私有分类函数；恢复到相同内部错误时继续保留 pending，公开 CommandReceipt 呈 unknown。调用错误码与 Node Operations 的最终错误码不要求同名，调用方应消费本语言的实际 BusinessError/outcome。Go Manager 未传 mutation 选项时仍走既有 Service.Call；本次不为该路径创建操作记录。显式 MutationOptions 才沿用本文件验证的 Mutate/回执持久化路径。没有新增数据库、重试循环、登录 owner 或写入 permit。

离线回归使用实际 Service.Mutate 和原数据库 owner，经既有注入端口连接实际 Service.rpc 与真实 localhost control WebSocket；合成对端只提供回执。覆盖原错误分类、同一 mutation 不重发、数据库 owner 重建后原 key 查询、稍后原成功结果，以及明确拒绝不受错误正文影响。Go 这不是公开根 Client 的完整鉴权/群消息就绪 E2E，不证明云端副作用或业务字段已应用。已有生命周期、scope 与请求身份门禁不放宽。

现有有界请求/错误元数据足以定位分类；本变更不新增日志、正文采集或轮询。原失败与未知结果均保留。

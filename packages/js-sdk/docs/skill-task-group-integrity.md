# 技能写操作的任务组回执校验

`SkillManager.entInstallSkills`、`entUninstallSkills` 和 `setSkillEnabled` 在原写请求返回后，先校验响应声明的完整任务组，再等待其中的任务完成。

- 非空 `OperationTasks` 中每一行必须是对象，且 `TaskId` 必须为非空白字符串。
- 非空 `Data.TaskIds` 中每一项必须为非空白字符串。
- 显式存在且非数组的任务集合也是无效回执。
- 无效回执使原调用以 `BusinessError` 的 `PROTOCOL_ERROR`、`outcome: unknown`、`retryable: false` 结束。SDK 不重复原写操作，不轮询可见的部分任务，也不把该部分返回为整个任务组完成。

`unknown` 表示原写操作可能已经生效，不能据此自动重发。该错误不声明可用于证明整个任务组已完成的任务 ID 子集。调用方应保留原运行与资源身份，按原业务流程核查。

兼容已有的空组语义：集合缺省、`null` 或 `[]` 仍返回空结果；安装/卸载响应中的 `SkippedSkillIds` 是独立的跳过信息，不把包含无效行的非空任务组转换为空组。有效任务 ID 保留原字符串，不裁剪或重写。参数在发送前被拒绝时，仍沿用原参数校验路径。

验证使用真实本地 HTTP 服务，经公开 `SkillManager`、路由和 CloudAPI 请求路径，覆盖三个写操作、混合有效/无效行、错误容器、兼容空组、有效任务观察和发送前拒绝。每个无效回执检查只有一次原写请求、没有任务轮询。此验证不替代真实云端回归。

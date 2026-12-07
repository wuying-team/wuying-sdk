# 技能受理后的任务观察与精确兼容

`SetSkillEnabled`、`EntInstallSkills`、`EntUninstallSkills` 先提交原云操作，再通过原任务 ID
等待终态。任务查询失败、调用方取消等待或关闭 Client，不说明原操作未受理，也不取消远端操作。
本变更不重复提交原写请求，不改变原写前错误或既有写前重试策略。

## 精确只读兼容

与 Node 的 cloudapi 实现一致，只有原 `BatchGetOperationTask` 返回 HTTP 400 且结构化
`Code=Missing.TaskIds`，并且原列表非空、最多 100 项、每项非空白字符串时，才按原 ID
调用已有 `GetOperationTask`。凭据、会话、登录地域和 Context 沿用同一批次；不猜 ID、不去
空白改写 ID，不从错误文本或任意 HTTP 400 推断兼容。重复查询 ID 仅在此读取中去重并保留
首次顺序。每个实际返回项必须带与所查 ID 完全一致的 `TaskId`；缺项/其他 ID 失败，不能填造
完成状态。合并结果不制造批量 `RequestId`。其他状态/错误码仍返回原错误。

TaskPoller 的一次批次（含兼容单项查询）共享 30 秒观察预算，独立于任意单个等待者；
Stop 取消该观察并唤醒等待者，不取消云任务。启动/停止共用原生命周期锁，关闭后不重启。
观察成功会清除旧读取错误，失败则在本地等待最终失败时保留真实读取 cause。

## 受理后错误

原写已给出非空任务列表后，等待失败返回 `model.OperationTaskWaitError`：
`errors.As(err, &businessError)` 仍取得 `OUTCOME_UNKNOWN/unknown`，且 `retryable=false`；
`errors.As(err, &pending)` 后的 `pending.AcceptedTaskIDs()` 返回原受理列表的防御性副本。
SDK 内部保存私有副本，getter/JSON 投影不提供可写的原事实列表；不截断、不去重或用查询结果
替换该受理事实。`errors.Is/As` 保留原等待 cause 和最后一次真实读取错误，供受控诊断使用。
`Error()` 和 JSON 不输出 cause 的自由正文、响应 body、端点或凭据。

```go
var pending *model.OperationTaskWaitError
var failure *model.BusinessError
if errors.As(err, &pending) && errors.As(err, &failure) {
    ids := pending.AcceptedTaskIDs() // 原操作恢复坐标；不要重发安装/卸载/启停。
    _ = ids
}
```

任务列表不是操作已完成的证明。部分终态仍按原返回值提供，完整结果以真实任务状态解释。
不新增 SkillManager 的公开任务查询方法；调用方应使用产品已有恢复入口/已安装清单或交由
服务端核验原 ID。旧移动 Failure 只投影 code/outcome/traceId，未自动扩充任务坐标 ABI；
原生测试桥的可选 details 投影由其独立接入补丁负责，不能声称所有包装层都已携带坐标。

## 证据、诊断和预算

回归使用实际公开 Go Client 和真实 loopback HTTP：原写一次 → 批读精确错误 → 单读原 ID
→ 终态；另测拒绝码、无效列表、缺项/其他任务、受理后查询失败与写前拒绝分界。
这些合成验证不能把某次真实 Java HTTP 400 诊断为 `Missing.TaskIds`，真实原因须有原 code/action。

不新增日志事件、正文或采集器。若启用既有 Cloud API trace，兼容每批最多新增 100 次
单读、每次沿用现有开始/结果两条日志（最多额外 200 条）；单批总观察预算 30 秒，原轮询
间隔 2 秒。配置 DiscardLogger 时不输出这些日志；既有脱敏和留存策略不变，不声明 SLS 验收。

## 非空任务组的完整性

`EntInstallSkills`、`EntUninstallSkills` 的原响应 `OperationTasks` 非空时，每个元素必须是
含非空字符串 `TaskId` 的对象；`SetSkillEnabled` 的 `Data.TaskIds` 非空时，每项必须是非空
字符串。null 元素、缺失/null/非字符串/仅空白 ID 都属于**整个任务组**的协议错误。SDK 在原
HTTP 写响应的强类型解码或任何任务轮询之前检查原 JSON，返回
`BusinessError{Code: "PROTOCOL_ERROR", Outcome: "unknown", Retryable: false}`。这不意味着
写未发生；不能重发原安装、卸载或启停，也不把可解析的那部分 ID 作为完整恢复范围返回。

`SkippedSkillIds` 是独立字段，不能把非空组中的无效 ID 当作被跳过的技能；即使同时存在
SkippedSkillIds，非空非法组仍失败。真正的空数组、原合同允许的整个组缺省/null，以及原有
空组/跳过行为保持不变。合法 ID 原样保留，不截断、不 trim 或去重；预派发参数校验和其它
API/网络错误分类不变。只在三个技能写的服务边界保留这个精确 post-dispatch 协议错误，
不修改全局 ErrorHandler、重试策略、TaskPoller、30 秒只读兼容观察或关闭语义。

验证使用实际公开 Client/SkillManager 和 loopback HTTP，覆盖三方法的完整有效组、空组、
跳过、mixed valid+invalid 原组及输入校验；断言原写恰一次，非法组零任务读、零结果、零可用于
解除围栏的有效子集 taskIds。没有新增日志、自由正文或采集器；既有 trace/固定错误码足以区分
原写响应协议失败与后续任务读失败。本地合成证据不是产品云验。

原 JSON 字段校验覆盖 Go `encoding/json` 对这些 DTO 实际接受的大小写折叠字段名，包括
单个既有 `operationTasks`/`taskId`/`data`/`taskIds` 别名。校验不先用 map 丢掉重复字段：
同一逻辑字段（`Data`、`TaskIds`、`OperationTasks`、`TaskId`）出现多个大小写别名或重复键，
整个组按 `PROTOCOL_ERROR/unknown` 拒绝，不能依赖解码器的最后值覆盖/对象合并来选择一个
可解析子集。其余不参与这些 DTO 任务组的字段不受此检查影响。

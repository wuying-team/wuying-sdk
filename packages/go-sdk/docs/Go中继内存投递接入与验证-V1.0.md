# Go 中继内存投递接入与验证 V1.0

日期：2026-12-21。范围为 Go SDK（`github.com/aliyun/wuying-sdk-go`）内置 Relay 模块，现已与 Node/浏览器 SDK 的 `memory_wait_v1` 行为齐平。业务调用签名（`Request`、`Send`、`OnRequest`、`OnLateResponse`）保持不变，自动协商启用。

## 一、模式协商与旧服务端兼容

- SDK 默认在 `hello` 中声明 `deliveryMode: "memory_wait_v1"`，沿用 `server_once_v1` 与 `session_seq_v1` 语义。
- 仅当严格校验后的 `welcome` 回显模式、原逻辑端点、期限与恢复凭据后，才启用内存直通等待模式。
- 面对未开启该模式或拒绝扩展字段的老网关，首次握手自动回退旧协议，无需业务侧干预；鉴权失败、普通网络断开或非法 `welcome` 不作为能力降级依据。
- 网关滚版排空下发 WS `1001`（`StatusGoingAway`）时，Relay 通道同样执行 `200..3000ms` 均匀随机抖动重连，避免多实例重连风暴。

## 二、`queued` 确认语义与私有 `resumeToken` 恢复

- **`queued` 仅释放网络未确认窗口**：它表示 IM 已接管有界等待，不代表目标在线、受理或已执行。业务 `Request` 仍受调用方原始 `context`/截止时间约束，不会因 `queued`、重复 ACK 或重连而延长本地等待上限。
- **私有 `resumeToken` 跨断连恢复**：
  - 同一 Client 在短断重连期间复用原逻辑回包端点与私有 `resumeToken`，仅恢复回包端点，绝不自动重发业务请求。
  - `resumeToken` 严格保存在私有内存字段中，不会进入 `RetryEnvelope`、`*RelayError`、诊断或日志。
  - 跨模式或跨端点重试会被 fail-closed 拒绝，避免将“执行未知”转为二次执行许可。
  - 端点恢复失败时按 `REQUEST_STATE_LOST` 收口旧关联。

## 三、业务语义边界

- 持久化请求继续沿用原有链路；非持久化请求正文仅在网关 Pod 有界内存中持有，`request_get` 无法恢复已淘汰或异常退出节点的正文。
- 取消意图、取消确认与执行结果彼此独立，超时或取消不代表远端未执行。
- 与 Node/浏览器 SDK 完整语义对比可参考 [Node 中继内存投递接入与验证 V1.0](../../js-sdk/docs/Node中继内存投递接入与验证-V1.0.md)。

## 四、验证记录

- **竞态单测**：`go test -race -count=1 ./internal/integrate/agentim/internal/relay/...` 全部通过（涵盖 `memory_mode_test.go` 中的模式协商、旧网关回退、`queued` 语义、私有 `resumeToken` 恢复、脱敏与失败收口）。
- **预发 `enterprise-test0` 双向真实 SDK 闭环**：Go → JS 与 JS → Go 双向 `memory_wait_v1` 中途断连 + `resumeToken` 重连均零丢包恢复。

相关文档：[中继发送与回包等待解耦 V1](./中继发送与回包等待解耦-V1.md) · [AG 消息 256 KiB 扩容与传输优化接入指南 V1](./AG消息256KiB扩容与传输优化接入指南-V1.md)。

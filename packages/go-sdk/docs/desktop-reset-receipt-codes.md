# 重置桌面逐项受理回执

`Client.Reset` 保留原 `requestId`、每项 `desktopId` 与原始 `code`。已确认的
`Success` 和 `success` 均表示该项受理，`accepted=true`；这不是重建完成证明，
完成仍需原桌面状态观察或 `Client.Wait`。本修复不改变原方法、参数或请求次数。

只识别上述两个明确值，不从 HTTP 200、未知字符串、`SUCCESS` 或空白变体推断受理。
已存在的空 code、漏项、重复/其他桌面校验继续返回 `PROTOCOL_ERROR/unknown`；部分拒绝
保留原项 `code` 且 `accepted=false`，不能将整个响应默认为成功。

本地真实 HTTP 兼容测试覆盖用户态和 AK/SK 态，保留原始 code 与混合拒绝；不表示
真实云重置已完成，也不重新解释历史运行中 SDK 已输出的 `accepted=false`。

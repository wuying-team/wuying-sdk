# AG → 人端多会话中继（Go SDK）

> SDK 内部传输维护参考；以下包路径与示例仅供主模块内使用。应用通过根 Client/Manager 接入，见 [Go SDK 接入文档](../../../../README.md)。

状态：SDK 本地实现与测试已完成；IM 服务端的多会话功能仍在受控开关后，**不能仅凭本页在预发启用**。

使用现有的 `agmessage.Client`，无需再构造一个公开的 relay Client。先注册回复观察器，再发请求：

```go
stop, err := client.OnRelayBroadcastResponse(func(response *agmessage.RelayResponse) {
    // 一个在线人端会话对应一个 deliveryId。这里逐条处理；第一个只结束调用等待，不代表业务聚合结果。
    // response.RequestID 是原始广播请求 ID；response.DeliveryID 标识该设备的回复。
})
if err != nil { return err }
defer stop()

first, err := client.RelayBroadcastRequest(ctx, agmessage.RelayRequestOptions{
    SendOptions: agmessage.RelaySendOptions{
        TargetUserID: humanUserID,
        Data:         json.RawMessage(`{"action":"getStatus"}`),
        Persist:      true,
        AllowHistoryPull: true,
    },
})
if err != nil { return err }
_ = first.RequestID  // 第一个有效回复；status 可能是 completed 或 failed。
_ = first.DeliveryID // 后续回复仍由 OnRelayBroadcastResponse 逐条交付。
```

`RelayBroadcastRequest` 收到第一个有效回复才返回；即使这个回复的业务 `status=failed`，也表示传输上已收到回复，调用返回该 `RelayResponse`，由业务自行处理状态。IM 受理 ACK 不会让同步调用提前成功。`OnRelayBroadcastResponse` 同时交付第一个及之后每个不同 `deliveryId` 的回复；相同 delivery 的重传只通知一次。SDK 不等待所有设备、不合并业务 `data`，后续回复不改变已经返回的第一个回复。

若在 `Timeout` 内没有收到首个回复，同步调用同样结束并返回 `RESPONSE_TIMEOUT`，不会无限等待。`TimeoutPolicy=continue` 允许之后到达的回复继续进入回调；默认 `cancel` 会向尚未完成的目标发送取消意图，但不能保证已执行的业务撤销，已经产生的回复仍可能到达回调。

回调在 SDK 读消息路径上执行，应尽快把业务处理交给接入方自己的有界队列，不要在回调内做长时间阻塞操作；这不会改变 IM 对每条回复独立持久化/转发的要求。

当前 `RelayRequest` 仍是单结果接口，用于人→AI 的定向请求；不要用它处理 AI→人的多设备广播。`RelaySend` 仍是无业务回复的异步发送。

若连接断开或事件处理器未收到某个已持久化回复，凭 `first.RequestID` 和 `first.GroupID` 调用 `RelayGetHistory`，翻页筛选同一 requestId 的所有 `recordType=response` 行；每条行带独立 deliveryId。若首个回复尚未到达就超时或断线，错误中的 `RetryEnvelope.Broadcast` 保留首回复等待方式；重试必须沿用同一 requestId、issuedAt、dedupEpoch 和原始 data，不能换 ID 重放不确定请求。

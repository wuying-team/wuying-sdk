# 中继内部历史资料（旧独立 Client 接法已移除）

> 新接入方只创建 [`agmessage.Client`](AGMessage.md)；本页保留原中继实现细节供 SDK 内部维护参考，不再作为对外使用手册。

内部 `relay` 包实现人与云电脑 `agi-*` IM 用户的双向中继通信。它通过 `/relay/v1/ws` 连接 IM；普通 IM 消息、Agent IM V2 endpoint 接口及本模块根包不是这条链路的入口。人和云电脑都用自己的 IM Token 建立中继连接，连接成功后双方都能调用、接收同步请求和发送异步消息。

当前代码已内置于 `github.com/aliyun/wuying-sdk-go/internal/integrate/agentim`，不是独立模块；本文件仅供 SDK 内部维护参考，应用通过根 Client/Manager 接入。

## 1. 前置条件与地址

- Go 1.22+；调用方已经有有效的 IM Token。
- 云电脑使用自身 `agi-*` IM 用户，不借用 human Token。
- 公网或预发只使用 `wss://`。`ws://` 仅在明确开启 `AllowInsecureLoopback` 且目标为回环地址时可用于本地测试。
- 预发地址：`wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws`。普通 API 域名不作为中继 WebSocket 地址。

Token 不在 URL、HTTP 参数、业务 `Data`、日志或重试信封中。SDK 在每次连接和重连时调用 `CredentialProvider.GetCredential`，接入方负责取得及刷新 Token。IM 验签后从 claims 确定用户和平台；旧客户端若仍填写 `UserID/PlatformID`，IM 会校验它们与 Token 一致。`PeerKindHuman` / `PeerKindDesktop` 只是配对元数据，不是权限证明。

同一客户端实例可以在重连时刷新同一用户的 Token；若新 Token 属于另一用户，SDK 拒绝身份切换。请为新用户创建新客户端实例。

## 2. 完整接入示例

以下示例使用环境变量提供凭据。实际服务可以换成自己的凭据提供者，但应保留“每次重连取新快照”的行为。接收处理器要在 `Connect` 前注册。

```go
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

type envCredentials struct{}

func (envCredentials) GetCredential(ctx context.Context) (relay.Credential, error) {
	token := os.Getenv("RELAY_IM_TOKEN")
	if token == "" {
		return relay.Credential{}, errors.New("relay IM token is missing")
	}
	return relay.Credential{Token: token}, nil
}

func main() {
	cfg := relay.DefaultConfig()
	cfg.URL = "wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws"
	cfg.PeerKind = relay.PeerKindDesktop // 人侧改为 relay.PeerKindHuman

	client, err := relay.New(cfg, envCredentials{})
	if err != nil {
		panic(err)
	}
	defer client.Close()

	_, err = client.OnRequest(func(ctx context.Context, req relay.RelayRequest) (json.RawMessage, error) {
		// ctx 被取消时应尽快停止可中断的工作；业务副作用仍需自行做幂等。
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return relay.MarshalData(map[string]any{"echo": json.RawMessage(req.Data)})
	})
	if err != nil {
		panic(err)
	}
	_, err = client.OnMessage(func(ctx context.Context, msg relay.RelayMessage) error {
		fmt.Println("async requestId:", msg.RequestID)
		return nil
	})
	if err != nil {
		panic(err)
	}
	client.OnError(func(err error) { fmt.Println("relay local error:", err) })

	connectCtx, cancelConnect := context.WithTimeout(context.Background(), 10*time.Second)
	err = client.Connect(connectCtx)
	cancelConnect()
	if err != nil {
		panic(err)
	} // 收到 welcome；不代表目标已在线

	data, err := relay.MarshalData(map[string]any{"action": "getStatus"})
	if err != nil {
		panic(err)
	}
	callCtx, cancelCall := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancelCall()
	response, err := client.Request(callCtx, relay.RequestOptions{
		SendOptions: relay.SendOptions{
			TargetUserID:     os.Getenv("RELAY_TARGET_USER_ID"),
			Data:             data,
			Persist:          true,
			AllowHistoryPull: true,
		},
		Timeout:       30 * time.Second,
		TimeoutPolicy: relay.TimeoutPolicyContinue,
	})
	if err != nil {
		var relayErr *relay.RelayError
		if errors.As(err, &relayErr) {
			fmt.Println(relayErr.Code, relayErr.Acceptance, relayErr.Execution, relayErr.RequestID)
			// 若结果未知，保存 relayErr.RetryEnvelope，再用原信封恢复。
		}
		panic(err)
	}
	fmt.Println(response.Status, response.RequestID, response.GroupID, string(response.Data))

	state, err := client.GetRequest(context.Background(), response.RequestID)
	if err != nil {
		panic(err)
	}
	fmt.Println(state.Lookup, state.Acceptance, state.Execution)
	if state.Result != nil {
		fmt.Println(string(state.Result.Data))
	}

	history, err := client.GetHistory(context.Background(), relay.HistoryQuery{
		GroupID: response.GroupID, Limit: 20,
	})
	if err != nil {
		panic(err)
	}
	fmt.Println("history records:", len(history.Records), "pages:", history.Pages)
}
```

`relay.New` 只校验并构造客户端，不建立网络连接。`Connect` 收到 IM `welcome` 才成功；`Close` 幂等，但关闭后客户端不可再使用，重新接入需创建新实例。调用的 `context.Context` 只控制这次调用，不会关闭已经建立的连接。

## 3. 发送和接收

| 目的 | Go 方法 | 返回结果 |
|---|---|---|
| 同步业务 | `Request(ctx, RequestOptions)` | `*Response`，等待对端业务结果；失败返回结构化 `*RelayError` |
| 异步投递 | `Send(ctx, SendOptions)` | `*Receipt`，只证明 IM 已受理 |
| 入站同步 | `OnRequest(handler)` | 处理器返回的 JSON 成为响应 `Data` |
| 入站异步 | `OnMessage(handler)` | 处理器只影响接收端本地结果，不产生业务响应 |

异步示例：

```go
data, err := relay.MarshalData(map[string]any{"event": "refresh"})
if err != nil { return err }
receipt, err := client.Send(ctx, relay.SendOptions{
    TargetUserID: targetUserID,
    Data: data,
})
if err != nil { return err }
fmt.Println(receipt.RequestID, receipt.Acceptance, receipt.AcceptedAt)
```

`Receipt.Acceptance=accepted` 不等于目标收到或执行成功。目标离线时返回 `PEER_OFFLINE`；本端未连接时返回 `LOCAL_OFFLINE`。普通 IM 在线状态不代表中继在线。

`OnRequest`、`OnMessage` 各只允许注册一个处理器；Go 返回的取消注册函数可在不再处理入站业务时调用。处理器应根据 `RequestID` 保证自身副作用幂等。`PeerKind` 不限制方向，人和云电脑都可同时作为发送方与接收方。

## 4. Data、持久化与历史

- `Data` 是 `json.RawMessage`。缺失（`nil` 或空切片）非法；明确的 JSON `null` 用 `json.RawMessage("null")`，或 `relay.MarshalData(nil)`。布尔值、数字、空字符串和数组同样合法。
- 单次 `Data` 上限为规范化 JSON UTF-8 128 KiB（131072 字节）；完整帧上限 256 KiB。超过返回 `DATA_TOO_LARGE`。
- `Persist=false` 不产生业务历史。需要历史时同时设 `Persist=true` 和 `AllowHistoryPull=true`；只设置后者会返回 `INVALID_ARGUMENT`。
- `Request` 成功后可用 `response.GroupID` 调 `GetHistory`。Go SDK 会自动跟随 `nextCursor` 合并全部页；`HistoryPage.Pages` 是读取页数，`Records` 是完整结果。历史查询只读，不重新执行处理器。
- 只有该中继群成员可以查历史；对端离线时仍可查询。历史默认保留 7 天，请求状态默认保留 24 小时。
- 首次投递时 IM 会为这对用户建立虚拟中继群；后续双向请求复用同一 `GroupID`，接入方无需自己建群。

## 5. 超时、取消、状态查询与重试

`Config.AcceptTimeout` 默认 10 秒，限制等待 IM 受理证据；`RequestOptions.Timeout` 默认 30 秒，可设 1–120 秒。前者超时返回 `ACCEPT_TIMEOUT`，`Acceptance` 可能是 `unknown`；后者返回 `RESPONSE_TIMEOUT`，不代表业务没有执行。

`TimeoutPolicyCancel` 是默认值：未开始投递可停止，已运行处理器会收到协作取消。`TimeoutPolicyContinue` 允许处理器在调用方超时后继续执行，晚到结果可通过 `OnLateResponse` 或 `GetRequest` 观察。

```go
cancelResult, err := client.Cancel(ctx, requestID)
if err != nil { return err }
fmt.Println(cancelResult.Ack, cancelResult.Local, cancelResult.Execution)

state, err := client.GetRequest(ctx, requestID)
if err != nil { return err }
fmt.Println(state.Lookup, state.Acceptance, state.Execution, state.WaiterState)
```

`Cancel` 返回的 `requested` 是取消意图，不是执行已停止的证明。`GetRequest` 的 `unknown_or_expired` 是成功查询到的“不确定”，不能解释成“从未执行”。

调用结果不确定时，保留同一个 `RequestID`，优先查询状态；若错误带 `RetryEnvelope`，用原信封同字节重试：

```go
var relayErr *relay.RelayError
if errors.As(err, &relayErr) && relayErr.RetryEnvelope != nil {
    recovered, retryErr := client.Retry(ctx, *relayErr.RetryEnvelope)
    // sync 看 recovered.Response，async 看 recovered.Receipt。
    _, _ = recovered, retryErr
}
```

不要在结果未知时生成新 `RequestID` 重放有副作用的业务，也不要修改原信封中的 `IssuedAt`、`DedupEpoch` 或 `Data`；不同内容复用同一 ID 会得到 `REQUEST_CONFLICT`。IM 的去重不替代业务侧幂等与事务。

## 6. 错误处理与限制

所有中继操作的业务错误可通过 `errors.As(err, &relayErr)` 取得 `*relay.RelayError`。主要字段：`Code`、`Message`、`RemoteCode`、`Data`、`RequestID`、`GroupID`、`Acceptance`、`Execution`、`RetryEnvelope`。业务处理器返回普通 Go error 时，对端得到 `REMOTE_ERROR`；需要传结构化业务失败数据时可返回 `*RelayError`。

| 错误 | 解释与处理 |
|---|---|
| `UNAUTHORIZED` | 检查 Token 有效期和踢出状态；若使用旧声明字段，再检查与 Token 是否匹配 |
| `PEER_OFFLINE` | 目标没有有效中继连接；让目标 SDK 连接并收到 welcome |
| `TARGET_NOT_FOUND` | 目标 IM 用户不存在或 ID 写错 |
| `BUSY` / `STORAGE_UNAVAILABLE` | 服务端容量或依赖不可用；查看 relay readiness/Kafka worker，不能按离线处理 |
| `ACCEPT_TIMEOUT` / `CONNECTION_LOST` | 受理或执行可能未知，查询状态或保存原信封重试 |
| `RESPONSE_TIMEOUT` | 查看 timeout policy、晚到结果和请求状态 |
| `DATA_TOO_LARGE` / `INVALID_ARGUMENT` | 修正 JSON 大小或参数组合 |

不要依赖 `Message` 文案作业务判断。`Close` 后任意操作返回 `CLIENT_CLOSED`。

## 7. 预发快速验证

主模块提供 `internal/integrate/agentim/internal/relay/example` 内部诊断命令。当前预发测试 Token 存于 `~/.ag-im/client.env`（保留 0600 权限）；新版接入只需 Token。预发 `openim-msggateway:v3.6.wuying.merge.0923.6b8daa9` 已支持 token-only hello。先在一个终端启动 desktop 接收端：

```bash
cd wuying-sdk-go
set -a; source ~/.ag-im/client.env; set +a
RELAY_IM_TOKEN="$IM_V2_AGENT_GATEWAY_BOT_TOKEN" go run ./internal/integrate/agentim/internal/relay/example \
  --role desktop \
  --url wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws \
  --serve-for 5m --allow-insecure-loopback=false
```

看到 `connected` 后，在另一终端以 human Token 发送：

```bash
cd wuying-sdk-go
set -a; source ~/.ag-im/client.env; set +a
RELAY_IM_TOKEN="$IM_V2_HUMAN_TOKEN" go run ./internal/integrate/agentim/internal/relay/example \
  --role human \
  --url wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws \
  --target "$IM_V2_AGENT_GATEWAY_BOT_USER_ID" --mode sync \
  --data '{"action":"getStatus"}' --allow-insecure-loopback=false
```

反向验证时先启动 human 接收端，再由 desktop 指向 human 发送；异步将 `--mode sync` 改为 `--mode async`。2026-09-23 预发实测：两端仅提供 Token 的连接、双向同步、Go→Node 异步及 Node 侧持久化历史读回均通过；旧格式附带用户和平台声明仍可连接。完整故障、取消与边界矩阵以 IM 侧验收证据为准。

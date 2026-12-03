> 本页保留历史工程背景；当前客户接口以根 Client、业务 Manager 和首版对客边界为准。底层传输、原始流回调与显式群同步不再对外。

# SDK 目录与公开导出

本次整理基于 SDK `feature/gateway-im-optimzie` 的 `dfee2d3`。JS 只公开
`@wuying-team/wuying-sdk`，通过根 Client 构造 AgentManager、ConversationManager、
ResourceManager。不再支持 `/mindcenter`、`/ag-message` 或 `/relay` 包导入。
这些导入路径的删除属于不兼容变更，发布时需要更新消费者并说明版本边界。

```text
src/
  index.ts                         唯一公开入口
  client.ts                        唯一公开 Client
  manager/agent-manager.ts         Agent 目录、云文件与知识库
  manager/conversation-manager.ts  会话、消息、Turn 与交互
  manager/resource-manager.ts      资源与附件
  manager/runtime-manager.ts       Runtime 目录、能力与云 API（实例、FOTA、场景 URL）
  model/business.ts                新版业务 DTO
  internal/auth/                   认证与凭据
  internal/service/business/       投影、流式、交互、附件与业务编排
  internal/storage/                本地业务持久化
  internal/integrate/gateway/       Gateway 命令及生产接线
  internal/integrate/agentim/
    message/                       虚拟群消息、补拉、传输状态
    relay/                         控制中继
  internal/integrate/cloudapi/      云 API
  internal/integrate/websdk/        既有云电脑能力
```

`agmessage` 信封和 Gateway 事实转换归业务层；IM 通信层不导入 Manager 或业务投影。
各身份仍由既有凭据 owner 管理。业务 Store 和 SDK 传输 Store 保留原数据库名称、
key、checkpoint、协议字符串和恢复语义，目录变更不触发数据迁移或重新建库。
内部 `test-client.ts` 仅用于测试，不从生产入口导出。

## 接入

```ts
import { Client } from '@wuying-team/wuying-sdk';
const client = Client.create({ loginToken, sessionId, endUserId });
const agents = await client.buildAgentManager({});
const conversations = await client.buildConversationManager({});
// 按现行业务合同选择 runtime、创建会话并消费消息/流式结果。
await client.close();
```

2026-10-15：旧 OpenIM、Session/SingleAgent 与 Legacy 接口已移除，这是明确的不兼容变更。新版 Agent/Conversation/Resource 方法及其事件语义保持不变。迁移说明见 [JS-OpenIM退役与迁移](../../../../../docs/JS-OpenIM退役与迁移.md)。Go 的独立 IM 子包不在
本次目录变更范围内，Gateway 不需要依赖 JS 的业务层。

## 构建与内部验证

Node ESM/CJS/类型声明和浏览器 bundle 都只构建 `src/index.ts`。
旧构建目录可能保留过时文件，不能据文件存在判断公开 export。
发布须从干净输出目录构建，再验证 package exports 与 npm 包内容。

`npm run typecheck` 和 `npm test` 验证源码。
`npm run test:ag-message`、`test:relay`、`test:business` 验证迁移后的内部层。
`node scripts/test-ag-message-artifacts.mjs`、`test-relay-artifacts.mjs`
验证已移除子路径不能通过包 exports 访问；`test:smoke` 验证根产物。
内部低层 `.mjs` 探针导入 `.ts` 源码，使用 `tsx` 执行；浏览器协议示例通过 Vite
运行，不作为发布 SDK 的接入示例。协议与预发文档保留历史记录，不执行在线探针。

本次保留已有低频日志与关联字段，未增加正文、凭据或逐 token 日志；没有改变采集配置。
# 中继载荷配置补充（2026-10-16）

公共根 `Client` 的 `UserConfig` 新增可选 `relayMaxDataBytes`：默认 **10 MiB（10,485,760 字节）**，只允许配置 1 到 10,485,760 的整数；显式 0、负数、非整数和更大的值拒绝。示例：`new Client(loginOptions, { relayMaxDataBytes: 2 * 1024 * 1024 })`。其余登录和 Manager 接入不变，不恢复旧 `/relay` 子路径导出。

控制中继默认 `persist=false`，不写 OTS 消息历史；显式 `persist=true` 的业务载荷强限制 **1 MiB**。实际发送上限取配置和 persist 对应硬上限的较小值，按规范 JSON 的 UTF-8 字节（含引号）计算；响应的 `data` 与 `error.data` 合计计量。内部统一 Client 通过 `AgMessageOptions.relayMaxDataBytes` 透传到 `RelayOptions.maxDataBytes`，作用于本 Client 的请求、重试和 handler 结果，不改变群消息/200 KiB 历史页，也不因发送配置较小而丢弃对端合法结果。

超限返回 `DATA_TOO_LARGE`，不截断、不静默改为非落库。非落库仍保留群元数据与 Redis 请求状态；状态查询不等于历史补拉。完整帧、跨节点 HTTP、WebSocket 分片和发送队列均有独立有界预算，10 MiB 不是延迟或并发 SLA。

先更新 IM 再更新 SDK。旧 SDK 未声明扩容能力时保持旧 welcome 常量，但本身仍不支持大消息；两端收发大数据须同时使用新版本。1 MiB 落库还需核对 IM Kafka 命令预算和 Broker/主 Topic/DLQ 的封装余量，本地测试通过不代表预发已满足配置。
# 流式回放（replay_v1）接入补充（2026-10-16）

公开接入的完整示例、字段表和验收步骤见 [流式消息接入指南 v1](../../../../../docs/流式消息接入指南-v1.md)，该指南随 npm 与 ZIP 制品交付。



发送侧 `publishStream({groupId, streamId, phase:'start'|'delta'|'end', data, clientMessageId?})`：每个 (groupId, streamId) 在本机 IndexedDB（DB 版本升至 2，新增 `streams` store）原子持久化 seq 分配；seq 从 1 连续分配，`start` 必须 seq 1；上一包结果未知时禁止发新包，只能凭原 `clientMessageId` 原样重发（冻结 seq/issuedAtMs/data），确定性失败将流置为 broken（需换新 id）。**2000 包 / 8 MiB 是服务端保留窗口，不是发送上限**：长流可持续发送，超窗旧 seq 只是不再可回放；seq 上限 9007199254740991。接收侧按 (groupId, senderUserId, streamId) 内存整理，断档经 `stream_history` 有界补拉（记录为含嵌套 `stream` 的完整 delivery 帧），去重按 seq+内容哈希，`truncated` 显式上报后跳到 minSeq-1，绝不静默跳行。

上述`publishStream`及只读查询 `streamList` / `streamState` / `streamHistory`（`maxRecords≤100`）是底层消息Client维护接口，不是新增npm子路径或根Client方法；原`publish`也支持可选stream参数。同一次Client重连保留流游标；新Client不承诺完整恢复旧流。测试入口 `npm run test:ag-message`（`stream.test.ts`、`protocol.test.ts`）。注意 DB 版本升级：旧SDK不能降级打开v2数据库，升级须关闭旧标签页，不得删库处理未知发送。完整边界见 [流式能力说明](engineering-AGMessage.md#2026-10-16-可选流式传输本地实现尚未预发验收)。

`ConversationManager.sendMessageAndWait` / `MessageCompletion`：单次发送并等待权威 Turn 终态，见 [新版交互接入](../../../../../docs/JS-新版交互接入.md)。

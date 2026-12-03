# AG → IM → Node SDK 本地联调手册（Node 侧）

> **已退役（2026-10-07）**：本文依赖已删除的 AG Endpoint V2 编排脚本和 Go SDK 根包，仅供历史追溯。当前业务接入请使用 [`ag-message` 指南](AGMessage.md)；下文旧命令不可直接执行。

本文用于使用真实 IM HTTP、Node SDK 和本地 IndexedDB 假件验证：

```text
AG Outbox → IM EventLog12 → Human HTTP → Node SDK → IndexedDB → Query Repository
```

## 1. 准备

统一使用 AG 仓库提供的 `config/imv2-local-e2e.env.example`，复制为权限 `0600` 的本地文件。该文件同时供 AG 编排脚本和 Node Runner 使用，不得提交 Token：

```text
IM_V2_HTTP_BASE
IM_V2_WS_BASE
IM_V2_HUMAN_USER_ID
IM_V2_HUMAN_TOKEN
IM_V2_TEST_GROUP_ID
```

从 SDK 根目录安装依赖并构建独立 V2 package。Runner 位于根目录 `scripts/`，
需要能从根目录解析 `fake-indexeddb`；仅在子包安装依赖不足以运行 Runner：

```bash
cd wuying-sdk-nodejs
npm ci
npm install --no-save --package-lock=false fake-indexeddb@6.2.5
npm --prefix packages/agent-im-v2 run build
```

## 2. 运行跨仓脚本

从 `wuying-sdk-nodejs` 执行：

```bash
node scripts/agent-im-v2-preprod-e2e.mjs
```

也可直接从 AG 仓库按同一 Run 分阶段启动 credential server、AG、Node 三个进程：

```bash
./scripts/imv2-local-stack.sh prepare
# 在另一终端执行 prepare 输出的 run-agent-shell.sh，登录 AgentShell 并创建真实群/消息后：
./scripts/imv2-local-stack.sh capture
./scripts/imv2-local-stack.sh node
./scripts/imv2-local-stack.sh logs
./scripts/imv2-local-stack.sh verify
./scripts/imv2-local-stack.sh stop
```

`node` 会构建 `packages/agent-im-v2`，再以 `--watch` 运行本脚本。默认中文阶段摘要：
HTTP 九表数量、成员/正式消息数、连接模式、提交事件汇总和 Replica/Message 水位。
观察期间每 10 秒汇总一次事件次数、最近 commit ID 与当前水位，不逐消息刷屏；不输出
Token、正文、payload、完整 debug 对象或原始异常。错误仅显示固定说明和白名单错误码。
`logs` 同时 tail AG 与 Node 两侧文件。默认读取 `~/.ag-im/client.env`（必须为 `0600`）；
仍支持显式 env 文件参数和 `IM_V2_TEST_GROUP_ID_OVERRIDE` 覆盖目标群。
配置中的重复键、非法配置行/键会直接拒绝。摘要显示目标 groupID 和最新最多 3 个正式
messageID（新到旧），用于跨 AG/IM 定位；ID 仅接受最多 128 字符的字母、数字、
`_ . : -`，首字符必须为字母或数字，且仍经过 Token 脱敏。

```bash
# 默认保持严格九表断言；仅所有原有断言通过才输出 NINE_TABLE_PASS
node scripts/agent-im-v2-preprod-e2e.mjs --watch
# 新群只有普通文本时，显式选择基础观察
node scripts/agent-im-v2-preprod-e2e.mjs --basic --watch
# 机器消费：每行一个脱敏 JSON 对象，包含 phase 字段
node scripts/agent-im-v2-preprod-e2e.mjs --watch --json
```

`--basic` 仅跳过“必须九表全部存在”的预检，仍校验非空 Replica、可用传输、目标群详情、
canonical 行、至少 2 个成员、至少 1 条正式消息与双游标。通过输出 `BASIC_PASS`，
**不等于九表 PASS**。正式消息计数来自最近最多 100 条查询；不打印文本内容，也不将其
解释为群历史消息总数。Node 存储使用 fake-indexeddb 内存假件，重启后重新同步。

脚本显式调用 `refreshConversation(groupID)`，将目标群注册为已打开会话，确保 HTTP
fallback 持续覆盖该群；不依赖最近 5 群，也不依赖当前实现忽略的 `refreshAll.recentLimit`。
`--json` 是精简安全事件协议，不再输出完整 SDK health/sync/debug 对象；事件用
`sdk-events.counts` 聚合，查询摘要为 `node-sdk`，持续观察为 `watch-snapshot`。
Replica 游标若为不透明字符串，仅展示 `opaque:<SHA-256前12位>`，用于比较是否变化，
不能解读为数字水位；Message change sequence 保留十进制值。

纯本地 Runner 回归（不加载真实 env、不请求预发）：

```bash
node --test scripts/agent-im-v2-preprod-e2e.test.mjs
```

脚本分两段：

1. 直接读取真实 Replica Snapshot，只打印九表数量，不打印 payload；
2. 创建 `AgentIMClient`，使用 Fake IndexedDB 运行真实 HTTP 同步，输出 health、cursor、表提交事件和查询数量。

服务端 `publicWSEnabled=false` 时，SDK 应在 Device 路由 404 后降级为 `http-only`，继续 Snapshot/Changes 与 polling；不能因 Push 未开放阻断耐久 HTTP。

2026-09-22复验补充：确认Device 404降级后，network owner不再请求未开放的
`/streams/current`，只清理本群/本成员代次的临时live行，保留terminal fence、业务表与
游标。Follower刷新不得清除共享live行；正常已注册WS重连仍执行stream recovery。
401/403/500不视为能力未开放。验收脚本按真实SDK查询类型读取
`getConversation().summary` 与消息视图的 `entry.message.messageID`。

新版IM真实存量群读取已通过：九类11实体、2成员、1条大卡片、syncState=current，
测试使用fake-indexeddb，证明Node本地存储事务和HTTP同步，不代表浏览器真IndexedDB或
公共WSS已验收。新AG群业务仍须有效MindAgent协调器；目录存在但available=false时
正常建群会拒绝，不能用历史群读取成功代替新建群端到端。

## 3. 浏览器真 IndexedDB

脚本通过后，在 Web/H5 宿主注入相同 Provider：

```ts
const client = createAgentIMClient({
  credentialProvider: {
    getUserID: () => humanUserID,
    getAccessToken: () => humanToken,
    refresh: refreshHumanToken,
  },
  endpointProvider: {
    getV2HttpURL: () => imHttpBase,
    getV2WsURL: () => imWsBase,
  },
  storage: 'indexeddb',
  networkLock: 'auto',
});

await client.connect();
```

验收：

- `getHealth().transportMode` 为 `http-only` 或 `websocket`；
- `listConversations()` 含测试群；
- `listConversationMessages()` 返回 Agent 大卡片；
- `listConversationMembers()` 返回 Human 与 Agent；
- `debugSnapshot()` 的 Group/Message/Replica cursor 与 IM high-water 一致；
- IndexedDB 九表和 cursor 同事务提交；
- 输出、日志、IndexedDB 不包含 Token/ticket。

## 4. 历史预发证据（2026-09-21，已由 09-22 复验更新）

以下记录保留当时的故障背景，不表示当前阻断。第 2 节的 2026-09-22 新版 IM 存量群
复验已通过九类 11 实体、2 成员、1 条大卡片与 Node HTTP 同步，替代本节的 wire 阻断
结论；该复验仍不代表新建群全链、浏览器真 IndexedDB 或公共 WSS 已通过。

- IM `e6b4da8` 已部署；
- Group `3881878083` 的九表 admission、Kafka、Materializer、Replica HTTP 已 PASS；
- Child Message History/Changes 已 PASS；
- Node HTTP-only 首次运行发现并修复 Device 404 不降级问题；当时全量 `verify` 为 23 个测试文件、397 项测试 PASS；
- 当时的下一阻断是跨仓九表 wire：IM 返回 AG raw `payload_json`，Node decoder 要求归一化 payload（首次命中 `conversation.row_kind` 缺失）。

当时 wire 未统一时，真实脚本表现为：raw HTTP preflight 显示九表齐全，Node 阶段以
`UNSUPPORTED_SCHEMA` fail closed。若旧版部署再次出现该错误，仍需按合同不一致处理；
不得把 fake fixture 测试写成真实全链 PASS。

## 5. 故障定位

| 错误 | 含义 |
|---|---|
| 401 | Human Token 无效、Redis 状态非 Normal 或 UserID 不匹配 |
| 403 | Human 不是当前 WorkingGroup 成员 |
| Device 404 后 Client 退出 | SDK 未包含 HTTP-only 降级修复 |
| `UNSUPPORTED_SCHEMA payload_json.*` | IM 与 Node 九表公共 payload 合同不一致 |
| Message hydration 500 | Child Message 使用了错误的成员 Root 锚点，IM 需包含 `d1b3c24` |
| cursor 不推进 | 检查 Snapshot staging、Changes、membership generation 与事务提交 |

## 本地 mock IM 实验入口（2026-09-22）

与本文远端 IM 流程分开：新建的本地中继/SDK Demo 见 `examples/local-relay/README.md`（历史实验目录现未保留）。2026-09-23 重试后 AG 已成功启动，SDK与Shell stdio两条真实协议闭环通过；浏览器流式展示仍因证书不受信任未验收。请以该目录 VALIDATION.md 的最新记录为准。

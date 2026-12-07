# Relay 工作台（实验 Demo）

这是旧 `multi-agent-workflow.html` 的独立中继迁移页面。直接初始化 Web SDK 的
`RelayClient`，Agent/会话业务调用封装在 Demo 专用 `GatewayRelayDemoClient`。
不加载 OpenIM/WASM、不写 IndexedDB、不调用旧 IM 建群 API，不修改旧页面。
这不是已发布的 ConversationManager 新接口，也没有把旧 V2 group facade 改为其他语义。

## 启动

在 `wuying-sdk-nodejs` 下先安装仓库依赖，然后：

```sh
./node_modules/.bin/vite . --host 127.0.0.1 --port 3011 --strictPort
```

低层 Demo 直接导入内部 TypeScript 源码，必须通过 Vite 转译；不能使用静态 HTTP 服务或 npm 子包。

打开 `http://127.0.0.1:3011/examples/relay-workflow/index.html`。
填入中继 WSS 地址、目标 AG 的中继 userId 和当前用户 IM Token。
Token 应由既有登录链路获取；本页不负责 LoginToken 换票或刷新。
Token 仅保留在连接闭包内，不进入 URL、日志、浏览器存储。过期后断开并输入新 Token。
禁止将本地凭据写入本目录。页面显示的消息/会话原文只用于当前用户查看。

## 功能与当前边界

支持 Agent 目录及 AG 返回的 enabled/available、会话分页、新建群聊、详情、重命名、
消息投影分页、发送文本和中继操作状态查询。群聊需要 AG 支持 group schemaVersion=1。
选择的具体 Agent ID 用于群成员及 coordinator；AG 保留最终路由和准入决定权。
尚不支持归档/删除、成员编辑、模型/技能、附件、审批 UI、逐 token 流式展示。
原综合页面已退役。新版业务功能见 V3 Demo，ASP 见独立 asp-manager-demo.html。
消息展示为 AG 原始投影 JSON，以保留 memberId/turnId 等字段；不猜用户或 Agent 身份。
消息必须手动刷新。收到目标事件只记录 requestId，不代表已完成可靠的事件恢复/订阅。
连接成功只证明 Relay 握手，Agent 目录查询成功才证明目标业务处理器可用。

**AG 当前没有原生 RelayClient 接线，本页面不能单独让现有 AG 自动接入中继。**
需要目标 desktop peer 实现以下实验约定后才能真实联调；缺失时明确报错，无 mock 回退。
本次没有启动 desktop peer，没有对真实 AG 执行建群或发送消息。

## 接收端约定（实验，不是 IM Server 新接口）

Relay `request.data` 是 `{jsonrpc:"2.0",id,method,params}`。
Relay 同步业务结果 data 必须是 `{jsonrpc:"2.0",id,result}` 或 `{jsonrpc:"2.0",id,error:{code}}`，
`id` 原样关联，同一请求不能同时带 result/error。Relay 受理不等于 AG 执行成功。
AG 方法、参数和原始 result 以 AG 的 `docs/api/对外接口能力文档.md` 及 stdio decoder 为准：

| 页面功能 | method | 关键 params |
|---|---|---|
| Agent 列表 | gateway.listAgents | {} |
| 会话列表 | gateway.listSessions | agentId, limit, offset |
| 创建群聊 | gateway.newSession | conversationId(UUID v4), agentId, title, schemaVersion:1, conversationMode:group, group:{coordinatorAgentId,members:[{agentId}]} |
| 会话详情 | gateway.getSession | conversationId, projectionOnly:true |
| 改名 | gateway.updateSession | conversationId, title |
| 消息列表 | gateway.listConversationMessages | conversationId, limit, cursor |
| 发送文本 | gateway.sendMessage | conversationId, prompt, idempotencyKey, clientUserMessageId |

接收端必须验证 Relay 认证后的 senderUserId 与目标桌面的授权关系，并把用户身份绑定到
AG 权限上下文；逐方法、逐会话鉴权，不允许不受信任网页任意转发 stdio 私有方法。
页面传来的 params 不能作为用户身份或可信 Host capability。不要直接开放本机 stdio 代理。
本 Demo 未实现、也未绕过上述接收端权限边界。

写请求使用 timeoutPolicy=continue、persist=false，结果未知时页面禁用后续写操作，
保留原 requestId 供 getRequest 查询。它不自动换 ID 重发。AG 消息另带持久幂等键。
断开会丢失页面内操作记录；若写入结果未知，应先保存监控中的 requestId 并在 AG 核对，
不要靠断开重连后再点创建来重试。Relay getHistory 不是会话历史来源。

## 验证

```sh
node --test examples/relay-workflow/client.test.mjs
node --check examples/relay-workflow/page.mjs
```

测试覆盖群聊合同、结果关联、业务错误、未知写入不自动重试、历史查询及损坏响应，以及旧历史游标、断开重连竞态和状态恢复的失败帧。
这些是适配层测试，不代表真实 IM → AG → Agent 端到端通过。

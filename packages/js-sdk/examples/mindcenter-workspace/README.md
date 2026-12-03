> 当前状态（2026-10-15）：旧 OpenIM、SingleAgent/Legacy 接口和 V1 单/多 Agent 页面已删除；下文提及保留旧页面的记录仅属历史。当前接入见 [迁移说明](../../docs/JS-OpenIM退役与迁移.md)。

# MindCenter 工作空间 Demo

此示例使用 `@wuying-team/wuying-sdk` 的公开 Client 和三个 Manager。仓库页面为本地测试引用同一入口的浏览器构建产物，业务代码不访问 RelayClient、RPC 或 IndexedDB；仅下述显式启用的本地诊断工具只读检查 IndexedDB 元数据，不参与业务查询和同步。

## 启动

在 wuying-sdk-nodejs 目录生成 `dist-browser/index.mjs` 后运行：

```bash
npx tsup --config examples/mindcenter-workspace/build.config.ts --minify
node examples/mindcenter-workspace/server.mjs
```

打开 http://127.0.0.1:3012/examples/mindcenter-workspace/ 。选择“连接工作空间”，默认使用已登录 AgentShell 的桌面登录态，也支持接入方传入 LoginToken/SessionId/EndUserId 或 authCode。登录辅助接口仅监听本机，检查 Host、Origin、自定义请求头与 Sec-Fetch-Site；凭据不写入网页存储或日志。正式站点应由接入方现有登录流程提供凭据，不部署本机辅助服务。切换账号或桌面退出登录时应断开并重新连接。

排查流式消息时，可打开 `http://127.0.0.1:3012/examples/mindcenter-workspace/?debugStream=1`，在 Console 查看 `[mindcenter.stream]` 当前会话明细：`at`、`stage`、`conversationId`，IM 投递的 `groupId/seq` 与 Outbox 行类型/内容预览，SDK 快照的消息状态/文字预览，以及页面渲染后的文字预览。批量帧显示总行数和末尾三行；高频阶段每秒最多打印一条，并显示该秒跳过的事件数；每页最多 240 条，单段预览最多 2400 字符。此模式会在本机开发者工具显示消息内容，不输出凭据、不持久化或上报；去掉查询参数并刷新即可关闭。

同步异常会打印 `mindcenter.ag_message` 元数据摘要，无需开启 `debugStream`：`stage` 区分连接、持久帧应用、本地存储和传输；`operation`、`groupId`、`seq`、`code`、`causeCode`、`causeReason`、`causeName` 可定位受阻的群、序号和 SDK 固定校验规则。`attempt` 是当前失败的重试次数，同一失败仅在第 1、10、50、100 次打印，整个 Client 生命周期最多 120 条。日志不含消息正文、错误正文或凭据；`apply_durable` 且 `causeCode=SYNC_NOT_READY` 表示该群帧尚无已连接的 Runtime 接收者，`causeReason=entity_version_conflict` 表示同一源归档分区内相同实体键及版本出现不同内容，`appliedSeq` 都会保持在失败帧之前。

## 可测试内容

- 登录、授权 Runtime 目录、Agent 列表。
- 创建群聊、选择会话、发送文本、查询消息/详情、停止、改名的公开接口调用。
- 控制命令经过原生中继；AG outbox 经 IM 虚拟群 `agmsg/v1` 持久消息写入浏览器 IndexedDB，再由公开查询和订阅接口读取。

2026-09-24 本地测试已在新建群中完成发送、Agent 回复、虚拟群同步及 IndexedDB 查询；详细证据见 [本地链路验收](../../docs/mindcenter-development/18-20260924本地链路验收.md)。历史的中继对象数组问题见 ai-im-service `docs/relay-nested-envelope-fix.md`。

后续完整验收步骤：连接 → 选择运行环境 → 点击新建会话 → 选择可用 Agent → 创建群聊 → 等待会话同步出现 → 发送唯一验证文本 → 核对用户消息和 Agent 回复 → 刷新重新登录核对已持久化消息。结果未确认时不要重复点击建群/发送，应先核对 AG 中是否已创建；Demo 会锁定后续写操作。

## 当前边界

设备目录显示所有返回的 Runtime，不按设备类型或连接结果过滤；当前 IM 在线状态接口待接入，统一显示状态未知。用户选择后才连接对应 AG。历史范围是 AG 保留的 outbox，不是全量历史。公开 Hub 文本帧可临时显示回复，但仍不保证逐 token 显示。资源修改、附件与审批暂禁用；部分新接线尚待当前 AG 二进制重启后验收。当前连接断开会撤销授权，需要重新连接。

内部操作回执不暴露给接入方；超时后不会自动重复写入，跨客户端重启的 AG 持久命令恢复尚待服务端合同。此示例是统一公开接口的参考页面，不代表所有接口的生产验收已完成。

## 会话同步只读诊断

右侧展开“会话同步诊断（只读）”，点击“生成本地诊断”。无需打开开发者工具。先连接并选择设备，才能取得当前用户分区和选中的 Runtime；未连接时仅显示全库分区统计，不猜测当前身份。

面板以 readonly 事务读取 `wuying-mindcenter-v2` 的 conversations/meta；不新建、升级、清空数据库，不触发 SDK 查询/补拉，不修改检查点。仅显示会话 ID、角色、删除/归档筛选判断、页面已展示标记、分区统计与前 100 个 agmsg 群/source 检查点。其他分区不展示会话明细，不展示账号、凭据、会话标题或消息正文。每次扫描最多 5000 条会话、1000 条分区元数据，超限明确标记截断；读取限时 5 秒。没有后台采样或日志上传。

规则判断用于定位，不能代替 SDK 完整投影：如候选可见但页面未显示，继续检查分页、SDK 投影及订阅错误；如新用户库缺少历史记录，检查 IM 的快照或重放。页面快照与数据库事务并非同一时点，且最近订阅可能已过期，应结合采集时间、generation、commit、同步状态判断。该面板仅为本地 Demo 工具，不是公共跨账号查询 API；数据库布局变化时需同步更新。刷新页面加载此能力后，需重新连接工作空间。

## 用户级会话列表

登录后默认显示当前用户所有已缓存运行端的会话，可通过“会话来源”切换到所选运行端；“搜索会话名称”输入后按 Enter 或移出焦点生效。列表使用 runtimeId + conversationId 去重，点击另一运行端的会话时先选择其所属运行端，所有写操作仍路由到该会话来源。账号总览只读缓存，不自动连接全部设备；旧实例历史记录被保留，不表示全量补拉已完成。诊断兼容 v2/v3：v3 展示用户分区数与来源统计，来源多份记录不等同于多份业务会话；过滤结果仅供定位，实际去重与冲突由 SDK 执行。

调试记录以 JSON 字符串打印，便于复制和自动化浏览器采集阶段时间；原有抽样、数量和正文预览上限不变。

`im.hub.first_text` 记录每条回复首次收到公开 `TEXT_MESSAGE_CONTENT` 的时间和 Run/消息/序号（最多100条回复，无正文）。用它与该回复的 `sdk.messages.snapshot`、`ui.messages.rendered` 对齐，避免把 reasoning 或控制帧当成正文首帧。

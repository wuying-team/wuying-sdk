# Go / JS 业务能力重新对齐（2026-10-20）

## 基线与交付范围

本轮以 SDK 仓库 HEAD `24b3936` 加当前 JS 工作区源码为基线，包含 JS 尚未提交的 Web 能力，
不是与已发布 npm/ZIP 制品比较。开工快照记录于本机 `/tmp/go-sdk-realignment-20261020`；
JS `src/` 清单摘要 SHA-256 为 `8db84bec1dec87d3b6df4bb1a68ad894bc13fd91d5dfccec8146046f28a26afa`。
验证时核对 JS 源码未变；未修改 JS 或开工前已有的 Go IM 连接/去重改动。
本轮不修改 Gateway、不更新其 vendor、不发布模块或制品、不执行真实 IM/桌面联调。

延续已批准的新业务 API 迁移方向，不保留旧 OpenIM / Session 调用方。Go 使用 Context、
类型化 Snapshot、SubscriptionListener/Subscription 和流句柄，方法名按 Go 导出规则表达。
`CreateConversation` 现在返回 `model.CreatedConversation`，包含嵌入的 `ConversationRef`、
协调人成员 ID 与 clientMemberKey 映射；向后续请求传递 `created.ConversationRef`。
未指定 MutationOptions 的原调用形式仍可使用；不要把客户端受理当作 Turn 执行完成。

## 方法与行为矩阵

| 范围 | Go 入口与语义 |
| --- | --- |
| 首页/产品/专家 | AgentManager.ListAgents、ListExperts、GetHostCapabilities、GetAgentModelCatalog；模型 default、provider、分组、排序、thinking 配置和输入模态；refresh 走已公开的 Gateway 查询 |
| 侧栏 | List/SubscribeConversationGroups、List/SubscribeSidebarConversations；computer/agent 分组、群/未知特殊组、搜索 OR、置顶筛选与排序；普通会话才可出现在侧栏；partial 数量不当作账号总量 |
| 会话操作 | SetConversationPinned、GetConversationHeaderMetadata、ListMemberCandidates、GetMemberSnapshot；保留工作区显示路径、定时会话禁止归档、成员职责继承/覆盖与逐字段能力；refresh roster 不伪造总数 |
| 创建会话 | workspaceId、subAgentId、thinkingLevel、每成员模型/职责/clientMemberKey；空群或群模型配置必须解析唯一可用主 Agent，不任取目录第一项 |
| 发送/Composer | ClientCommandID、InputParts、Mentions；保留文本/成员引用顺序、转义文字中的标记、只引用当前群的 active 成员；GetComposerCapabilities、SteerTurn、命令回执 |
| 执行 | List/SubscribeActiveExecutions、CancelExecution；执行 ID / revision 来自 owner+Turn；取消前在同一 Runtime 授权代际内刷新目录并校验精确 owner、Turn、版本 |
| 历史展示 | GetMessagePresentation 的 cache/refresh 与分页；类型化过程、工具输入/结果、独立 answer/process coverage、实际 timing；只消费 Gateway 授权 span，不把未知或内部内容当公开文本 |
| 审批/问题 | RefreshPendingInteractions；最多 32 owner、每 owner 512 条，单条详情 256 KiB（随 `256k_v1` 扩容由 32 KiB 放宽）；绑定 Store pending 行、精确 Turn 与目录证明的 Agent，缺详情仍显示不可执行卡片；最大单选/文本限制与 JS 一致 |
| 草稿附件 | Stage/List/Commit/DiscardDraftAttachments、GetDraftAttachmentPreview；持久 draftId、稳定 uploadId、精确草稿归属，未配置远程上传明确报告不可用；已提交附件从只读副本验证归属，重启后不依赖本地临时上传绑定 |
| 工作区 | ListWorkspaces、CreateWorkspace；只传 opaque workspaceRef，不将显示路径当执行引用 |

名称覆盖检查对照 JS 三个 Manager 的 81 个方法（Agent 16、Conversation 50、Resource 15）。
该检查只证明入口存在，行为另由协议映射、隔离、并发、恢复与 JS 对照测试验证。
云管理 ModelManager/SkillManager 等既有入口保留；云 channel group 不是 Gateway Conversation。

## 所有权、持久化与安全

Gateway 仍拥有业务实体、执行、路由、权限与附件字节。SDK 只读副本和命令结果记录使用现有
bbolt Database：账号 + Runtime + 源安装隔离，不创建 Provider 直连或第二套路由状态。

显式 mutationId / clientCommandId 的意图先提交再发送。相同 ID + 相同输入返回原结果，
不同输入报 CONFLICT；准备附件、成员预检和主命令共用同一 single-flight。发送结果未知时不
换 ID 或重放写操作，只通过原始 RelayGetRequest 查询回执；查询校验发送机器、request ID、
JSON-RPC ID、结果类型和成员/Turn 关联。每账号最多保留 10,000 条显式命令记录，达到预算
返回 STORAGE_UNAVAILABLE，不通过清除未知记录重新允许执行。意图只存指纹、关联 ID，
结果只存最小回执；不保存 Prompt 或附件字节作为命令记录。

交互详情是有界的只读问询快照，继续使用已有交互归一化与 Store 生命周期，不写假 Store
业务行或发布假 Hub 事件；会话删除、成员移除、终态和授权变化继续禁用旧详情。
回调异常与订阅生命周期隔离；回执观察遇到终态即停止，等待采用 1 秒至 30 秒退避。
侧栏忽略仅 viewVersion 改变而内容/phase/coverage/generation 未变的重复通知。

不新增日志或 SLS 投递，沿用现有低频结构化连接/错误/关联 ID；不记录 Token、Prompt、
工具正文、模型输出或附件字节。无逐 token 日志。持久化故障在发送前失败关闭，发送后的
落盘故障保留 unknown 语义；授权代际变化不把旧结果或旧执行引用交给新 Runtime。

## 尚未开放的上游能力

与当前 JS 一致：公开技能/MCP 目录与持久选择、获权知识引用、语音、Host 插件及剪贴板等
不能因存在类型就宣称可用。能力对象带明确不支持原因；模型和成员配置的 applied 状态无
权威证明时保持 unknown。缓存历史没有完整性证明时为 partial；没有本地缓存的旧附件不
绕过授权。Workspace API 存在也不等于 Host capability 已完成协商。

## 验证与运行

```sh
go test -race -timeout 90s ./...
go vet ./...
node scripts/check-js-api-parity.mjs
node scripts/js-projection-fixtures.mjs
node scripts/js-web-fixtures.mjs
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build ./...
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build ./...
```

Node 检查只读取相邻 JS 源码；两个 fixture 脚本仅在显式 `--update` 时修改 Go-owned golden。
新增回归验证账号隔离、持久结果与重开 Service、single-flight、未知回执查询、写前落盘、
结果未知不重放、容量预算、精确取消与代际变更、交互详情恢复/撤回、已提交附件归属、
字面标记转义、职责/定时归档预检及回执终态停止。

只读接入示例：`examples/web-workflow/main.go`。从环境注入登录 tuple 和 Runtime ID，
不要打印凭据；可选提供 Conversation ID 查询执行/Composer，或 Draft ID 查询草稿。
这是可编译示例，不是已运行的真实服务探针。真实环境还需验证 Gateway/IM 版本与公开
方法白名单、远程附件上传配置、登录、双端收发、群审批、断线恢复及权限撤回。

### 最终验收记录（2026-10-20）

合同审查 **PASS**；独立代码审查 **PASS**；独立文档审查 **PASS**，无剩余阻断项。
API 名称覆盖 81/81；4 组基础投影与 14 组 Web/Hub 对照用例全部通过。
全模块 `go test -race -timeout 90s ./...`、`go vet ./...`、Linux/Windows amd64
无 CGO 构建通过。独立审查者另行复跑受影响包 race、81 API 检查、14 组 Web 对照及 vet，均通过。

审查修复了 Hub 活动的整轮脱敏、整条用户消息屏蔽、Turn/message 身份冲突检查、
TurnID fallback 与工具输入/结果投影；旧消息投影同步应用内容门禁。
JS 源码 manifest 与开工时一致。证据目录：`/tmp/go-sdk-realignment-20261020/`，
包含 `full-race.log`、初始状态、补丁和原文件归档。该目录为本机验证证据，不属于发布制品。
真实 Gateway/IM/桌面联调仍未执行；本轮没有提交、推送或发布。
不将未发布 JS 源码称为发布版本。

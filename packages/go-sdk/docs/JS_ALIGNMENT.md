> 本页保留历史工程背景；当前客户接口以根 Client、业务 Manager 和首版对客边界为准。底层传输、原始流回调与显式群同步不再对外。

# Go SDK 与 JS 统一业务合同

基线：SDK `0afc46bee5536f9bae46d14e8b939611629aac3f` 工作区的 JS 实现（包含本次开始前已有的 JS 增量）；本次不修改 JS。2026-10-15 用户明确批准 Go 破坏性升级，不保留旧调用方；Android/iOS 绑定由对应团队后续按新 API 适配。

## 所有权与范围

### CI 对齐增量（2026-12-01）

`ConversationManager.SubscribeConversation(ctx, ref, listener)` 返回
`Subscription`，投影为 `Snapshot[Conversation]`。RuntimeID 和 ConversationID 都必填。
它复用 `GetConversation(..., ReadOptions{Consistency:"refresh"})` 的认证摘要读取，
不会将旧业务副本当作服务器摘要，也不修改会话或激活原生 Agent Session。
沿用 Go 现有观察器：首次异步读取，此后响应 Service 变更信号并每 30 秒复查，
完整快照去重；错误交给 OnError，取消 Context 或 Unsubscribe 停止后续交付。
它没有复制 Node 的共享摘要缓存，也不承诺 Node 相同的推送时延或 RPC 合并策略。
摘要的可见性和 Projection 不授予执行或配置权限。

`RuntimeManager.GenerateSceneKey(ctx, &manager.GenerateSceneKeyRequest{DesktopId: id,
RegionID: region, Scene: scene})` 补齐 Node 单次签发能力。必须显式给资源地域，Scene
缺省为 AgentGateway，也可显式传端口字符串；最终可用性由服务器策略决定。
仅使用根 Client 当前用户凭据，管理员模式拒绝；LoginRegionId 来自原凭据，
资源 RegionId 独立选址，已有自定义 SalesEndpoint 规则保持不变：仅标准
`ecd.<region>.aliyuncs.com` 随资源地域换主机，`ecd-pre`、`ecd-vpc` 及其他显式端点
原样保留，调用方必须给出正确资源地域的端点；与当前 Node 的 pre/VPC 主机重写有差异。
通过同一 DesktopService/Router 与不重试的资源传输发起一次请求，返回
`model.GenerateSceneKeyResponse{RequestID, BaseURL, Key, ExpireTime}`。
BaseURL 为 HTTPS 服务地址，Key 单独返回，禁止日志、持久化或拼入 URL。
派发前非法参数/取消为 not_started；派发后传输失败或不可校验响应为 unknown，
不得自动重试签发。此方法不提供新的持久回执或凭据缓存。

两项入口已同步 Go mobile 分发及 Android/Swift 方法常量（共 96 个 mobile 入口）。
原有方法、请求字段和存储格式保持兼容。Go/Node 名称覆盖为当前 98 个共享方法；
浏览器 AspManager 不在跨语言检查范围。本地验证命令见 [贡献指南](../../../CONTRIBUTING.md#验证入口)。
本地模拟器验证不等于真实签发、移动设备原生制品或 Linux CI 验收。

Go 根 Client 拥有登录凭据和关闭生命周期。Agent/Conversation/Resource Manager 消费统一业务 Service；Gateway 适配器负责 RPC 与推送转换，Go agmessage 负责连接、收件箱和补拉。SDK 本地业务库仅为按账号/Runtime/源安装隔离的只读副本；执行、路由及权威业务实体仍属于 Gateway。不得直接调用 Provider，不能从副本形成另一套路由或执行状态。

旧 OpenIM、SingleAgent/Session、事件中心及旧移动绑定/示例从当前 Go 构建退出；不自动删除、迁移或读取旧缓存。云端 Skill/Model 等能力保留。

公开字段、能力、错误、受理/终态、分页、CAS、账号隔离与 JS 对齐；Go 使用 context、泛型快照和流句柄表达。持久化须先提交收件/业务事务，再推进对应应用游标；重复或旧版本不能覆盖新事实，同版本异内容应拒绝。结果未知不得自动换 ID 重放写操作。

## 发布边界

本次为源码开发；用户已授权提交并推送 Go SDK 源码，不发布 Go 模块或发行制品。新 IM 源码已从同级 agent-im-client-go 迁入 internal/integrate/agentim，包含传输实现、测试向量及参考文档；移除独立 go.mod/go.sum，并入 Go SDK 主模块，无本地 replace 或外置 IM module。与 JS 一样仅作为内部实现，应用只消费根 Client/Manager。不能把本地测试当作真实环境验收。

## 日志与验证

仅记录低频连接状态和结构化错误码/关联 ID，不记录登录 Token、Prompt、工具输入或消息正文。不得逐 token 写日志；本次不增加 SLS 投递。验证覆盖协议、隔离、持久化恢复、并发、受理未知和生命周期，并由独立审查者审查最终 delta。

Skill 的启停统一使用实例所属 SkillManager.SetSkillEnabled；移除 InstalledSkill.Enable/Disable 与全局回调，避免多账号共享操作 owner。分页版本使用完整可见副本摘要，覆盖不同来源推进和成员可见性变化。

## 本次验证记录（2026-10-15）

- `go test -race -timeout 60s ./...`：通过；随后新增历史附件授权/删除/跨会话测试，`go test -race -timeout 60s ./internal/business` 通过。
- `go vet ./...`：通过。
- `node scripts/js-projection-fixtures.mjs`：4 组 JS 原实现对照通过；Go 投影另校验正反输入顺序。
- `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build ./...` 与 Windows/amd64 同类构建：通过。
- 独立审查首次发现历史附件、分页版本、交互预检回执、Hub 重放确定性及 Skill 全局便利方法问题，均在当前源码中修正，最终 delta 复审单独记录。

以上仅为源码/隔离证据，未连接真实 Gateway 或 IM，不代表移动绑定与发行制品验收。

最终独立审查：代码/工程合同 **PASS**，文档读者审查 **PASS**；审查者未参与实现，并独立重跑全套 race 与 vet 均通过。破坏性影响为 **HIGH（用户已接受）**。保留上述真实环境与发行边界；提交推送授权见下方记录。

## IM 源码内置（2026-10-15）

按用户要求将原同级 `agent-im-client-go` 整体迁入 `internal/integrate/agentim/`，保留 agmessage、内部 relay/backoff/jcs/safejson、测试、协议向量、文档及内部接线示例。迁移本身只调整包路径，另修复下述 ACK 时序缺陷；不改变 wire 协议、状态 owner、持久化格式或日志；已有边界日志继续覆盖，无新增采集。该目录不再是独立模块，也不提供应用直连的公开 API。业务 Service 仍通过同一传输 Client 工作。测试需覆盖整个主模块及独立目录发行构建。

迁入后的重复压力验证发现并修复既有 response_ack 时序缺陷：ACK 可先于写入等待返回到达，原无缓冲非阻塞投递会丢失 ACK，使已完成探测继续占用回执等待。改为容量 1 的 ACK 信号通道，不改变协议、重试预算或持久化；沿用 1100 次探测的清理回归并重复执行验证。

本次内置验证：全套 `go test -race -timeout 90s ./...`、`go vet ./...` 通过；探测清理压力回归 `-race -count=10` 通过（每次 1100 请求）。只复制 Go 主模块源码及测试向量到临时独立目录后，`go test ./...` 和 Linux/Windows amd64 无 CGO 构建通过，不依赖相邻仓库目录。真实服务 opt-in 测试保持未开启。


## 源码提交范围（2026-10-15）

用户授权提交并推送本次改造。SDK 提交仅含 Go SDK、新 IM 源码内置迁移及旧 Go 文档归档标记，不包含其他任务的 JS 改动。Go SDK 自身审查和验证 PASS；Gateway 侧因 Engine 群审批测试的取消/过期竞争仍为验收 BLOCKED，不在该 SDK 提交中修改或绕过。源码推送不代表模块发布或真实环境验收。

## 重新对齐记录（2026-10-20）

10 月 15 日记录为当时基线。Gateway 的该轮改造已另行完成并推送 `b9745eb7`，
此前文中的 Gateway BLOCKED 是修复前历史状态。本轮在现有 Go 业务层补齐当前 JS 工作区
后续 Web 能力，未修改 Gateway，未覆盖开工前已有的 Go IM/JS/CLI 工作区改动。
具体 API、存储/权限/恢复语义、Go 迁移变化与验证边界以
[JS_REALIGNMENT_20261020.md](JS_REALIGNMENT_20261020.md) 为准。
本轮请求为重新对齐实现，不将以前一次源码推送授权扩展成发布模块或制品授权。

## 2026-11-06：按 Node `4d52a1a` 补齐业务能力

本轮比较基线为 `feature/gateway-im-optimzie` 的 `4d52a1a`。Agent / Conversation /
Resource 三个 Manager 现有 98 个 Node 方法均有 Go 入口；gomobile、Android Methods 和
Swift Methods 同步生成 98 个入口。名称覆盖只是入口检查，行为以对照测试和回归测试验证。
浏览器专用 ASP/DOM 渲染仍由平台 SDK 承担，不放入 Go 业务桥。

新增入口与接入方式：

| 场景 | Go 入口与边界 |
| --- | --- |
| 专家目录 | `AgentManager.GetExpertDirectory`：核对唯一主 Agent、目录/环境身份及每个 profile 的映射；`complete` 是这次目录查询的完整性，不代表历史完整 |
| 会话摘要 | `GetConversationSummary`：读取 `gateway.getSession(projectionOnly=true)` 的元数据；摘要不授予发送/配置权限。显式 Runtime 的侧栏分组/行查询走服务器索引；置顶查询使用有界 keyset |
| 离线只读历史 | `ResolveConversationRead`、`ListConversationHistory`、`SubscribeConversationHistory`：可只传 ConversationID；RuntimeID 只是授权目录中的消歧提示，不打开 AG 执行通道。通过 IM 群成员资格和代次校验访问，完整物化一个固定历史水位后分页 |
| 实时执行过程 | `SubscribeLiveProcess`：只读 reasoning/tool/progress_text/error；过程与 Store Message、Turn 终态分离。工具参数传输 END 不表示执行成功；工具 RESULT/权威详情才提供结果。需要瞬态 replay_v1 时启用 `config.StreamingConfig{Enabled:true}` |
| 消息文件 | `GetMessageFiles`：一次最多 20 条消息、每条最多 5 个文件，显式分页；不返回原始路径、URL 或额外 wire 字段 |
| 现有群文件入站 | `PrepareConversationAttachmentTarget`、`ResourceManager.AttachImGroupFile`、`GetImGroupAttachmentOperation`：先探测 Gateway 广告能力，提交已有文件坐标；operationId 用调用方 UUID，重试/查询不换 ID 或 storageEnvironment，不自行 GET/PUT 文件 |
| 问答回执 | `RespondQuestion(ctx, request, model.MutationOptions{MutationID:stableID})` 与 `GetQuestionResponseReceipt`：写前持久化意图、保留精确 owner/Turn/版本关联，未知结果只查询原 request，不重放答案。回执不保存题目或答案正文 |

就绪状态新增 `Projection.ControlReady` 和 `ReadinessDomain`。Agent/模型目录与会话群分别
判断；会话 complete 要求唯一匹配群、当前成员代次，以及 received/applied 达到 target，
其他机器或其他群的 Ready 不可代替。目录查询合并当前 Gateway 产品成员与 RuntimeData
实例元数据；目录版本倒退或同版本内容冲突不推进就绪状态。在线状态只消费 IM 的设备在线
查询，12 秒到期后为 unknown，不从 ping 成功或邻近 Runtime 推断在线/离线。

`GetMessageDetail.Complete` 与 Node 保持相同的消息详情覆盖语义，不表示分页结束。
会话群就绪的 `Projection.Coverage=complete` 只证明该就绪域已追上同步水位，不能证明旧消息
item span 完整，因此带 `ReadinessDomain` 的详情仍为 `Complete=false`；只有无就绪域且
投影覆盖为 complete 时才为 true，与本页条数、消息终态和是否还有下一页无关。
详情分页结束只检查 `NextItemCursor=nil`，继续分页使用该游标作为 `ItemCursor`。

`DescribeWyDrives` 保持 `{requestId, drives, totalSize, usedSize, capacityNotEnough}` 对象响应，
空空间列表返回 `drives: []`。与 Node 一样将服务返回的十进制整数字节字符串归一化为数值，
将 `true` / `"true"` 归一化为布尔值；空间行与汇总字段均适用，兼容 PascalCase / camelCase。

资源和生命周期预算：只读历史至多保留 4 个群，合计 64 MiB；每次加载至多 256 页/10秒，
最多 20 万记录/10 万行，未完成 chunk 保持不可宣称完整，最近两个旧展示快照可保留。
实时过程至多 4 个共享根会话，每根最多 1024 项、8 个活动 Run、约 7 MiB 内容；重复事件
元数据和分片均有预算，最后一个观察者释放即清理。详情恢复每根每分钟至多 12 次，同一
消息间隔至少 5 秒、同一恢复身份最多 3 次，已验证的内容不因周期 tick 自行重查。
共享只读 RPC 至多 32 个进行中查询、每个最多 128 个等待者；取消调用方只停止其等待。
不新增持久数据库、路由所有者或正文日志，不写逐 token/delta 日志。

验证入口：

```sh
node scripts/check-js-api-parity.mjs
node scripts/js-node-alignment-fixtures.mjs
node scripts/js-web-fixtures.mjs
node scripts/js-projection-fixtures.mjs
go test -race -p 1 -timeout 120s ./...
go vet ./...
go run ./scripts/generate-mobile
```

`js-node-alignment-fixtures.mjs` 直接运行相邻 Node 源码；`--update` 只更新 Go-owned golden，
不会改 Node 实现。对照涵盖附件/文件白名单、存储状态、摘要权限、专家完整性、就绪域、
实时过程、工具参数与思考 content 数组。回归另覆盖只读历史隔离/撤权/坏页、问答跨实例
恢复与未知结果不重放、共享读取取消、观察者隔离、预算和生命周期。

这些源码/模拟器验证不等于真实 Gateway/IM 业务验收；真实账号双端收发、群审批、附件
传输和移动端真实页面生命周期仍需在配套环境联调。iOS XCFramework 仍需完整 Xcode。

### 本轮本机验证结果

- 入口覆盖：Agent 17、Conversation 64、Resource 17，共 98/98。
- 当前 Node 源码对照 47 组及原有 Web/投影 18 组全部通过。
- Go 全模块 race 通过；最后的业务/Manager/mobile delta 又通过 race；vet 及 Linux、Windows
  amd64 无 CGO 构建通过。纯读取示例位于 `examples/node-aligned/main.go`，已编译，未用真实账号运行。
- Java 宿主 12 项、Swift 宿主 12 项通过；Swift 是真实生成 header 类型检查和 mock engine
  合同测试，不等于 iOS 原生运行。
- 最新双 release AAR 实际构建通过，release 单测 12 项；Android11/API30 ARM64 模拟器真实
  JNI 测试 7 项通过，包含遍历全部 98 个生成方法、非法参数在 Go 本地失败。该项确认入口和
  JNI 分发，未用真实账号执行 98 项业务操作。native AAR 包含 ARM64/x86_64，实际运行仅 ARM64。
- AAR、SHA256 与源码指纹位于 Android `Artifacts/build-info.json`；这是未提交工作区快照，
  不作为已发布版本。完整 Xcode/iOS 原生制品、真机、真实 IM/桌面互通未在本轮验收。

本轮主要设备/构建记录：本机 `/tmp/wuying-go-node-parity-20261106/`；目录为临时测试证据，
不属于发布制品。未修改 Node 业务实现。移动端随后补充相同的接入示例与包装层回归；本次提交包含 Go、Android、iOS 三部分。


## 2026-11-06：补齐四个云管理 Manager

对照 `f8b6dd4` Node 源码，Skill 6、Model 2、CloudAgent 6、Credit 2 个公开方法进入 Go 移动桥，
当前七个 Manager 共 114 个入口。原 Go builders 保持实例作用域；移动 JSON 在 DTO 边界使用
Node camelCase。补齐 Skill provider/platform 透传、专用 Credit 默认值/校验、CloudAgent
名称或 ID 过滤、状态投影、多 Feature 场景 URL、自定义地域 endpoint 行为。

具体公开行为、迁移注意和平台差异以 [云管理接入](CLOUD_MANAGERS.md) 为准。Go 原有
snake_case JSON 标签保留，Credit 显式 false 使用 FillAgentSet；云管理不接受 Gateway
Conversation ID，也不建立第二套 IM 会话。验证记录见 [云管理验证](CLOUD_MANAGERS_VALIDATION.md)。
`node scripts/js-cloud-manager-parity.mjs` 直接执行当前 Node 四个 Manager 的行为断言；
`check-js-api-parity.mjs` 现覆盖七个 Manager。此前 98 个入口的设备结果为历史记录。

## 2026-11-20：desired 模型投影的 owner 修正（候选）

`GetConversationConfig` 从已有归档派生 desired 配置。`primary`/single 会话的 desired model
只取本会话 conversation 行；成员目录中的 coordinator 即使仍带旧模型，也不能覆盖该事实，
本会话未设置模型时也不从成员推断默认值。只有已投影为 `group` 的根会话，才按原合同采用
未 removed、模型非空的 coordinator 成员选择；原 group aggregate writeVersion 保持不变。
child、child_delegated、internal 及未知/缺失角色不获得 coordinator desired-model 覆盖。

该修正只改变函数内的只读派生，不新增存储、写版本、RPC、重试、公开字段或日志。primary
writeVersion 继续由同一 conversation 的 model 与 permission preset 计算；群的版本仍属群聚合。
已接受的模型 CAS 不重发，旧真实失败结果保留。现阶段只有私有副本本地 red/green 和受影响
Go 测试，尚未安装或 fresh live；不能据此声称 Provider 已应用新模型。

## 显式草稿提交与立即发送（Go）

`AttachmentManager.CommitDraftAttachments` 成功返回的 `CommittedAttachment.AttachmentID`
是随后发送所用的正式 ID；它可以不同于 `StageDraftAttachment` 的暂存 ID。调用方不应
为等待本地 Store 同步而重新提交草稿或重发消息，也不应把暂存 ID 冒充正式提交 ID。

Go 现在与现有 Node/Java 路径一致：经过原 Runtime 控制连接认证并成功返回的显式
`gateway.commitDraftAttachments` 回执，由现有 `Service.uploads` 附件 owner 暂存。
同 Client、Runtime、installation、session、conversation 坐标匹配时，发送准备可消费该
正式回执；无需先在本地副本看见附件行。回执不写 Store、不复制附件目录或文件内容，
也不授予跨会话、跨安装或跨 session 权限。真正的 `gateway.prepareAttachmentsForTurn`
仍通过原 Gateway 执行并校验返回的正式 ID，不新增本地文件/URL兜底。

只登记完整有效的返回组：数量须与本次请求相同，正式 ID 唯一且非空，原有公开字段形状
须有效。全组校验后才更新原有上传绑定，最多 128 项；只移除本次请求中同原坐标、同草稿
的暂存绑定，不猜测批量 ID 的位置对应关系。该上限包含原暂存绑定；超过预算不部分登记。
原自动提交已经持有上传锁并拥有暂存绑定，继续走该原路径，避免重复登记或锁重入。
发送受理后的绑定释放与客户端关闭生命周期保持原行为。

远端提交失败、unknown、控制目标退役、调用上下文结束或返回组不可校验时，不登记新的
正式绑定。提交已经可能到达远端的本地校验/预算失败返回 `unknown`，保留原 SDK RPC
TraceID；不能据此推断未提交，更不能依据 retryable 提示自动重放写操作。显式草稿提交
仍沿用既有直接 RPC 路径，本改动不新增持久 CommandReceipt 或提交恢复协议。

本地回归使用实际 Service、真实副本数据库和受控 RPC 端口，复现“副本尚无附件行但正式
commit 已返回”的生产路径；验证 stage/commit/prepare/send 各一次、原 mutation 再入只读
取回结果、跨 scope 拒绝、非法/部分返回不登记、unknown 不重放及原自动提交不回归。
该证据不等于公开 Client HTTP/WS 或真实云桌面的附件验收，后者须使用正式新制品独立复测。

## 云盘区域与显式端点（Go）

云盘请求的 `RegionID` 只用于重写标准 `ecd.<region>.aliyuncs.com` 区域主机。
显式 `SalesEndpoint` 为 pre 或自定义主机时，保留其原 scheme、host、path 和 query，
不改投公开区域主机；标准区域主机替换时也保留原 URL 的路径、查询和显式端口。
空 region 沿用原配置。`ProductType`、文件/云盘 ID 和 POP 字段编码保持原样；
知识库仍使用独立 `SkillMgmtEndpoint`，不借云盘配置或新增 transport fallback。

`DeleteWyDriveFile` 在 dispatch 前的上下文取消、非法 region/端点返回 `not_started`。
已经派发后，断连、超时、无法完整解码的响应、5xx、重定向和无法确认的错误返回
`unknown`；只对结构化 4xx 中明确的 `InvalidParameter`、`MissingParameter`、
`Forbidden`、`Unauthorized`、`NOT_LOGIN` 请求/身份拒绝保留 `confirmed` 错误。
`confirmed` 仅表示观察到该错误，不等于文件缺席或零副作用证明，也不授权重放写操作。
安全且有界的原远端 RequestId 可作为 TraceID 返回，原始 body/endpoint 不进入该业务错误。
原读取错误不因此升级为写不确定性。

底层匿名 POP 请求仍只执行一次 HTTP Do；配置中的 MaxRetries 不给本方法新增写重试，
原禁止跟随重定向策略保持。此公开 delete 不提供新的 caller-id、持久回执或 SDK 去重
owner；调用方的原写围栏必须保留 unknown，并通过原资源 owner 对账，不能重新调用删除
来“确认”。HTTP 传输层对已发送请求的错误不是新的业务重试许可。

HTTP 状态、Action、Version、Endpoint 和 RawBody 由原 transport 提供，不能被响应 body
同名字段覆盖；只解码远端的 Code、Message、RequestId。这样一个 503 响应不能通过 body
内的 StatusCode=400 冒充业务确认拒绝。

回归包含真实公开 Client→AgentManager→HTTP handler 的区域参数/自定义路径查询、下载
URL读取与单次删除，以及 pre/default 主机选择、取消、超时、断流、非法 JSON、明确拒绝、
重定向和元数据覆盖负例。测试仅让配置的 loopback URL 原样通过；其他目标在网络前拒绝，
不重写请求地址。默认官方主机只观察路由目标，不声称成功访问官方服务；pre 的字面主机
选择由纯配置测试覆盖，不冒真实 pre 云验收。


## 统一工具活动快照（2026-11-22）

实时执行过程读取 Gateway 正式的
`ACTIVITY_SNAPSHOT(activityType=agent-gateway.tool-activity.v1)`，按其 `content`
里的工具调用 ID、名称与显式状态归并，缺少终态不能推断执行成功。既有 `agent-gateway.tool.v1` 快照保持原行为；未知 Activity 类型不按内容形状冒认为工具。公开可见性、授权 root、
原始执行身份、去重和预算仍由原投影校验，不增加 Provider 名称判断、业务调用、
持久状态或自动重放。

三种语言共用的规范化器输出、来源与局部验证边界见
[共享工具活动样本](../../../testdata/live-process/README.md)。本地样本通过不等于
真实云端执行回归通过，也不补写历史失败结果。


## 2026-11-23：独立 Hub 流展示入口

已由当前 Client、虚拟群/Controller、Root、成员代际与原授权副本共同验证的公开 Hub 流，也由既有业务 Service 接入其同一 Hub 展示投影。`ListExecutionActivity` 和 `SubscribeExecutionActivity` 不要求调用方另建 `SubscribeLiveProcess`；列表与观察者从相同 Service/View 读取。预览保留原生 Hub 行，由既有 Project/Hub 规则解释，不从 LiveProcess DTO、工具名或正文猜测工具事实。此暂态路径不写 Database/AppliedSeq/checkpoint，不生成命令回执，不新增 RPC、执行或重放，也不改变 Store 的执行事实权威。`Projection` 继续保留原实际就绪/partial 语义，不能因看到工具帧而宣称历史完整、操作成功或命令终态。

派生展示缓存属于原 Service，绑定同一 account State、当前 Client 与精确 Target，以及原群/Root/成员代际。每次读取仍检查当前传输与已持久化成员可见性；账号/Target/群授权变化不会复用旧展示，Client 关闭清除缓存及计时器。原持久 Hub 行到达后优先，删除与遮盖继续由既有投影规则处理。公开 Hub 的其它衍生展示沿用同一投影，不能成为 Store 行或独立持久事实。

预算为每个 Payload 最多 262144 UTF-8 字节（随 `256k_v1` 扩容由 32768 放宽）、每 Service 最多 16 个群/2048 行/8 MiB 行正文、120 秒窗口；重复原行不续期。未完成的应用分片只复用原 envelope/hash 校验规则，最多每群 16 组、合计 4 MiB 编码片段、30 秒窗口；不完整/坏 hash/越界内容不公开。预算不足时只保留有界 partial 展示，不推断不存在或成功。过期通过原变更通知让订阅重查，无网络后台轮询或正文日志。

确定性回归通过真实 agmessage current-group 受控 loopback 就绪、生产 `Service.forwardStream` 和公开 ConversationManager 列表/订阅验证原工具 Running、同 Activity 终态、退订、无 LiveProcess 依赖、原持久行收敛、授权/预算/分片/到期/关闭；本地测试不代表真实云端或完整登录验收。

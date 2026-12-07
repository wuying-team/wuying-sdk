# 使用 V3 JS Demo 测试 Go SDK

V3 Demo 现在可以在登录窗口选择 Node SDK 或 Go SDK。页面沿用原有业务操作，Go 模式通过
本机测试桥执行真实 Go SDK；不会在失败时回退到 Node SDK。切换模式需要退出后重新连接。

## 启动

要求同一仓库同时包含 `wuying-sdk-nodejs` 和 `wuying-sdk-go`，本机有 Node 18+、Go 1.22+，
Go 模块依赖可用。在 `wuying-sdk-nodejs` 目录执行：

```sh
npm run demo:v3:go
# 等价命令：
node examples/multi-agent-workflow-v3/server.mjs --go
```

浏览器打开 `http://127.0.0.1:3013/examples/multi-agent-workflow-v3/`，点击“连接工作空间”，
测试 SDK 选择 **Go SDK（本机测试桥）**，再选择已有的本机 AgentShell 登录态、AuthCode
或完整 LoginToken/SessionId/EndUserId。地域填写登录服务返回的 LoginRegionId。

首次 Go 连接会用工作区源码编译并启动测试进程；后续连接复用该宿主进程，每个浏览器连接
拥有独立 Go Client。Go 模式无需预先生成 Node 浏览器 bundle。选择 Node SDK 时仍需要
原有 `dist-browser/v3/index.mjs`；运行 `npm run build:demo:v3` 可补建，`npm run demo:v3`
会在启动前自动构建。缺少或无法加载模块时，页面显示本地 `SDK_UNAVAILABLE`，不会提示
Gateway 故障。构建方式见 [V3 README](../../js-sdk/examples/multi-agent-workflow-v3/README.md)。
默认 `npm run demo:v3` 只开放 Node 模式；也可用 `DEMO_GO_SDK=1` 显式启用测试桥。
`PORT` 可以改变页面端口，浏览器必须使用相应的 127.0.0.1 地址。停止服务器使用 Ctrl+C。

这些是本机开发用入口，不用于公网部署或作为生产远程 SDK 服务。真实登录、IM/Gateway
连接和远端写操作仍需要专用测试环境；启动页面不会自动发送消息或修改云资源。

## 调用链与所有权

```text
V3 页面 → sdk-backend / GoDemoClient → 同源 Node WebSocket 代理
        → Go demo-bridge → mobile 静态分发 → 根 Client / Manager → 原有 Service
```

测试宿主位于 `wuying-sdk-go/examples/demo-bridge`，只导入公开 mobile 入口及现有 WebSocket
依赖。它不导入 SDK internal，不执行 Gateway/Provider RPC 翻译，不持有路由、会话映射或
执行事实。Node 只管理本地进程和字节转发，不解释业务 payload。

Go 清单直接读取与编译源码同仓的 `mobile/api.json`，通过 ready 帧传给 JS；编译后的
mobile.Start 校验才是方法和请求的最终权威。当前 7 个 Manager 共 114 个入口，
测试桥不手工复制方法清单。生成器在订阅安装后调用可选 Go 宿主钩子；不会向 Java/Swift
新增事件种类或改变 Callback ABI。升级 SDK 后先运行 `go run ./scripts/generate-mobile`，再重启
Demo，使二进制与清单一致。

JS 适配器提供七个 `build*Manager`，转换普通 Promise、SubscriptionListener/原始群同步回调、异步
消息流及 Blob 附件。现有页面操作可以直接复用；页面本身没有覆盖全部 114 个接口的表单。
Node getDownloadUrl 在 JS 边界映射到 Go wire 的 agent.getDownloadURL，调用方保持 Node 拼写。
新增云管理入口和云端 ID 语义仍见 [CLOUD_MANAGERS](CLOUD_MANAGERS.md)。

每个连接使用私有随机目录，目录权限 0700，唯一数据库交给该 Go Client；浏览器不能
指定 dataPath、云 endpoint 或 AK/SK。退出、关页或连接断开会关闭该 Client，并删除该次
测试缓存；再次连接重新同步，不读取、迁移或删除正式应用缓存。

## 事件、取消和错误

wire 为本地开发协议 `wuying-demo-go-v1`，不属于 Gateway API，也不承诺对外协议兼容。
初始化只发送既有登录字段、clientId、streamingEnabled；握手返回 generated manifest。
请求携带临时关联 id、method、原 mobile envelope、timeoutMillis，以及附件时的 base64 data。
事件原样承载 result/snapshot/accepted/chunk/completed/error，Int64 字符串及投影元数据保持不变。

- 普通调用返回 Promise；MutationOptions 仍放在 options 数组，仅发送给清单支持的方法。
  Go CallOption/Node 回调函数不跨桥；上下文 signal/timeout 转换为本地等待控制，不透传自定义
  Context.traceId，诊断使用 SDK 返回的 traceId 和业务关联 ID。
- 普通观察等待第一份 snapshot，初始等待有 timeout；之后保持订阅，直到 unsubscribe、
  AbortSignal 或关闭。原始 subscribeGroupSyncStates 回调在 started 后返回句柄，不要求先有业务事件。
  started 由 Go 可选 OnSubscribed 回调产生，只有 Manager 成功安装订阅后才发送；
  初始化失败会拒绝订阅 Promise。该通知不表示群数据同步就绪。
- `unsubscribe`、AbortSignal、流迭代器 return 只停止本地等待；迟到回调被丢弃。
  流对象的 `cancel(ctx)` 使用 accepted 中的精确 Runtime/Conversation/Turn ID，显式调用
  `conversation.cancelTurn`，不把本地取消当成远端取消成功。
- accepted、chunk 和 completed 分别转换成流的 accepted Promise、异步迭代、result Promise。
  回执和业务终态仍由 SDK 判断，桥不从 UI 或传输关闭合成完成状态。
- SDK 结构化错误保留 code/outcome/retryable/traceId，不输出原始异常、凭据或请求正文。
  Go 原生本地 CANCELED 拼写在 JS 映射为 CANCELLED。断线、超时或慢消费者以 unknown 失败；
  桥不重连、不自动重发，也不比较后自动双发写操作。保留原 clientCommandId/mutationId 查回执。

## 访问与资源边界

Node 页面服务器继续只监听 127.0.0.1，并校验 Host 和精确 Origin。代理默认关闭；Go 进程
监听随机 loopback 端口，需要 Node 注入的随机代理密钥及精确 Origin，浏览器拿不到代理密钥。
不存在 CORS 通配或凭据 URL 参数；凭据不进入 argv、日志、浏览器存储或仓库。
原有读取 AgentShell 登录态的 POST/Origin/Sec-Fetch 保护保持有效。

最多 4 个浏览器连接，每个最多 64 个活动请求；Go 保留 mobile 的 1 MiB envelope 和总在途
附件 32 MiB 限制。JS 接口接受 Node 同样的 1..10 MiB Blob；base64 仅用于本地传输，完整
WS 帧至多 24 MiB。服务端待写队列最多 64 帧及 8 MiB（另有一个在写帧，字节预算包含它），
写入至多等待 5 秒；JS 流队列最多 256 项/1 MiB，溢出释放本地操作并报告错误。
未初始化连接 15 秒释放。普通调用默认 60 秒，流默认 10 分钟，显式 timeout 最大 10 分钟。
这些是测试桥资源约束，不是 SDK/真实服务吞吐承诺，不用于性能对比。

不新增业务日志、Prompt/工具/正文采集或逐 delta 日志；只有进程启动失败的低频静态提示。
移动根 Client 仍使用 DiscardLogger；业务 Run/路由/用量的日志 owner 继续由已有 SDK/Gateway
链路承担。桥保留返回的 ID 供关联，但没有验证 SLS 产生、投递或查询。

## 验证

从 Node 目录执行：

```sh
npm run test:demo-go-bridge
node --test examples/multi-agent-workflow-v3/*.test.mjs
```

从 Go 目录执行：

```sh
go test -race ./examples/demo-bridge
# 显式指定本机 Node，运行真实 Node 代理 → Go 进程 → SDK → 本地云 fixture：
WUYING_DEMO_NODE=/absolute/path/to/node go test -race -v -timeout 180s ./examples/demo-bridge -run TestNodeProxyEndToEnd
```

有现成 Chrome 和 Node 22+ 时，可从 Node 目录运行真实浏览器 smoke：

```sh
WUYING_DEMO_CHROME=/absolute/path/to/chrome node examples/multi-agent-workflow-v3/go-bridge-browser-smoke.mjs
```

浏览器 smoke 使用独立临时 profile，不读取本机浏览器登录态，合成凭据仅访问本地云 fixture；
不会创建真实账号或联系真实 IM。`WUYING_DEMO_SCREENSHOT=/absolute/path.png` 可保存页面截图。

测试桥初次实现时：V3 Demo 74 项测试、Go 全模块 race/vet、真实 Node/Go 跨进程测试以及真实 Chrome
credit 查询链路均已通过。114 个方法验证的是实际 Go wire 的非法字段预检，云 API 正常路径
验证了积分查询，订阅/流/附件转换另由适配与生命周期测试覆盖。不能据此宣称全部 114 项
真实业务操作已联调。该轮尚未验证真实账号 IM/桌面互通，未新增 AAR/XCFramework 验收。2026-11-07 的真实页面验收另见下方记录。

本轮基线 SDK HEAD 为 `f8b6dd4`，并保留开工前已审查的四 Manager 工作区改动；测试桥增量
独立记录，不吸收或重写上一轮内容。未提交、推送或发布任何服务。


测试桥初次实现的独立审查：代码/工程合同 **PASS**，文档读者 **PASS**，影响 MEDIUM。下载方法命名差异、
订阅建立时序与 Chrome 清理竞争均已关闭；生成 Java/ObjC/Go 绑定逐字节不变，Linux/Windows
amd64 无 CGO 构建通过。没有未解决的阻断项，保留上述真实账号和原生制品验收边界。


## 登录失败定位（2026-11-07）

若本机 AgentShell 登录态被云端返回 `HTTP 400 / NOT_LOGIN`，Go SDK 将其映射为
`UNAUTHENTICATED`，页面提示重新登录，并以安全的 `traceId` 保留云 RequestId。仅凭该错误
不能判定是 Agent 或模型配置问题，也不能据此断定具体过期原因。请先在 AgentShell
重新登录，再退出/重新连接 Demo；不要手改 auth.json 或换 ID 重发业务操作。

设备目录和 RuntimeData 只读请求区分认证拒绝、权限拒绝、取消/超时及暂时无法访问服务；
未知传输故障/429/5xx 使用可重试的 SYNC_NOT_READY，其他显式业务拒绝保留
BUSINESS_REJECTED。仅提供重试建议，SDK/Demo 不因此自动重发。原始云错误正文、
endpoint 和凭据不进入移动错误或页面；诊断 ID 按格式/长度白名单保留。

IM 登录换票的 LoginRegionId 来自同一 Credential，按 Node 的请求字段透传；为空时省略，
不从目标桌面或 profile 推导地域。本轮未增加持久化、账号 owner 或日志出口；现有业务
traceId 是诊断关联入口，不表示 SLS 产生/投递/查询已验收。


该修复通过三条真实 HTTP fixture 链的失败/取消矩阵、Go 全模块 race/vet、75 项 V3 测试，
并由真实 Chrome 登录表单确认 NOT_LOGIN 显示为重新登录及安全 RequestId。独立代码/合同
和文档读者审查均 PASS，影响 MEDIUM。该阶段的官方接口只读核验确认当时导入的登录态返回
NOT_LOGIN。随后用户完成重登，两项官方接口返回 200；后续真实连接及消息验证见下节，
不以该阶段的 fixture 结果代替真实登录验收。


## 2026-11-07 真实页面验收

本轮从本机 Demo 的真实 Chrome 页面分别选择 Node/Go SDK，使用本机 AgentShell 登录态，
连接授权目录中的桌面。验收只创建带 SDK 验收前缀的会话；不删除原有会话或云资源。
首条验收消息明确要求只回复验证文本、不调用工具或修改文件。会话标题可由桌面自动更新，
因此复读、重命名与归档恢复按 SDK 返回的 conversationId 定位，页面卡片也提供该 ID 的
`data-conversation-id` 属性；不以标题充当身份。Token/SessionId 不进入验收日志。

已验证 Node/Go 的登录、设备/Agent/会话加载、单聊及群聊创建、消息受理、流迭代结束、
回复持久化、断开重连、消息详情、13 项模型选项读取、严格 ask 审批配置写入及回读，
以及测试会话重命名、归档和恢复。详情读取核对了发送者成员字段与 Agent 回复终态；
`__user__` 成员的 actor 仍可为 unresolved，不为其猜造 userId。

修复缺失 Node 浏览器模块被误报为 Gateway 故障的问题：Node 启动命令预先构建 V3 模块；
直接启动且模块不存在时显示本地 `SDK_UNAVAILABLE` 与构建命令。真实 Chrome 的 404 故障注入
确认该场景不会调用云端，也不会在错误提示中暴露模块异常正文。

Go 消息详情的 complete 曾错误依赖本页条数和下一页游标，现按与 Node 相同的覆盖语义
计算。会话群追上水位不能证明历史 item span 完整；详情分页结束仍只检查 nextItemCursor。
新增回归覆盖空页、多页和“群就绪但消息 span 有缺口”，不改变外层 Projection 或发送者身份。

Go 文件空间查询还修复了服务以字符串返回容量时的解码失败：汇总和空间行按 Node 的数值、
布尔转换语义归一化，保留 `{drives:[]}`，不改请求端点和凭据来源。真实 Go 只读查询已成功
返回空空间，与 Node 一致；HTTP→mobile 回归覆盖空结果、非空 POP 及 camelCase 字段。

| 真实场景 | Node | Go |
| --- | --- | --- |
| 登录、设备/Agent/会话查询、刷新筛选 | PASS | PASS |
| 单聊创建、受理、流迭代结束、Agent 回复、历史刷新 | PASS | PASS |
| 群聊创建、发送、流迭代结束、历史刷新 | PASS | PASS |
| 重连按 ID 复读、消息详情、重命名、归档和恢复 | PASS | PASS |
| 模型选项读取、测试群 ask 配置写入与回读 | PASS | PASS |
| 账号积分只读查询 | PASS | PASS |
| 当前账号文件空间查询 | PASS（空结果） | 修复后公共 API 和页面均 PASS（空结果） |
| 停止生成并读回 cancelled | 页面 PASS | 公共 Go SDK PASS；首次页面立即取消有一次拒绝，见下文 |

停止验证以回执、流终态和独立 Turn 查询三者为证，不把关闭页面或停止本地等待当作远端取消。
Go 公共 SDK 在确认精确 Turn 为 active 后取消，三者均为 cancelled。首次页面在受理后立即
取消曾获 BUSINESS_REJECTED（请求关联 `67060eee-c79d-40b9-96a2-0998c9fda527`），当时 Turn
仍为 active；原始拒绝原因未保留，不能认定是 SDK 或 Provider 的具体缺陷。本轮未加自动
重发或生产固定延时，保留此项 WARN，不以其他成功用例抹掉这次失败。

技能与知识库未提供服务确认的云桌面/业务绑定，已验证缺参入口阻止请求；不以本机 IM Runtime ID
猜测云资源 ID。本轮仍不包含新的 Android AAR/iOS XCFramework 制品验收。

### 回归、证据与验收边界

目录刷新复测暴露一个真实调度问题：显式全量刷新每页释放目录锁，后台增量可在页间插入并
持锁等待慢历史请求。修复后显式刷新整轮持有同一目录门闩，后台仍按原预算分片；排队时
响应调用方及连接取消，获准后再检查取消并归还令牌。消息补拉及实时通知保持独立。新并发回归先证实旧实现失败，再确认修复通过；1100 群测试使用普通
夹具的 2 秒请求预算，避免与该场景无关的 80ms 预算误报，不增加生产超时。

最小复现/回归入口：

```sh
# wuying-sdk-nodejs 下
npm run build:demo:v3
node --test examples/multi-agent-workflow-v3/*.test.mjs
# wuying-sdk-go 下
go test -race -p 1 ./...
go vet -p 1 ./...
```

本机证据分别覆盖真实页面与本地 fixture：77 项 V3 自动化测试通过；真实 Chrome 模块 404
故障注入通过；消息详情、字符串容量与刷新抢占均有针对失败模式的回归测试。
真实页面最终复测确认 Node/Go 的积分读取与空文件空间结果一致，Go 消息详情 complete=false
也与 Node 一致。最终 Go 全模块 race/vet 均通过；最初两项 race 失败及首次立即取消拒绝均保留记录，未把失败输出覆盖成成功。

验收使用过原地址 3013 和隔离复测地址 3014，最后交付仍为 3013。临时 Chrome profile 及
SDK 测试缓存随关闭清理；为便于用户核对，新增测试会话保留，重命名/归档恢复只作用于本轮
测试会话。测试未删除云文件、安装或卸载技能，也未替换桌面 Provider、模型或 Gateway 二进制。
新增日志仅为测试进程的有界状态、数量、RequestId/Turn ID 与通过/失败结果，不采集真实
Prompt、工具正文或 Token；已有 SDK traceId 及中继诊断仍是关联入口，本轮未验收 SLS 投递查询。

整体验收记录为 WARN：主流程与修复回归通过，保留首次立即取消拒绝原因未定位，以及云技能/
知识库缺少真实绑定、原生 AAR/XCFramework 未重验的边界。不能将本轮结果表述为 114 个 API
全部真实联调完成。原工作区已有改动按开工基线保留；本次未提交或推送。

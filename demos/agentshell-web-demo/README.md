# AgentShell 浏览器 Demo

本工程位于无影 SDK 仓库的 `demos/agentshell-web-demo/`，直接构建固定版本的完整 AgentShell 前端。页面、路由、组件、样式、文案、AuthProvider、登录方式推荐、会话 store 和能力判断均使用原文件。底层通过浏览器 Host 和无影 SDK 实现原接口，不编译 Rust。本目录拥有 demo、浏览器适配层和 SDK 兼容扩展；不改生产 Shell 或本仓 SDK 公开源码。Gateway 分叉修复单独保留在 Gateway 仓库，尚未部署。

按用户最终确认，源码放在已有 `feature/gateway-im-optimzie` 分支工作区；迁入时该分支 HEAD 为 `e220a5601df1511de93ddeacf70d2314ffd66ba7`。Node SDK 导出仍为 `f8b6dd4f86753af3777c7eb707d33c6b4c7a4a87`，不吸收该工作区其他未提交修改。此前临时 `im` 工作区不再保留 demo 源码。迁移记录见 [MIGRATION.md](MIGRATION.md)；TASK/VALIDATION 的旧路径与证据属于历史运行记录。

2026-11-09 首次源码发布以远端 `6856410ed07cdfc229485ac72342ee307ba14194` 为集成基线，仅加入本目录的源码、测试、文档和依赖锁；不包含旧工作区其他 SDK 改动、Gateway 修复或生成产物。上游锁定版本保持不变，拉取 SDK 分支不会自动升级 demo 所用 SDK。历史记录中的“不提交、不推送”描述当时范围，此次发布已获用户明确授权。

Host 使用原 Full 产品策略与设置默认值，保留完整页面入口。实际操作仍须满足各自认证、授权、运行端能力及结果合同；原生 UI 的可见性不代替操作已实现。当前验收与剩余缺口以 [TASK.md](TASK.md) 最新记录为准。

## 启动

要求 Node.js 20.19+，推荐使用 `.nvmrc` 指定的版本。本机开发需要固定源码提交可读，以及 Shell 已安装的前端依赖。

```bash
cd demos/agentshell-web-demo
node scripts/prepare.mjs \
  --shell-repo=/path/to/agent-shell \
  --sdk-repo=../.. \
  --reuse-dependencies
npm run build
npm run start:node
# 或选择原生 SDK 后端（同一份前端）
npm run start:go
npm run start:java
```

可用 `npm start -- --sdk=go`、`npm start -- --sdk=java`，或 `DEMO_SDK_BACKEND=go npm start` 选择；默认 Node。切换前停止当前服务，再重新启动并登录。`DEMO_PORT=3020 npm run start:go` 可并行验证。页面内不增加切换控件。

Go 启动需要本机 Go 工具链；Java 首次构建需要 JDK 11（可通过 `WY_JDK11_HOME` 指定），以及 Maven Wrapper 所需的下载网络或依赖缓存。原生 SDK 固定在 `upstream.lock.json` 的 `nativeSdkCommit`，从 Git 提交导出，新增契约由 `native/` 模板生成到 `.cache/native/`；不编译或修改 SDK 工作区的脏文件。首次启动自动编译，以后校验构建指纹和缓存文件。构建失败直接退出，不自动退回 Node。

打开 [本机 demo](http://127.0.0.1:3016/)。与原本地端一样，先输入组织 ID，再输入用户名和密码。没有 AK/SK 测试入口或 demo 登录文案覆盖，不需要密钥环境变量。密码只用于当次登录，不写源码、命令参数、URL、诊断或存储。登录后刷新会恢复 SDK 连接，并保留当前页面。会话最长保留 8 小时；退出、到期、上游撤销或本机服务重启后需重新登录。登录材料由本机服务使用 AES-256-GCM 写入私有临时文件（目录 0700、文件 0600），密钥只在服务内存；浏览器仅保存 HttpOnly、SameSite=Strict、按端口区分的不透明会话 Cookie，不把令牌写入浏览器存储。退出仍使用原菜单和确认框，撤销会话并删除对应文件。正常服务退出清理目录；异常强杀可能遗留密文文件，但新服务不读取且无法解密，不提供跨服务重启恢复。

原登录表单和 AuthProvider 直接调用原命令。Node Host 按本地端固定协议执行 GetLoginToken → GetUserInfo，验证身份后把登录态交给同一个 SDK Client；Client ID 同为 `agent-shell`。SDK 拥有凭据、续期、连接、业务副本与远端授权。浏览器 Host 只持安全身份投影及 epoch；本机认证服务仅保管上述有界加密导入材料，不接管 SDK 的认证/续期，不读取桌面登录文件。

`npm run dev` 启动前端编译服务和预览资源 HTTP 桥，不提供 Node 密码接口。登录联测请使用上述 build + preview，生产启动同时装配密码接口与预览桥。服务只监听 `127.0.0.1:3016`；preview 可用 `DEMO_PORT` 调整端口。

浏览器 Host 将原生 `preview://localhost/remote/<handle>/` 地址映射为同源的受限资源路径，注册成功后才将真实 SDK 预览描述交给原页面。Node 仅保存临时 handle、随机传输令牌和有界请求队列，由当前选定的同一个 SDK Client 获取资源字节；不创建第二个 Client、不接收 SceneKey，也不接受任意远端 URL。Office iframe 保持不含 `allow-same-origin` 的 sandbox，CSP 仅允许该 handle 的资源，退出登录和释放预览均撤销传输绑定。

## 原前端与 SDK 扩展

[upstream.lock.json](upstream.lock.json) 固定 Shell、Node SDK 和原生 SDK 的 Git commit。准备脚本只导出提交内容，不吸收上游工作区的并行修改；原缓存文件通过哈希验证。完整原 `main.tsx` 和 router 运行，路由树由原 TanStack 插件生成。

原 MindCenter 名称和 PNG 在文档初始化时由 Host 注入，原品牌 reader 负责消费。显示摘要绑定固定源字节，不是机器品牌批准或原生权限。

SDK 的公开接口原先没有接受 Shell 预分配 ID。底层 [兼容扩展](sdk-compat/README.md) 暴露可选 Conversation、Turn 和用户消息 ID，仍使用原 Gateway 正式方法和幂等 owner；没有会话 ID alias 数据库。扩展同时保留 owner 的只读时间、路由元数据，并通过远端能力协商读取权威主 Agent。固定 `.cache/sdk/` 不变，派生源码在 `.cache/sdk-compat/`。

`v10` 扩展提供正式 owner 控制记录、附件、审批事件、文件/预览、产物保存和封闭云页面动作。Host 继续消费同一个 SDK Client 的公开接口，覆盖会话管理和中断后恢复，不为侧栏下载全部历史。原导出的 save/write 流程转换为浏览器下载，不提供任意本机文件写权限。真实验收和能力边界见 [VALIDATION.md](VALIDATION.md)。

封闭云动作包含原企业用量的三个只读接口。个人版用量的两个接口要求独立的真实 SessionToken，固定 SDK 尚无该凭据 owner，适配层会明确返回 `SESSION_TOKEN_REQUIRED`；不使用 LoginToken 或登录 SessionId 代替。

`npm run build/test/typecheck/dev` 会先验证并准备该 SDK overlay。未变内容无写复用；生成器有任务内缓存锁和完整暂存验证。不要修改缓存来修复接口，应改可审查的变换及测试。

升级时修改完整 commit ID、重新准备源码并运行验证。静态锚点和哈希不匹配会明确失败；不会静默跟踪上游分支。

## 验证

```bash
npm run build
npm run typecheck
npm test
npm run verify:upstream
node scripts/prepare-sdk-compat.mjs --verify
```

需要 Chrome 和 Python 浏览器依赖时：

```bash
python3 -m pip install -r scripts/requirements-browser-smoke.txt
python3 scripts/browser-smoke.py
```

普通 smoke 只验证原品牌、两步登录页面、390px 布局、异常及外部来源；不提交密码，不调用认证上游。真实登录必须显式使用 `--live-password`，通过无回显 stdin 输入一行 JSON，字段为 `loginIdentifier/endUserId/password`；不要把凭据放进命令或 shell 历史。

`--hold-after-login` 仅供人工联调：成功后临时暴露独立测试 Chrome 的调试端口，等待 stdin 的 `close` 或最多 600 秒。它不连接个人浏览器。认证响应正文不记录；目录只提取运行端数量，错误只保留闭集诊断。创建会话和发送消息的真实结果须单独记录，不把登录通过或 fixture 当作执行成功。

`scripts/chat-smoke.py --port <临时调试端口>` 在该独立浏览器通过原 UI 创建会话、只发送一次测试消息并校验 owner 终态、回复和原 UI 渲染。`--reopen-conversation <ID>` 仅通过原侧栏重开指定历史，不发送。失败和未知写入均不自动重试。

## 独立运行包

运行包需要 `dist/`、`dist-server/password-provider.cjs`，以及 `scripts/` 下的 `serve.mjs`、`native-backend-server.mjs`、`password-auth-service.mjs`、`auth-sessions.mjs` 和 `preview-resource-service.mjs`；不需要源码仓、node_modules 或 Rust。解压后执行 `node scripts/serve.mjs`，用 HTTP 访问，不要直接打开 file://。

完成构建和验收后运行 `python3 scripts/package-demo.py`，生成 `evidence/agentshell-web-demo.zip`。包内包含固定版本、SDK overlay 与每个运行文件的 SHA-256 清单、验证范围和原第三方通知，不包含浏览器 profile、开发缓存或凭据。

本机认证接口校验 loopback、Host、Origin/Fetch-Site、自定义请求头与 nonce；输入有界、单并发、限频，总预算 30 秒。固定官方上游拒绝重定向，不提供通用代理或任意 endpoint 配置。本任务不发布公网服务。

全新机器安装依赖还需网络及固定 Shell 要求的 pnpm 版本；`package-lock.json` 包含企业 registry `registry.anpm.alibaba-inc.com` 的解析地址，使用依赖锁安装需要相应网络访问条件。已安装依赖复用不代表全新网络安装验收通过。跨仓 Runtime、数据、传输与日志边界继续以 Gateway 仓库的 `docs/architecture/41-AgentShell浏览器Demo适配边界.md` 为权威，不在 SDK 复制第二份契约。

## 原生后端与验证

`native/go/` 和 `native/java/` 分别提供 SDK 契约扩展和 stdio 宿主。`scripts/native-backend-server.mjs` 仅转发有界字节；每个浏览器连接创建一个选定语言的 Client 和临时私有 SDK 库。断开后关闭 Client、删除该库。Java SDK 补齐 Runtime 租约心跳（15 秒触发、每目标 10 秒、最多 32 个目标并发且不积压），并保留原生 SDK 的连接与代际检查。附件时间按 Gateway 的 RFC3339Nano 字符串合同校验，不再误当整数。Node 继续提供原密码登录验证和浏览器预览 HTTP 入口，Go/Java 模式没有 Node 业务 Client。

```bash
npm test
npm run typecheck
node --test scripts/native-backend-server.test.mjs
node scripts/test-native.mjs --sdk=go
node scripts/test-native.mjs --sdk=java
npm run verify:upstream
```

原前端零修改的限制继续有效：远程 MCP 选择和未知回执 steer 不开放，Gateway 分叉修复部署前不开放远程分叉。其他能力以所选 SDK 的正式接口、原权限与可核实结果为准。当前真实验收详见 TASK.md / VALIDATION.md，构建通过不等于全部功能验收通过。`scripts/package-demo.py` 的便携 ZIP 固定 Node 后端；Go/Java 使用此源码工程启动。

Java 问答适配增量见 `evidence/question-reply/`：当前会话完整性、只读 pending 回填及错误显示由底层处理，原前端不改；真实应答验收与每题单值的接口边界以 TASK/VALIDATION 当前记录为准。

问答期限对齐桌面端：仍为 pending 且身份/版本有效的问答由 Gateway 判断是否接受，三 SDK 不因本地已过截止时间而拒绝；审批期限规则不变。原始期限元数据保留，原问答卡不显示本地期限。详见 VALIDATION.md 的 2026-11-09 问答期限记录。

审批展示：SDK/Host现以同一展示映射覆盖实时与恢复路径，保留原选项ID并向原组件提供本地化kind、命令/参数/范围。技术版本及整包pending记录不进入展示上下文。边界与验证见VALIDATION.md的审批展示记录。

审批详情恢复补充：公开 SDK Interaction 现在随同已授权 asked 帧传递有界 displayDetails；Host 在每次预览失效时可重新进行一次有界只读恢复，每 watch 累计最多32次。原前端继续零修改。当前用户旧审批已终结，真实pending卡现场验收尚未覆盖，详见 VALIDATION.md 顶部记录。

# 无影云电脑 — DeepSeek Harness 插件

版本 0.3.1，适配 Windows / DeepSeek Harness 0.2.2-rc.1，Node.js >=24.11。
插件源码集中在本目录，复用同仓库 `packages/cli` 和 Node SDK（`packages/js-sdk`）；不复制它们的源码。

## 能力与会话使用

插件注册七个模型工具：桌面发现、Agent 查询、会话创建、任务提交、状态查询、
限时等待及指定任务取消。模型在会话中按工具描述选择调用，无需用户手动拼 CLI 命令。
安装 CLI 本身不会注册这些工具。

DSH「插件」页向下滚动到「已安装插件」，打开「无影云电脑」配置页的「无影账号」。
支持组织账号登录、重新登录、取消、退出，或明确点击导入已有 CLI 环境登录态。
账号页显示本地保存的账号状态，不声称持续在线；工具调用时由 SDK 校验登录态。
升级插件代码需重启 DSH 一次，随后登录、退出及凭据刷新均立即生效。

自然语言示例：

> 使用无影云电脑插件，访问我明确指定的目标桌面，通过 Auto Agent 只读取主机名和
> Windows 版本。不要修改配置；等待任务 completed 后返回结果及 Conversation/Turn ID。

目标必须在本地部署允许列表中，多个 Agent 时明确选择。accepted 仅表示受理，
完成必须核对权威 Turn completed 和实际结果。本地取消等待不代表远程任务停止。

右侧栏「云电脑流化」接收桌面 ID 与地域，连接已授权的桌面。断开只关闭本地画面，
不关机、不取消远程 Agent 任务。ASP 使用独立 CLI profile；账号切换或退出会关闭
本插件的本地播放器。管理员 AK/SK 不能用于该流化登录。

## 从仓库构建

先在仓库根准备 SDK 构建依赖及 CLI。CLI 的 SDK 构建脚本在临时目录中构建，
不把生成源码写回 SDK 工作区：

```sh
npm install --prefix packages/js-sdk
npm install --prefix packages/cli --install-links
npm run build:sdk --prefix packages/cli
cd integrations/deepseek-harness
node build.mjs
npm ci
node patch-idb.mjs
npm test
npm pack --ignore-scripts
```

首次 `node build.mjs` 从相邻 SDK 的构建依赖解析 esbuild，生成 vendor 后才能执行
本目录 `npm ci`；之后亦可执行 `npm run build`。构建直接使用同仓库 CLI 的
`main/session/profile/asp`，包括 `main(..., dependencies.withSession)`、
`asp.openAspDesktop` 以及 `--viewer-fd 3` / `--embed-origin` 接口。
CLI 接口升级须重新运行隔离 worker 与 ASP 测试。

生成的 worker、客户端、打包 CLI、viewer、兼容补丁、SDK vendor 和 `.tgz` 均被
忽略，不提交到 Git。SDK 发布文件从 CLI 已构建的 SDK 复制，运行时仍使用真实 SDK。
`npm pack` 的显式文件白名单排除测试、源码入口、数据、依赖目录及验证记录。
浏览器测试需要 Chrome；非默认安装路径通过 `CHROME_BIN` 指定。

## 安装与部署配置

将 `.tgz` 解压到 Windows DSH 用户的插件目录，安装运行依赖，按该机器实际情况
修改包内 `cordis.patch.yml` 的 `nodePath`、`cliPath`、`dataDir`、`sourceRuntimeId`
及 `runtimeAllowlist`。模板默认允许列表为空，不包含任何真实桌面、用户或登录态。
路径必须为 DSH Host 的绝对路径，CLI 指向包内生成的 `wuying-current.mjs`。

通过 DSH 官方插件 CLI 添加本地 Bundle，例如：

```text
dsh plugin --profile desktop add link:C:/path/to/dsh-wuying-cloud-desktops --ignore-scripts
```

在解压后的包目录完成运行依赖安装及 `node patch-idb.mjs`。若 DSH 安装跳过了
依赖生命周期脚本，还须按部署策略完成 SQLite 原生依赖的安装；只复制 JS 文件
不能替代原生模块安装。用实际 DSH 使用的 Node 版本验证依赖后再启用插件。
不要再将同一包作为绝对路径运行条目插入 profile patch，以免重复注册。
重启 DSH 后，在账号页填写组织 ID、用户名、密码；密码不要放入聊天或 YAML。
预发路由按部署环境配置 hosts，保留正常服务域名，不以修改 SDK 域名替代 hosts。

## 凭据、权限与所有权

原生 authorization flow 负责授权提交；DSH credentials 服务中的
`wuying-cloud-desktops/account` 是插件最终登录 tuple 的唯一持久化 owner。
DSH 默认凭据服务是本地文件，不是加密钥匙串，须保护 DSH home 与 Windows ACL。
状态 API 只返回有限账号元数据，不返回 tuple。密码仅在专用表单提交一次，
不进入模型工具、系统提示词、插件配置、持久凭据或日志。

登录、任务与 ASP 在隔离 Node worker 中复用原 CLI/SDK。密码、初始凭据及刷新
快照只经私有 Node IPC，刷新保存须经过身份、授权代际及前一 token 的 CAS 检查，
并等待 DSH ACK 后才继续结算。SDK 拥有网络认证和刷新，CLI 拥有 profile 锁、
命令及请求回执；插件只适配凭据读写，不建立另一份任务或会话数据库。
并发旧刷新不会覆盖新账号或复活已退出记录。

ASP 同样通过原 CLI 持久化适配器保存浏览器 SDK 刷新。fd3 仅传一次性播放器地址，
独立 fd4 承载 IPC；交接地址只保存在 UI 内存，不进入工具结果、日志或布局存储。
CLI 默认禁止 iframe 嵌入；只有显式提供精确本地应用 origin 才允许静态根文档
嵌入，API 的 Origin/Bearer 检查与 no-CORS 规则保持有效。

退出先取消本地登录/执行并等待子进程关闭和已开始的提交结算，再删除记录。
退出后不回退到环境变量或 CLI profile，不自动重试密码，不承诺服务端令牌吊销，
也不取消已受理的远程任务。失败的重新登录保留原授权，需要额外验证码或 SSO 时停止。

账号接口是 DSH Connection 的私有 owner-only Fetch route
`/api/wuying-cloud/auth`，不新增认证监听端口；写请求要求 JSON、专用 header
及同源 Origin。流化也通过私有 Connection route，目标受同一部署允许列表约束。

OBS：沿用原 CLI/Gateway 回执及 Runtime/Conversation/Turn 标识，不新增 SLS
或正文轮询。worker 输出上限 256 KiB；错误码是闭集，不输出上游请求/响应正文。
刷新提交被拒绝时保留原任务身份并报告未知，不自动重建任务或重复提交密码。

## 验证范围

0.3.1 修复侧栏 `guide` 应为数组却传入对象导致的整个客户端激活失败。
整包客户端测试直接加载发布 `client.js` 并执行注册/卸载，补齐单独表单测试
无法覆盖的启动阶段。原型已在 Windows 的真实 DSH 验证主界面启动、账号页和登录状态；
仓库测试分别覆盖原工具、ASP 生命周期、原生权限契约、凭据竞态、真实隔离 worker
及 Chrome 登录表单。合成 SDK/浏览器测试不等同于实时云桌面视频或网络账号验收。
Windows 现场证据来自入库前的 0.3.1 原型；本仓库重新构建的包尚未在云桌面重新
安装，未再次进行实际 GUI、真实账号或实时视频验收，不以旧截图证明新构建物的现场状态。
本目录不包含现场凭据、桌面配置、截图、日志或远程运维脚本。

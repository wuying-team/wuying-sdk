# 首版验证记录（2026-10-16）

## 管理员 OAuth 实测与响应兼容（2026-11-12）

- 基线 b8989129b5ec0483007e51bf210f76543a735af7。用户授权本机浏览器 OAuth，并明确要求创建一台桌面。
  使用独立测试 profile，没有在工具输出、日志或仓库暴露 OAuth/STS 凭据；账号及资源的真实 ID 不写入本记录。
- 浏览器授权成功后，发现官方 credentials 2.4.7 仅识别 camelCase，而真实 exchange 返回 PascalCase
  四个 STS 字段。通过版本/布局守卫的 postinstall 修复解析边界，保留官方获取、刷新和持久化 owner。
  PascalCase/camelCase、重复字段冲突拒绝、刷新持久化、安装重复应用及异常版本/布局均已验证。
- CLI 全量 65 项、OAuth 9 项通过；独立代码/合同及 DOC-002 读者审查 PASS。Node SDK 未修改，复用
  前次 106 文件/1354 项、tsc 与 CJS/ESM/browser 制品冒烟证据，不扩大为 Go/Java 或其它平台的 OAuth 验收。
- 本机安装包完成 OAuth --reuse 凭据解析，并以真实管理员签名查询杭州桌面、办公网络与模板。
  用户明确授权的一次 CreateDesktops 由安装的 wuying desktops create 提交，Amount=1、PostPaid；
  收到唯一 desktopId 和 requestId，先保存回执，再由 wuying desktops wait 返回 ready=true。
  测试机使用已有办公网络、Windows Server 2022 ASP、4 核 8 GB、80 GB 系统盘，不自动分配用户。
  没有重发创建，没有自动删除或停止用户授权创建的资源。实测请求和回执文件保存在本机私有制品目录。
- 上述证据覆盖当前账号/地域的 OAuth、读取、创建和创建等待；不证明其它 RAM 身份、地域、镜像、
  后续资源操作、用户态链路或长期令牌轮换均通过。生产采集/SLS 与其它平台仍为 WARN。

## ASP 浏览器桌面增量（2026-11-11）

- 干净基线 b5f380b8c0a3d133cf9f06996d80574b432d2326；用户明确选择 CLI 打开浏览器中的交互桌面。
  新增 asp open，复用浏览器统一 Client/AspManager。不是 IM 消息流，不引入 WebRTC 实现或截图/合成输入 API。
- Node 登录 owner 完成后先关闭，再单次交接最终用户三元组；浏览器 owner 刷新并通过有界快照更新原 CLI
  凭据文件。保持原 profile 锁；默认前台一小时，显式 timeout 优先。管理员 AK/SK 被拒绝，不走 IM 发现。
- 宿主限定 loopback/Host/Origin/capability/no-store、60 秒单次交接、64 KiB 请求和连接预算；
  报告版本防止乱序回滚登录态。正常终态在浏览器 ASP/Client 释放之后报告；renderer/lifetime 丢失以 unknown
  关闭宿主和 profile 锁。测试覆盖延期 stop/close、意外 renderer 消失及启动取消后迟到 session 不再 start。
- Native WebSDK 既有 applicationItem/connectType/regionId 浏览器缓存会在进入和正常清理时删除；
  崩溃可能遗留 site data，文档已说明；不清除其它浏览器设置。无新增 CLI 正文、凭据或 SLS 日志。
- SDK 发布清单与 CLI 隔离构建同步携带 dist-browser；sdk-build.json 同时记录 Node/浏览器摘要，dirty=true
  明确包含本次未提交的 SDK 增量。Node 公共根入口保持不变，未开放 internal/subpath 接口。
- Node 全量低并发 105 文件/1350 项通过；最终 ASP/logger 2 项、build-info 4 项、tsc 和三种制品冒烟通过。
  CLI 完整 56 项通过，包含 ASP 11 项。Go/Java 未修改，沿用已有有效验证，不重跑无关套件。
- ASP 用例覆盖 host/origin/鉴权、并发单次 bootstrap、身份约束、刷新/乱序快照、终态释放顺序、超时和 launcher 失败。
  另覆盖启动尚未完成就关闭后，迟到 native creation 再写缓存的最终清理。
  真实 headless Chrome 加载实际浏览器版 SDK，通过测试 WebSDK createSession/onConnected/stop 证实公开
  AspManager 接线；所有外部浏览器网络被不可达代理阻断，使用虚构凭据，不声明真实云桌面/WebRTC 验收通过。
- 最终 tarball 在独立安装目录更新后，重定位同一 ASP 用例到实际包执行，11/11 通过（含真实 Chrome fixture）。
  安装副本 Node/browser 摘要与元数据一致。tarball SHA256：
  59cff8b9c7252aa2b206dd218c58d9019fd57132de16266a9692333f1a53bc3d。
- 本机全局 npm 安装已更新，实际 PATH 的 asp open 帮助与 doctor --offline 通过；Codex 用户 Skill 已同步。
  全局包 ASP 源文件/构建元数据及安装 Skill 与源码逐字节一致，Node/browser 摘要一致，Skill quick_validate 通过。
- 独立代码及文档/Skill 读者审查 PASS；合同 WARN 仅保留真实无影/WebRTC、其它平台 launcher 和生产采集未验收。
  没有用真实组织登录、创建资源或连接真实云桌面。

## 本机安装与 Codex Skill 更新（2026-11-11）

- 基线 `4b855bcac053d9e766daf38da35ccff7875cb0e5`；本次仅更新 CLI Skill、其参考资料安装、
  验证和文档，不改 SDK 源码。SDK 元数据指向该已提交基线且 includesUncommittedSource=false，ESM 摘要未变。
- Skill 新增组织密码/AKSK 登录、桌面创建与基础操作、管理员 Runtime 脚本和只读结果恢复指引；
  Agent 任务仍按原有用户态发现与会话/Turn 恢复。登录挑战与 Agent 审批分开，未扩大用户授权。
- CLI 完整 45 项、Skill quick_validate、SDK 隔离构建及 CJS/ESM/browser 制品冒烟通过。
  安装测试检查首次及重复安装的参考资料内容，并保留对未知 Skill 的拒绝覆盖。
- 最终 tarball 在独立目录安装后，实际命令的项目 Skill 安装与 doctor --offline 通过。
  本机 Node v22.20.0 全局 npm 安装已完成，替换原源码符号链接，旧源码目录未修改。
  实际 PATH 上的 auth login / runtimes run-command 帮助和 doctor --offline 均通过。
- 使用全局命令更新用户级 ~/.agents/skills/wuying-remote-desktop；SKILL.md 和 cloud-operations.md
  与打包源码逐字节一致，安装回退入口已指向全局包。安装 Skill quick_validate 通过。
  安装副本 SDK ESM 摘要与 sdk-build.json 一致；更新前 Skill 已备份在本机临时目录。
- 独立代码/合同和 Skill 读者审查 PASS，覆盖组织登录后开机、管理员创建换码后用户 Agent 任务、
  脚本超时后仅恢复观察三个场景。无新日志、凭据存储或远端状态 owner。
  本轮仅离线检查与既有 mock 回归，未登录真实组织、创建桌面或运行真实远端脚本；其它平台安装未验收。

## 组织账号密码登录增量（2026-11-11）

- 干净基线 `7d8f6385969d4c6ae4535f2378745de2dc1a58b9`，隔离工作区 `wuying-sdk-run-command`；
  Node/Go/Java 根 Client 与 CLI 同步支持 organizationId、username、password，统一目标仍为 codex/admin-aksk-client。
  其它 checkout 的 RuntimeManager 迁移未吸收。
- 协议经 WebSDK、UIS 登录阶段和 POP 定义核对：组织 ID 映射 LoginIdentifier，调用 appstream-center
  GetLoginToken/2021-02-20，复用既有 credential owner；不把组织 ID 当 OfficeSiteId，不自动重复密码登录。
  非空 NextStage 即使附带 Token 也返回 LOGIN_CHALLENGE_REQUIRED，不安装中间登录态。
- 新增用例验证互斥/缺项、密码空格与 Unicode 编码、一次登录和后续 Token 刷新、云资源/IM 消费同一 owner、
  挑战和错误无后续写入、关闭/取消边界、错误脱敏，以及 CLI 成功只保存三元组、失败保留旧凭据、环境输入不落盘。
- Node 全量低并发 `npx vitest run --maxWorkers=2`：104 文件/1348 项通过；最终 challenge delta 的
  2 文件/28 项、4 项 build-info、tsc、CJS/ESM/browser 构建和制品冒烟通过。
- Go 全量 `go test -race ./...`、`go vet ./...` 通过。
- Java JDK8/11 各完整 verify：592 unit + 68 FakeIT 通过，Java8 API 检查通过；空白三元组修正后
  JDK8 AuthenticationTest 12 项通过，最终 JAR 在 JDK8/11 的 artifact-smoke 通过。
- CLI 从最终 SDK 隔离构建，完整 45 项通过，包含实际 SDK 的组织登录和用户桌面挑战路径。
  tarball 在全新目录安装后，实际公开入口完成 mock GetLoginToken → 保存三元组 → 用户 1002 StartDesktops，
  未再次发送密码；安装副本 ESM 摘要与 sdk-build.json 一致，随包新登录合同可读。
  首轮同时运行三套全量时，Node 大群目录和 Java 旧管理员开流时限测试各一次超时；降低负载后原用例通过，未放宽时限。
  CLI 首轮失败为测试进程切换存储 profile（产品只允许每进程一个），测试已按相同 profile 隔离复跑通过。
- 独立代码与文档读者审查通过。合同仅保留真实组织策略/账号登录、跨地域和其它平台、生产日志采集/SLS
  未验收的 WARN；不以 mock 结果宣称这些外部能力通过。本轮没有使用真实密码或操作真实云资源。
  认证沿用有界状态元数据日志，不新增正文、凭据、逐轮事件或采集预算。

## Runtime 命令与事件增量（2026-11-11）

- 干净基线 `ea48f8775d28753cefef13b937982dd44587aa51`；隔离 worktree
  `wuying-sdk-run-command`，最终统一推送 `codex/admin-aksk-client`，不吸收其它工作区未提交的 RuntimeManager 迁移。
- 新增 Node/Go/Java Runtime 命令门面、单次 RunCommand 提交及 DescribeInvocations 结果事件，CLI 提供
  runtimes run-command/subscribe-command。当前仅管理员 0930 支持，1002 明确预留并返回 UNSUPPORTED。
- 观察覆盖 scope、完整分页、逐桌面终态与退出码、部分失败、缺失桌面、重复/迟到结果、输出与 UTF-8 截断、
  容量先预留、查询拒绝 unknown、取消/关闭及回调中关闭；没有自动重发或 StopInvocation。
- Node 全量 103 文件/1337 项及 4 项 build-info 通过；最终增量 Runtime+Administration 18 项、typecheck、
  CJS/ESM/browser 构建与冒烟通过。Go 全量 race/vet 及容量/边界测试通过。
- Java JDK8/11 各完整 587 unit + 68 FakeIT、Java8 API/package/artifact 检查通过，最后两项测试增量后
  两 JDK 各 15 项定向回归通过。源码纯格式调整不改变上述验证的行为范围。
- CLI 隔离 SDK 构建、完整 41 项及 tarball 打包通过；全新目录实装后实际公开 SDK 的签名命令（fetch mock）、
  accepted/desktop/completed 事件、输出与退出码、无用户 DB、副本 ESM digest、随包 Runtime 合同及 doctor --offline 均通过。
- 构建脚本按 SDK 的显式发布清单同步文档/示例，不复制整个源码文档树。SDK 源码与制品身份继续见 sdk-build.json；
  dirty 标记明确包含本次尚未提交的 SDK 增量，不声称基线本身已包含这些接口。
- 独立代码与文档读者审查 PASS。合同 WARN 仅保留真实 RAM/云助手/镜像、生产采集/SLS 与其它平台验收限制；
  本轮未执行真实云桌面命令，也没有新增诊断正文或凭据日志。

## AK/SK 与桌面命令增量（2026-11-11）

- 基线 `f9f6325dd1af8a61c6bbe7b32a1731c5f69bfaff`，在独立
  `codex/desktop-basic-operations` worktree 上扩展 CLI；Go/Java 和其它任务工作区未修改。
- CLI 接入统一 AK/SK 根 Client：环境/私有文件导入、桌面创建/等待和五项基础操作、
  获取 authCode 并转入既有用户态流程。SDK 仍拥有签名、鉴权、刷新和等待事实。
- 新测试使用实际发布根 SDK 与本地 fetch mock，覆盖管理员无用户 DB/IM、1002/0930 分流、
  默认镜像省略、false、用户删除拒绝、重置丢项/部分拒绝、unknown 不重试、信号中止、
  凭据互斥与脱敏、64 KiB 输入、authCode 换票并持久化既有 owner 的刷新快照。
- SDK 隔离构建和 CJS/ESM/browser 冒烟通过；CLI 完整回归 **36/36** 通过，独立审查者亦重跑通过。
  tarball 在全新目录安装后，实际公开 SDK 签名命令（fetch mock）及 `doctor --offline` 通过；
  包内含新增命令和 SDK 合同文档，ESM digest 与构建记录一致。没有改变本机全局 CLI 安装。
  构建身份继续由 `src/sdk-build.json` 标记，不将源码文档的 dirty 标记冒称为纯净提交构建。
- 本轮没有真实云桌面创建/重置/删除或生产 SLS 验收；首版真实任务证据不扩展为这些新增能力的在线验证。
  CLI 使用已有有界响应/错误元数据，不新增正文、密钥、逐轮日志或第二资源状态库。
- 独立代码 CR 与无上下文文档读者审查 PASS；合同 WARN 仅涉及真实云、生产采集和跨平台未验收。
  新增范围按既有用户推送授权提交；最终提交与远程状态在本轮交付报告中记录。

## 范围与基线

- 仓库工作区：`/Users/zhaowenqiang/.ag-im/wuying-sdk`。
- 分支：`feature/gateway-im-optimzie`，基线提交 `24b3936`。
- 本次实现范围仅新增 `wuying-sdk-cli/`；SDK/Go 原有已暂存、未暂存及未跟踪修改归其他工作。
- CLI 隔离构建当前 SDK 工作区源码，不把该源码等同于基线提交。源码/产物身份见
  `src/sdk-build.json`。没有修改兄弟 SDK 的源文件或构建产物。
- 本机验收为 macOS、Node `v22.20.0`。远程任务运行于 Windows 桌面；这不代表 CLI
  在 Windows 本机安装/运行已验收。

## 本地验证

- `npm run build:sdk`：在临时副本构建 SDK 的 Node CJS/ESM、声明与浏览器产物；
  副本 `npm run test:smoke` 的 CJS、ESM 检查均通过。
- `npm test`：最终 **27/27** 通过，最近完整运行约 57 秒。
- 测试覆盖结构化输出、终态/受理分离、最终答案覆盖率、消息快照替换、附件 API、
  同请求恢复及未知不重发、审批同 Client 详情恢复、authCode 失败归一化、凭据脱敏、
  profile 锁与登录会话隔离、输入阶段信号/超时、Codex Skill 安装冲突保护。
- 持久化测试使用真实 SQLite-backed IndexedDB，并调用 SDK 原有业务/IM Store：
  跨进程重启、原子行/游标、事务启动前中止、写入后回滚、操作 receipt、重复消息、
  IM 安装身份及跨账号隔离均通过。不是把 fake-indexeddb 当作生产存储。
- Skill 的 `quick_validate.py` 检查通过。它只验证格式，不替代行为测试与读者审查。
- `npm pack` 已确认随包包含 `@wuying-team/wuying-sdk` 根产物；曾在仓库外的独立目录
  安装 tarball 并成功执行 `doctor --offline`。最终源码产物另做同样安装复验。
- 当前工作区未暂存 patch 与开工基线逐字节 SHA256 相同，暂存 diff 仍为空；
  没有吸收其他任务的已有修改。

## 真实远程任务验收

用户授权在 `fengyu090` 账号的测试桌面做自然语言 Agent 任务验收。凭据仅通过本机
既有登录态和子进程环境/标准输入传递，没有写入仓库、日志或本记录。

| 项目 | 实际结果 |
|---|---|
| 账号 | `fengyu090` |
| Runtime | `ecd-8f5cb2u86kr3e1hoi` |
| Agent | 该桌面目录声明的可用 primary Agent |
| Conversation | `58d11b57-f05a-457d-aec5-a8bc05b39f2a` |
| Turn | `cf19f7df-63bc-4080-930d-64690f035712` |
| 任务 | 只读查询远端主机名、操作系统和当前工作目录，返回固定验收标记 |
| 提交 | `run --no-wait` 返回 accepted，退出码 0 |
| 跨进程恢复 | 新进程 `turns wait` 返回 completed，退出码 0 |
| 最终回复 | public presentation 的 answer 为 final，coverage 为 complete；CLI resultCoverage=complete |
| 执行证据 | public process 中 exec_command 为 completed，真实 PowerShell 查询进程退出码 0 |
| 主机名/系统 | `5cb2u86kr3e1hoi`；Microsoft Windows 11 专业版，10.0.26200 |
| 验收标记 | `WUYING_CLI_V01_OK` |

任务没有要求修改文件、安装软件或发送外部消息。已读取远端命令输入/输出及公开回复，
不是仅凭受理消息或 Agent 的自然语言自述判定成功。

联调中还验证了一个真实时序：Turn 的 completed 可以先于本地消息正文同步。
因此 CLI 完成后通过公开 `getMessagePresentation(consistency: refresh)` 拉取最终回复，
保留 coverage；不会把空 streaming placeholder 当作最终答案。

## 本机集成与剩余边界

- 已将 `wuying` 安装到当前用户 PATH，`wuying --version` 为 `0.1.0`。
- 已安装 `~/.agents/skills/wuying-remote-desktop`，包含当前 CLI 绝对位置的回退引用。
- 已通过 stdin 为本机默认 CLI profile 导入 `fengyu090` 登录态；在线 doctor 通过，
  授权 Runtime 目录有 5 项。没有改变桌面应用的登录文件。
- Linux/Windows 本机 CLI、原生依赖下载/编译和系统凭据库尚未验收。
  v0.1 的 POSIX 凭据为受权限保护的明文文件，不声称已实现 keychain。
- 本轮没有对远端执行破坏性取消、真实审批批准或附件上传在线验收；对应行为有本地测试，
  不把本地测试冒称这些远端场景已验收。
- 最终独立安装包在全新 profile 查询另一个 profile 创建的历史回复时，真实返回
  `SYNC_NOT_READY`/退出码 6，重读仍如此。当前 SDK 的历史全量同步未保证新安装可用；
  原 profile 的跨进程 Turn 与完整回复恢复已成功。不能把未同步当作历史不存在，
  也不能宣称清空数据/换 profile 后的历史恢复已验收。
- 首轮交付没有 npm 发布、git commit 或 push。代码独立 CR 与无上下文文档读者审查结果
  在最终交付中分别报告；平台限制保留为 WARN。

## 推送前远程基线复验（2026-10-16）

- 用户明确要求提交并推送本次 CLI 代码。远程分支已推进到
  `7351f630f1db678363c2376f60ea1eac2d7fe94b`；在独立临时工作树基于此提交整合，
  没有把原工作区其他任务的 SDK/Go 未提交修改纳入本次提交。
- CLI 生产实现与首轮交付相同；仅更新本记录、合同中的提交授权范围说明和 `src/sdk-build.json` 的构建来源。
  本次 SDK 源码来自上述干净远程提交，不再依赖原工作区未提交源码快照。
- `npm run build:sdk` 通过，SDK 的 Node CJS/ESM 与 browser smoke 均通过；
  `npm test` 再次 **27/27** 通过（约 24.5 秒）。
- 此复验未新增远程桌面任务；上节真实任务证据属于首轮构建，不能当作新 SDK 构建的
  线上复验。平台、凭据保护和历史恢复限制仍按上节保留。
- 推送前重新执行独立代码审查与文档读者审查；具体结果随提交交付记录报告。

## CLI archive / independent history candidate (base b331)

- Additive commands only; Node SDK source/artifacts remain unchanged. CLI source is a dirty private candidate, not a clean b331 CLI release.
- Unit command tests cover exact public calls/context, original errors, no replay, help/target/limit validation and same-Client `--all` continuity/budgets.
- `test/conversations-public.test.mjs` invokes the real CLI session and the actual compiled public Node Client. POP uses a local HTTP server; AG Message/Relay uses the existing SDK test-server transport fixture. It exercises real authorization/binding/IM history parsing, an archive RPC, unknown archive/no retry, an expired cursor and malformed IM records. It does not certify real cloud, Windows/Linux, npm publication or a live archive/history acceptance.
- The controlled fixture needs the adjacent Node SDK development test tools (`tsx`) and the built public Node dependency. No production CLI SDK injection or transport override was introduced.

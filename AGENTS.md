# 无影 SDK 仓库约定

## 先读这里
- 本仓是多语言 SDK（Software Development Kit，软件开发工具包）单仓库，各包在 `packages/{js-sdk,go-sdk,java-sdk,android-sdk,ios-sdk,cli}`；目录名与 E2B 风格对齐，Go module 与 Java 坐标不因目录迁移改变；首次公开的 Node/CLI 包名分别为 `@wuying-team/wuying-sdk`、`@wuying-team/wuying-cli`。
- 用户接入从 [README](README.md)、[文档导航](llms.txt) 和各包 README 开始。
- API（Application Programming Interface，调用方使用的接口）以当前公开导出、实现及测试为准。`docs/design/`、`docs/archive/` 和包内历史验收记录不代替现行接口。
- 下级 `packages/*/AGENTS.md` 补充本包约定；根文件规定跨语言关系。

## 当前目录重构边界
- 目录重构期间不得修改 SDK 运行时源码、公开导出、方法签名、协议、依赖版本及运行行为。
- SDK 内部目录、依赖版本和运行接口保留；首次公开只迁移 Node/CLI scope，不改变版本、命令及 Java/Go 分发坐标。CLI 锁文件保留本地 `file:../js-sdk` 引用。
- `demos/agentshell-web-demo/` 读取固定旧提交，不代表当前工作区 SDK；不得趁结构整理升级其依赖或改生产源码。

## 申请 GitHub 晋级
- 业务 MR、Release CR 合入和认证成功均不授权公开。普通 push 和补跑仅认证。暂不启用 Agent 代跑；即使收到晋级指令，Agent 也只可协助只读核对当前远端 `master`、累计公开差异及有效 Release CR，告知维护者操作，不代发新晋级申请。区分已触发、已创建 PR、已公开合并和已发包；结果不明先回读，不重复发起。
- 新方案由维护者在 `.aoneci/ci-certify.yml`（367038）以 `MANUAL` 选择 `master`，设置 `promote_to_github=true`（默认 `false`），将 `expected_source_sha` 固定为当时远端 `master` 的完整 40 位小写 SHA。主动晋级强制全量重跑认证，通过后才以原生 `use-pipeline` 同步调用 `promote-github.yml`（345120，`USED`）；不可直接运行子任务。远端 tip 变化即停止，须重新授权，不自动追新。
- 子任务预检无 GitHub 写权限，通过 `download-artifact` 读取同一父运行的认证制品，核对经评审代码生成的手动授权标记、父 runId、仓库及 SHA，并验证证书。不复用历史认证，不依赖托管 `a1` 或专用 Runner 查询历史；GitHub 现有保护不变，无有效 Release CR 不发包。
- 旧父子调用与制品下载能力已验证，新显式门禁及整链仍须真实 Aone 验收；旧入口 387386 保留待退役，验收通过前不得从平台停用。文档或代码合入不等于平台已切换，也不等于已公开。

## 本地恢复 GitHub 晋级
- 恢复只接续已显式申请的 `USED` 晋级子运行。新申请核验原子运行所绑定的同一父运行证书和手动授权标记；历史申请按原运行保留的来源证据核验，包括旧申请内构建的原证书。不重新选择认证或发起新申请；远端 tip 变化须停写并重新取得授权，不自动追新。
- 在完整内网检出中，用户说“继续，帮我恢复晋升 GitHub”“恢复晋级”或在同一晋级任务中说“继续”时，先完整读取 `.aoneci/skills/wuying-sdk-promotion-recovery/SKILL.md`，按其统一程序执行。只问状态或只给链接不授权写入。
- 优先使用用户指定或本任务已固定的 Aone 晋级 run 链接；无链接时仅用 `inspect` 定位本仓当前来源。只有唯一匹配才接续，歧义时请用户选运行链接，不猜最新、不询问 SHA 或认证 ID。写入时固定使用检查返回的 `requestedRunUrl`。
- 缺少该文件时停止新增写入并说明需要完整内网仓库；GitHub 公开投影不包含此 Skill，不能从公开检出推测恢复操作。
- 显式“恢复晋级”仅授权对应认证来源的准入、候选传输、Bot PR 与既有受保护自动合并；不扩大为其他提交、发布计划、凭据或规则变更。

## 开发与本地验证
从仓库根执行，下列命令只封装现有测试；安装各包依赖后再测试：

```sh
npm ci --include=dev --prefix packages/js-sdk
make test-node
make test-go
make check-parity
npm ci --include=dev --install-links --prefix packages/cli
make test-cli
# Java 需要事先设置 WY_JDK8_HOME、WY_JDK11_HOME 和 JAVA_HOME（JDK 11）
make test-java JAVA_SDK_RUNTIME=11
# Android 主机测试需要 JDK 和固定版本移动绑定工具
bash packages/go-sdk/scripts/mobile.sh setup
make test-android-host
make check-docs
make check-ci
```

- JDK（Java Development Kit，Java 编译与运行工具）8/11 同时安装，Java SDK 用 JDK 11 编译出 Java 8 字节码；分别测试运行时 8/11。
- Node 版本、Go 版本及 Python 版本参考 `.tool-versions`；CI（Continuous Integration，自动构建与验证）实际命令见 `.aoneci/include/jobs/`。
- 使用包级 `npm ci`，只同步锁文件中的本地目录引用，不在本轮引入 pnpm workspace 或全仓依赖升级。Node 包的 `lint` 目前只是占位，不能将它视作有效检查。
- 工具缺失、测试跳过或环境不符必须如实记录；Android 主机测试不代表真机验收，iOS 原生构建需要完整 Xcode。

## 跨包约束与生成来源
- Node 与 Go 公开能力对应；公共接口变更需运行 `make check-parity`，不能假设各语言全部等价。
- Go `mobile/api.json` 与 `scripts/generate-mobile/` 维护移动方法清单，输出 Android `Methods.java` 与 iOS `Methods.swift`；不得手写第二份清单。
- Java 的模型、协议及公开面清单使用锁定 Node/Go 基线；先读 Java AGENTS.md，禁止在结构调整中重生成运行时源码。
- CLI（Command Line Interface，命令行接口）打包兄弟 Node SDK，仅使用其公开入口；测试对内部存储的引用不是用户接口。
- 兄弟包路径如 `../js-sdk` 在 `packages/` 内仍有效。脚本中的 `repo=root.parent` 可能实际指 packages 目录，不要统一改成 Git 根。

## 锁定历史提交的路径例外
- Demo `upstream.lock.json`、`scripts/prepare.mjs`、`scripts/build-native.mjs` 使用 `git archive <旧提交> -- wuying-sdk-*`。
- Java 生成与基线校验脚本使用 `git show <baseline>:wuying-sdk-*/*`；JSON 中的 `source` 也是旧提交路径。本地读取单独映射到 `js-sdk`、`go-sdk`、`java-sdk`，不得改历史基线的路径或哈希。
- 这些旧路径必须保留。未来升级到重构后的提交时，再同步升级导出路径、清单与校验逻辑为 `packages/...`，不要只替换字符串。

## 文档与仓库卫生
- `llms.txt` 是人工维护的分组索引。生成 `llms-full.txt` 时依次收录 `docs/llms-maintenance.md` 与 `llms.txt` 的非 Optional 链接，重复文档只收录一次。
- 改这些文档后运行 `make llms`；提交前运行 `make check-docs`，检查相对文件链接及生成文件一致性。
- 历史文件已缺失时保留路径文字并注明，不创建伪造实现或把旧结论改成当前保证。
- 不提交二进制、IM（Instant Messaging，即时消息）本地数据库、`.ci-results/`、`_output/`、构建/缓存目录或真实凭据。
- 不读取、打印或写入用户凭据；本地测试用模拟服务，不打开真实服务执行开关。公共防护见 `.aoneci/include/steps/guard-local-only.yaml`。
- 不自动提交、推送、发布或操作远端流水线；需要用户明确授权。

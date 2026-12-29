# 贡献与本地开发

先读 [AGENTS.md](AGENTS.md) 和目标包的 AGENTS.md。SDK（Software Development Kit，软件开发工具包）集中放在 `packages/`，但各语言构建、包名和锁文件仍独立维护。

## 工具与安装

- Node 22.22.2、Go 1.24.3、Python 3.11，版本入口在 [.tool-versions](.tool-versions)。Python 用于 Java 校验与多语言包收集，不表示已有 Python SDK。
- Java：同时准备 JDK（Java Development Kit，Java 编译运行工具）8/11。`.tool-versions` 给出可用的 Temurin 11 开发版本；CI 仅约束主版本 11，JDK 8 测试工具链单独配置。
- Android 主机测试需要 JDK 与 Go 移动工具；原生包另需 Android SDK/NDK。iOS 原生构建需要 macOS 和完整 Xcode。
- 根 `package.json` 保留原有 polyfill 辅助依赖，无根锁文件；需要它们时可在根运行 `npm install --package-lock=false`。日常包测试使用包级锁文件，不改安装策略或升级依赖。

```sh
npm ci --include=dev --prefix packages/js-sdk
npm ci --include=dev --install-links --prefix packages/cli
```

Java 环境由调用方配置，脚本只写包内被忽略的 `.toolchains.xml`，不改用户 Maven 配置：

```sh
export WY_JDK8_HOME=/absolute/path/to/jdk8
export WY_JDK11_HOME=/absolute/path/to/jdk11
export JAVA_HOME="$WY_JDK11_HOME"
make test-java JAVA_SDK_RUNTIME=8
make test-java JAVA_SDK_RUNTIME=11
```

## 验证入口

| 命令（仓库根） | 范围 |
| --- | --- |
| `make test-node` | Node/浏览器包的既有单元测试与构建身份测试 |
| `make test-go` | Go 全包 race 测试，不主动执行真实云操作 |
| `make test-java JAVA_SDK_RUNTIME=8` 或 `11` | 原 CI 脚本：构建、单元/模拟端到端测试及双运行时制品检查 |
| `make test-cli` | 构建打包 Node SDK 后运行 CLI 合同与存储测试 |
| `make test-android-host` | 生成绑定、编译和 JVM 主机测试，不构建原生 AAR |
| `make check-parity` | Node/Go 公共能力对齐检查 |
| `make check-changes` | 变更片段 schema、字段和生成脚本测试 |
| `make llms` | 重新生成 AI 文档合集 |
| `make check-docs` | 文档脚本测试、本地链接与合集一致性 |
| `npm ci --include=dev --prefix docs-site` 后运行 `npm run --prefix docs-site docs:check-api`、`docs:check-examples`、`docs:validate`、`docs:links` | Mintlify 文档站生成页、示例语言、构建与站内链接 |
| `make check-ci` | 变更片段、Action 固定 SHA 与任务授权策略、脚本语法、离线晋级/导入/归档与恢复测试 |
| `make check-release check-node-distribution` | 发布准备、准确证据绑定、Agent 授权及实际生产保护核验的离线回归 |

首次使用移动工具先运行 `bash packages/go-sdk/scripts/mobile.sh setup`。工具或平台缺失不能当成测试通过。Node 的 `npm run lint` 目前只有占位命令；参考现有 CI 的类型、构建和制品检查，不报告占位检查为有效 lint。

## 变更片段

修改 SDK、CLI、构建或发布内容时，业务 MR 必须同时提交 `.changes/*.md`。推荐运行交互式生成器：

```sh
npm run change:add
npm run change:check
```

生成器会询问受影响发布单元、`major/minor/patch/none`、分类、是否 breaking 和用户可见说明。片段与实现一起评审，后续 Release MR 将用它生成版本、CHANGELOG 和 Release Plan。纯测试、构建或内部重构也提交片段，使用 `bump=none`、`category=internal` 并说明无需发布的原因。

完整字段、示例和 bump 判断见 [.changes/README.md](.changes/README.md)。不要直接手改未来生成的 CHANGELOG 来代替变更片段。

## 分支与 CI

CI（Continuous Integration，持续集成）通过 `.aoneci/ci-change.yml` 按影响范围运行并内置 YY；Java 8/11 矩阵保持不变。外部贡献流程见 [通过 GitHub 贡献](#通过-github-贡献)。

- Change CI 在非 `master` 分支 push 或面向 `master` 的合并请求 opened/reopened 时触发。`master` push（含 Release CR 合入）只并行运行 `.aoneci/ci-certify.yml` 全量或文档认证和 Agentic 发布准备。
- `admission-gate` 是 Aone 多语言 CI 的统一准入结果；不能用跳过任务、忽略失败或单纯扩大超时替代修复。
- 业务 MR、Release CR 合入和认证成功均不授权公开。普通 push 和补跑仅认证。要公开时，由维护者在 `.aoneci/ci-certify.yml`（367038）以 `MANUAL` 选择 `master`，设置 `promote_to_github=true`（默认 `false`），并将 `expected_source_sha` 填为当时远端 `master` 的完整 40 位小写 SHA。暂不启用 Agent 代跑。
- 主动晋级强制全量重跑认证，通过后才由原生 `use-pipeline` 同步调用 `.aoneci/promote-github.yml`（345120，仅接受 `USED`）。无 GitHub 写权限的预检用 `download-artifact` 读取同一父运行的认证制品，核对经评审代码生成的手动授权标记、父 runId、仓库和 SHA；不查询历史证书，不依赖托管 `a1` 或专用 Runner 做历史查询。
- 远端 tip 改变须重新授权，不自动追新。多个普通 MR 可一次同步公开净变化，无差异则 no-op。GitHub 分支保护仍要求 CI/Security，无有效 Release CR 不发包。
- 旧父子调用及制品下载能力已验证；新显式门禁及整链仍须真实 Aone 验收。旧入口 387386 保留待退役，验收通过前不从平台停用。合入不等于已公开。
- 导入、准备/归档、只读证据复核、内网包发布的 Agent 任务须 `agent_task_approved=true` 和准确完整 `expected_source_sha`，保留平台真实触发方式。导入默认 `execute_import=false`；预演与依赖安装无写凭据。授权不延伸到发包、仓库设置或代替独立评审。
- 不开启真实服务执行开关，不把凭据写入源码、日志或归档，不从开发分支自动发布或推送 GitHub。构建产物只经官方组件上传到 Aone 平台内置存储，不注入自建 OSS 密钥。
- 本地含 include 的配置在未推送前不能以远端旧 ref 完整校验本地片段。可先运行 `python3 scripts/ci/expand-aone-includes.py .ci-results/change-expanded.yml ci-change.yml`，再运行 `a1 ci yaml lint .ci-results/change-expanded.yml --strict` 校验本地展开结果；展开器只支持本仓现行片段结构，不代表远端运行通过。获得推送授权后，用 `a1 ci yaml lint .aoneci/ci-change.yml --repo ytz/wuying-sdk --ref <已推送分支> --strict` 校验同一提交。

## 流水线构建产物下载

构建产物保存在 Aone CI 平台内置的制品存储中，由官方 `upload-artifact` 组件上传并登记，再由 Code 页面的「制品」入口展示供人下载；下载入口不会自动收集构建环境中的文件，因此仍需保留交付上传组件。不需要自建 OSS（Object Storage Service，对象存储服务）存储空间或密钥。这些包用于内部试用和联调，不代表 npm、Maven 或 Go 正式发布。npm（Node Package Manager，Node.js 包管理工具）安装需要标准 `.tgz` 包，不能只把 `dist` 目录当作交付。当前覆盖 Node、CLI（Command Line Interface，命令行工具）、Java、Go，以及 Android/iOS 源码包；不修改包内版本或发布坐标。

### 包在哪里，什么时候可以下载

语言任务先完成构建、测试与独立项目消费验证，再调用 [包收集脚本](scripts/ci/package-artifacts.sh) 保存原生归档（流水线归档的文件集合）并上传；前序验证失败时不上传该语言的交付包。全量检查的 SDK/CLI 交付包包括下列七份，选择记录、基线、认证及审计制品按对应任务另行提供。

| 单元 | 本地输出目录（仓库根） | Aone 制品名 | 保留期 |
| --- | --- | --- | --- |
| Node | `_output/ci-artifacts/node/` | `node-sdk-package` | 30 天 |
| CLI | `_output/ci-artifacts/cli/` | `cli-package` | 30 天 |
| Java | `_output/ci-artifacts/java-runtime-8/`、`java-runtime-11/` | `java-sdk-jar-runtime-8`、`java-sdk-jar-runtime-11` | 30 天 |
| Go | `_output/ci-artifacts/go/` | `go-sdk-source` | 30 天 |
| Android 源码 | `_output/ci-artifacts/android/` | `android-sdk-source` | 30 天 |
| iOS 源码 | `_output/ci-artifacts/ios/` | `ios-sdk-source` | 30 天 |

在 Code 仓库选择 CI 流水线、分支和对应构建记录，打开目标语言任务，点击「制品」后下载表中的条目。平台会加上外层 ZIP（压缩归档），解压后根目录直接包含主包、`manifest.tsv` 和 `SHA256SUMS`，不再套入 `_output/ci-artifacts/<单元>/`。原生 npm 包、JAR 集合和源码归档内部的标准目录结构保留；失败日志与测试报告不是安装包。Java 的 8/11 两个包都是 JDK（Java Development Kit，Java 编译运行工具）11 编译的 Java 8 字节码，区别只在测试运行时，按需选择。制品保留 30 天后自动清理，旧构建不会因配置变更延长。GitHub 从当前运行页的 Artifacts 下载，也可使用 `gh run download <运行编号> -n <归档名>`；GitHub 侧保留期仍为 7 天。

日志、Certification、晋级与发布审计、空白基线和工具链证据也从各自内容根目录归档，不带 `.ci-results` 或 `_output` 前缀。多版本日志保留版本子目录，避免同名文件互相覆盖。这一规则仅适用于新生成的制品；历史运行仍保持原有 ZIP 结构。

文字构建日志始终在任务详情查看；仅失败且未取消的任务额外上传本任务日志与已有测试报告，保留 7 天。Java XML 原始测试报告不等同于控制台日志，成功运行不再提供其文件下载。取消、Runner 丢失或硬超时不能保证归档完成。

不再单独上传 Node 原始成品目录、CLI 构建身份和准入记录；CLI 的 `sdk-build.json` 仍校验并包含在安装包中，准入提交直接显示在任务日志。主动晋级的全量认证制品由本次 367038 父运行生成，345120 只下载并校验，不再次构建；晋级和导入的提交映射审计继续保留，不属于 SDK/CLI 交付包。晋级恢复核验原子运行绑定的父证书，历史请求按原运行保留的来源证据核验。历史运行制品不追溯删除。

### 保存、校验与安装

下载后先解压外层 ZIP，保留主包、`manifest.tsv` 和 `SHA256SUMS` 在同一目录。`manifest.tsv` 是 TSV（Tab-Separated Values，制表符分隔的清单），记录包名、版本、提交、平台、运行编号、系统/架构、消费结果及包摘要。SHA-256（Secure Hash Algorithm 256-bit，文件完整性摘要算法）用于核对下载内容：

```sh
# 在包含主包、manifest.tsv、SHA256SUMS 的下载目录执行
shasum -a 256 -c SHA256SUMS
# Linux 也可用 sha256sum -c SHA256SUMS
```

校验失败、来源不符或 `consumer` 不是 `passed` 时停止安装。下面按当前版本举例，路径与版本以下载清单为准；本地包不等于全依赖离线包，安装仍可能访问第三方依赖源。

Node：在使用者项目中安装 `.tgz` 后按包名导入。CommonJS 是 Node.js 的 `require` 模块格式，ES Modules 是 JavaScript 的标准 `import` 格式；下面只检查导入，不连接真实服务：

```sh
npm install /absolute/path/to/wuying-team-wuying-sdk-1.0.0.tgz
node -e "const {Client}=require('@wuying-team/wuying-sdk'); console.log(typeof Client.create)"
node --input-type=module -e "import {Client} from '@wuying-team/wuying-sdk'; console.log(typeof Client.create)"
```

CLI：包中已内嵌兄弟 Node SDK，无需链接原仓库，但仍依赖 Node.js 与平台原生模块。先核对清单的系统/架构；不能把单个构建环境的结果当作所有平台支持，也不要用 `--ignore-scripts` 跳过原生依赖安装后宣称可用。

```sh
npm install /absolute/path/to/wuying-team-wuying-cli-0.1.0.tgz
./node_modules/.bin/wuying --help
```

Java：交付 `.tar.gz` 包内含主 JAR（Java Archive，Java 库归档）、sources/javadoc JAR、POM（Project Object Model，声明库坐标和依赖的文件）、内层清单与校验文件。先解包并再次校验，在解包目录使用 Maven（Java 构建与依赖管理工具）安装到本地仓库，不执行 `deploy`：

```sh
mkdir -p java-package
tar -xzf /absolute/path/to/wuying-sdk-java-0.1.0-SNAPSHOT-runtime-11.tar.gz -C java-package
cd java-package
shasum -a 256 -c SHA256SUMS
for classifier in main sources javadoc; do
  if [ "$classifier" = main ]; then
    mvn -B org.apache.maven.plugins:maven-install-plugin:3.1.3:install-file \
      -Dfile=wuying-sdk-java-0.1.0-SNAPSHOT.jar -DpomFile=pom.xml
  else
    mvn -B org.apache.maven.plugins:maven-install-plugin:3.1.3:install-file \
      -Dfile="wuying-sdk-java-0.1.0-SNAPSHOT-$classifier.jar" -DpomFile=pom.xml -Dclassifier="$classifier"
  fi
done
```

使用者项目的 POM 添加依赖，坐标以交付 POM 为准：

```xml
<dependency>
  <groupId>com.aliyun</groupId>
  <artifactId>wuying-sdk-java</artifactId>
  <version>0.1.0-SNAPSHOT</version>
</dependency>
```

Go：源码包含 `go.mod/go.sum`；在一个独立使用者模块中解包，用本地 `replace`（模块替换，把原 module 映射到本地目录）消费，不修改 SDK 的 module 路径，不将其等同正式 `go get` 发布。下例假定项目已经初始化且源码已导入该 SDK：

```sh
mkdir -p local-sdk/wuying
tar -xzf /absolute/path/to/downloaded-go.tar.gz -C local-sdk/wuying
go mod edit -require=github.com/aliyun/wuying-sdk-go@v0.0.0
go mod edit -replace=github.com/aliyun/wuying-sdk-go=./local-sdk/wuying
GOWORK=off go mod tidy
GOWORK=off go build ./...
```

`GOWORK=off` 禁用外部 Go 工作区，避免误用其他目录的 SDK；未在源码中导入 SDK 时，`go mod tidy` 会删除未使用的依赖，不能据此声称已验证 SDK 消费。

## Node 双渠道首发维护

`1.0.0` 首发已归档。公共 `@wuying-team/wuying-sdk` 与内网派生 `@ali/wuying-sdk` 的依赖与 import 路径不能同名互换，详见 [Node 安装说明](packages/js-sdk/README.md)。

首发历史流程（不作为后续发布入口）：维护者先审核 `.changes`、CHANGELOG 与 `releases/20261202.1.json`，运行 `make check-first-release` 和 `make check-node-distribution`。跨包片段保留 CLI 部分，不重复消费 Node 内容。两侧发布入口、固定 S/P/Q、无写凭据派生/消费者、平台开关、超时回读和审计要求由维护者按内部发布流程核验。真实写入默认关闭，anpm 未取得官方非交互认证及固定 tnpm 版本之前始终拒绝写入；不读取个人登录配置、不猜 token 变量。

后续发包由已审核的 Release CR 合入授权，须在该合入提交仍是 `master` tip 时显式申请晋级；后续普通 MR 不继承旧发包授权，换源须按既有流程重新授权。GitHub 保留必需机器检查和原生 auto-merge，不新增人工审批。公开 `main` 的固定提交 Q 通过 CI 且有有效发布或重授权申请时，自动使用该次 CI 原制品经 npm OIDC 发包、独立安装验收并创建正式 Release。缺失/跳过的 Node、安全检查或过期制品不能用聚合 success 替代。单渠道成功只记部分完成，已公开版本、tag 和附件不覆盖或撤回。配置 scope/owner、凭据、受保护环境、Aone 注册/开关，以及提交推送/合并/真实发布须分别授权。

## 通过 GitHub 贡献

公开 GitHub 仓库是内部仓库 `master` 的快照副本，不直接合并外部 PR（Pull Request，代码合并申请）。外部贡献的流程如下：

1. 照常 fork 仓库并提交 PR。GitHub CI 会运行各 SDK、文档和安全检查，结果可作为评审依据。
2. `Promotion eligibility` 对所有 PR 运行，只放行符合要求的机器人 `promote/*` 晋级 PR；普通外部 PR 不能直接合并到公开 `main`。
3. PR 请保持线性历史（不含 merge commit），并写明动机和已运行的测试。维护者会在 PR 中评审并提出修改意见。
4. 方案认可后，维护者或获授权 Agent 运行受控 `.aoneci/import-github-pr.yml`，固定最新内网 master、PR 编号与完整 head SHA；默认预演，明确 `execute_import=true` 才使用隔离写身份创建导入分支和 MR，不自动合并；完成内部评审与检查后合入 `master`。只有另行显式申请晋级并通过检查后，才通过机器人晋级 PR 同步到公开 `main`。
5. 原 PR 会以“已导入并完成晋级”关闭，并附上公开晋级 PR 和 commit 链接；导入提交保留原作者署名。若内部评审决定不接收，也会在原 PR 说明可公开的原因后关闭。


## 文档变更

现行指南保留在包内，仓库导航在 `docs/README.md`，历史资料在 `docs/design/` 与 `docs/archive/`。新增公开关键文档时更新 `llms.txt`，内网维护资料更新 `docs/llms-maintenance.md`，运行 `make llms` 和 `make check-docs`；Optional 只供索引，不拼入合集。

`llms-full.txt` 由脚本生成，不手改。生成没有时间戳，按清单固定顺序输出；CI 的 `--check` 模式只比较，不写文件。链接检查覆盖本地文件，忽略代码示例、外链和标题锚点，不承诺外部服务可访问。

锁定旧提交的 Demo 导出与 Java 基线读取继续使用旧目录路径；升级锁定提交时同步改清单，不能把历史源码引用改成当前源码而不说明。未知写入、取消、权限和恢复语义不属于目录整理可调整的范围。

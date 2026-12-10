# SDK 本地 CI 检查

Code 平台的生产视图固定为八个入口：`ci-change.yml`、`ci-certify.yml`、`promote-github.yml`、`import-github-pr.yml`、`release-prepare.yml`、`release-evidence-check.yml`、`publish-node-anpm.yml`、`toolchain-sync.yml`。内部 Job 可以继续细分，但不再注册成独立任务；准确的平台 ID、退出清单和回退顺序见 [Aone CI 八入口收敛方案](../docs/aoneci-entry-consolidation.md)。退役入口已经移到 [`docs/archive/cicd/legacy-aoneci/`](../docs/archive/cicd/legacy-aoneci/README.md)，禁止把它们放回 `.aoneci/`，否则 PaC 扫描会再次自动注册旧流水线。

历史归档中的 `pipeline-ci.yml` 使用同一提交的 `.aoneci/include/jobs/*.yaml`。本地契约任务只连接模拟服务，
不启用真实云测试。文字日志在任务详情查看；仅失败且未取消的任务额外上传日志与已有
测试报告，保留 7 天（Java 为 `java-sdk-check-runtime-{8,11}`，其他为 `*-check-logs`）。
单元测试失败后，后续构建或冒烟步骤没有完成，不能据此声称成品通过验证。

## CI Toolchain 候选与 Certification

`.ci/toolchains/toolchain-lock.json` 是机器可读工具链契约，`.ci/toolchains/policies.json` 约束允许的外部域名、路径、内部 Registry 前缀、摘要算法和禁止 tag。`make check-toolchain` 会校验 bootstrap/active 状态、对象存储模式、固定来源、大小、SHA-256、镜像 digest 和安全解包；`.ci/**` 属于 common path，修改会选择全部 Change CI 任务。

`.aoneci/toolchain-sync.yml` 无自动 trigger，通过 `operation=sync|accept` 统一候选构建和离线验收，默认 `sync` 且 `execute_build=false`。预览只从 lock 中固定的 Mintlify URL 获取一次候选，校验后安全解包，证据保留 30 天但不上传 67MB runtime。只有平台管理员已经确认内部 Registry namespace、拉取权限，且维护者批准本次来源/摘要/目标后才能构建；目标 tag 已存在时 `failfast`，不能覆盖。流水线不含 GitHub、npm、anpm 或 SDK 发布身份，也不能把临时 Aone Artifact 当长期工具链存储。

`ci-certify.yml` 生成 schema v2 Certification，并绑定当前提交的 toolchain lock 摘要与任务证据。当前 lock 为 `active + registry-only`：正式文档任务只认内部镜像 digest，镜像内预置 framework，证据必须显示无运行时外部下载。候选镜像已回读 digest，并在 4-16Gi、8-32Gi 两种资源上完成离线全检查；私有不可变 OSS 不是本阶段激活前提，而是需要消除“未来重建候选仍依赖固定公网对象”时的升级项。仓库侧文件仍不代表入口注册、权限或未来 OSS 资源已经配置。

## 构建产物下载

语言任务用 `upload-artifact@1.1.4` 上传并登记文件，Code 页面的「制品」入口负责展示与下载，两者不能相互替代。主流水线全部成功时仅有五份交付包：`node-sdk-package`、`cli-package`、`java-sdk-jar-runtime-{8,11}`、`go-sdk-source`，均保留 30 天。不再单独上传 Node 原始成品目录、CLI 构建身份或准入记录；CLI 的 `sdk-build.json` 仍校验并包含在安装包中，准入提交打印到任务日志。

失败任务额外归档日志和已有测试报告，保留 7 天；Java XML 原始报告不是控制台文字日志，成功运行不再提供其文件下载。取消、Runner 丢失或硬超时不能保证归档完成。

同事在构建记录的任务下点击「制品」即可下载，不需要自建 OSS 或密钥；下载后解压外层 ZIP，按 `manifest.tsv` 与 `SHA256SUMS` 校验再安装，说明见根目录 `CONTRIBUTING.md`。共享检查片段也用于 `promote-github.yml`，但该受控任务的内外提交映射审计归档继续保留；导入审计、安全扫描及 GitHub Actions 不受本次精简影响。

## CI/CD v2 迁移入口

- `ci/tasks.json` 是路径、任务、owner、责任域、复现命令和制品格的唯一机器清单；`scripts/ci/cicd_v2.py impact` 输出 Change CI 选择结果，`doctor` 汇总结构化失败归属。
- `ci-change.yml` 自动触发时默认全量，避免平台事件缺少可靠 diff 时漏检；AI 或受控调用方可以把 `impact.aoneParams` 原样传入，只运行受影响参数组。`change-gate` 同时拒绝“选中但跳过”和“未选中却执行”的状态漂移。
- Aone 的 Java 8/11 检查使用两个独立 Job 和不同 Pod，并分别上传制品；不要恢复为矩阵。平台会在首个矩阵格结束后提前放行下游 `needs`，造成汇总门禁读取到 `MATRIX[RUNNING,SUCCESS]` 的竞态。也不要串行塞回同一 Job，避免前一运行时遗留进程干扰后一运行时。
- `ci-certify.yml` 只在 `master` 上运行完整检查、YY 与原制品构建。`certification` Job 下载本次运行的七个制品格，核对 commit、run ID、消费者状态和 SHA-256，生成 `wuying-sdk-certification`。
- `publish-node-anpm.yml` 下载同次运行制品、`promote-github.yml` 下载固定 Certification 时都必须从仓库根目录解压。Aone Artifact ZIP 会保留上传路径的 `_output/...` 或 `.ci-results/...` 前缀，不能再次把下载目标设为同名子目录，否则会形成双重嵌套并让消费脚本找不到清单或 `certification.json`。
- `promote-github.yml` 已吸收 v2 晋级准备：固定来源 SHA、Certification run ID 和 operation ID，先回验 commit/tree/任务/制品/有效期，并按 `config/github-public-excludes.txt` 生成确定性公开投影和一次性审批卡；只有 `execute_promotion=true` 的最终 Job 才接触公开写身份。mapping 分别记录 `internalTree`、`publicTree` 与投影策略摘要，排除清单之外的文件不得遗漏或改写。
- `release-prepare.yml` 作为 Release Control，通过 `operation=prepare|archive|plan|result` 统一准备、版本计划审批卡和结果归档；独立只读复核仍由 `release-evidence-check.yml` 承担。
- GitHub `CI / Quality` 只汇总公开构建质量；`Promotion eligibility` 独立验证 `promote/*` Bot 快照。普通外部 PR 不需要伪装成晋级 PR 才能获得绿色质量结果。
- GitHub `.changes/**`、`releases/**` 和 `scripts/release/**` 进入独立 `Release contracts`，不会仅因每个业务 MR 都带变更片段就运行全部语言；真正的包目录和跨包依赖仍决定相应 SDK 检查。
- v2 入口加入仓库不表示 Aone 已注册或生产保护已配置。先展开、严格 lint、执行无写 dry-run 并回读 Artifact，再单独申请切换生产入口；迁移期间只有旧入口可以执行真实写入。

`upload-artifact@1.1.4` 的官方运行时仅支持 1、7、30、60、90 天；晋级预检/正式映射、导入及 anpm 审计统一保留 90 天，失败时仍归档脱敏状态。`make check-ci` 校验全部 Aone 配置的保留期枚举，不能仅凭 strict YAML lint 判定参数可执行。更长期审计须另行授权自定义存储及专用身份，本次不新增存储或凭据。

## 受控 Agent 任务授权

晋级、导入、发布准备/归档、证据复核、内网包发布支持真实 `MANUAL` 或获授权的 `AGENT`，不改写平台触发方式。Agent 必须显式填写 `agent_task_approved=true`、准确完整 `expected_source_sha`；声明仅记录本次任务授权，不是独立审批、身份或仓库权限。导入、准备、复核使用实时 master；晋级与包发布允许已准入 master 祖先，不自动替换所选提交。其他自动事件不能进入这些新增写入口，既有 `PIPELINE_RUN` 仅 preview 级联不变。

- 常规晋级默认 `execute_promotion=false`、`enable_auto_merge=false`；预演无 App secrets，不取得写令牌。正式步骤才创建 Bot 分支和 PR，私钥不进入预检及依赖安装。默认只建 PR，待实际保护、检查和独立评审，不宣称合并完成。请求自动合并须额外实时核验主干保护与仓库开关；读取失败则保留申请并停止该阶段。
- 导入默认 `execute_import=false`，预演无 Code 写身份。候选处理在隔离克隆中，保留作者和来源、禁候选钩子，不改写可信检出。正式步骤才注入隔离 Code 身份，只创建导入分支和 MR，不自动合并。
- 每个晋级写阶段立即保存映射，失败也归档脱敏状态；分支、PR、自动合并或导入 MR 写入超时先回读精确对象，同来源/运行/目标/内容才复用，不强推、不覆盖、不盲重试。
- 准备与正式发布证据绑定项目 `309686`、真实仓库 `ytz/wuying-sdk`、准确入口 `.aoneci/release-prepare.yml` / `.aoneci/publish-node-anpm.yml`。Agent 真实运行参数与授权审计必须一致；准备报告携带 `task-authorization.json`。历史 MANUAL 可按原契约复核但同样绑定入口；同名伪任务、缺参数、漂移、过期或预览冒充正式证据均拒绝。
- 公开安全扫描可 `workflow_dispatch` 固定完整 main 运行提交；保留 PR/push/schedule，依赖复核仍只在 PR。公开 CI/发布沿用现有显式接口，不增写权限。
- 公开生产写入以既有独立只读身份实时核验经典 main 保护和全部父级 rulesets，以及对应 `npm-production` / `release-production` 的独立审批、防自批、防管理员绕过与唯一 main 分支。无法读取即阻塞，保持 OIDC，不回退个人长期 token。

代码中的确认变量保持默认关闭。此前平台回读发现公开 main 未保护、无 rulesets、auto-merge 未开启且两生产审批环境缺失；本次未配置这些设置。入口注册、权限与凭据、保护、发布开关及独立复核结果接入须后续明确授权并回读，模拟测试不能作为上线验收。一次晋级授权不扩展为发包、设置修改或独立评审。详情见 [CI/CD 与公开晋级](../docs/ci-cd.md)。

## 首次 GitHub 迁移与 Node 发布

多语言版本准备与批次发布脚本、`.aoneci/release-prepare.yml` 和 `.github/workflows/release.yml` 已加入本地代码，默认预演；受控身份、检查接入及真实流水线验收尚未完成。旧首发 `releases/20261202.1.json` 继续沿用人工审核及原入口，不被新批次改写。首发公共包名为 `@wuying-team/wuying-sdk`（1.0.0）与 `@wuying-team/wuying-cli`（0.1.0），只有 Node SDK 计划发布：公共 npm 正式版及 GitHub Release 三附件、内网 anpm 派生 `@ali/wuying-sdk` 正式版和 master 预览版。准备与验证不代表已发布。

公开目标 `wuying-team/wuying-sdk` 当前并非空仓。历史归档中的 `bootstrap-github.yml` 是已经退役的一次性迁移入口：从确认过的公开 `main` 创建 `promote/bootstrap-*` 分支，以内网准入提交的完整文件树替换旧根内容，保留公开父历史和 `docs-site`，不复制内网提交历史、不强推、不自动合并。正常 `promote-github.yml` 的防覆盖逻辑不变，已有晋级记录后只能走正常晋级。

执行顺序与人工门禁：
1. 本地完成包名、CHANGELOG、发布计划及全部测试；维护者确认全仓许可、第三方再分发及敏感信息审核，文档负责人确认发布根目录 `docs-site/docs` 可用。不得仅凭 package license 字段认定全仓可公开。
2. 经授权提交推送并创建内网 MR（Merge Request，合并请求），通过质量与人工评审后合入 `master`，固定准入提交 `S`。新增入口文件不等于已在 Aone 注册流水线；注册与运行需授权。
3. 人工选择 `master` 的固定 `S`，显式填写 `expected_source_sha` 与刚回读的 `expected_public_sha`。`execute_bootstrap=false` 默认只预演；缺参数、公开 main 前进、已有晋级记录或开放 promote PR 时停止。
4. 获得远端写入授权且许可、文档切换已确认后，设置 `execute_bootstrap=true`、`publication_approved=true`、`docs_site_ready=true`。同次流水线重新执行所有准入检查及 YY 全量扫描，只创建待评审 PR（Pull Request，公开合并请求）。预演不取 App token；正式执行使用已有 App secrets，私钥仅在内存与匿名管道使用。
5. 为公开 `main` 配置 PR 审批与实际必需检查、禁止强推/删除及绕过保护，授权维护者合并迁移 PR。仓库设置与合并不是本地实现的自动操作。`.ci-results/bootstrap/mapping.json` 记录每个写入阶段，归档 `github-bootstrap-mapping` 保留 90 天；超时或部分成功先回读，不盲目重试。
6. 用 merge commit 合并，固定公开提交 `Q`，验证它包含单快照 `P` 且 `project(S)=tree(P)=tree(Q)`；squash/rebase 合并不符合本次来源契约。制品收集器在 Q 默认合并消息没有来源 trailer 时，只从同树、单父的第二父快照 P 恢复内网标记。从 `Q` 的 GitHub CI 取 `node-sdk-package` 内 `_output/ci-artifacts/node/` 的三份文件：实际 `.tgz`、`manifest.tsv`、`SHA256SUMS`。核验包名、版本、清单 commit 与摘要，另存 S/P/Q、内外 tree、投影策略、计划摘要和附件摘要的审计映射。
7. 经授权创建指向 `Q` 的 `js/v1.0.0` 标签及草稿，标题为 `Wuying Node.js SDK 1.0.0`；附件恰好为公共 `.tgz`、`manifest.tsv`、`SHA256SUMS`。人工运行 GitHub `publish-node.yml`：固定 Q、同提交 CI run ID 和批次，默认仅预检。先公共 npm 发布并回读、无写凭据消费者安装验收，再将草稿转正式 Release；同版本冲突停止，标签及附件不移动、不覆盖。
8. anpm 正式版可先人工发布，但不能替代 Q 的公开准入。双渠道批次须确认内网 latest、公共 latest 与正式 Release，单渠道成功只记部分完成。

首发准备校验：`make check-first-release`（等同 `node scripts/release/first-release.mjs`）；更新片段摘要及文档派生记录：`node scripts/release/first-release.mjs --write`。它们不升版本、不删除跨包未消费片段、不发布或修改任何远端设置。固定首发版本校验不加入后续常规 CI；`make check-ci` 运行迁移及首发校验器的离线测试。原始文档来源记录保持不变，派生摘要与历史包名例外均有单独记录。

本地 Aone 严格 lint 必须使用当前工作树的片段：`python3 scripts/ci/expand-aone-includes.py .ci-results/bootstrap-expanded.yml bootstrap-github.yml`，再执行 `a1 ci yaml lint .ci-results/bootstrap-expanded.yml --repo ytz/wuying-sdk --strict`。主 CI 与正常晋级入口使用对应入口文件名分别展开校验，不能让未推送改动误用远端旧 include。

公开 Node 兼容检查以当前精确矩阵为准：22.12.0、22.22.2、24.23.0，每项必须真实成功；发布门禁不再要求已不存在的 Node 18/22/24 旧任务名。本次不改变版本矩阵、依赖、SDK 生产源码或安全扫描规则，不通过删除检查取得通过。

## Node 双渠道发布入口（默认禁止真实写入）

- `.aoneci/publish-node-anpm.yml` 不配置自动 trigger。实测两次 Certification 成功后平台均未创建 `pipeline_run` 下游运行，因此改为 AI 在 Certification 成功后回读准确 master SHA、第一父空白基线和终态，再以获授权 Agent 显式运行。默认 `execute_publish=false`，只生成并校验候选；真实 preview/stable 写入必须显式开启，stable 另要求完整 SHA、版本、批次及批准。发布与远端验收 Job 仅在真实写入时运行，正式/预览共用非取消式串行组。
- 无凭据任务从同次 `node-sdk-package` 验证 manifest、run ID、提交、大小、SHA-256 和 passed，再安全解包派生。编译输出、声明、依赖与 exports 不变；只允许包名、版本、publishConfig、移除 scripts、精确安装/import 文档引用改变。实际候选安装验证 `@ali/wuying-sdk` 的 CJS/ESM/TypeScript。
- 预览版本 `<base>-master.<commitTimestamp>.g<fullSourceSha>`、tag=next；正式版取审核计划版本（旧首发为 1.0.0）、tag=latest。重跑版本稳定；只改目标 tag，禁止回退、覆盖或自动重试。远端 anpm 可重新封装目录，验收比较文件清单及逐文件摘要，记录真实远端压缩包摘要。
- `WUYING_ANPM_PUBLISH_ENABLED` 和 `WUYING_ANPM_AUTH_CONFIRMED` 缺失均按 false，认证未确认时以 `blocked-pending-official-noninteractive-auth` 拒绝写入。当前 `alios-8u` Runner 实测没有 `tnpm`；真实发布继续阻塞，直到内网固定工具链或镜像提供 `tnpm@10.8.2`，并确认官方非交互认证。不得在运行时从公网临时安装，不登录、不复制或读取个人配置。配置字段和开关存在不能作为接通证据；`npm-publisher@1.3.7` 声明 `innerToken` 也不证明其能安全发布本方案的固定候选与 next，维护者确认前不得配置认证或启用。
- 公共 `publish-node.yml` 沿用显式 main 入口，要求固定 Q 的 CI、实际 Node 22.12.0/22.22.2/24.23.0 和全检查、Q CodeQL、晋级 PR 的 CI / Required、Promotion policy、Dependency review 与当前快照人工批准、当前 attempt 的未过期制品及草稿三附件。发布任务读取原预检审计再重新回读；CI attempt 或 artifact ID 改变时停止，不能自动替换另一轮制品。平台开关 `WUYING_NPM_PUBLISH_ENABLED` 默认关闭，真实 npm 写任务要求实际 `npm-production` 审批环境，最终 Release 使用 `release-production`，写前只读回读不能由环境名称替代；写任务不安装项目依赖、不构建或执行消费者。
- npm 发布客户端单独固定 `npm@11.5.2`（已查询 engines 支持现有 Node 22.22.2）。常规发布 OIDC 绑定本仓 `publish-node.yml`/`npm-production`；首个新包可选择 `initial-token`，仅发布步骤临时注入团队批准的 `WUYING_NPM_INITIAL_TOKEN`。首发后核实可信发布并撤销 token；OIDC 模式拒绝长期 token 回退。scope/owner、凭据、审批环境/保护、入口注册和开关启用都须分别授权。
- 审计与候选独立归档，记录内网运行链接、S/P/Q、tree、批次、计划摘要、CI attempt、artifact ID、候选与远端文件摘要。失败始终上传脱敏阶段记录，不上传认证文件。安装指南见 `packages/js-sdk/README.md`；原 manifest 契约不变，双渠道映射单独保存。静态 lint 与模拟测试不代表真实发包通过。

验证发布逻辑：`make check-node-distribution`。新增 Aone 入口同样必须先用本地展开器生成 `.ci-results/anpm-expanded.yml`，再 `a1 ci yaml lint ... --repo ytz/wuying-sdk --strict`；不注册或触发远端流水线。

## 多语言版本准备与批次下载（尚未启用）

- 内网唯一写版本，四个单元为 `js-sdk`、`cli`、`java-sdk`、`go-mobile`。各包独立版本、共享批次，Go/移动端缺初版需显式输入；不修改 Go module 路径，不新增 Java/Go/移动或 CLI 包仓发布。
- 人工或获本次任务授权的 Agent 运行 `.aoneci/release-prepare.yml`：固定当前 master 的 `expected_source_sha`、新 `batch`、逗号分隔的 `units`、必要的 `initial_versions`。前序失败批次先恢复；已有完成记录通过 `evidence_runs` 指定 `publicRunId`，含 Node 时还需 `anpmRunId`。生成版本/锁文件/CHANGELOG、计划、含变化与迁移说明的预览及 patch，归档 `release-preparation-report` 保留 30 天。
- `execute=false` 默认仅报告。获批执行模式以 `execute=true`、`approved=true` 在同次运行再生成并验证允许文件，随后选择隔离的团队写身份，创建 `release/<batch>` 和内网 MR。相同来源和内容复用；冲突、master 前进、权限缺失或写入超时先回读并停止，不覆盖、不自动合并。结果 `release-request-result` 保留 90 天。
- 只读验收与写入身份分别使用经维护者配置的独立 Runner HOME；只读步骤的 GitHub token 必须只允许读取。`WUYING_RELEASE_REPO_WRITE_ENABLED`、`WUYING_RELEASE_REPO_WRITER_CONFIRMED`、`WUYING_RELEASE_REPO_WRITER_HOME` 和 `WUYING_ARCHIVE_READONLY_*` 当前只是拒绝缺配置的门禁，不代表团队身份可用。普通 MR 的证据回读仍需接入受控可信任务，禁止向业务分支注入这些身份。
- 归档使用同入口 `operation=archive`，从正式成功运行回读来源/计划/制品摘要和逐单元渠道，生成 `release/archive/<batch>` 申请。原文与 manifest/evidence 独立审核合入，不改发布时的 S/P/Q。旧首发必须同样核验 anpm、npm 和正式三附件，不推定历史手工发布已完成全部渠道。
- 审核准备 MR 合入 master 后，固定 S 重新检查，Node 正式 anpm latest 仍须人工批准；首次 bootstrap、后续 promote 创建公开投影 PR，人工 merge commit 后固定与 P 同树的 Q。
- 人工运行 GitHub `.github/workflows/release.yml`，本次 main 运行 SHA 必须等于输入 Q，绑定同提交成功 CI run ID，默认预检。经 `release-production` 审批、`WUYING_BATCH_RELEASE_ENABLED` 启用才创建草稿与附件；含 Node 还需公共 npm 门禁和 `npm-production`，先公共发布及无写身份安装验收，再正式 Release。新旧公共入口共用非取消式串行组，避免回退或竞态。
- 新批次标签 `release/<batch>` 不是 Go module 发布标签。下载包括选中包实际安装包、Java 8/11 验证的 JAR 归档、Go 带版本源码、Android/iOS 明确标注的源码；不承诺 AAR/XCFramework。公开 CI 在 Go 检查成功后增加移动源码制品；内网主 CI 原五份下载契约保持不变。
- 仅用同一 Q/CI attempt 的原制品，不重建。每包 manifest 与 `release-manifest.json`、总 `SHA256SUMS` 一起作为 Release 附件；完成记录 `batch-public-acceptance` 保留 90 天。错误版本/来源、过期或篡改制品、同版本冲突均停止。

离线验证：`make check-release check-ci check-docs check-first-release`。发布准备展开后执行 `a1 ci yaml lint .ci-results/release-prepare-expanded.yml --repo ytz/wuying-sdk --strict`；anpm 与申请证据复核入口同样展开严格校验。静态检查不证明入口已注册、实际 MR 已创建或真实包仓发布成功。GitHub CI 的 common 已包含 `scripts/release/**`、`releases/**`、`.changes/**`，策略检查防止遗漏这些共享检查路径；未经完整检查不得启用发布。

### 发布申请的独立证据复核

`.aoneci/release-evidence-check.yml` 是独立人工或获授权 Agent 只读入口，不挂入会加载业务分支配置的主 CI。平台必须限制配置来源为已审核的 `master`、隔离只读身份，并核实合入门禁的结果接入；仅填写默认分支、运行时检查或确认变量不能证明这个安全边界。上述平台配置尚未验收，`WUYING_RELEASE_CHECK_TRUSTED_ENTRY_CONFIRMED` 缺失时拒绝运行，不自动注册或启用。

输入固定 `expected_source_sha`、成功的 `preparation_run_id`、申请唯一 `request_id` 和 `expected_head_sha`。从该准备运行取报告后，可信 master 程序重新生成并回读正式渠道，核对准备运行的仓库、入口、状态与来源，以及申请标题、报告摘要、单父提交和完整文件树。候选分支只 fetch 和比较 Git 对象，不 checkout、不执行其脚本，不选择写身份。master 或申请分支变化时停止并重新复核。

成功结果 `release-request-evidence-check` 保留 7 天，绑定仓库、申请编号、base/head 提交、批次、报告摘要和准备运行；它不是合并许可。平台接入必须回读本次成功运行并精确匹配当前申请，候选更新后旧结果失效，不能用评论、上传的成功 JSON 或任意同名任务代替门禁。当前普通 MR 仍在正式证据缺失时失败停止，独立结果尚未自动替换该检查；平台接入完成前不得合入需要正式证据的准备或归档申请，也不得关闭原检查绕过。这不影响不含正式证据的流程实现 MR。

## CLI 原生 SQLite

CLI 使用 IndexedDBShim → websql-configurable → better-sqlite3 13.0.3。
该版本内置平台预编译文件，没有安装编译 hook，加载器优先选择 `prebuilds`。
因此 `npm_config_build_from_source=true` 本身不能保证使用当前镜像编译的库。
旧 CI 的 `GLIBC_2.33 not found` 来自这个预编译文件。

CLI 任务在同一个 Step 内安装系统开发库、执行锁定安装、运行
`npm run ci:build-native-sqlite --prefix packages/cli`，然后构建和测试。
GitHub 的 AlmaLinux 8 兼容任务保留 glibc 2.28 运行基线，但源码编译前启用官方
GCC Toolset 13；系统 GCC 8.5 不支持 better-sqlite3 13 使用的 `-std=c++20`。
工具链升级只影响 CI 编译器，不抬高发布制品的 glibc 基线。
GitHub container job 在 checkout 后使用真实步骤 HOME，将 `safe.directory` 精确绑定到
`GITHUB_WORKSPACE`，供后续制品脚本读取 Git 元数据；禁止使用 `*` 放宽仓库信任边界。
脚本使用当前 npm 自带的 node-gyp、已安装 Node 的头文件以及 `--force_build=1`；
编译成功后移除本次 CI 安装中当前平台的预编译文件，并通过默认加载路径执行内存 SQL。
编译或加载失败立即终止。没有修改 lockfile、发布包的安装行为或系统 glibc。
升级 better-sqlite3 必须重新验证脚本内的版本约束及加载顺序。

本地重现（先具备编译工具和 Node 头文件）：

```bash
export npm_config_nodedir="$(dirname "$(dirname "$(command -v node)")")"
npm ci --include=dev --prefix packages/js-sdk
npm ci --include=dev --install-links --prefix packages/cli
npm run ci:build-native-sqlite --prefix packages/cli
npm run build:sdk --prefix packages/cli
npm test --prefix packages/cli
```

macOS 源码编译和测试通过不代表 Linux 镜像验证完成；Linux 最终证据来自同一提交的 CI。

## 跨语言覆盖与 Node 测试

`packages/go-sdk/scripts/check-js-api-parity.mjs` 用 TypeScript AST 检查当前七个共享
Manager：Agent、Conversation、Attachment、Workspace、Runtime、Skill、Credit。
不再引用已经删除的 Resource/Model/CloudAgent 文件；只统计公开实例方法，不受缩进影响。
AspManager 是浏览器 DOM/ASP 能力，不属于 Go 表面。名称覆盖不替代行为验证；云管理
模拟器检查由 `js-cloud-manager-parity.mjs` 执行，其他业务由各语言测试覆盖。

10 MiB 协议向量及 10 万次真实 ACK 回收是有界压力测试，分别使用 30 秒测试预算，
保留原数据量和断言；其他用例仍为默认 5 秒。RPC pending/reopen 测试在确认派发后
取消本地等待，不依赖 100 毫秒内完成数据库初始化，仍断言原请求只写一次及重开只查询。

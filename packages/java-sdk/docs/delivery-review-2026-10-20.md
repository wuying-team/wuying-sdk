# Java SDK 本次交付审查记录

日期：2026-10-20。源码基线：SDK `3aa81c2cec4d898d2a4d51f05787b5712f2a4205`；Gateway文档工作区基线`d2a962e49d8828d9464919a60a82fb153089bcfa`。用户要求补齐剩余Java能力，沿用JDK8/11与已确认的新Go基线。本文为首次提交/推送前的实施验收快照；后续 Git 状态以仓库为准，本文不表示 Maven 制品正式发布。

## 范围与所有权

| 仓库/范围 | 本次变更与归属 |
|---|---|
| SDK独立工作区，分支codex/java-sdk-gateway-im | 新增wuying-sdk-java源码/测试/构建/示例/证据；根.gitignore删除原Java整目录忽略及相邻空行 |
| Gateway文档工作区 | docs/architecture/23-JavaSDK开发实施方案.md及README导航；无运行代码变更 |
| 其他SDK工作区/Go/JS | 只读参照；未复制或吸收用户已有脏改 |

首批未提交Java文件属于同一任务，继续保留并完善，不当作其他用户改动。无删除/替换已发布JavaAPI、无既有Java数据迁移。未stage、commit、push或发布。

Gateway拥有业务执行、路由和会话事实；Java SQLite拥有本地副本/Inbox/Outbox/游标与恢复checkpoints。宿主注入Store由宿主关闭，单文件独占。认证令牌只在内存；真实测试仿照JS demo只读本机Shell认证文件，不修改hosts/安全设置，也不记录凭据。

## 验证证据

平台仅macOS arm64：Zulu8u504（1.8.0_504-b01）、Temurin11.0.32.1+1。Linux amd64/Windows amd64未验证，六组合CI只有模板，未接远端Runner。

| 验证 | 结果与证据位置（SDK模块内） |
|---|---|
| scripts/verify.sh | 两版各267单元+29 fake IT，0 failures/errors/skips；.local/final-dual-jvm.log |
| 隔离原始报告 | .local/jdk8-test-reports.tar、jdk11-test-reports.tar；均包含Surefire/Failsafe，fake归档无RealIT |
| Java8合同 | release8、AnimalSniffer、有效运行字节码/SQLite、实际halt子进程恢复通过 |
| 同制品smoke | scripts/artifact-smoke.py复制同一SDKJAR+runtime依赖到临时目录，编译一次release8 helper，两版JVM通过；宿主metadata诱饵不污染SDK版本 |
| 真实只读 | JDK8/11读取6个授权Runtime，找到在线Gateway24个产品Agent；.local/real-jdk8.log及real-jdk11-runtimes.log |
| 真实实写 | JDK11 ConversationRealIT建标记会话→sync→发送一次无工具提示→Turn completed→读消息→归档，.local/real-write-jdk11.log；.local/real-reports.tar |
| 独立示例 | Maven install-file本地安装已验收JAR；examples/basic独立构建，并在JDK8/11真实查询目录均exit0/6 Runtime；构建日志.local/example-build.log |
| 依赖与SBOM | 9runtime JAR对比HTTPS Central同字节，2026-10-20 OSV公开坐标查询0命中；docs/runtime-*.json；target/wuying-sdk-java-runtime.cdx.json通过官方CycloneDX1.5 schema本地验证 |
| 脚本/profile | Python AST、本机工具链配置通过；Windows明确选java.exe/javac.exe，实际待Runner；双JVM profile同时启用按预期失败 |
| API来源 | 382声明+54宿主方法入口映射，无UNMAPPED；原Go清单历史planned标签不修改；不把映射或fixture解释成全部真实能力验收 |

最终本地JAR SHA256：`3d4323eab4a03d99060323d8d44ad7d9873accd9b7bb0264130d7c48d4a45c81`。301份代码/测试/脚本/POM/CI/example文件清单（排除文档、target、.local），按相对路径字典序累加`path UTF8 + NUL + file bytes + NUL`，SHA256：`1cf595af0e19f412da1528965546c60baa03cadd62170d99e5dd32b8bb6171bd`；逐文件清单.local/code-manifest.json，报告摘要.local/final-evidence.json。最后完成发布状态单调升级、自发持久化Inbox分类及首次元数据缓存保护后，重新执行完整双JVM验证并归档；两版同制品smoke再次通过。

## 独立代码审查

全新review-only审查者未参与实现、未改文件，读取完整新文件/合同/固定Go，修复阻断项后签收；不继承10-18基础批次的审查结论。

- java_business_final_review：**PASS**。受理/观察/流取消、独立回调、饱和队列错误、附件/交互、版本身份、raw stream限额/到期清理等已复核；独立核对双JVMtar及重跑制品smoke。153业务源码hash（path+NUL+bytes+NUL）`686d52eca5db272fecdd58b22c6f89c6e85e429e434a5daba01b8d7af03057bb`。
- java_transport_final_review：**PASS**。修复FrameLink多响应、relay取消/ACK回收、成员代际/Outbox回执CAS、stream未决屏障、设备unknown、广播TTL、历史续页和自定义Store预算。独立重算最终301文件hash一致；并复核Windows文件名/SBOM脚本、accepted到persisted升级、自发Inbox分类与首次元数据保护。传输/认证/HTTP/Store/协议及同包测试38文件指纹（path+NUL+逐文件SHA256二进制）`531cf0d25680de91a46e0f827d846b8848f413496bd0d069296bb214558bfbe2`。

当前无未解决的确定P1/P2。两个审查者分别核对测试/制品证据；通过范围不延伸到未执行的真实能力或平台。

## 无上下文读者审查

全新无上下文reader-only `java_complete_doc_reader`：**PASS**。完整阅读适用合同、两仓当前文档/入口/必要源码和实际证据，全程未改文件、未联网、未读认证文件。发现的目录树、观察签名和context预算措辞已修正并复核；独立重算最终301文件/JAR/两份报告hash一致，确认每版267单测+29 fake全0，未混入RealIT。

| 读者实际问题 | 可独立获得的答案 |
|---|---|
| 当前实现与未完成范围？ | Client、7Manager、认证/传输/Store/业务/宿主入口已补齐；完整真实能力、部署组合/性能/跨平台及发布仍待验收 |
| planned是否表示Java没实现？ | 原Go清单历史标签；382声明+54宿主入口另表映射，映射不等于真实验收 |
| JDK和平台通过什么？ | Java8同制品在macOS arm64两版JVM通过；Linux/Windows及六组合CI尚未验证 |
| 怎样构建、选测试和跑例子？ | 本地toolchain/verify/install-file/basic工程入口明确；默认fake，真实只读/实写分别opt-in |
| 真实凭据及副作用？ | 测试只读Shell三元组，正式SDK不读；实写建标记会话、发送一次提示、等待终态并归档 |
| 谁拥有Store和状态？ | Gateway拥有业务执行/路由，Java拥有本地副本与恢复状态；单文件独占，注入Store由宿主关闭 |
| 取消/unknown/自发记录？ | 本地取消不发业务取消；保留ID/冻结包查询后重试；回执单调升级、自发Inbox不调用remote handler |
| 归属与审查状态？ | Java模块、忽略规则及Gateway两文档；Go/JS未改，两独立CR与本文读者审查PASS，未commit/push/publish |

## 最终合同与残余风险

Contract review：**WARN**。Change impact：**MEDIUM**。

- ARC-001/002/003/004 PASS：Java业务→传输/协议/Store，无Provider特例或Gateway分层改动；消费冻结合同，业务与本地副本owner不互换。
- CTR-001/DATA-001/SEC-001 PASS：Java语言绑定和不支持语义明示；事务、代际、未知写恢复、单文件锁和凭据隔离有实现及验证，未放宽TLS/权限。
- DOC-001/REV-001 PASS：方案、导航、SDK README、API绑定、交付记录同批更新；归属见上表。
- REV-002/DOC-002 PASS：新审查者最终签收，读者问答与纠正证据见上文。
- VAL-001 WARN：已验证平台本地检查与列明真实冒烟通过；真实附件/审批/多端冲突、真实断网/性能、Gateway/IM准确部署版本、Linux/Windows、CI接线及正式仓库/签名发布尚未完成。
- Human confirmation：无未决架构例外。用户已选择3aa81c2与JDK8/11、授权补齐及本地联调；未申请缩小平台支持承诺，也未将未验证平台报为通过。

## 分支集成复核（2026-10-20）

按用户要求，将 Java 提交 `8ffd717` 合入目标 `feature/gateway-im-optimzie` 的 `cdabfef`。目标已有的 Go/JS 内容完整保留，Java 运行代码/测试/构建脚本仍为上述301文件指纹；本次只补充 README 及本节的集成/维护说明，不升级冻结Go基线。目标后续Go/JS新能力不计入Java原验收声明。

集成后重新执行 `scripts/verify.sh`：JDK8/11各267单测+29 fake，0失败/错误/跳过，两版同一制品smoke通过；当前证据为 `.local/integration-dual-jvm.log`、`.local/integration-evidence.json`。重建制品的时间信息与首次验收快照可不同，首次JAR hash不代表本次重建制品hash。

维护WARN：`map-java-api.py`读取相邻Go工作树且无独立冻结校验，在最新Go上直接运行会改变宿主方法清单。README已明确要求使用独立的3aa81c2工作树再生；脚本的自动冻结保护留后续维护，不影响本次Java运行或合并。集成独立CR与文档问答在推送前完成并记录于提交消息；原代码审查和本节验证不替代外部发布门禁。

集成独立审查者 `java_sdk_branch_integration_review`：代码集成审查 **WARN（无阻断，可提交推送）**，DOC-002 **PASS**。独立重算301文件指纹/冻结源hash及两个报告归档均一致；Java首次验收代码审查继续有效。当前集成制品SHA256为 `839706573137e8a0a0811865f42f022e16f58297c981a15bb0b8e090cb3f4c61`。

| 本次集成读者问题 | 独立答案与证据 |
|---|---|
| 是否升级到最新Go/JS语义？ | 否，README及本节仍明确3aa81c2；最新分支新增方法未冒充Java已实现 |
| 重建hash变化是否源码漂移？ | integration-evidence与初次快照分开；301源码指纹不变，两版同制品smoke通过 |
| 能否在当前树直接再生映射？ | 不可；须使用冻结引用工作树，维护WARN已明确 |
| 是否覆盖目标Go/JS？ | 没有；暂存树对照目标逐字保留，仅Java模块及根忽略规则变化 |
| 两版通过是否等于正式发布？ | 不等于；跨平台、准确部署组合/完整真实能力和发布门禁继续保留 |

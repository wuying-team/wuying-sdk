> 历史对齐与验收记录：下文旧 CloudClient/IM Admin 公开面仅描述当时基线，不属于本次首版客户合同。现行范围以[首版对外边界](customer-api-boundary.md)为准。

# Java / Node 能力对齐交付记录

> **当前范围 v1.6（2026-11-06 开始）**：在 `codex/java-sdk-unified-im@34a9eba` 上补齐全部适用纯 JVM 的 Node 公开能力，保留 Java 管理员扩展，ASP 按用户决定不适用。最终新验证和审查见文末“完整公开面补齐验收”；下文原 Node 对齐、统一整合和真实冒烟仅覆盖各自历史范围。


日期：2026-11-06。参考基线 `4d52a1af8010507a829f3817c0b43c37fdd97a6e`，实现工作分支 `codex/java-sdk-node-parity`，模块 `wuying-sdk-java`。本轮只修改 Java 模块；相邻 Go/Node 源码保持参考状态。Java 首次交付记录移至 [2026-10-20 历史档案](delivery-review-2026-10-20.md)，其审查、制品指纹及线上验证不延伸为本轮新增代码的验收。

## 交付内容

七类通用 Manager 的 114 个 Node 公共方法均有 Java 对应入口。新增专家/模型/产品与思考配置、侧栏摘要/分组、执行取消/steer/composer、持久回执、IM 独立历史、实时过程、草稿/工作区/IM 群文件。IM 同步升级到 v1 目录串行交换和持久增量恢复，机器发布支持 ordered_v1，relay 支持服务端去重和会话序号围栏。默认保留 legacy 就绪策略，scoped 为显式配置。

公共映射见 [node-parity-baseline.json](node-parity-baseline.json)，行为和边界见 [node-alignment.md](node-alignment.md)。Node 的三个 ASP 浏览器渲染方法不属于 JDK 8/11 JVM 绑定；五个资源目录/选择接口仍与 Node 一致返回 UNSUPPORTED。原阶段机器批次使用固定有界参数；v1.6已增加全部11项配置，见文末。未发布 Maven 制品。

## 原 Node 对齐阶段验证结果（不含本次管理员整合）

原 Node 对齐阶段两版各 **363 项单元测试 + 40 项 Fake Gateway 集成测试**，0 failures/errors/skips；同一 JAR 的两版隔离 smoke 均通过。平台为 macOS arm64；编译器 JDK 11 release=8，运行时为 Zulu 8u504 和 Temurin 11.0.32.1。Linux/Windows Runner 尚未执行。

- `scripts/verify.sh`：分别执行 JDK 8/11 verify，含单元/故障注入、共享协议向量、Fake Gateway TLS 集成、Java 8 API/有效字节码检查；两份报告独立归档。
- 制品 smoke：复制同一个 JAR 和依赖到源码目录外，两版 JVM 检查 SQLite 及 SDK 版本资源隔离。
- Node 行为样例：直接运行固定 Node 源码生成 22 个摘要、执行、展示、模型目录案例，Java 独立消费 JSON，无 Node 运行依赖。
- 新集成：稳定 mutationId/clientCommandId 不重复写、未知回执查询恢复、执行版本预检、IM 冷目录/历史无 Gateway 执行会话、专家禁用状态、思考配置、草稿提交即发送、scoped 摘要不等待 Agent 目录、机器批次和 relay 围栏/兼容握手。
- 其他新增故障验证：分片 scratch 恢复、私有内容/删除/脱敏隔离、目录真实交换串行及取消占位、旧连接响应拒绝、冻结批次重启复用、部分/乱序/重复回执拒绝、异常群暂停和单写租约竞争。

证据位置（均在模块内，忽略提交）：

| 证据 | 文件 |
|---|---|
| 双 JVM 完整日志 | `.local/parity-dual-jvm.log` |
| JDK 8 原始报告 | `.local/jdk8-test-reports.tar` |
| JDK 11 原始报告 | `.local/jdk11-test-reports.tar` |
| 报告数量与制品 SHA256 | `.local/node-parity-evidence.json` |
| 真实只读尝试 | `.local/parity-real-read-jdk11.log` |

原 Node 对齐阶段 JAR SHA256：`7610682cad52550845ef677226be7de1d5d52ef090bc8c045f45ee1f1d73ce55`。JAR、sources/Javadoc 均位于 `target/`；未上传制品仓库。

源码/测试/构建文件 417 份，按相对路径累加 path + NUL + bytes + NUL 的 SHA256：`58652f29a2dbb92827424e28cfabc06bb6902bcb1e61e01d384e544e7539acd7`；规则与逐文件 hash 保存在 `.local/node-parity-evidence.json` 和 `.local/node-parity-source-manifest.json`。

## 实际部署与范围

本地 FakeIT/共享向量不能证明真实 Gateway/IM 已部署所有新端点。本轮 JDK 11 只读联调未通过：当前 Shell 登录态在 ListAgentInstances 返回 HTTP 400 / NOT_LOGIN；Java 公开异常为 BUSINESS_REJECTED/confirmed。未进入 Gateway 新端点，未重跑真实写入和附件/审批全链路。安全诊断仅记录状态码/错误码（`.local/parity-real-read-diagnostic.json`），不记录令牌或响应原文。JDK 8 不重复尝试同一失效登录态。真实部署版本组合、多端争抢、吞吐/长期运行、跨平台和 Maven 发布仍须在对应环境验收。

没有给 SDK 增加生产 TLS 信任绕过、Shell 凭据自动读取或请求体日志。SDK 凭据只保留内存；新增回执只持久化摘要/关联身份，草稿保存摘要与公开回执，机器队列按发布职责保存待发数据。未知业务写不以新 ID 重放。


## 统一整合验收（2026-11-06）

用户明确授权按 Node 整体模型优化并合并两套 Java 实现。HIGH (human accepted) 的范围是新增管理员认证模式及现有 Manager 管理扩展，保留原普通构造/114个Node方法/公开AgMessageClient；不更改权限owner、旧SQLite格式或服务器协议，不修改Go/Node运行代码。

基线/归属：整合父 `f8b6dd4`（Node与`4d52a1a`完全相同），管理员merge parent `3222c06`；原普通Java `codex/java-sdk-node-parity@4d52a1a` 的297项既有变更先记录hash后复制，原工作区保持原样。使用独立worktree，合并先no-commit。不可只合并分支HEAD而漏掉已授权的未提交对齐实现。

- 统一入口：WuyingClient + 现有ConversationManager；无公开ImManager。内部AgentImClient仅适配已有普通Messaging和管理员实现，不复制连接、业务副本、认证刷新或游标。
- 管理身份跳过普通Authentication/云HTTP/SQLite；最终范围由IM授权。根Client管理自有资源，注入游标Store仍归调用方，身份切换必须更换Client/namespace。
- 七组管理扩展使用CompletionStage/非空CallContext/脱敏BusinessException；Page复用公共模型；管理原始durable、固定授权snapshot、发布Receipt保留独立语义，不伪造Runtime/Turn/产品Message。当前Node没有这些管理扩展，不能计入已有114项对齐数量。
- 原管理员5项缺陷已在隔离整合树修复：分配前WS内存限额/禁压缩、拒绝重定向、主动Close回包与回收、初次open代际安装、永久错误与无进展重连预算。另按独立审查修复Token provider阻塞期间取消/关闭的栅栏，以及普通会话列表pin/order/成员agent过滤和thinkingLevel配置语义。
- 早期定向证据：106项初始化/传输/订阅专测和9项统一入口fake流程通过；最终全量另含provider栅栏、首次主动同步等后续修复。
- 最终JDK8/11各515项单元测试、40项Fake集成测试，0失败/错误/跳过；Java8 API签名与同制品smoke均PASS。独立CR/读者最终结论见下表，不沿用旧PASS。
- 管理员真实IM/预发、六平台组合和容量/生产审计验收：NOT_RUN。普通历史真实冒烟和管理员历史L2不作为本轮新证据；不发布Maven制品。

编辑前合同WARN；旧BLOCKED通过修复+回归+新独立审查后才能解除。根Gateway架构23篇v1.5与SDK README/java-binding/node-alignment及管理员04/05/STATUS已同批更新；最终结果以下追加记录为准。


### 最终验证与审查

| 验证 | JDK8 | JDK11 |
|---|---|---|
| 单元测试 | 515 PASS | 515 PASS |
| Fake集成测试 | 40 PASS | 40 PASS |
| 失败/错误/跳过 | 0/0/0 | 0/0/0 |
| Java8 API签名与运行依赖字节码 | PASS | PASS |
| 同一个SDK JAR制品冒烟 | PASS | PASS |

本轮本地证据目录：`/private/tmp/wuying-sdk-unified-im-evidence-20261106`。`validation.json`为双JVM计数，`jdk8-verify.log`/`jdk11-verify.log`为完整日志，`jdk8-surefire-reports`/`jdk8-failsafe-reports`和`jdk11-surefire-reports`/`jdk11-failsafe-reports`保留各自XML；`runtime-properties.json`记录实际JVM，`artifact-smoke.log`记录同制品冒烟，`artifact-sha256.json`记录三个JAR，`independent-review-source-manifest.json`为执行内容审查清单。临时证据路径是本次本地运行位置，可按上述命令重建，不是制品下载地址。

当前整合 SDK JAR SHA256：`05073c1cf1f1adfef6301a0f5f3d80ff6c8f16105a6ea545810286b8fea3e777`；sources为`c67ef1394329cc65e86f3364533da682e2e8faeffdd5693ccc1457e2a0abab7a`，Javadoc为`343b31cd573f9aa584cdb76f2c2598fc798ca8a9472675dac5fb7013f3dace25`。制品位于SDK `target/`，runtime CycloneDX inventory同时保留于target及证据目录。

实际运行：macOS arm64，Zulu 1.8.0_504 与 Temurin 11.0.32.1；编译为JDK11 --release=8。两份独立Surefire/Failsafe报告、verify日志、runtime属性和制品SHA256均留存；没有用一版JVM报告充作另一版。初次全量暴露首调用sync缺少Runtime Target，修复生产入口并保留首次调用回归后，双JVM重新全量通过；没有通过预先listAgents隐藏该缺陷。

```
./mvnw -o -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 clean verify -Pjdk8-runtime
./mvnw -o -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 verify -Pjdk11-runtime
python3 scripts/artifact-smoke.py
python3 scripts/check-node-parity.py
python3 scripts/export-sbom.py
```

Node入口清单核对114/114（浏览器专属3项除外），46个冻结协议source hash与Node源hash逐项一致。新SDK JAR、sources、Javadoc已构建，CycloneDX inventory覆盖原9个固定runtime依赖和本次SDK JAR；依赖ledger时间保留，不把重新导出SBOM当作新漏洞扫描。真实管理员IM/预发、Windows/Linux、容量及生产审计仍NOT_RUN。

审查身份：base `f8b6dd4f86753af3777c7eb707d33c6b4c7a4a87`，merge parent `3222c067b231205dcc543dc5fc15beb0a2bd2054`；484个执行/测试/资源/脚本/示例文件按path+NUL+bytes+NUL独立指纹为`764ad365889354ca000e998c7da70277f2b5641ac7fa00866791d48f475064bb`。普通原工作区297项变更逐文件保留，无源码缺失；全合入视图只含Java，未删除tracked文件。

| 合同项 | 结果/证据 |
|---|---|
| Contract review | WARN：所有本地阻断项已修复；外部管理员真实权限/预发/跨平台/容量和发布门禁仍未完成。 |
| Change impact | HIGH (human accepted)：用户明确选择统一Node模型、管理员初始化和合并两套实现；无安全降级/旧API破坏或架构例外。 |
| ARC-001/002/003/004、DATA-001、SEC-001 | 当前源码检查通过；单owner、普通/管理身份与Store隔离；逐帧分配前限额、禁压缩/重定向、正常TLS、provider迟到准入和取消/关闭均有回归。 |
| CTR-001 | 普通Node模型/分页/配置/sync语义复核；管理扩展和错误映射同批记录，无服务端协议单边改写。 |
| VAL-001 | 当前平台双JVM全量与制品PASS；未取得的外部验收明确NOT_RUN。 |
| REV-001 | 固定双父基线、原297项hash清单、独立worktree、完整staged/unstaged/untracked视图；只Java，原分支保留。 |
| Independent CR / REV-002 | PASS：全新review-only审查完整合入视图和484份执行内容；独立重跑取消/关闭探针，解析双JVM全量XML，所有发现项修复并复核。 |
| Document reader / DOC-001/002 | PASS：无上下文reader独立回答统一入口/七组扩展/Owner/暂停终态/UNKNOWN/历史验收问题；复核两版XML、三个制品SHA及484份内容指纹。 |
| Human confirmation | 无额外待决架构例外；本次不发布Maven制品。 |


## 完整公开面补齐验收（v1.6，2026-11-06 开始）

本轮基线为已推送的 `34a9ebadf8a02caa2330c16dc7dc9c1a57843f4c`，Node 能力冻结 `4d52a1af8010507a829f3817c0b43c37fdd97a6e`（feature/gateway-im-optimzie@f8b6dd4 的 Node 相同）。用户明确要求以 Node 为基准补齐 Java、保持纯 JVM/ASP不适用，并保留已有 Java 管理员扩展。影响 HIGH (human accepted)，无新增架构例外。

范围仅 SDK 的 wuying-sdk-java/** 和 Gateway 架构23/导航；Node/Go/Gateway运行代码只读，原297项工作区保留。单Authentication/Store/连接/目录owner保持，未知写不盲重放，正常TLS和有界资源不降级。私有queueIdentity是原队列记录的加性恢复字段，不改SQL表，不进入wire/公开状态，也不改写已冻结批的ID/hash。新增完整清单不把类型/别名计成业务方法，不把源码存在当成行为验证。

本轮修正了原方法清单之外的认证/CloudClient/错误与配置、云Agent/场景URL/技能/Credit/响应映射、宿主目录/事件/状态/stream查询与packet、11项批次配置及取消恢复。API和语言绑定见[java-binding](java-binding.md#完整公开面补齐v16)，逐项源追溯见[node-public-surface.json](node-public-surface.json)。原114方法和46个协议来源检查继续保留。

最终证据在 `/private/tmp/wuying-sdk-full-node-parity-evidence-20261106`，这是本地可重建运行位置，不是制品下载地址。本节不沿用v1.5的515+40或旧审查PASS；当前实现冻结后重新执行全部验证。双JVM全量日志、独立Surefire/Failsafe XML、同制品smoke、源/制品指纹与本轮独立审查在此目录收口。

可重建命令（需按README配置真实JDK8/11 toolchains；fake服务需本地端口）：

```sh
./mvnw -o -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 clean verify -Pjdk8-runtime
# 先归档 target/surefire-reports 和 target/failsafe-reports，再运行下一版JVM。
./mvnw -o -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 verify -Pjdk11-runtime
python3 scripts/artifact-smoke.py
python3 scripts/check-node-parity.py
python3 scripts/check-node-public-surface.py
python3 scripts/export-sbom.py
```

本轮没有重新取得真实Gateway/IM的准确部署SHA，没有跑新增能力全部真实服务验收、真实管理员权限/预发、Linux/Windows、容量/长期运行或Maven发布；均为 NOT_RUN。历史成功/失败不会冒充本轮新证据，也未新增Shell凭据自动读取或trust-all。


### v1.6 最终验证（2026-11-07）

| 验证 | JDK8 | JDK11 |
|---|---|---|
| 单元测试（含故障/崩溃/共享向量） | 569 PASS | 569 PASS |
| Fake集成测试（本机真实HTTPS/WSS） | 68 PASS | 68 PASS |
| 失败/错误/跳过 | 0/0/0 | 0/0/0 |
| Java8 API签名与运行依赖字节码 | PASS | PASS |
| 同一SDK JAR独立冒烟 | PASS | PASS |

运行环境仍为 macOS arm64，实际 Zulu 1.8.0_504 与 Temurin 11.0.32.1，编译器JDK11 --release=8；两份独立XML和verify日志分别归档，没有复用一版JVM报告。与基线515+40相比，本轮增加54项单测、28项FakeIT。

原114适用方法清单检查PASS；完整清单490条（包含230个根导出、类型/别名及重叠的接口/配置映射）为 SOURCE_MAPPING_OK，无missing，并不是490个业务操作。完整冻结Node src为288文件，另46个协议来源hash核对PASS。修改Node源、移除Java声明、删清单项的3个负向探针均被拒绝。模型生成器重复空JsonAlias问题已修复，稳定后第二次运行379份主源码hash零变化。

独立CR发现并修复5项问题：截断水位推进后排出已缓存stream end并通知closed；入队前加入同一owner刷新任务；批次自发echo在原Inbox事务验证原信封owner；云Agent备用列表/字段和缺省total；FOTA的ProtocolType=1。前三项原独立探针在修复源码上重新--release8编译，JDK8/11均通过。首次JDK11全量还暴露旧150ms测试可能在发出前超时：测试改为先latch确认服务端收到了写，再断言TIMEOUT/unknown及原ID恢复，不再把任意异常当丢回执证明。旧关闭race的错误处理也先检查代际并隔离Store关闭异常。修复后双JVM重新全量通过，初轮报告只作诊断历史。

最终制品位于 target/，未上传Maven仓库：

| 制品 | SHA256 |
|---|---|
| wuying-sdk-java-0.1.0-SNAPSHOT.jar | 33fc629cb6d7032c99923fe006280b18a04a2d5e4e5e524f7bae6d9673d0efdf |
| sources.jar | ac99e0ad0f01456f3ff890c35eed49ce5ec3d4e27db283efc4819dd8b2d2851d |
| javadoc.jar | 47b78dd4bfd360f67c6ef2e7d338bd09d7e17bc6c5bbacde7dee87a916522d2f |

执行/测试/资源/脚本/示例537份文件的 sorted(path + NUL + bytes + NUL) SHA256为 `76ae6fcdcb36a9b11ad263806d3a137654220565fe13589dbabd82a089767188`。源码内容指纹不包含文档和构建产物；文档另由读者审查。源集合冻结在 review-source-manifest.json，完整staged/unstaged/untracked归属视图在 final-scope-ledger.json 和 independent-review-views/；本次没有删除tracked文件或改Node/Go。内容从未暂存移动到暂存/commit不改变此审查身份，push前另核对commit元数据及upstream聚合差异。

| 本地证据文件（本轮证据目录内） | 用途 |
|---|---|
| jdk8-verify.log / jdk11-verify.log | 最终完整Maven日志，均BUILD SUCCESS |
| jdk8-surefire-reports / jdk8-failsafe-reports | 实际JDK8 XML，569/68 |
| jdk11-surefire-reports / jdk11-failsafe-reports | 实际JDK11 XML，569/68 |
| validation.json / runtime-properties.json | 计数、实际JVM及平台 |
| artifact-smoke.log / artifact-sha256.json | 源码目录外同制品运行及3个JAR指纹 |
| public-surface-check.json / public-surface-negative-probes.json | 490条源码映射检查和负向探针，不是行为等价证明 |
| generator-idempotence.json / protocol-source-check.json | 生成器重复运行及冻结协议来源检查 |
| wuying-sdk-java-runtime.cdx.json | 原9个固定runtime依赖及本次SDK；不是新漏洞扫描 |
| independent-cr.md / document-reader.md | 本轮全新独立代码审查与无上下文问答/复核 |

| 合同项 | 本轮结果 |
|---|---|
| Contract review | WARN：本地实现/验证通过；真实部署、管理员预发、跨平台、容量/长期运行和发布门禁仍NOT_RUN。 |
| Change impact | HIGH (human accepted)：用户明确授权以Node补齐Java、纯JVM/ASP不适用并保留管理员扩展。 |
| ARC-001/002/003/004、DATA-001、SEC-001 | PASS：单owner、原事务中只读信封校验、加性私有queueIdentity、正常TLS/有界资源，无第二事实源。 |
| CTR-001、DOC-001 | PASS：Node公开能力/语言绑定/例外、配置和恢复合同同批记录；管理员与Node差异明确，不改生产协议。 |
| VAL-001 | 本地双JVM/制品PASS；外部门禁WARN，不以源码映射或历史真实冒烟替代服务验收。 |
| REV-001 | PASS：base34a9eba，独立工作树，完整内容与归属清单，原297项工作区不动。 |
| Independent CR / REV-002 | PASS：全新review-only审完整delta/新文件，5项发现修复后独立重编译/双JVM原探针复测，最终537内容指纹和双JVM XML核对。 |
| Document reader / DOC-002 | PASS：全新无上下文读者13组接入问答及finaldelta复核，独立解析两版569/68 XML、537源指纹与三个JAR SHA；不沿用v1.5或初读WARN。 |
| Human confirmation | 无额外待决架构例外，不发布Maven制品。 |

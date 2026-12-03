> 内部历史记录：旧 IM Admin 包路径和 ConversationManager 管理扩展只描述当时的内部接线，不属于首版对客 API；实现已迁入 internal 命名空间。客户使用统一 Client 的 AK/SK 或用户态入口，现行范围见 Java SDK docs/customer-api-boundary.md。

# MC 管理员消息接入：Java 只读 HTTP 适配器状态（2026-10-22）

> 本文是只读阶段的历史快照。列人/列群/回填、发送和 WS 订阅后续已实施；当前状态请看 [管理员实时与发送状态](./STATUS-管理员实时与发送-20261022.md)。下文“未实现”仅指本文记录时刻。

> 范围：仅当前 Maven 模块 `wuying-sdk-java` 新增
> `com.aliyun.wuying.sdk.admin.HttpAdminTransport` 及其 JUnit fake HTTP 测试。
> 不改现有 `AdminImClient`、`AdminTransport`、模型、POM、Go/Node/IM/AG 代码或其他用户文件。
>
> 本文件只记录本地 fake HTTP 验证。**没有**访问预发/生产、真实 IM/管控/三方授权/OTS/Redis，
> 也没有读取或使用真实 Token。未执行的命令不写 PASS，真实联调一律 NOT_RUN。

## 阶段状态

| 阶段 | 状态 | 范围 / 证据 |
| --- | --- | --- |
| S0 阅读现有端口、模型与 IM 协议 | DONE | `AdminTransport`、`AdminImClient`、`HistoryQuery/HistoryPage/HistorySnapshot`、`UserGroup/GroupState/AssociationState/GroupReadScope/SeqRange`、`DurableMessage/DurablePayload`、`AdminSdkException`；IM `03-管理员只读HTTP协议-V1.md` 与 `httpapi/handler.go` |
| S1 状态文件落位 | DONE | 本文件；输出目录 `_output/java-admin-http-20261022/tmp` |
| S2 实现 `HttpAdminTransport` | DONE | `src/main/java/com/aliyun/wuying/sdk/admin/HttpAdminTransport.java`；仅 `getGroup`、`exportHistory`；其余方法显式失败 |
| S3 JUnit fake HTTP 测试 | DONE | `src/test/java/com/aliyun/wuying/sdk/admin/HttpAdminTransportTest.java`；合法查群、两页导出、错误码、重定向、脱敏、未实现、URI 校验 |
| S4 JDK 8 定向测试 | DONE | Corretto 1.8.0_492；`HttpAdminTransportTest` 15/15，失败/错误/跳过 0，退出码 0 |
| S5 JDK 11 定向测试 | DONE | Microsoft JDK 11.0.32.1；`HttpAdminTransportTest` 15/15，失败/错误/跳过 0，退出码 0 |
| S6 完整 `scripts/verify.sh` | DONE | 双 JVM 全量单测、fake IT、制品冒烟；退出码 0 |

## 设计边界

- 固定 `POST /mc/admin/v1/group/get` 与 `POST /mc/admin/v1/history/export`；基础 URI 不含路径、查询、
  片段或用户信息。HTTPS 任意主机；HTTP 仅允许 `127.0.0.1` / `localhost`。
- 使用 Java 8 `HttpURLConnection` 与项目已有 Jackson；不新增依赖。禁用重定向。
- `Authorization: Bearer <token>` 只进请求头；不写入 URL、JSON、异常消息或日志。
- 连接/读取超时有上下界：连接 1 ms–30 s，读取 1 ms–120 s。
- 响应体上限 `200 KiB + 4 KiB`；只解析 200 响应。错误响应正文不读取、不进入异常。
- 请求字段：查群仅 `targetUserId`、`groupId`；导出增加 `afterSeq`（十进制字符串）、`limit`、
  `snapshotId`（首页空串，续页 pinned id）。
- 响应严格校验：字段缺失/类型错误、未知枚举、群或目标不一致、快照变化/扩张、seq 非规范十进制、
  非连续/跳号、`more` 与游标不一致、非严格 Base64，均拒绝。
- 未实现方法：`listAuthorizedUsers`、`listGroups`、`publishDurable`、`backfill`、
  `openSubscription` 一律抛 `PROTOCOL_VIOLATION`，不返回空结果或伪成功。
- 不自动重试、不换 Token、不换快照。

## 命令与退出码

（随阶段执行更新；未执行保持 NOT_RUN。）

| 目的 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| 输出目录 | `mkdir -p _output/java-admin-http-20261022/tmp` | 0 | 已创建 |
| JDK 8 定向测试 | `TMPDIR=... ./mvnw -B -ntp -t .toolchains.xml -Pjdk8-runtime -Dtest=HttpAdminTransportTest test` | 0 | Surefire `Tests run: 15, Failures: 0, Errors: 0, Skipped: 0`；测试 JVM 为 Corretto 8 |
| JDK 11 定向测试 | `TMPDIR=... ./mvnw -B -ntp -t .toolchains.xml -Pjdk11-runtime -Dtest=HttpAdminTransportTest test` | 0 | Surefire `Tests run: 15, Failures: 0, Errors: 0, Skipped: 0`；测试 JVM 为 Microsoft JDK 11 |
| 完整门禁 | `TMPDIR=... WY_JDK8_HOME=... WY_JDK11_HOME=... ./scripts/verify.sh` | 0 | JDK 8：单测 326/326、fake IT 29/29；JDK 11：单测 326/326、fake IT 29/29；`ARTIFACT_SMOKE_PASS java=1.8`、`java=11`；两次 `BUILD SUCCESS` |

## 交付文件

新增，未修改既有源码/POM：

- `src/main/java/com/aliyun/wuying/sdk/admin/HttpAdminTransport.java`
- `src/test/java/com/aliyun/wuying/sdk/admin/HttpAdminTransportTest.java`
- `docs/MC管理员消息接入/STATUS-HTTP只读-20261022.md`（本文件）

任务开始时 `README.md` 已处于修改状态，本次未触碰；Go/Node/IM/AG 代码未改动；未 commit、未 push。

## 错误与超时映射

| 条件 | `AdminSdkException.ErrorCode` | `retryable` |
| --- | --- | --- |
| HTTP 401 / 403 | `AUTHORIZATION_DENIED` | false |
| HTTP 404 | `GROUP_NOT_FOUND` | false |
| HTTP 409 | `HISTORY_SNAPSHOT_MISMATCH` | false |
| HTTP 413 | `PROTOCOL_VIOLATION` | false |
| HTTP 503 | `TRANSPORT_ERROR` | true |
| 其他 3xx | `PROTOCOL_VIOLATION` | false |
| 连接超时（请求未发出） | `TIMEOUT` | true |
| 读超时（请求已发出，结果未知） | `TIMEOUT` | false |
| 连接失败（请求未发出） | `TRANSPORT_ERROR` | true |
| 发送/读取 IO 失败（结果未知） | `TRANSPORT_ERROR` | false |
| 响应解析/契约校验失败 | `PROTOCOL_VIOLATION` | false |

## 未实现 / 未执行

- `listAuthorizedUsers`、`listGroups`、`publishDurable`、`backfill`、`openSubscription` 未实现；
  调用即抛 `PROTOCOL_VIOLATION`，不发网络请求。
- 真实 IM/管控/预发/生产 HTTP 联调、真实 Token、真实 OTS/Redis/三方授权：NOT_RUN。
- 连接超时分支未做确定性自动化测试；读取超时与“结果未知”已由 fake server 测试覆盖。
- `HttpURLConnection` 对 DNS 解析耗时、请求写入阻塞没有独立可配置上限；本次不作更强保证。
- 未执行 commit/push；未修改 POM 或其他模块。

## 主审补充复核（2026-10-22）

DeepSeek-Flash 交付后，主审补了空 durable data 必须拒绝的协议校验与对应测试，更新了模块 `README.md` 的能力边界，并增加 [只读接入示例](./04-只读HTTP接入示例-V1.md)。POM、现有管理员状态机与其他 SDK 模块未变。

主审独立复跑 `WY_JDK8_HOME=... WY_JDK11_HOME=... TMPDIR=模块/_output/java-admin-http-20261022/tmp ./scripts/verify.sh`，退出码 **0**：JDK 8、11 各单测 **326/326**、fake IT **29/29**，两次制品冒烟 PASS；`HttpAdminTransport` 字节码 major version **52**。这些均为本地 fake HTTP/假服务验证；Java SDK 连接真实 IM 私网路由仍 **NOT_RUN**。

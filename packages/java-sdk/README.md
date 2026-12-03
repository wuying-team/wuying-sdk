# 无影 Java SDK

用户态新增 `ClientOptions.builder().passwordAuthentication(organizationId, username, password).build()`，
仍通过 WuyingClient 初始化；首次用户调用完成组织登录，随后只使用现有 LoginToken owner 刷新。
额外验证返回 LOGIN_CHALLENGE_REQUIRED，不安装中间 Token，不自动重发密码。
完整约束见[组织账号密码登录合同](../js-sdk/docs/统一Client与桌面创建.md#组织-id用户名和密码登录)。

当前以 `feature/gateway-im-optimzie` 的 Node 基线 `4d52a1af8010507a829f3817c0b43c37fdd97a6e` 对齐，保留 Go 版的 Java 语言绑定。采用 Java 8 语言/API/字节码，同一 JAR 在 JDK 8/11 运行。当前已补齐 Client、认证、双连接、持久副本、业务 Manager、宿主传输与示例；处于源码和本地验收阶段，尚未发布 Maven 制品。

## 能力与边界

- `WuyingClient`：实例隔离、AuthCode 或登录三元组、内部自动续期、原位更新同账号凭据、共享 owner 的公开 Credential 视图、logout/取消/截止时间及关闭；构造不联网。
- 统一 `WuyingClient`：通过 AK/SK 管理桌面、获取 AuthCode，通过用户态 Client 访问已授权能力；签名、IM 换票和登录态续期由内部组件管理。
- `RuntimeManager`：Runtime 目录、宿主能力与云实例资源。
- `AgentManager`：产品 Agent、专家目录及缺失/禁用状态、模型目录与思考选项、云文件、知识库和下载任务。
- `ConversationManager`：单聊/群聊、重命名/归档、配置和成员 CAS、分页、详情/活动、发送受理、消息与 Turn 观察、流式等待及显式取消、审批/问题应答、附件上传/提交/访问。
- `SkillManager`、`CreditManager`、`RuntimeManager`：冻结 Go 对应的云能力；变更不盲重发，任务按返回标识查询。
- `ResourceManager`：工作区、持久草稿上传/预览/提交/丢弃、IM 群文件接入及操作查询。五个资源目录/选择接口继续与 Node 一致返回 `UNSUPPORTED`。
- SQLite Inbox/Outbox、成员/连接代际及恢复；IM v1 目录分页/变更订阅的串行请求、按需群同步、机器 `ordered_v1` 批次、relay `server_once_v1` + `session_seq_v1`。未知写回执按原请求查询。

客户可用接口以根 WuyingClient 和各业务 Manager 的当前公开声明为准。历史 Node/Go 对齐清单仅用于内部工程追溯，不作为首版客户接口承诺；内部通信和同步实现不进入客户合同。

`docs/go-api-baseline.json` 和 `docs/java-api-coverage.json` 保留首次交付的 `3aa81c2` 历史映射；新版本入口以 Node 清单为准。[Java API 绑定](docs/java-binding.md) 说明 CompletionStage、Int64、Store 和失败结果。`internal/**` 不属于稳定接入 API。

目标为 JDK 8/11 服务端和桌面 JVM；Android、Native Image 不在范围内。当前实际平台证据仅 macOS arm64，Linux amd64/Windows amd64 的两版 JVM 尚待 Runner 验证；不宣称六组合已经通过。

## 接入示例

开发坐标为 `com.aliyun:wuying-sdk-java:0.1.0-SNAPSHOT`，尚无可下载的正式版本。凭据由宿主注入；SDK 不读取 Shell 登录文件。完整独立工程见 [examples/basic](examples/basic/pom.xml)，只查询目录。

```java
import com.aliyun.wuying.sdk.model.Runtime;

ClientOptions options = ClientOptions.builder()
    .loginToken(loginToken).sessionId(sessionId).endUserId(endUserId).build();
SdkConfig config = SdkConfig.builder()
    .clientId("your-application")
    .dataPath(Paths.get("/your/private/path/business.db")).build();
try (WuyingClient client = new WuyingClient(options, config);
     CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(30))) {
    List<Runtime> runtimes = client.buildRuntimeManager(ctx)
        .listRuntimes(ctx).toCompletableFuture().get(35, TimeUnit.SECONDS);
    System.out.println(runtimes.size());
}
```

每个活跃 Client 使用独立数据库路径；Store 以文件锁拒绝并发实例写同一文件。切账号关闭旧 Client 后重建；不要删除数据库来重试未知写结果。普通调用预算取非null context剩余时间与config.timeout（默认30秒）的较小值；发送流生命周期上限10分钟，仍受context剩余时间限制，长流应显式创建更长context。登录令牌只保留内存，异常文本和 `toString()` 不包含凭据/远端原文。HTTPS/WSS 使用正常信任链和主机名校验，无生产 trust-all 开关。

业务 RPC 的 Relay 同步等待继承有效 CallContext 在发送时的剩余预算，不再固定截断为 15 秒；config.timeout 上限仍然生效。Relay 的 1..120 秒协议范围不会延长更短 Context 的本地等待，也不覆盖 Gateway 或底层 Agent 的服务端超时。已发送写请求的超时/取消仍可能返回 unknown，继续查询原请求回执，不自动重发业务写入。

## 构建与本地验证

需要 Python 3、JDK 8、JDK 11；运行 JAR 不需要 Python/Go。Maven Wrapper/分发 SHA256、插件及依赖版本固定，项目配置使用 HTTPS Central，不改全局 Maven 设置。

```sh
export WY_JDK8_HOME=/path/to/jdk8
export WY_JDK11_HOME=/path/to/jdk11
python3 scripts/configure-toolchains.py
./scripts/verify.sh
```

`.toolchains.xml` 和 `.local/` 被 Git 忽略。编译始终使用 JDK 11 `release=8`，两版测试 JVM 显式选择；缺失或版本错误即失败。脚本依次执行两版 `verify`、各自保存 Surefire/Failsafe 报告，并将同一打包 JAR 和 runtime 依赖复制到源码目录外，在两版 JVM 运行，验证 SQLite 和宿主同名版本资源不污染 SDK 身份。

```sh
./mvnw -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 clean verify -Pjdk8-runtime,fake-e2e
./mvnw -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 verify -Pjdk11-runtime,fake-e2e
python3 scripts/audit-runtime.py
python3 scripts/export-sbom.py
```

默认 `verify` 就执行 `*FakeIT`；`fake-e2e` 明确要求存在 IT。`real-e2e` 只执行真实只读目录测试；`real-write-e2e` 是独立的实写测试（创建一个标记会话、发送一条提示、等待终态并归档），不会由默认构建运行。不要同时启用 fake/real 或两个 real profile。两个 JVM profile 同时启用会失败。

真实测试仿照 JS V3 demo，从本机 `~/Library/Application Support/com.mindcenter.shell/auth/auth.json` 读取三元组，仅在测试进程内注入；可用 `WUYING_DEMO_LOGIN_FILE` 覆盖位置、`WUYING_RUNTIME_ID` 选择 Runtime、`WUYING_APPSTREAM_ENDPOINT` 指定服务。文件缺失/登录失效/无在线实例会失败，不跳过、不打印令牌；SDK 正式构造器不依赖此文件。

```sh
./mvnw -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 verify -Pjdk8-runtime,real-e2e
./mvnw -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 verify -Pjdk11-runtime,real-e2e
# 以下命令会真实建会和发送测试消息：
./mvnw -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 verify -Pjdk11-runtime,real-write-e2e
```

独立示例先将已验收制品装入本地 Maven 仓库，再单独构建：

```sh
./mvnw -B -ntp -t .toolchains.xml org.apache.maven.plugins:maven-install-plugin:3.1.4:install-file \
  -Dfile=target/wuying-sdk-java-0.1.0-SNAPSHOT.jar -DpomFile=pom.xml \
  -Dsources=target/wuying-sdk-java-0.1.0-SNAPSHOT-sources.jar \
  -Djavadoc=target/wuying-sdk-java-0.1.0-SNAPSHOT-javadoc.jar
./mvnw -B -ntp -t .toolchains.xml -f examples/basic/pom.xml package dependency:copy-dependencies
# 按 examples/basic 源码说明设置 WUYING_LOGIN_TOKEN / WUYING_SESSION_ID / WUYING_END_USER_ID
java -cp 'examples/basic/target/classes:examples/basic/target/dependency/*' example.BasicExample
```

Windows 的 wrapper 为 `mvnw.cmd`，classpath 分隔符为 `;`。[ci/gitlab-java.yml](ci/gitlab-java.yml) 提供六组合矩阵模板，需仓库维护者接入实际 pipeline 并配置三类 Runner 与两版 JDK。模板当前未接到远端流水线、未宣称跨平台通过。

## 验证与维护

当前源码的测试结果、日志和制品信息见 [本次交付记录](docs/delivery-review.md)。首次 Go 对齐的 2026-10-20 真实读写、267 单测/29 FakeIT、独立审查及制品指纹归档在 [历史记录](docs/delivery-review-2026-10-20.md)，不作为本轮新增能力的验收证据。

`protocol-baseline.json` 固定协议和共享向量的来源；Node 行为对照样例通过 `scripts/freeze-node-fixtures.cjs` 直接运行固定 Node 源码生成。普通 Java 构建和运行不需要 Node/Go；仅维护 DTO/测试向量时需要对应开发工具。生成器校验参考文件等于冻结提交，允许 Java 工作分支继续提交。

```sh
# 以下操作仅在维护模型/向量时执行；Node 参考源码须保持冻结版本。
go run scripts/generate-models.go
node scripts/generate-node-models.cjs
python3 scripts/freeze-protocol.py
node scripts/freeze-node-fixtures.cjs
python3 scripts/check-node-parity.py
python3 scripts/check-node-public-surface.py
```

Node 生成脚本从相邻 Node 工程解析 TypeScript 编译器，或通过 `WUYING_TYPESCRIPT_PATH` 指定编译器模块文件。Node/Go 原始源码不被这些脚本修改。`scripts/map-java-api.py` 是历史 Go 映射维护工具，勿用于替代当前 Node 对齐清单。

## 对外 API 边界

对外只提供统一 WuyingClient 和领域 Manager。管理员使用 ClientOptions.accessKey；用户使用 AuthCode、LoginToken 登录组合或组织账号密码。CloudClient/doRPC 与 IM 管理扩展位于 internal 命名空间，不作为对客 API。ConversationManager 不公开群管理、原始群投递/历史导出接口，根 Client 不公开 getIMCredentials、refreshLogin。自动续期和连接凭据仍由内部认证 owner 负责。详见[首版对外边界](docs/customer-api-boundary.md)。

## RuntimeManager 首版职责

首次对外版本统一使用 RuntimeManager 管理环境目录、宿主能力及云实例资源；AgentManager 只保留 Agent 相关操作。旧 Manager、旧工厂与被迁移的移动方法名不提供兼容别名。接口、标识边界与制品要求见 [RuntimeManager 合同](../../docs/design/manager/runtime_manager.md)。当前为本地源码稿，尚未发布。

列表查询统一使用 `limit` / `cursor`，返回 `items` / `nextCursor`，默认每页 50 项，最多 100 项。详见[列表分页](https://wuying-sdk.mintlify.app/domain-model/page)。

默认创建桌面无需传办公网络或模板：Java 使用 `admin.create(ctx)`。默认上海、服务端默认办公网络、4核8GiB Windows Server 2025 可用系统模板；省略等待选项仍返回受理结果。详见[默认创建合同](../js-sdk/docs/统一Client与桌面创建.md#最简默认创建)。


内部传输和会话同步不作为客户接口提供，见[对客 API 边界](docs/customer-api-boundary.md)。

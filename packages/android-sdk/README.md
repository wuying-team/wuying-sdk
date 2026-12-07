# 无影 Android SDK

Java 原生包装 + Go gomobile AAR，当前源码覆盖七个 Manager 的 96 个入口，包含新版 IM 和云管理。
统一 ABI、所有权、资源预算与错误语义见 [移动绑定合同](../go-sdk/docs/MOBILE_BINDING.md)。

## 目录

- `sdk/src/main/java/com/aliyun/wuying/sdk`：Client、GoEngine、AndroidClient、事件/错误转换和生成的方法常量。
- `sdk/src/test/java`：回调、取消、关闭、错误/Int64 与队列预算的 JVM 测试。
- `examples/ConversationWorkflow.java`：业务订阅和发送示例，不自动发送真实消息。
- `Artifacts/`：构建生成的两个 AAR 和校验和，不入库。

## 构建与测试

```sh
../go-sdk/scripts/mobile.sh setup
scripts/test-jvm.sh
# JDK17 / Gradle8.7 / Android SDK34 / NDK 已安装后
export ANDROID_HOME=/absolute/android-sdk
export ANDROID_NDK_HOME=/absolute/android-sdk/ndk/26.3.11579264
scripts/build.sh
```

JVM 测试从 Maven Central 下载固定版本的 JSON/JUnit/Android 编译依赖，生成真实 gobind Java，
编译 GoEngine/AndroidClient/示例并执行 mock engine 合同；不加载 JNI，不代替设备测试。

交付应用同时添加 `Artifacts/wuying-mobile.aar` 与 `Artifacts/wuying-sdk-android.aar`，
例如复制到应用 libs，然后在应用 Gradle 写：

```kotlin
dependencies {
    implementation(files("libs/wuying-mobile.aar", "libs/wuying-sdk-android.aar"))
}
```

应用需要 INTERNET 权限；wrapper manifest 已声明。保留 native AAR 的 consumer rules，
以及本包的 `sdk/consumer-rules.pro`，防止 R8 删除绑定类。这里只构建本地制品，未上传 Maven。

## 接入

在工作线程创建，回调默认在主 Looper：

```java
JSONObject config = new JSONObject()
    .put("loginToken", loginToken).put("sessionId", sessionId).put("endUserId", endUserId)
    .put("loginRegionId", regionId)
    .put("dataPath", new File(context.getFilesDir(), "wuying/account-key/business.db").getAbsolutePath());
Client sdk = AndroidClient.connect(config);
Client.Request watch = sdk.request(Methods.runtimeSubscribeRuntimes, new JSONObject(), event -> {
    // event.data 是 JSONObject/JSONArray；保留 projection 和版本，不把 partial 当完整。
    // event.error 保留 code/outcome/retryable/traceId；不要打印凭据或消息正文。
});
// 页面销毁：watch.cancel()；账号退出：在工作线程 sdk.close()。
```

account-key 由应用从账号身份映射为安全目录名，不直接拼接不受信任的路径。
请求字段见 [api.json](../go-sdk/mobile/api.json) 与 Go model。
JSON number 不用于承载 Go Int64 字符串字段。发送命令保留稳定 clientCommandId；unknown
只查回执，不创建新 ID 自动重发。本地 Request.cancel 不取消远端 Run。

当前验收边界见 [移动验收记录](../go-sdk/docs/MOBILE_VALIDATION_20261021.md)。

## 本机原生构建与设备验证

macOS 上可执行 `scripts/setup-local.sh` 安装固定版本的命令行工具、SDK34、Build Tools34、
NDK26.3 与 Gradle8.7；需要现有 JDK17，SDK 许可由执行者交互确认。配置只写入
`.tools/android-env.sh`，不修改 shell profile。然后执行：

```sh
source .tools/android-env.sh
scripts/build.sh
# 连接一台 Android 设备或启动 ARM64 Android 模拟器后
scripts/test-device.sh
```

`smoke/` 为测试宿主，实际依赖 Go AAR 与 Java wrapper，而非 FakeEngine。设备测试验证
JNI 初始化、异步回调、附件字节桥接、配置错误和回调中关闭。使用固定无效凭据，所有业务
请求在本地预检阶段失败，不进行真实 IM 登录或发送。多设备时显式设置 `ANDROID_SERIAL`。
宿主 JVM 测试、设备 JNI 测试、真实 IM 互通属于不同验收层，记录时分别报告。

2026-11-06 对齐版本已在 Android 11 ARM64 模拟器运行 7 项真实 JNI 测试，含 98 个方法的本地分发校验。该测试不使用真实 IM 账号；新增业务及 Go 接入说明见 [JS 对齐说明](../go-sdk/docs/JS_ALIGNMENT.md)。最新本机包的源代码指纹与校验和见 `Artifacts/build-info.json`。

### 与 Node 对齐的移动接入

`examples/ConversationWorkflow.java` 包含只读历史、实时过程、存储上下文、群文件接入及问答
回执的完整调用形态；只组装公开请求，不在 Java 复制业务状态。初始化时增加
`configuration.put("streamingEnabled", true)` 才协商 replay_v1 瞬态流。

- 离线历史用 `readHistory(conversationId, null, cursor, listener)`，不把当前选中桌面当作必填 Runtime。
- 页面退出调用 `stopObserving()`，分别释放消息、历史和实时过程订阅；账号退出才关闭共享 Client。
- 群文件写入结果 unknown 时，保留 operationId、region/drive/file 和 storageEnvironment，使用
  `groupFile(..., true, ...)` 查询；不要换 ID 重试写入。
- 问答提交的 clientCommandId 作为 mutationId；回执查询保留该 ID 及精确 owner/Turn/expectedVersion。
  回调中的 projection/readinessDomain、Int64 字符串和 unknown outcome 原样交给应用，不自行合成完成状态。

JVM 和 Gradle release 包装测试均为 12 项；新增用例覆盖这些请求字段、问答稳定标识、unknown
不自动重发及实时订阅取消。7 项真实 JNI 验证仍为同一 native AAR，新增示例与测试未改变其源码。

### Skill / Model / CloudAgent / Credit

Skill、Runtime、Credit 共 16 个移动入口，方法名由同一 Go 生成器输出。请求/返回使用 Node camelCase；
初始化、取消和关闭复用现有 Client。完整接口、默认值、云端标识及错误边界见
[云管理接入](../go-sdk/docs/CLOUD_MANAGERS.md)。
示例：`examples/CloudManagement.java`。
本次包及验证记录见 [云管理验证](../go-sdk/docs/CLOUD_MANAGERS_VALIDATION.md)；旧制品不包含新增入口。


## RuntimeManager 首版职责

首次对外版本统一使用 RuntimeManager 管理环境目录、宿主能力及云实例资源；AgentManager 只保留 Agent 相关操作。旧 Manager、旧工厂与被迁移的移动方法名不提供兼容别名。接口、标识边界与制品要求见 [RuntimeManager 合同](../../docs/design/manager/runtime_manager.md)。当前为本地源码稿，尚未发布。

列表查询统一使用 `limit` / `cursor`，返回 `items` / `nextCursor`，默认每页 50 项，最多 100 项。详见[列表分页](https://wuying-sdk.mintlify.app/domain-model/page)。


底层群目录和会话同步的方法常量不进入首版客户 SDK；96 个业务方法由当前 Go 注册表生成，需重新构建原生制品。新增会话摘要订阅和单次 SceneKey 签发见 [Go 对齐增量](../go-sdk/docs/JS_ALIGNMENT.md#ci-对齐增量2026-12-01)。详见[对客 API 边界](../../docs/design/对外接口边界.md)。

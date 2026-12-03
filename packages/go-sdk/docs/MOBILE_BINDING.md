# Android / iOS 移动绑定与交付合同

当前首版源码的唯一清单是 `mobile/api.json`：七个 Manager、96 个方法，其中 Runtime 8 项。2026-12-01 补齐 `conversation.subscribeConversation` 和 `runtime.generateSceneKey`，接入行为与安全边界见 [JS 对齐增量](JS_ALIGNMENT.md#ci-对齐增量2026-12-01)。2026-11-19 移除无业务使用的实例资料更新入口；旧 Model、Resource、CloudAgent 及底层群同步入口也不属于当前客户接口。下方带日期的交付记录只说明当时版本，旧制品和测试不能替代当前清单验收。

## 包与所有权

```text
wuying-sdk-go/
  mobile/                  # 唯一 Go→Java/ObjC 绑定，JSON DTO/结构化错误/本地句柄
    api.json               # 当前 96 个方法、输入类型和模式的生成清单
    dispatch_generated.go  # 静态、编译期类型检查的 Manager 映射，无反射或任意 RPC
  scripts/generate-mobile/ # 同时生成 Go 映射和 Java/Swift 方法名
  scripts/mobile.sh        # 固定 gomobile/gobind 版本的构建入口
  tools/mobile/            # 隔离工具 module，不修改 SDK 主依赖图
wuying-sdk-android/
  sdk/src/main/java/        # Android Java 转换、原生 GoEngine、UI 派发
  sdk/src/test/java/        # JVM 合同测试
  examples/                # 会话订阅/发送示例
  scripts/                 # JVM 检查与双 AAR 构建
wuying-sdk-ios/
  Sources/WuyingSDK/        # Swift 转换、GoEngine、UI 派发
  Tests/                   # XCTest
  ContractTests/           # 无完整 Xcode 时可执行的 Swift 合同测试
  Examples/                # 会话订阅/发送示例
  scripts/                 # 真实头文件类型检查、原生构建
```

依赖方向为 Java/Swift → Go mobile → 根 Client/Manager → 现有 Service。
mobile 不导入 internal，不持有第二套账号、路由、执行或持久化事实。每个移动 Client 拥有一个
Go 根 Client；本地句柄表只是资源注册，不是业务状态。平台代码不直连 Gateway/Provider。

## ABI 与数据

公开 ABI 只包含字符串、字节数组、整数、布尔值、本包对象和 Callback 接口。
`NewClient(configJSON)` 返回 InitResult；必须检查 Error 后才能读取 Client。
配置支持 authCode 或完整 loginToken/sessionId/endUserId，可选 loginRegionId、
appStreamEndpoint、clientId、skillMgmtEndpoint、salesEndpoint、timeoutSeconds；dataPath 必须为应用私有目录的绝对数据库文件路径。
平台由应用提供路径，不使用旧 IMDataDir/IMPlatformID。初始化和关闭可能涉及磁盘/连接释放，
应在应用工作线程执行。一个数据库文件只交给一个活跃 Client；多个实例需要不同文件。
换账号先关闭旧实例，再用账号隔离的私有路径新建实例。不得将凭据提交到示例或构建参数。

`Start(method, envelopeJSON, timeoutMillis, callback)` / `StartWithData` 返回 Operation。
Java/Swift Client 自动编码 envelope：

```json
{"request":{"runtimeId":"runtime","conversationId":"conversation"},"options":[{"mutationId":"stable-id"}]}
```

options 仅用于清单中支持 MutationOptions 的方法；没有 options 就省略。
请求字段以各业务合同为准，类型见 api.json 的 request 与 Go model。生成器覆盖七个 Manager
共 96 个方法；云管理 Manager 的移动 JSON 使用 Node camelCase，转换集中在 Go
mobile DTO 边界，原生端不维护第二份业务 DTO。云管理字段、默认值与标识边界见
[CLOUD_MANAGERS](CLOUD_MANAGERS.md)。源码覆盖不代表上游能力已开放。
Go JSON 解码拒绝未知字段；64 位标识、版本、大小与序号继续使用字符串。
附件字节通过 Data/byte[] → StartWithData 传递，只允许 StageAttachment/StageDraftAttachment，
不会把文件字节塞进 JSON 或日志；Go 在返回 Start 前复制字节，应用不要在调用期间并发修改缓冲区。

事件 envelope：

```json
{"kind":"snapshot","data":{"data":[],"projection":{}},"terminal":false}
{"kind":"error","error":{"code":"TIMEOUT","outcome":"unknown","retryable":false,"traceId":"opaque"},"terminal":true}
```

kind 为 result/snapshot/accepted/chunk/completed/error；unary result/error 终结，
观察通常持续，回执成功/失败的 snapshot 自身 terminal=true，流分别通知受理与执行完成。
观察出错在移动桥中终结本地订阅，应用可在处理错误后显式重建只读订阅。
结构化 BusinessError 的 code/outcome/retryable/traceId 原样保留；非业务未知错误不暴露原始
错误正文或凭据，返回 SDK_ERROR/unknown。截止时间或本地等待取消不证明远端写操作没有发生。
IM 业务没有自动重放，结果未知时保留原 clientCommandId/mutationId 并查询原回执。
云管理 API 复用原云 Service 的有限重试，不提供 IM 回执/去重合同，见云管理接入说明。

## 生命周期、并发与预算

- Go 操作异步运行；回调不持 Client 锁。Java 默认由 AndroidClient 投递主 Looper；Swift 默认
  main queue，也可指定其他串行消费队列。跨请求不保证顺序，同请求顺序交付。
- Operation.Cancel / 原生 Request.cancel / 取消订阅只释放本地等待；远端取消必须显式调用
  conversation.cancelTurn 或 conversation.cancelExecution，并使用 SDK 返回的执行版本。
- Close 幂等，先抑制本地回调再关闭根 Client；允许在回调中关闭。已经开始执行的回调可能完成，
  尚未执行的队列回调在取消后丢弃。不要在 UI 线程同步等待自己的回调。
- 终态自动清理句柄。取消可与 Start 返回并发，平台 attach 会立即释放已终结的原生句柄。
- 单 Client 最多 64 个活动操作；JSON 输入 1 MiB；单个附件 16 MiB，总在途附件 32 MiB。
  Go 单次事件上限 8 MiB，超限返回 terminal PROTOCOL_ERROR/unknown；原生每操作队列最多
  64 条或 8 MiB JSON 字节预算，积压返回 CALLBACK_OVERFLOW/unknown 并停止本地等待。
  这些是移动适配层的更紧资源上限，不能据此声称上游附件/历史无限可用。
- 默认普通调用 60 秒、流/SendMessageAndWait 10 分钟；观察无默认截止，必须取消或 Close。
  显式 timeoutMillis 范围 1..600000，0 使用默认。超时不自动重发。

不新增业务日志、逐 token 日志、正文或凭据采集。移动根 Client 使用 DiscardLogger，诊断以
结构化错误和已有业务关联 ID 为入口；本轮没有移动端 SLS 采集验收。平台包装不改变
Gateway 关键日志 owner，真实业务轨迹仍需在联调中验证。

## 构建与验证边界

工具固定 `golang.org/x/mobile@v0.0.0-20240520174638-fa72addaaa1b`，基于 Go 1.22。
工具 module 使用其解析后的 x/sys v0.20.0，SDK 主 module 继续使用 v0.4.0；需对两套图验证
移动桥。安装只写 `.tools`/Go 缓存，不修改全局 PATH、Xcode 选择或系统 SDK。

```sh
# 从 wuying-sdk-go 执行
scripts/mobile.sh setup
scripts/mobile.sh generate
scripts/mobile.sh check
# 从仓库根执行
wuying-sdk-android/scripts/test-jvm.sh
wuying-sdk-ios/scripts/test-host.sh
# 完整平台工具链环境
wuying-sdk-android/scripts/build.sh
wuying-sdk-ios/scripts/build.sh
```

Android 默认 arm64-v8a/x86_64，minSdk 23、compileSdk 34；JDK17、Gradle8.7、SDK34 和
选定 NDK 需预先提供。Java wrapper AAR 不内嵌 Go AAR，必须同时交付并引入两者。
iOS 默认 arm64 真机、arm64/x86_64 模拟器，iOS13+；需要完整 Xcode。生成 XCFramework 后
Swift package 自动挂载二进制 target；`WUYING_SOURCE_ONLY=1` 可强制只测源码。

生成 Java/ObjC 成功只验证绑定语法；真实头文件编译只验证原生适配器签名；宿主合同测试不
加载移动 Go native runtime。这三者都不替代 AAR/XCFramework 构建、真机 JNI/ObjC 启动、
登录、移动端与桌面双端收发、群审批、权限撤回和后台/重连验证。未完成的阶段必须明确记录。
构建不自动提交、推送或发布制品，不修改 Gateway/vendor 或 JS。

### 2026-10-21 本机原生验证补充

Android 新增 `scripts/setup-local.sh` 与 `scripts/test-device.sh`。前者固定命令行工具12.0、
SDK34、Build Tools34、NDK26.3.11579264 和 Gradle8.7；公开下载包校验 SHA-256，配置只写
私有 `.tools/android-env.sh`。后者运行 `smoke` 模块真实 JNI 测试，无 FakeEngine。
测试使用无效凭据并构造本地预检失败请求，不测试真实登录/远端执行，不保存生产凭据。
本地模拟器/测试宿主只拥有其测试文件与生命周期，不成为业务事实 owner。
用户明确本轮先不安装 Xcode，且先完成 Android 原生包与模拟器验证；iOS 原生构建保持待验收。

### 2026-11-06 新增 Node 对齐入口

历史交付当时清单为 98 个方法。新增 12 个 Node 业务入口，并补入原 Go 已有的 ListGroups、
SyncGroup、ListGroupSyncStates、SyncConversation、SubscribeGroupSyncStates；后者以 observe 模式
发布原始 GroupSyncState 事件。`RespondQuestion` 的可选 MutationOptions 也进入同一 JSON
桥，调用方需保存稳定 mutationId 及 owner/Turn/expectedVersion，供问答回执恢复使用。

原生初始化 JSON 可增加 `"streamingEnabled":true`，启用 replay_v1 瞬态流；默认不协商。
订阅 `conversation.subscribeLiveProcess` 获得只读过程快照，不得据此自行合成 Store 消息或
判定 Turn 成功；`conversation.listConversationHistory` 是独立的 IM 只读历史路径。
接入与预算见 [JS 对齐说明](JS_ALIGNMENT.md)。本轮 AAR 的校验和见其 Artifacts 目录，
旧版制品及旧验收记录不能代表新增 98 个方法已经进入原生库。

Android/iOS ConversationWorkflow 示例均覆盖 IM-only 历史、独立实时订阅、群文件查询恢复、
带 mutationId 的问答提交及精确回执查询。两端宿主包装测试各 12 项，覆盖相同字段与
取消/unknown 语义；移动端不保存另一份业务状态，也不自动重发结果未知的写操作。

### 2026-11-06 四个云管理 Manager

清单由 98 扩展为 114 个入口；Skill 6、Model 2、CloudAgent 6、Credit 2 均进入同一根 Client
和生成器。完整字段与行为见 [云管理接入](CLOUD_MANAGERS.md)，本次验证与制品边界见
[云管理验证](CLOUD_MANAGERS_VALIDATION.md)。此前 98 个入口的设备记录是历史证据，
不得据此宣称本轮 114 个入口已通过设备验证。


### Go 测试宿主的订阅建立通知

本机 [Demo 测试桥](DEMO_TEST_BRIDGE.md) 可让 Go Callback 额外实现 `OnSubscribed()`；
生成分发仅在 Manager 成功返回 Subscription 后调用，初始化失败不会发通知。此扩展通过
未导出的 Go 接口做可选类型断言，不改变 gomobile Callback 的 OnEvent 签名，也不向
Java/Swift 事件新增 kind。回调发生在本地 Operation 生命周期内，取消/终态后抑制通知，
回调 panic 会释放本地等待。它只确认本地订阅已安装，业务就绪仍以原 Snapshot 为准。

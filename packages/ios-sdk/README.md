# 无影 iOS SDK

Swift 原生包装 + Go gomobile XCFramework，当前源码覆盖七个 Manager 的 96 个入口，包含新版 IM 和云管理。
统一 ABI、所有权、资源预算与错误语义见 [移动绑定合同](../go-sdk/docs/MOBILE_BINDING.md)。

## 目录

- `Sources/WuyingSDK`：Client、GoEngine、事件/错误转换和生成的方法常量。
- `Tests/WuyingSDKTests`：XCTest 合同测试；`ContractTests` 为 CLT 宿主可执行测试。
- `Examples/ConversationWorkflow.swift`：业务订阅和发送示例，不自动发送真实消息。
- `Artifacts/WuyingMobile.xcframework`：真机/模拟器二进制，构建生成，不入库。

## 构建与测试

```sh
../go-sdk/scripts/mobile.sh setup
scripts/test-host.sh
# 完整 Xcode 下可跑 XCTest；仅测试源码，不加载 native runtime
WUYING_SOURCE_ONLY=1 swift test
# 完整 Xcode、iphoneos/iphonesimulator SDK 可用后
scripts/build.sh
```

宿主测试生成真实 ObjC header，编译检查 GoEngine 签名并执行 Swift mock engine 合同，
不加载 Go native runtime，不替代真机测试。build.sh 生成 iOS13+ 的 arm64 真机及
arm64/x86_64 模拟器 XCFramework，编译 Swift wrapper 的真机/模拟器 target 并生成 ZIP 校验和。

交付整个 Swift package 和 `Artifacts/WuyingMobile.xcframework`。应用在 Xcode 添加本目录为
本地 Swift package 并依赖 WuyingSDK；Package.swift 检测到 XCFramework 时自动包含 GoEngine。
没有二进制时仍可进行纯原生转换测试，但不能初始化真实 GoEngine。未上传远程 SPM/CocoaPods。

## 接入

在应用工作线程创建 GoEngine，再交给 Client（默认 main queue 回调）：

```swift
let engine = try GoEngine(configuration: [
    "loginToken": loginToken, "sessionId": sessionId, "endUserId": endUserId,
    "loginRegionId": regionId,
    "dataPath": appPrivateAccountDirectory.appendingPathComponent("business.db").path
])
let sdk = Client(engine: engine)
let watch = try sdk.request(method: Methods.runtimeSubscribeRuntimes) { event in
    // 保留 event.data 的 projection/Int64 字符串；error 的 outcome=unknown 不自动重发。
}
// 页面退出：watch.cancel()；账号退出：在工作线程 try sdk.close()。
```

路径应为应用私有 Application Support 目录中的账号隔离目录；目录名由应用安全映射，
不要直接拼接外部账号文本。一个文件只交给一个活跃 Client。
`Examples/ConversationWorkflow.swift` 展示观察消息与发送，方法名由 Go 生成，输入字段见
[api.json](../go-sdk/mobile/api.json) 与 Go model。修改公共 Manager 后运行生成器，
不要手工维护第二份方法清单。

当前验收边界见 [移动验收记录](../go-sdk/docs/MOBILE_VALIDATION_20261021.md)。

### 与 Node 对齐的移动接入

`Examples/ConversationWorkflow.swift` 提供只读历史、实时过程订阅、存储上下文、群文件接入、
稳定问答提交与回执查询，和 Android 示例保持相同请求及取消语义。配置 JSON 可传
`"streamingEnabled": true` 协商 replay_v1；默认不协商。

历史查询可省略 runtimeId；页面离开调用 `stopObserving()` 释放三类观察者，账号释放时才
关闭共享 Client。群文件 unknown 结果保留 operationId、文件坐标及 storageEnvironment
进行查询；问答保留 mutationId/clientCommandId、ownerConversationId、turnId、expectedVersion。
SDK 不自动重发 unknown 写入，不从实时工具参数 END 推断执行完成。

Swift 宿主合同测试已扩展为 12 项，示例使用真实生成的 ObjC header/Swift module 编译检查。
这些结果仍不代表 iOS 原生运行：完整 Xcode、XCFramework 和真机/模拟器业务联调尚未执行。

### Skill / Model / CloudAgent / Credit

Skill、Runtime、Credit 共 16 个移动入口，方法名由同一 Go 生成器输出。请求/返回使用 Node camelCase；
初始化、取消和关闭复用现有 Client。完整接口、默认值、云端标识及错误边界见
[云管理接入](../go-sdk/docs/CLOUD_MANAGERS.md)。
示例：`Examples/CloudManagement.swift`，宿主脚本会编译检查所有 Examples。
本次包及验证记录见 [云管理验证](../go-sdk/docs/CLOUD_MANAGERS_VALIDATION.md)；旧制品不包含新增入口。


## RuntimeManager 首版职责

首次对外版本统一使用 RuntimeManager 管理环境目录、宿主能力及云实例资源；AgentManager 只保留 Agent 相关操作。旧 Manager、旧工厂与被迁移的移动方法名不提供兼容别名。接口、标识边界与制品要求见 [RuntimeManager 合同](../../docs/design/manager/runtime_manager.md)。当前为本地源码稿，尚未发布。

列表查询统一使用 `limit` / `cursor`，返回 `items` / `nextCursor`，默认每页 50 项，最多 100 项。详见[列表分页](https://wuying-sdk.mintlify.app/domain-model/page)。


底层群目录和会话同步的方法常量不进入首版客户 SDK；96 个业务方法由当前 Go 注册表生成，需重新构建原生制品。新增会话摘要订阅和单次 SceneKey 签发见 [Go 对齐增量](../go-sdk/docs/JS_ALIGNMENT.md#ci-对齐增量2026-12-01)。详见[对客 API 边界](../../docs/design/对外接口边界.md)。

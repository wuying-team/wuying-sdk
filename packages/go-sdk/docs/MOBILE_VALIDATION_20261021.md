# 移动绑定验收记录（2026-10-21）

## 本轮范围

新增共享 Go mobile 桥、生成器与隔离的 gomobile 工具 module；新增 Android/iOS 原生包装、
合同测试、业务示例、原生构建入口和接入文档。没有修改 Gateway、JS、旧 Go 业务实现或
开工前的 Relay 改动。没有提交、推送、上传或发布。

源码基线为 SDK `e220a56` 加现有工作区；开工状态/patch 记录位于
`/tmp/wuying-mobile-20261021/`。该目录是本机临时证据，不是发布制品。

## 验证层级

| 层级 | 状态 | 证据与边界 |
| --- | --- | --- |
| 共享 Go ABI | PASS | 81 个方法的静态映射生成；拒绝未知 RPC；Java/Objective-C/Go 绑定生成成功，无不支持的导出类型 |
| Go 测试 | PASS | 全模块 race、主 module vet、隔离工具依赖图 mobile race；最后受影响包 mobile race 14 项通过 |
| Android Java | PASS | 真实 gobind 生成类 + GoEngine/AndroidClient 编译；8 个 JUnit 测试通过；后续又通过 Gradle release 单元测试 8 项 |
| iOS Swift | PASS | 对真实 ObjC header 检查 GoEngine；8 组宿主合同测试通过，mock engine，不加载 Go runtime |
| XCTest | 未执行成功 | `swift test` 报 CLT 无 PlatformPath，需完整 Xcode；保留 XCTest 测试源码供对应同事运行 |
| Android Go 目标源码 | PASS | 仅 GOOS=android/arm64、CGO=0 的 Go 依赖编译，不能当作 AAR 构建成功 |
| Android 原生制品 | PASS | 后续已补齐环境并实际生成 arm64-v8a/x86_64 native AAR 与 Java release wrapper AAR；ZIP/ABI/校验和检查通过，见下方记录 |
| iOS 原生制品 | 用户暂缓 | 用户明确先不安装 Xcode；保留源码包装，不声称已产出 XCFramework |
| 真机/真实 IM 链路 | 未执行 | 仍需两端登录、桌面互通、群审批、附件、断线恢复、权限撤回、页面/账号生命周期与 R8 release 验证 |

## 审查与交付判断

作者前置合同检查：依赖只从平台包装指向 Go public API，没有复制数据库、路由或 Provider
生命周期。新增本地操作注册和回调队列有明确预算，写命令不自动重放，错误保留 unknown。
不新增日志/SLS 采集；凭据与消息正文不作为调试输出。移动侧 DiscardLogger 边界已写入合同。

独立代码/合同审查 **PASS**，独立文档读者审查 **PASS**，无剩余代码阻断项。
审查发现的非终态事件超限后观察句柄未释放已修复，补充注册释放回归并通过 race。
生成器重复运行输出相同，脚本语法和 diff 空白检查通过。

本轮执行期间检测到其他工作对 Relay client/inbound 的并行改动，未改写或纳入本轮审查；
相关开工后差异单列于临时证据 `external-drift.json`。上表验证为对应执行时工作区结果，
不表示审查了这些 Relay 改动，也不表示其可作为正式制品基线。

整体跨平台交付验收仍为 **WARN**：Android 本轮原生构建与 ARM64 模拟器验收已完成，
iOS 按用户决定暂缓。未进行正式发布、Android x86_64 运行、实体手机或真实 IM 互通验收。
Android 同事可使用本机生成的双 AAR 开始接入；不能据此宣称全部业务或全部设备已验收。


## 后续：Android 本机原生构建与模拟器验证

用户确认先完成原生包构建及本机模拟器验证，不使用真实 IM 账号；Xcode 先不安装。
本机 macOS13.2.1/Apple Silicon，使用已有 JDK17.0.12、Go1.22.2；新增命令行工具12.0、
SDK34（extension7/revision3）、Build Tools34.0.0、NDK26.3.11579264、Gradle8.7、
Emulator34.2.16 和 Android11/API30 ARM64 系统镜像。SDK/NDK/模拟器包由官方地址下载，
按官方元数据/归档校验和验证；SDK包首轮下载不完整后以分段续传和完整校验重取，未使用残包。
旧版模拟器手动安装后按实际版本注册本地 package.xml；没有修改系统 shell profile 或安装 Xcode。
环境引用为 `wuying-sdk-android/.tools/android-env.sh`，实际 SDK 路径在用户 Library/Android/sdk。

执行 `scripts/build.sh`：**PASS**，包括 `:sdk:testReleaseUnitTest` 8 项与 release AAR 构建。
执行 `ANDROID_SERIAL=emulator-5580 scripts/test-device.sh`：**PASS**，6 tests / 0 failures / 0 errors。
AVD 为本轮新建 `wuying-sdk-native-api30-20261021`，Hypervisor.Framework 加速，ABI arm64-v8a。
测试宿主直接引用待交付的两个 AAR，不使用 project debug variant 或 FakeEngine。

覆盖：真实 JNI 加载及 Go 建库、中文/emoji 路径、结构化预检错误与单次终态回调、byte[] 参数与
16MiB大小预算、回调中重入关闭、幂等关闭、AndroidClient 主 Looper 派发。假 authCode 只用于
本地初始化；所有业务请求均在本地预检失败，不登录或发送远端命令。真实账号、桌面互通和
上游会话/审批/附件传输没有在本轮测试；本轮验证不替代这些业务验收。

本地制品（均未入库/发布）位于 `wuying-sdk-android/Artifacts/`：

| 文件 | 大小（bytes） | SHA-256 |
| --- | --- | --- |
| wuying-mobile.aar | 12488099 | d3feb0224eaeed50144d46a4356b7585cb061437a47646e4f7ca7af71d59157c |
| wuying-sdk-android.aar | 13032 | 149be7d3e70f1f4c45d561a96a77368bb1c1b2945320f31642423ffc0e765156 |

native AAR 同时包含 ARM64 与 x86_64 ELF，仅 ARM64 在本轮实际运行。应用必须同时引入两个
AAR。目录另附 sha256 文件和 `build-info.json`，标记为未提交的工作区快照，记录源代码指纹与
工具版本；它不是远程 HEAD e220a56 对应的正式发行制品。

主要证据：`/tmp/wuying-mobile-native-20261021/` 下 `android-aar-build.log`、
`android-native-tests.log`、`verified-sdk-install.log`、`final-results.json`。
JUnit XML：`sdk/build/test-results/testReleaseUnitTest/TEST-com.aliyun.wuying.sdk.ClientTest.xml`；
设备 XML：`smoke/build/outputs/androidTest-results/connected/debug/TEST-*.xml`。
新增 delta 最终独立代码/合同审查 **PASS**、文档读者审查 **PASS**，无剩余阻断项。
审查者实际核对双 AAR、ABI、校验和、release 单测 XML（8/0/0）及设备 XML（6/0/0）。
`setup-local.sh` 完成代码与语法检查；本机实际安装包含官方校验归档的手工恢复步骤，
不把该过程写成整个 bootstrap 脚本一次执行通过。
测试后停止本轮专用模拟器以释放资源，保留 AVD、SDK、制品和报告，后续可复用。

## 合入 IM 优化分支

本次源码集成以远程 `feature/gateway-im-optimzie` 的 `538bda5` 为基线，保留其流式接收、
群目录同步及合批能力。唯一手工冲突为 Service 导入与字段，保留双方独立状态；
独立代码/合同及文档增量审查 PASS。此基线尚未重新生成 AAR；上文原生测试与
校验和仅对应原工作区制品，不代表新增远程 IM 能力已经完成移动端原生验收。

合并验证：`go vet ./...` PASS；业务、Manager、mobile及其他包race通过。全量race两轮
均在原未修改的目录分页测试触发80ms接受超时；合并分支该用例单独连续3次通过，
远程原基线该用例单独2次及整个agmessage包race通过。底层agmessage及internal依赖
相对远程基线无代码差异，未见竞态报告；不能断言已完全证明超时根因。独立审查将此
判为非阻塞验证WARN，未为本次合并扩大范围修改底层测试；不宣称全量race全绿。

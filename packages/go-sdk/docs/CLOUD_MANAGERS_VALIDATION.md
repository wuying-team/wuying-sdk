# 四个云管理 Manager 验证记录（2026-11-06）

## 范围与基线

用户要求将 SkillManager、ModelManager、CloudAgentManager、CreditManager 与 Node 对齐并
补入 Go/Android/iOS。基线为 SDK `f8b6dd4f86753af3777c7eb707d33c6b4c7a4a87`。
在干净隔离工作区实施，开工前只有外部 node_modules 缓存链接，不计入本次代码。
修改范围为 Go 四个 Manager/云服务转换/地域 endpoint 与共享登录地域读取、移动生成器及 DTO、生成常量、示例和文档。
未修改 Node 实现、Gateway、依赖版本、持久化 schema 或真实账号配置。登录地域从业务认证包装收敛到既有 Credential 单一事实源，IM 消费同一读取。

公开能力是增量开放；Credit 默认 true/显式 FillAgentSet、云列表本地过滤与云状态投影、
Scene URL 多 Feature 为 Node 对齐行为修正。原 Go JSON 标签、显式 Scene/首个 URL 字段保留。
该范围沿用用户此前“破坏性升级、不需要保留旧调用方”及本轮四个 Manager 对齐授权；
不扩展到发布模块、上传制品、修改真实云资源或更改 Gateway 所有权。

## 验证证据

| 检查 | 结果与边界 |
| --- | --- |
| `node scripts/check-js-api-parity.mjs` | PASS：七个 Manager 共 114 个公开方法；仅名称覆盖 |
| `node scripts/js-cloud-manager-parity.mjs` | PASS：21 项断言，运行当前 Node 四个 Manager，内存 mock 服务，不访问云端 |
| `go test -race ./...` | PASS：全模块；独立审查修正后全模块再次通过；mobile/manager/auth/business 增量 race 也通过 |
| `go vet ./...` | PASS |
| mobile 云接口测试 | PASS：16 个新增入口经真实生成分发→Manager→Service→Router→本地 HTTP；验证同一凭据、Skill provider/platform/任务轮询、模型默认值/不透明字典、云列表/FOTA/日期、多 Feature 部分失败、Credit 默认 true/显式 false与积分换算 |
| 参数与错误 | PASS：12 个必填请求在兑换凭据前失败；未知字段/旧 snake_case/缺失 enabled/null 布尔拒绝；不透传原始云错误，保留关联 ID及写结果不确定性；实际 HTTP 401/403 直连与 Service 路径一致，FOTA 失败/截止不返回成功列表 |
| `go run ./scripts/generate-mobile` | PASS：114 个入口，同步 Go/Java/Swift，生成内容需保持幂等 |
| Android `scripts/test-jvm.sh` | PASS：12 项合同测试，编译真实 gobind Java、包装和全部示例；不加载 JNI |
| iOS `scripts/test-host.sh` | PASS：12 项 Swift 合同测试，真实 ObjC header 类型检查及全部 Examples 编译；不加载 iOS Go runtime |

全模块 race 输出位于本机 `/tmp/wuying-cloud-go-race.log`；构建日志
`/tmp/wuying-cloud-android-build.log`。这些临时日志不是仓库交付物或真实服务验收。
Android 双 release AAR 构建及 release 单测 12 项通过；Android11/API30 ARM64 模拟器
7 项真实 JNI 测试通过，包含遍历 114 个生成入口的非法请求分发校验。该项不执行真实云 API，
全部新增云 API 行为由本地 HTTP 测试验证，不能等同于移动端真实账号验收。
Linux/Windows amd64 无 CGO 构建通过；最终生成器幂等性、mobile/manager 增量 race 和 vet 通过。

本机 AAR 与校验和位于 Android Artifacts，源码 SHA256 指纹为 `a39cca279190661c31444ac5210867273918959ddbf0f365cd63658784664532`。
指纹覆盖 Go 源码/module 文件、Java 主包装和 Swift Sources，构建基线及包校验和见
`Artifacts/build-info.json`；该文件、AAR 和测试缓存不提交，不作为已发布版本。

## 轨迹与预算审查

依赖方向为平台包装→Go mobile→现有根 Client/Manager→云 Service/Router；没有第二份
账号、路由、执行状态或业务持久化。新增接口沿用移动 64 活动操作、1 MiB 请求、8 MiB
事件等既有预算。Skill 操作复用已有单个集中任务轮询器，不增加轮询日志；云请求仅使用
已有 requestId/任务 ID 和结构化错误关联。移动 Logger 仍为 DiscardLogger，未增加凭据、
正文、逐 Token 或 SLS 采集；Gateway Run 轨迹 owner 未变化，因此本轮无需复制 Run 埋点。

真实账号云 API/移动与桌面 IM 互通未执行；iOS XCFramework、iOS 真机/模拟器原生运行仍
需要完整 Xcode，用户此前明确暂不安装。源码、宿主测试、Android JNI 和真实业务验收分别报告。


## 最终审查

独立 review-only 审查者核对完整工作区 delta、全部新文件与 Node 生产者，首次识别并关闭
FOTA 失败被吞、登录地域未传递、移动默认字段省略、原始 HTTP 认证错误分类四项 P2。
Scene URL 已使用 Web 类型和原生 OS 检测；不存在未解决的代码阻断项。
最终代码/工程合同 **PASS**，文档读者审查 **PASS**；iOS 原生与真实账号联调保留上述验收边界。
本次不自动提交、推送或发布。


## RuntimeManager 首版调整

本文件以上为历史基线记录，不是当前 RuntimeManager 源码或原生制品的验收。当前职责见 [Go SDK 说明](../README.md#runtimemanager-首版职责)，验证命令见 [贡献指南](../../../CONTRIBUTING.md#验证入口)；新移动名称需要重新构建原生制品。

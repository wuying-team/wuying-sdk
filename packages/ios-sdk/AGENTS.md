# iOS SDK 工作约定

继承 [根 AGENTS.md](../../AGENTS.md)。本轮不得改 Swift 包装、请求、错误、资源生命周期或生成方法清单。

## 入口与依赖
- `Sources/WuyingSDK/` 为 Swift 包装，`Tests/WuyingSDKTests/` 为 XCTest，`ContractTests/` 为独立宿主合同测试。
- `Examples/` 展示公开接口，不默认操作真实账户。
- 接入见 [README](README.md) 和 [统一移动绑定合同](../go-sdk/docs/MOBILE_BINDING.md)。
- 通过兄弟 Go SDK 的 gomobile 生成底层框架，不复制 Go 业务状态。

## 命令（本包目录）
```sh
bash ../go-sdk/scripts/mobile.sh setup
bash scripts/test-host.sh
# 只有完整 Xcode 与明确原生构建需求时执行
bash scripts/build.sh
```

## 验证与边界
- `test-host.sh` 使用真实 gobind Objective-C 头，校验 Swift 适配、示例与宿主合同；不证明 iOS 原生运行通过。
- 原生 XCFramework（多平台 Apple 二进制框架）构建要求完整 Xcode，不能拿主机编译结果冒充模拟器或真机验收。
- `Methods.swift` 由 Go `scripts/generate-mobile/` 生成，不手写另一套方法表。
- 脚本的 `repo_root=$(dirname "$ios_root")` 现在是 packages，仍能找到 Go SDK，保持兄弟相对引用。
- 初始化、订阅释放、未知写入结果和取消语义不属于本轮结构整理范围。
- 不提交 `Artifacts/`、`.build/`、凭据或本地数据库，不默认启动真实服务。
- 修改文档后在仓库根运行 `make llms && make check-docs`。

# Go SDK 工作约定

继承 [根 AGENTS.md](../../AGENTS.md)。模块路径固定为 `github.com/aliyun/wuying-sdk-go`；目录迁入 packages 不改变 import 或发行身份。

## 入口与边界
- `client.go`、`manager/`、`model/` 为业务接入；当前指南见 [README](README.md) 和 [云管理接入](docs/CLOUD_MANAGERS.md)。
- `transport/agmessage/` 为宿主公开消息传输；`internal/integrate/agentim/` 为内部实现。
- 旧全局单例、OpenIM 与 SingleAgent/Session 已退役，不补兼容入口或迁移旧数据库。
- 本轮目录重构不修改 `.go` 运行时代码、移动方法清单或协议。

## 命令（本包目录）
```sh
go mod download
go build ./...
go vet ./...
go test -race -count=1 -timeout=20m ./...
node scripts/check-js-api-parity.mjs
node scripts/js-cloud-manager-parity.mjs
```

对齐脚本需要兄弟 Node 包安装依赖；脚本中的 `../js-sdk` 继续有效。

## 移动生成与桥接
- `mobile/api.json` 与 `scripts/generate-mobile/` 输出 Android `Methods.java` 和 iOS `Methods.swift`；不维护第二份方法清单。
- `scripts/mobile.sh setup` 安装固定移动工具，`check` 只生成绑定；`android` / `ios` 需要额外原生工具链。
- Android/iOS 脚本里的父目录现在是 packages，仍能找到兄弟包，不能误改成仓库根。
- `tools/mobile/go.mod` 的本地 replace 是相对本包的路径，不因外层迁移改变。
- `examples/demo-bridge` 调用兄弟 Node 示例；本地完整测试不得静默跳过 `TestNodeProxyEndToEnd`。
- 不提交示例可执行文件、`.wuying-im-data*`、数据库、`.tools/` 或构建产物。
- 更新关键文档后在仓库根运行 `make llms && make check-docs`。

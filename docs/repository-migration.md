# 仓库目录重构迁移说明

本次重构只调整仓库组织、构建入口和流水线路径，不改变 SDK（Software Development Kit，软件开发工具包）的运行时行为、公开 API、协议、依赖版本或分发坐标。

## 目录映射

| 原目录 | 当前目录 | 对外身份 |
| --- | --- | --- |
| `wuying-sdk-nodejs/` | `packages/js-sdk/` | npm `@wuying-team/wuying-sdk`，保持不变 |
| `wuying-sdk-go/` | `packages/go-sdk/` | Go module `github.com/aliyun/wuying-sdk-go`，保持不变 |
| `wuying-sdk-java/` | `packages/java-sdk/` | Maven `com.aliyun:wuying-sdk-java`，保持不变 |
| `wuying-sdk-android/` | `packages/android-sdk/` | Java package 与移动绑定合同保持不变 |
| `wuying-sdk-ios/` | `packages/ios-sdk/` | Swift product `WuyingSDK`，保持不变 |
| `wuying-cli/` | `packages/cli/` | npm `@wuying-team/wuying-cli`，保持不变 |

各 SDK 仍由原团队使用原语言工具维护。根 Makefile 只是把已有命令汇总成稳定的 CI 入口，不引入 workspace、统一依赖管理器或跨语言发布版本。

## 开发者需要做什么

- 从仓库根进入新的包目录，例如 `cd packages/js-sdk`；原有包内命令保持不变。
- 也可以从仓库根使用 `make test-node`、`make test-go`、`make test-java`、`make test-cli`、`make test-android-host`、`make check-parity` 和 `make check-docs`。
- Node 与 CLI 继续分别使用各自的 `package-lock.json`；CLI 的 `file:../js-sdk` 依赖仍指向兄弟包。
- Go import、Maven 坐标、Java/Swift package、移动方法清单和用户安装代码都不需要因目录迁移修改。

## 有意保留的旧路径

部分 Demo 和 Java 基线脚本读取固定的历史 commit。那些 commit 中的目录本来就是 `wuying-sdk-*`，因此 `git archive <旧提交>`、`git show <旧提交>:<路径>` 和基线 JSON 中的旧前缀必须保留。只有升级锁定 commit 时，才能连同导出路径和校验清单一起迁移。

## 重构收益

- SDK、移动包装和 CLI 的所有权边界更清楚，公共文档有统一入口。
- Aone 与 GitHub 可以按包并行验证，并以一个聚合检查作为合并准入。
- 生成关系和跨语言 parity 被显式检查，目录移动不会静默破坏兄弟包引用。
- 公开仓库可从审计后的文件快照建立独立历史，避免复制内网分支、凭据痕迹或已删除的本地数据文件。

## 当前准入阻塞项

这些问题属于 SDK 实现或测试稳定性，由对应包所有者处理；仓库流水线不会通过跳过测试、忽略失败或单纯扩大超时绕过：

- Go Conversation Manager 与 Node 的 `listRecentGroups`、`observeConversationSummary` parity。
- Aone 环境中的 Node 时序/资源敏感测试。
- CLI 打包的 `better-sqlite3` 在 alios8/glibc 2.28 环境中的安装和加载。
- Java 11 下 `MessageStreamFakeIT` 的偶发 `OUTCOME_UNKNOWN`。

目录重构合并前必须区分“仓库结构已正确迁移”和“所有 SDK 准入已通过”；后者以 Aone 聚合任务和 GitHub required check 为准。

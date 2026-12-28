# 无影多语言 SDK

无影 SDK（Software Development Kit，软件开发工具包）提供 Agent、会话、消息、资源及云管理能力。本仓统一维护多语言源码、各包测试和接入文档；各语言的支持范围与验证状态以自己的 README 为准，不宣称完全等价或全部已正式发布。

## SDK 与接入入口

| 语言 / 工具 | 源码与文档 | 当前定位 |
| --- | --- | --- |
| Node.js / 浏览器 | [js-sdk](packages/js-sdk/README.md) · [API V3](packages/js-sdk/docs/NodeJS-SDK-API-V3.md) | `@wuying-team/wuying-sdk`；统一 Client 与业务 Manager，浏览器能力有运行端限制 |
| Go | [go-sdk](packages/go-sdk/README.md) · [云管理接入](packages/go-sdk/docs/CLOUD_MANAGERS.md) | `github.com/aliyun/wuying-sdk-go`；根业务入口、宿主消息传输与移动绑定 |
| Java | [java-sdk](packages/java-sdk/README.md) · [API 绑定](packages/java-sdk/docs/java-binding.md) | JDK 8/11 运行，源码及本地验收阶段，尚未发布正式 Maven 制品 |
| Android | [android-sdk](packages/android-sdk/README.md) | Java 原生包装 + Go 移动绑定，主机测试与原生验收分开 |
| iOS | [ios-sdk](packages/ios-sdk/README.md) | Swift 包装 + Go 移动绑定，完整原生构建需要 Xcode |
| CLI | [cli](packages/cli/README.md) · [命令合同](packages/cli/CONTRACT.md) | CLI（Command Line Interface，命令行接口）；打包 Node SDK，委派任务给已授权的云电脑 Agent |
| Python | 暂无源码包 | 规划中，不提供可运行接入示例 |

API（Application Programming Interface，供应用调用的接口）的安装、凭据、调用与错误边界见各包文档。目录调整不改变方法签名、包名、Go 模块路径、Maven 坐标或运行行为。

## Node SDK 与 CLI 分发信息

Node SDK 和 CLI 已在公共 npm 发布。安装与使用说明见 [Node README](packages/js-sdk/README.md) 和 [CLI README](packages/cli/README.md)。[GitHub Release 20261225.1](https://github.com/wuying-team/wuying-sdk/releases/tag/release/20261225.1) 提供该批次的 `@wuying-team/wuying-sdk@1.1.0` 和 `@wuying-team/wuying-cli@0.1.1`。

内网 anpm 派生包使用 `@ali/wuying-sdk`，其安装与 import 路径与公共包不同。内网维护约定为：master 准入成功后的预览使用 next，正式版需人工批准；发布入口默认关闭真实写入，anpm 官方非交互认证未核实前阻塞发布。具体门禁见内网仓库的 `.aoneci/README.md`。

## RuntimeManager 首版职责

首次对外版本统一使用 RuntimeManager 管理环境目录、宿主能力及云实例资源；AgentManager 只保留 Agent 相关操作。旧 Manager、旧工厂与被迁移的移动方法名不提供兼容别名。Node.js 接入见 [Client 方法](packages/js-sdk/docs/NodeJS-SDK-API-V3.md#24-client-方法)，Go 接入见 [最小接入示例](packages/go-sdk/README.md#最小接入)。

## 首版对客边界

底层消息传输、群目录与会话同步仅供 SDK 内部使用；客户通过 Client 与业务 Manager 接入。应用通过 ConversationManager 查询和订阅消息，SDK 自动处理历史同步。

## 项目结构

```text
wuying-sdk/
├── packages/                 # 各语言 SDK 与 CLI，保留原有包内结构
│   ├── js-sdk/
│   ├── go-sdk/
│   ├── java-sdk/
│   ├── android-sdk/
│   ├── ios-sdk/
│   └── cli/
├── docs-site/                # Mintlify 文档工程，发布目录为 docs-site/docs
├── docs/
│   ├── architecture.md       # 当前跨语言关系
│   ├── design/               # 旧版跨语言设计与伪代码
│   └── archive/              # 历史调研、对齐与验收报告
├── scripts/                  # 文档检查与 AI 文档生成
├── .aoneci/                  # 自动验证和独立安全扫描
├── AGENTS.md                 # AI 编码助手仓库约定
├── llms.txt                  # 当前文档的机器可读索引
├── llms-full.txt             # 自动生成的关键文档合集
└── Makefile                  # 本地测试与文档维护入口
```

## 本地开发

要求 Node 22.22.2、Go 1.24.3；Java 使用 JDK（Java Development Kit，Java 开发工具）11 编译并分别在 8/11 上测试。版本入口为 [.tool-versions](.tool-versions)，安装与平台前置见 [贡献指南](CONTRIBUTING.md)。保持各包现有包管理器与锁文件，没有引入全仓 npm/pnpm workspace。

```sh
# 从仓库根执行；按需安装和验证对应包
npm ci --include=dev --prefix packages/js-sdk
make test-node
make test-go
make check-parity
make check-docs
```

所有 SDK 的内部示例、构建及测试仍位于包内；跨包相对路径保留兄弟目录关系。内网仓库的变更 CI 配置为 `.aoneci/ci-change.yml`，`master` 全量认证配置为 `.aoneci/ci-certify.yml`（内网维护文件，公开快照不提供）。默认只用模拟服务；正式发布和真实云验收不是本地测试的隐含步骤。

## 获取构建产物

在内网 Code 仓库打开 CI（Continuous Integration，自动构建与验证）流水线的构建记录，进入目标语言任务，点击「制品」下载安装包；不需要自建 OSS（对象存储服务）或配置密钥。外层 ZIP 先解压，找到包含 `manifest.tsv` 的目录并核对 `SHA256SUMS` 后安装。包名、保留期与各语言安装命令见[贡献指南](CONTRIBUTING.md#流水线构建产物下载)。

## 文档与 AI 入口

- [文档站源码](docs-site/INTERNAL-README.md)：完整 Mintlify 工程、来源清单与本地预览步骤；在线文档：<https://wuying-sdk.mintlify.app/>，公开文档工程：<https://github.com/wuying-team/wuying-sdk>。SDK 新提交不会自动更新站点快照。
- [文档导航](docs-site/docs/index.mdx)：按语言与场景找到现行指南。
- `docs/architecture.md`（内网）：Node/Go、移动端、Java 与 CLI 的依赖和生成关系。
- [AGENTS.md](AGENTS.md)：给 AI 编码助手的工作边界、命令及历史提交路径例外。
- [llms.txt](llms.txt)：LLM（Large Language Model，大语言模型）友好的分组链接索引；`llms-full.txt` 是内网自动生成的关键文档合集，不随公开快照发布。
- 历史报告与旧版设计仅在内网仓保留，用于了解演进，不作为当前 API 合同。

更新关键文档后运行 `make llms`，提交前运行 `make check-docs`；合集不包含历史设计、旧版报告或完整运行时源码。

## 许可与发布边界

Node、Java 与 CLI 的包配置声明 Apache-2.0。本仓根目录尚无统一 LICENSE 文件，正式开源前须由维护者完成仓库许可及第三方依赖确认；不能由目录重构推断已完成开源合规或正式发行。

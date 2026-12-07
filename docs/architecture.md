# 当前仓库架构

本页描述仓库级职责与依赖，不建立新的运行时抽象。SDK（Software Development Kit，软件开发工具包）的运行时源码和内部结构在本次目录重构中保持不变。

## 多语言关系

```text
Node SDK <---- 公共能力对齐检查 ----> Go SDK
    |                                   |
    | CLI 打包本地 Node SDK              | mobile/api.json 与 generate-mobile
    v                                   +----> Android Methods.java + Java 包装
   CLI                                  +----> iOS Methods.swift + Swift 包装

锁定的 Node / Go 提交 ----> Java 模型、协议与公开面基线
锁定的 Shell / SDK 提交 --> AgentShell Demo 导出缓存与兼容扩展
```

- Node 入口：[src/index.ts](../packages/js-sdk/src/index.ts)、根 Client、Manager、配置和模型；浏览器与 Node 分发方式由现有配置决定。
- Go 入口：[client.go](../packages/go-sdk/client.go)、`manager/`、`model/`；IM（Instant Messaging，即时消息）宿主公开接口在 `transport/agmessage/`，内部实现位于 `internal/integrate/agentim/`。
- 移动端：[绑定合同](../packages/go-sdk/docs/MOBILE_BINDING.md)规定方法清单、请求字段、取消、资源与错误语义。Android/iOS 包装不复制一套 Go 业务状态。
- Java：[绑定说明](../packages/java-sdk/docs/java-binding.md)记录语言适配与行为边界；基线清单是源码映射，不等于所有接口已完成真实部署验证。
- CLI：[命令合同](../packages/cli/CONTRACT.md)规定任务委派、恢复、输出与权限；不提供本地桌面鼠标控制或任意本机命令执行。

## 目录职责

| 目录 | 职责 |
| --- | --- |
| `packages/{js-sdk,go-sdk,java-sdk,android-sdk,ios-sdk,cli}` | 各包源码、测试、示例、构建脚本与随包发布的接入指南 |
| `demos/agentshell-web-demo` | 完整 Demo；从固定提交导出，不跟随本工作区变化自动升级 |
| `docs/` | 仓库导航、架构与历史资料 |
| `scripts/` | 仓库级文档检查和 LLM（Large Language Model，大语言模型）文档生成 |
| `.aoneci/` | CI（Continuous Integration，自动构建验证）入口、包级任务与独立安全门禁 |

没有新增 OpenAPI 规范来源或统一代码生成框架；现有语言生成器仍在各包内部。根目录不把 Go、Maven、Gradle、Swift 构建硬绑到 Node 的包管理系统。

## 路径与兼容边界

六个包按 E2B 风格命名为 `js-sdk`、`go-sdk`、`java-sdk`、`android-sdk`、`ios-sdk`、`cli`，统一放在 `packages/`。兄弟包相对引用同步改名：例如 CLI 的 `file:../js-sdk`、Go 移动生成器的 `../android-sdk`。Go module、npm 名称与 Maven 坐标不变；SDK 的内部目录没有重排。

仓库根路径必须带 `packages/`，例如 CI 的 `--prefix packages/js-sdk`。但读取历史提交时，路径属于该提交：Demo `git archive` 和 Java `git show` 使用的旧路径故意保留。未来升级基线必须同时适配导出清单，不能全仓替换 `wuying-sdk-*` 字符串。

## 文档来源与检查

`llms.txt` 的非 Optional 分组按固定顺序列出关键文档；`scripts/build-llms-txt.mjs` 按该清单生成 `llms-full.txt`。合集不是第二份手写 API 文档，不截断方法清单，不读取运行时源码、凭据、历史设计或构建产物。

`make check-docs` 验证仓库 Markdown 与 llms 索引的本地文件链接、文档脚本测试及合集一致性。不联网检查外链，也不校验 Markdown 标题锚点。`.aoneci` 同提交引入 `docs-check`，保持现有 Node、Go、双 JDK、CLI、Android 主机及桥接检查；YY 安全扫描仍是独立入口。Mintlify 站点由独立的 `docs-site-check` 检查，见 [文档站检查接入方案](docs-site-ci.md)。

[回到文档导航](README.md)

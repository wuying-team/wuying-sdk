# 无影 SDK 文档导航

接入文档留在对应包内，与源码和打包清单一起维护。本目录只放仓库级架构与历史资料，不复制一套 API（Application Programming Interface，供应用调用的接口）说明。

## 当前接入

| 入口 | 说明 |
| --- | --- |
| [Node.js README](../packages/js-sdk/README.md) · [API V3](../packages/js-sdk/docs/NodeJS-SDK-API-V3.md) | 浏览器与 Node 业务入口，V3 表示接口代际而非 npm 版本 |
| [Go README](../packages/go-sdk/README.md) · [云管理](../packages/go-sdk/docs/CLOUD_MANAGERS.md) | Go 根 Client、Manager 与云能力 |
| [Java README](../packages/java-sdk/README.md) · [API 绑定](../packages/java-sdk/docs/java-binding.md) | JDK 8/11 接入与平台、发布边界 |
| [Android README](../packages/android-sdk/README.md) · [iOS README](../packages/ios-sdk/README.md) | 原生包装、构建与主机测试 |
| [统一移动绑定合同](../packages/go-sdk/docs/MOBILE_BINDING.md) | Go 驱动移动端的方法、资源与错误约束 |
| [CLI README](../packages/cli/README.md) · [命令合同](../packages/cli/CONTRACT.md) | 云电脑任务委派；运行与恢复、未知写入不自动重发 |

## 消息与迁移

- [Node V1–V3 迁移](../packages/js-sdk/docs/V1-V3-迁移接口对照.md)。
- [Node 流式消息](../packages/js-sdk/docs/流式消息接入指南-v1.md) · [Go 流式消息](../packages/go-sdk/docs/流式消息接入指南-v1.md)。
- [Node 消息合批升级](../packages/js-sdk/docs/消息合批升级与接入变更指南-V1.md) · [Go 消息合批升级](../packages/go-sdk/docs/消息合批升级与接入变更指南-V1.md)。
- [Node 群目录分页](../packages/js-sdk/docs/群目录分页与元数据对账接入指南-V1.md) · [Go 群目录分页](../packages/go-sdk/docs/群目录分页与元数据对账接入指南-V1.md)。

## 开发与示例

- [当前架构](architecture.md)：跨语言依赖与生成关系。
- [仓库迁移说明](repository-migration.md)：目录映射、开发影响、收益和当前阻塞项。
- [CI/CD 与公开晋级](ci-cd.md)：Aone 准入、审计快照、GitHub 规则和正式发布规划。
- [CI/CD v2 重构方案](cicd-v2-refactor-plan.md)：AI-first 开发发布、审批协议、目标任务图、版本与 Release 模型及分阶段迁移。
- [Aone CI 八入口收敛方案](aoneci-entry-consolidation.md)：平台保留/退出任务 ID、合并职责、切换顺序与回退边界。
- [内网 CI Toolchain 与 Certification 稳定性改造方案](ci-toolchain-hardening-plan.md)：外网依赖分流、分层工具链镜像、内网 OSS、工具链证据及 AI-first 升级审批。
- [Release v2 记录约定](../releases/README.md)：版本计划、Release Notes、渠道回读结果及 S/P/Q 的记录规则。
- [文档站检查接入方案](docs-site-ci.md)：Mintlify 站点的生成页、示例语言、构建与链接检查及覆盖边界。
- [贡献指南](../CONTRIBUTING.md) · [AI 工作约定](../AGENTS.md)。
- [Node 示例目录](../packages/js-sdk/examples/) · [Go 示例目录](../packages/go-sdk/examples/) · [Java 独立示例](../packages/java-sdk/examples/basic/pom.xml)。
- [AgentShell Demo](../demos/agentshell-web-demo/README.md)：固定旧提交，不能当作当前 SDK 自动回归测试。
- [llms.txt](../llms.txt) · [llms-full.txt](../llms-full.txt)：LLM（Large Language Model，大语言模型）友好的当前文档索引与自动生成合集。

## 历史资料（非现行接口合同）

[旧版跨语言设计](design/README.md) 包含已退役的全局单例、OpenIM 与 V1 伪代码；[历史报告索引](archive/README.md) 保留旧调研与对齐证据。包内带日期的验收记录只描述对应提交和环境，不能据此宣称所有运行端已验收。

文档优先级：当前公开源码与测试 → 对应包的现行接入指南 → 仓库导航 → 历史资料。历史资料不生成进 `llms-full.txt`，避免向 AI 混入旧接口。

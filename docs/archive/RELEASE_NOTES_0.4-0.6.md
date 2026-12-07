# 0.4–0.6 历史版本说明

> 从目录重构前的根 README 归档。以下描述属于 `feat/new_version_0427` 分支阶段，不能用于判断当前接口、版本号或可用范围。当前入口见 [文档导航](../README.md)。

## 新增功能概述

原分支在 0.3 基础上新增了以下能力，覆盖积分、模型、技能授权、桌面 FOTA 等场景。

| 模块 | 类型 | 新增方法 |
| --- | --- | --- |
| Credit 积分管理 | `AgentManager` 扩展 | `describeCreditPackageAgents`、`describeCreditUsageInfo` |
| ModelManager 模型配置 | 独立管理器 | `getAgentInstanceModelConfig`、`setChannelGroupModel` |
| Skill 管理扩展 | `SkillManager` 扩展 | `listAgentAuthedSkills`、`entInstallSkills`、`entUninstallSkills` |
| Desktop / FOTA 升级 | `AgentManager` 扩展 | `approveFotaUpdate`、`updateAgentInstance`、`dismissSession` |

Agent 模型同步新增字段：`agentPlatform`、`runtimeResourceInfo`、`fotaUpdate`。
FOTA（Firmware Over-The-Air，固件在线升级）在当时用于桌面升级相关接口。

## 当时的 0.6 功能列表

- Agent 接入与状态查询。
- 单 Agent / 多 Agent 会话管理。
- IM 消息收发与流式聚合。
- Skill 发现、启停、企业级批量安装卸载（0.5/0.6）。
- Skill 授权查询（0.5）。
- Credit 套餐与使用量查询（0.4）。
- Agent 模型配置查询与设置（0.5）。
- 桌面 FOTA 升级批准、Agent 实例更新、会话解散（0.6）。
- ASP 流化会话。
- AuthCode 鉴权链路与自动 Token 刷新。

## 当时的破坏性变更

- `RuntimeResourceInfo.fotaVersion` 字段移除，统一使用 `agent.fotaUpdate.currentFotaVersion`。
- `createSession` 不再接受 `welcomeMessage` 入参，欢迎语由底层 `SendWelcomeMessage=true` 默认发送。

原 README 指向本地生成的 `wuying-sdk-nodejs/dist-release/wuying-sdk-release/README.md`；该构建产物不入库，旧资料请按对应 Git 历史查阅。

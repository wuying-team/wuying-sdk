# CHANGELOG

## 0.1.1

### 本批发布范围

本批计划发布 @wuying-team/wuying-cli 0.1.1；正式渠道：npm、githubRelease。

以下为本批选中变更片段的历史记录；文中的“当前”“暂时”等时间限定属于片段编写时背景，不替代本批的包、版本、渠道和发布授权。

### changed

更新内嵌 Node SDK，命令行能力及本地 SDK 引用规则保持不变。

## 0.1.0

### 本批发布范围

本批计划发布 @wuying-team/wuying-cli 0.1.0；正式渠道：npm、githubRelease。

以下为本批选中变更片段的历史记录；文中的“当前”“暂时”等时间限定属于片段编写时背景，不替代本批的包、版本、渠道和发布授权。

### added (cli-bundled-customer-skill)

CLI 包内提供统一的 wuying-cli 客户 Agent Skill，覆盖安装、构建、授权与会话创建、续聊、结果读取和恢复；技能随 CLI 的 npm/tgz 包分发，与命令版本一起维护。

`wuying codex install` 同时安装该技能及原有两个专项技能，并保留原 skillPath 结果、目录冲突与符号链接保护。其他宿主可以复制包内的完整技能目录；不改变授权和会话执行语义。

### added (cli-npm-publication)

为 CLI 增加公共 npm 正式发布渠道，支持 CLI 单独发布或与 SDK 同批发布。发布直接使用已认证的固定 CI 原包，逐包核对精确版本、摘要和独立安装结果，所有必需渠道完成后才创建正式 GitHub Release。

CLI 新包需由 scope owner 完成一次性首发和 Trusted Publisher 配置，之后沿用现有 OIDC 自动发布。安装说明区分 CLI 与 SDK，并保留校验后的 tgz 安装方式；不改变命令、授权、会话或内嵌 SDK 的运行行为。

### changed (node22-support)

JS SDK 的最低 Node.js 运行版本改为 `22.12.0`，不再承诺支持 Node 18/20；CLI 随内嵌 SDK 更新，保留自身更严格的 Node 运行范围。消息业务接口、协议、连接与重连实现不改变，浏览器输出与 CJS/ESM 格式保留。

构建基线继续使用 `22.22.2`，GitHub 兼容检查覆盖 `22.12.0`、`22.22.2` 和 Node 24；更新 Vitest、Vite 及受影响的开发依赖。原生 WebSocket 使用本地回环服务专项回归，保留内置 Node 适配器的原有覆盖。

## Migration

使用新版 SDK 前，将应用运行时升级到 Node `>=22.12.0`，并重新安装依赖；本地与 CI 构建建议固定 `22.22.2`。CLI 仍要求 `^22.18.0 || >=24.11.0`，不能用 SDK 的最低版本放宽 CLI 要求。升级 Node 不会提供持久化 IndexedDB，应用仍须满足现有存储与服务端能力前提。

该片段记录后续发布准备所需的兼容性变更；当前不改包版本、不发布、不覆盖已发布的 `1.0.0`，也不修改旧首发批次或迁移证据。新版本与新批次需另行确认后准备。

本文件记录 `@wuying-team/wuying-cli` 面向用户的正式版本变化。版本来源为 `package.json`，当前源码基线为 `0.1.0`；该基线不代表已经完成公开发布。

首个 Release MR 生成版本条目后，变更按 Added、Changed、Deprecated、Removed、Fixed、Security 分类，破坏性变化增加 Migration 小节。每个版本还应通过 Release Plan 记录实际捆绑的 JS SDK 版本和源码提交，不设置永久 Unreleased 手工编辑区。

# CHANGELOG

## 1.0.1

### docs

更新安装说明及公开文档，统一展示公共 npm 安装与 GitHub Release 下载方式；不改变 SDK 接口和运行行为。

本文件记录 `@wuying-team/wuying-sdk` 面向用户的正式版本变化。版本来源为 `package.json`，后续变化由 `.changes` 片段准备，不从公开 Git 历史重算。

## 1.0.0 — 首次公开发布

### Added
- 提供统一 `Client`、管理员与用户态初始化，以及 Runtime、Agent、Conversation、文件空间、附件、技能和积分等 Manager 的公开入口；具体支持面以 API V3 与源码导出为准。
- 提供 Node.js 22.12 及以上的 CommonJS、ES Modules 与 TypeScript 声明，并附带浏览器构建；导入成功不等于所有业务能力在纯 Node.js 中开箱即用。
- 发布公共 npm 包 `@wuying-team/wuying-sdk@1.0.0`，GitHub Release 附件提供同一公共 `.tgz`、来源清单 `manifest.tsv` 与 `SHA256SUMS`。本批次不发布 CLI、Java 或 Go 安装包。

### Changed
- 首次公开使用 `@wuying-team/wuying-sdk`。本次包名迁移不改变运行接口、依赖版本或 `1.0.0` 首发基线；CLI 同步更名但不在本批次发布。

### Migration
- 使用本地旧 scope 测试包的调用方需卸载旧包、安装本次 `.tgz`，并将导入改为 `@wuying-team/wuying-sdk`。只从包根导入，旧子入口不恢复。
- 公共安装使用 `npm install @wuying-team/wuying-sdk@1.0.0`，或下载同一 Release 三附件核验 SHA-256 后安装实际 `.tgz`。

### 运行与验收边界
- 会话同步需要 IndexedDB、WebSocket 与 WebCrypto；运行环境须满足 Node.js 22.12 及以上版本要求。`fake-indexeddb` 仅用于离线测试。
- 本批次的发布验证是构建、离线测试及独立安装包消费，不声明真实云服务和所有业务场景已完成端到端验收。

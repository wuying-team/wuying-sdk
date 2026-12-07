# Changelog

本文件记录 `@wuying-team/wuying-sdk` 面向用户的正式版本变化。版本来源为 `package.json`，当前源码基线为 `1.0.0`；该基线不代表已经完成公开发布。

以下为首发准备内容，只有内网正式包、公共 npm 包及正式 GitHub Release 均回读确认后才代表双渠道首发完成；单渠道成功单独记录。后续变化由 `.changes` 片段准备，不从公开 Git 历史重算。

## 1.0.0 — 首次公开发布准备

### Added
- 提供统一 `Client`、管理员与用户态初始化，以及 Runtime、Agent、Conversation、文件空间、附件、技能和积分等 Manager 的公开入口；具体支持面以 API V3 与源码导出为准。
- 提供 Node.js 18 及以上的 CommonJS、ES Modules 与 TypeScript 声明，并附带浏览器构建；导入成功不等于所有业务能力在纯 Node.js 中开箱即用。
- 计划公共 npm 发布 `@wuying-team/wuying-sdk@1.0.0`，GitHub Release 附件提供同一公共 `.tgz`、来源清单 `manifest.tsv` 与 `SHA256SUMS`；内网 anpm 派生 `@ali/wuying-sdk@1.0.0`，master 预览版使用 `next`。不发布 CLI、Java 或 Go 安装包。

### Changed
- 首次公开使用 `@wuying-team/wuying-sdk`。本次包名迁移不改变运行接口、依赖版本或 `1.0.0` 首发基线；CLI 同步更名但不在本批次发布。

### Migration
- 使用本地旧 scope 测试包的调用方需卸载旧包、安装本次 `.tgz`，并将导入改为 `@wuying-team/wuying-sdk`。只从包根导入，旧子入口不恢复。
- 发布后公共安装使用 `npm install @wuying-team/wuying-sdk@1.0.0`，或下载同一 Release 三附件核验 SHA-256 后安装实际 `.tgz`；准备阶段不保证包已可安装。
- 内网安装与 import 使用 `@ali/wuying-sdk`；两种包名不同，切换时显式改依赖及根导入。内网派生只改变允许的元数据和文档引用，编译输出、声明和依赖不变。

### 运行与验收边界
- 会话同步需要 IndexedDB、WebSocket 与 WebCrypto；Node.js 18 的环境适配须由调用方满足。`fake-indexeddb` 仅用于离线测试。
- 本批次的发布验证是构建、离线测试及独立安装包消费，不声明真实云服务和所有业务场景已完成端到端验收。

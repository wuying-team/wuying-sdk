---
schema: 1
packages:
  cli: patch
category: added
breaking: false
---

为 CLI 增加公共 npm 正式发布渠道，支持 CLI 单独发布或与 SDK 同批发布。发布直接使用已认证的固定 CI 原包，逐包核对精确版本、摘要和独立安装结果，所有必需渠道完成后才创建正式 GitHub Release。

CLI 新包需由 scope owner 完成一次性首发和 Trusted Publisher 配置，之后沿用现有 OIDC 自动发布。安装说明区分 CLI 与 SDK，并保留校验后的 tgz 安装方式；不改变命令、授权、会话或内嵌 SDK 的运行行为。

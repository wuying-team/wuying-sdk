---
schema: 1
packages:
  cli: none
category: internal
breaking: false
---

CLI 的 GitHub 制品构建保留三层 Git 历史，确保晋级合并提交的清单能够恢复内网来源，并增加策略检查与真实浅克隆回归。

无需发布：只修复构建来源审计；不修改 CLI 运行时、已审核的发布计划、原包、清单或既有摘要。正式上传仍须使用通过有效发布授权绑定、认证和来源预检的固定公开提交及成功 CI 原包。

---
schema: 1
packages:
  js-sdk: none
  cli: none
category: internal
breaking: false
---

在公开副本生成并完成临时 Git 提交后，复用现有文档检查脚本，检查因公开导出裁剪 docs/ 和 .aoneci/ 而产生的断链。此变更仅涉及内部验证，不改变 SDK 运行行为或公开接口，无需发布。

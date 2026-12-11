---
schema: 1
packages:
  js-sdk: none
  cli: none
  java-sdk: none
  go-mobile: none
category: internal
breaking: false
---

修复 Node 公网发布预检无法读取 GitHub 草稿 Release 的问题：预检改用已隔离、独立评审的只读归档身份，不再依赖无法查看草稿的 Actions 内置令牌，也不扩大工作流写权限。

无需发布：本次只调整发布门禁的只读 GitHub 身份选择和回归测试，不改变 SDK、CLI 的 API、运行行为、包内容或版本。

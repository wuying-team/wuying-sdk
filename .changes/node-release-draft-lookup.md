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

修复 Node 首发预检无法读取 GitHub 草稿 Release 的问题：改为分页读取当前仓库 Releases，并按唯一的审核标签匹配草稿，同时拒绝同标签重复对象。

无需发布：本次只修复发布门禁的 GitHub 草稿回读方式和回归测试，不改变 SDK、CLI 的 API、运行行为、包内容或版本。

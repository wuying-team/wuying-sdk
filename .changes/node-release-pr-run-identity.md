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

修复 Node 公共发布预检在晋级 PR 合并后误判 GitHub CI/Security 运行缺失的问题：改用不可变提交、精确晋级分支、事件、仓库和工作流身份核验，不依赖合并后可能为空的 Actions `pull_requests` 关联数组。

本次只修复发布门禁契约、测试和文档，不改变 SDK、CLI 或 npm 分发制品内容，因此无需发布新的版本。

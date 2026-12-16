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

发布规划读取已经归档的 v2 Plan/Result，避免将已发布的 SDK 误判为首次发布；新增仅纳入指定公开文档片段的 JS patch 预演，要求已完成版本基线且源码、依赖与构建输入一致。空白检查复用影响分析已解析的固定比较范围，修复普通分支 push 事件未提供旧基线字段时的误失败。仅调整 CI 与发布准备和校验，不改变 SDK 接口、运行行为或依赖版本，无需因此发布任何包。

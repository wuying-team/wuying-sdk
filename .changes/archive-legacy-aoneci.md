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

将七个已退役的 AoneCI 入口移出 PaC 扫描目录，避免 Code 平台在后续推送时自动恢复已删除任务；历史配置及离线回归测试继续保留，不改变 SDK、CLI 或分发制品行为，无需发布。

---
schema: 1
packages:
  cli: minor
category: added
breaking: false
---

CLI 包内提供统一的 wuying-cli 客户 Agent Skill，覆盖安装、构建、授权与会话创建、续聊、结果读取和恢复；技能随 CLI 的 npm/tgz 包分发，与命令版本一起维护。

`wuying codex install` 同时安装该技能及原有两个专项技能，并保留原 skillPath 结果、目录冲突与符号链接保护。其他宿主可以复制包内的完整技能目录；不改变授权和会话执行语义。

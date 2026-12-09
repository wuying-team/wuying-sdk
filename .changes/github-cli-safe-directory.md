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

修复 GitHub AlmaLinux 8 container job 中 checkout 的临时 HOME 配置无法跨步骤保留，导致 CLI 制品脚本读取 Git 元数据时触发 dubious ownership 的问题：仅将当前 `GITHUB_WORKSPACE` 加入全局 safe.directory，并在运行制品收集前回读验证。

无需发布：本次只修复公开 CI 容器步骤之间的 Git 信任配置，不修改 SDK、CLI 运行时源码、依赖、版本或用户接口，也不使用通配符放宽信任范围。

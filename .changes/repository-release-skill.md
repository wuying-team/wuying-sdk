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

发布准备流程改为读取当前触发提交中的仓库内 Skill，团队成员沿用仓库和流水线权限共同维护，不再依赖个人 SkillHub 包的安装权限。Skill 读取失败时停止，不产生 Release CR 或其他写操作。

无需发布：本次仅调整内网发布流水线、契约测试和维护文档，不改变 SDK/CLI 的运行时行为、公开 API、依赖、包版本或发布算法。

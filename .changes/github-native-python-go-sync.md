---
schema: 1
packages:
  cli: none
  go-mobile: none
category: internal
breaking: false
---

为 CLI 的内外网原生依赖构建明确绑定并校验 Python 解释器，补充安装前及跨步骤绑定的配置回归检查；修正 Go 重启同步测试，使其在原有期限内同时等待 ready 状态和持久化 pending 清理。

本次仅调整构建环境约束和测试等待条件，不改变 SDK 的生产代码、公开接口、协议、依赖版本及运行行为，无需单独发布，用户无需迁移。

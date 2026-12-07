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

GitHub 首次迁移任务在公开主干读取前接入官方 setup-github-proxy@1.0.3，尝试解决构建环境直接读取 GitHub 超时的问题。App 凭据仍只在经授权的正式迁移步骤注入，代理配置和匿名预检步骤不持有 App 凭据。

增加离线配置契约测试，固定组件版本与执行顺序，并保留人工触发、审批、同树校验、残留分支拦截和 90 天审计保留要求。实际代理连通性、App 认证及推送仍须由远端运行核实，不将组件配置或离线检查通过视为迁移成功。

无需发布：仅修改 CI 配置及其离线测试，不改变 SDK 运行时、公开接口、依赖或版本。

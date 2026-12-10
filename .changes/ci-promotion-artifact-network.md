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

修复晋级只读 Git 拉取的网络中断处理：仅获取公开 main 完整历史，不拉取其他分支或标签；最多三次读取尝试并保留失败阶段映射，写操作不自动重试。按 Aone 官方组件实际能力，将晋级、导入及 anpm 审计保留期统一为 90 天，并补充全仓配置枚举与网络失败回归。

无需发布：仅修改 CI 辅助脚本、归档配置、测试和文档，不修改 SDK 生产源码、公开接口、依赖、版本、包名或扫描规则。长期自定义存储及身份接入仍需独立授权，本次不启用发包或自动合并。

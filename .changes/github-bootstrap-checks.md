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

修复首次 GitHub 迁移暴露的 CI 环境差异：fake-indexeddb 同版本同摘要改用公网下载地址，Go 1.22 整洁检查采用 tidy 后检查依赖差异，移动源码归档包含真实 Go 包生成器并拒绝不完整输入，AlmaLinux 8 启用官方 powertools，iOS 主机使用 macos-15，Go CodeQL 使用固定 Go 及 manual 构建。

保留公开空白门禁，精确清理已核实的历史行尾与文件末尾空白；Markdown 硬换行改用语义等价的反斜杠，Windows 命令文件保留 CRLF 并声明精确空白属性。内网日常检查使用事件或人工确认的完整基线；级联按明确父运行 ID 下载已通过检查的基线制品，核对来源提交和运行 ID，缺失或不匹配时失败。首次迁移在推送前检查确认过的公开父提交到完整快照。

补充锁文件公网策略、配置回归及真实临时 Git 归档与空白拒绝测试。多版本、固定容器、GitHub macOS、安全扫描及依赖图能力仍需真实平台验证；不将离线检查作为实际发布成功证据，不跳过测试或降低漏洞门槛。

无需发布：仅修改 CI、交付检查、测试及无语义变化的空白，不改变 SDK 运行逻辑、公开接口、依赖版本、支持范围或首发批次。

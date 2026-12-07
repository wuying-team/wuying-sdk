---
schema: 1
packages:
  js-sdk: none
category: internal
breaking: false
---

Node SDK 的 Vitest 测试文件并发限制为不超过 4 个 worker，对齐最小 CI Runner 的 4 核配额；仅记录 worker 上限和可见 CPU 并发数，避免容器可见的宿主 CPU 数导致过量并发。保留完整测试发现、文件隔离、全部断言与原有测试及协议超时。

无需发布：仅调整测试执行器配置，不修改 SDK 运行时、公开接口、依赖或版本，不跳过失败用例、不增加重试，也不修改发布与准入门禁。此前两次 Node CI 在不同用例触发测试上限，本地全量成功；并发争抢仍需由最新远端完整运行验证。

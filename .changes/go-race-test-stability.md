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

稳定 Go SDK 的 race 测试：测试内存 Store 对连续单条读取使用等价快路径，避免大历史夹具产生与生产逻辑无关的平方级排序；目录分页用例只构造刚超过启动页预算的数据，并将超时保留为死锁保护而非 Runner 性能断言。

无需发布：本次仅修改 `_test.go` 测试夹具与测试预算，不修改 Go SDK 生产实现、公开接口、依赖或版本。

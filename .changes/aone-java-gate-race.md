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

修复 AoneCI 在 Java 8/11 矩阵首个分格完成后提前启动下游门禁的竞态。Aone 侧改为两个独立 Job 验证运行时，并分别保留制品和失败日志；CLI 制品消费者显式复用构建环境已有的 Node 头文件，避免 node-gyp 在验证阶段访问 nodejs.org。以上改动不改变 SDK 功能或发布版本。

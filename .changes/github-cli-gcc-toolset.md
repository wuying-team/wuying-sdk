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

修复 GitHub 公网 CI 在 AlmaLinux 8 上使用系统 GCC 8.5 编译 better-sqlite3 13 时不识别 `-std=c++20` 的问题：保留 glibc 2.28 运行基线，在原生模块源码编译前安装、启用并校验官方 GCC Toolset 13。

无需发布：本次只调整公开兼容性门禁的编译工具链和防回退策略，不修改 SDK、CLI 运行时源码、依赖、版本或用户接口。

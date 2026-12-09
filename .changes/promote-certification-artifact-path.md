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

修复 GitHub Promote 下载 Certification 时因 Aone Artifact 保留上传路径而产生双重目录嵌套的问题；晋级计划从仓库根解压并读取原始 `.ci-results/certification/certification.json`，不改变 SDK 功能或包版本。

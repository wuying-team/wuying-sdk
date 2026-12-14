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
将 Certification 到 GitHub 晋级改为同步 `use-pipeline` 主动调用，只接受当前内网 master 的父 Certification 制品；所有 GitHub PR 均执行 Promotion eligibility，发布必需渠道收敛为 npm 与 GitHub Release，不改变任何 SDK API、包版本或运行行为。

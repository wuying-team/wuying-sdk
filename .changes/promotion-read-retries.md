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

GitHub 晋级脚本为只读远端引用回读增加三次有界重试，写入请求仍保持单次并依赖精确回读确认。

该变更仅提高 Aone 到 GitHub 网络瞬时故障时的晋级稳定性，无需发布 SDK。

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
消除 Go 目录代际测试受后台合法保存干扰的偶发失败，并临时恢复 `1.0.0` 首发入口；Draft Release 元数据和附件统一由同一个短期隔离身份只读回读，完成首发后删除该入口，不改变 SDK API、版本或运行行为。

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

GitHub 晋级改为从固定内网提交生成受控公开投影，统一排除不应公开的文件和目录，并分别审计内网与公开 tree；不改变 SDK、CLI、移动端接口或包版本，无需发布。

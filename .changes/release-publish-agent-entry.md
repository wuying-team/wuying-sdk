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
将 Aone Release Publish 从当前平台未生效的 `pipeline_run` 级联改为 Certification 后由获授权 AI 固定 master SHA 和空白基线显式触发；无写预演不再进入缺少 `tnpm` 的上传 Job，不改变 SDK 功能、包版本或真实发布审批门禁。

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

修复批次发布的审计交接：预检、发布和消费记录分别下载，避免同名文件拒绝覆盖。恢复发布时使用当前 main 的控制脚本处理固定源码 Q、成功 CI 和原始制品，验证控制提交与源码的祖先关系并在正式回执中记录两者；保持已发布版本、包摘要、发布计划和说明不变。npm 接受上传后的元数据可见性采用有界只读等待，不自动重复上传。仅调整发布控制与验收，不改变 SDK 或依赖，无需因此发布任何包。

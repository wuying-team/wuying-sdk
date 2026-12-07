# Android SDK 工作约定

继承 [根 AGENTS.md](../../AGENTS.md)。本轮只迁目录，不改 Java 包装、回调、原生接口或生成清单。

## 入口与依赖
- `sdk/src/main/java/com/aliyun/wuying/sdk/` 为 Java 包装，`sdk/src/test/java/` 为主机测试。
- `examples/` 为公开接口示例，不默认发送真实消息。
- 接入见 [README](README.md) 和 [统一移动绑定合同](../go-sdk/docs/MOBILE_BINDING.md)。
- 通过兄弟 Go SDK 的 gomobile 工具生成底层绑定和原生包，不维护独立业务状态。

## 命令（本包目录）
```sh
bash ../go-sdk/scripts/mobile.sh setup
bash scripts/test-jvm.sh
# 仅在具备 Android SDK/NDK 且明确需要原生制品时执行
bash scripts/build.sh
```

## 验证与边界
- `test-jvm.sh` 使用真实生成绑定头，编译源码和 JUnit 测试；JVM（Java Virtual Machine，Java 虚拟机）主机测试不等于模拟器/真机验收。
- 原生构建另需 Android platform 34、NDK 和 JDK（Java Development Kit，Java 开发工具）。
- 方法常量 `Methods.java` 由 Go `scripts/generate-mobile/` 生成，不手写第二份方法表。
- 脚本 `repo_root=$(dirname "$android_root")` 现在指 packages，仍能找兄弟 Go SDK，不要多加一层上溯。
- `test-device.sh` 要求已构建原生制品与设备；本轮不主动启动设备或真实服务。
- 不提交 `Artifacts/`、`.tools/`、Gradle 构建产物、数据库或凭据。
- 修改文档后在仓库根运行 `make llms && make check-docs`。

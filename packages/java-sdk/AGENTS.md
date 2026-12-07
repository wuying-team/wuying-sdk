# Java SDK 工作约定

继承 [根 AGENTS.md](../../AGENTS.md)。本轮不改 `src/`、公共方法、Maven 坐标、pom 的依赖与编译策略。

## 入口与文档
- `src/main/java/com/aliyun/wuying/sdk/` 承载 Client、Manager、模型和内部实现。
- 接入以 [README](README.md)、[Java 绑定](docs/java-binding.md)、[Node 对齐说明](docs/node-alignment.md) 为准。
- `docs/node-public-surface.json`、`node-parity-baseline.json` 与历史 Go 清单为源码映射，不是全部真实云操作验收证明。
- Java 8 语言/API/字节码；构建 JDK（Java Development Kit，Java 开发工具）11，同一制品分别在 8/11 运行。

## 命令（本包目录）
预先设置 `WY_JDK8_HOME`、`WY_JDK11_HOME`，`JAVA_HOME` 指向 JDK 11：

```sh
JAVA_SDK_RUNTIME=8 python3 scripts/ci-verify.py
JAVA_SDK_RUNTIME=11 python3 scripts/ci-verify.py
```

该入口校验平台，生成本包 `.toolchains.xml`，运行 Maven wrapper 的 `clean verify` 与双运行时制品检查；缺少 JDK 不允许当成通过。`fake-e2e` 使用模拟端到端服务，不运行真实账户请求。

## 生成与历史路径
- 模型、协议、公开面来自冻结 Node/Go 提交；结构整理时不得重生成或改动基线 JSON。
- `generate-models.go`、`export-go-contracts.go`、`check-node-parity.py` 等用 `git show <baseline>:wuying-sdk-*/*`；旧提交里的路径仍须保持旧前缀。
- 脚本用 `repo=root.parent` 查当前兄弟包时，父目录仍是 packages；本地路径映射到 `js-sdk`、`go-sdk`、`java-sdk`，不要统一改到 Git 根或改写历史基线。
- `ci/gitlab-java.yml` 是备用模板，真实现行 Aone CI 命令在仓库根 `.aoneci/include/jobs/java-sdk-check.yaml`。
- `scripts/configure-toolchains.py` 仅写项目被忽略的配置，不修改用户 Maven settings。
- 不提交 `target/`、`.toolchains.xml` 或扫描产生的缓存，不修改未知写入、认证及持久化语义。
- 更新关键接入文档后在仓库根运行 `make llms && make check-docs`。

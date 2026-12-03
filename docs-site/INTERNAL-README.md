# 内部仓库文档站源码

本目录最初导入完整 Mintlify 文档工程，来源为 GitHub `wuying-team/wuying-sdk` 提交 `b28c47a1cd1e3d3b900f3a516fe7accba7cf9bcf`。`SOURCE.json` 保留原始来源及原始文件摘要，不用于声称当前内容仍逐字节相同。首发准备已适配 @wuying 包名、安装示例及公开仓下载路径；派生文件与当前摘要见 `SOURCE-DERIVED.json`，原始 API/源码归档身份不变，不能因此推定接口已按当前 SDK 全量重生成。

从内部仓库根目录启动：

```bash
cd docs-site
npm ci
npm run docs:dev
```

打开终端输出的本地预览地址。Node.js 要求及工程说明见 [README.md](README.md)。

检查当前文档快照：

```bash
npm run docs:check-api
npm run docs:check-examples
npm run docs:validate
npm run docs:links
```

- `docs/`：Mintlify 发布内容及 `docs.json`。首次替换公开仓根文件树前，由文档负责人确认站点发布根目录切换为 `docs-site/docs`。本地首发准备不修改线上平台设置；未确认切换完成不得执行公开迁移。
- `content/`：维护原稿；`scripts/`：快照、生成与检查脚本；根目录清单记录生成来源。完整重新生成仍需同版本 SDK 归档及对客文档输入，见 [DOCUMENTATION.md](DOCUMENTATION.md)。
- 本目录是基于上述文档提交维护的派生工程；SDK 新增提交不会自动重生成接口文档，支持范围以所记来源及当前 API 文档为准。`SOURCE-DERIVED.json` 由根目录 `node scripts/release/first-release.mjs --write` 更新；该命令不修改原始来源记录、不发布制品，也不代替 API 全量生成。更新须排除依赖、缓存、凭据和 SDK 制品。

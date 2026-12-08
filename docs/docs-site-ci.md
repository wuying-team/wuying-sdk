# 文档站检查接入方案

`docs-site/` 是完整 Mintlify 文档工程，发布目录为 `docs-site/docs`，配置文件为 `docs-site/docs/docs.json`。本文说明其 CI（Continuous Integration，持续集成）检查的目的、实现方式和覆盖边界。

## 背景

接入前，Aone 与 GitHub 只运行仓库级 `make check-docs`：

- 只扫描 Git 跟踪及未忽略的 `*.md` 和 `llms.txt`，检查本地链接目标文件是否存在，并校验 `llms-full.txt` 是否最新。
- 不安装 `docs-site` 依赖，不检查 `.mdx` 页面、`docs.json` 导航、Mintlify 路由或生成参考页。
- GitHub 的 `docs` 过滤只匹配 Markdown 与 llms 相关脚本；只改站点 `.mdx`、JSON 或锁文件时，不会选中任何文档作业。

因此站点页面损坏、导航指向不存在的页面、生成页被手工改动或示例语言入口缺失，都可能在准入时漏检。`docs-site/package.json` 与 `package-lock.json` 已锁定 `mint 4.3.8`、`typescript 6.0.3`；本地 `Cannot find module 'typescript'` 是未执行 `npm ci` 所致，不是依赖漏声明。

## 检查内容

文档站检查先执行 `npm ci --include=dev --prefix docs-site`，按锁文件安装依赖，然后运行工程自带的四项命令：

| 命令 | 发现的问题 | 检查方式 |
| --- | --- | --- |
| `docs:check-api` | 生成参考页、导航、语言切换器、覆盖清单过期或被手工修改 | 基于站点锁定的 SDK 声明快照与原稿重新计算期望内容，在内存中逐项比较，不写文件 |
| `docs:check-examples` | 通用示例缺少 TypeScript/Go/Java/Android/iOS/CLI 六语言入口、代码块为空、单语言例外未分类、覆盖报告过期 | 扫描 `docs/**/*.mdx` 的 CodeGroup 与代码块，对照语言策略和覆盖清单；不执行示例代码 |
| `docs:validate` | MDX 语法、组件或 `docs.json` 配置导致站点无法构建 | Mintlify CLI 执行 `mint validate --client-version 0.0.4475`，完整严格构建失败即退出非零 |
| `docs:links` | 站内链接和导航引用指向不存在的页面 | Mintlify CLI 执行 `mint broken-links` |

四项全部执行后，还要求 `docs-site/` 工作区无改动，防止检查过程意外生成或改写快照。任一项失败即阻塞准入；不自动重新生成、不跳过失败、不升级依赖。

## 流水线接入

| 平台 | 入口 | 作业 | 门禁 |
| --- | --- | --- | --- |
| Aone | `.aoneci/pipeline-ci.yml`（push/MR 自动 CI） | `docs-site-check`，片段为 `.aoneci/include/jobs/docs-site-check.yaml` | 加入 `admission-gate.needs` |
| Aone | `.aoneci/promote-github.yml`（人工晋级） | 同一片段 | 加入 `admission-gate.needs`，晋级前必须通过 |
| GitHub | `.github/workflows/ci.yml` | `docs-site`，调用 `.github/workflows/reusable-docs-site.yml` | 加入 `CI / Required` |

- Aone 不做路径筛选，每次运行都执行；作业使用 Node `22.22.2`、Python `3.11`，安装日志及各项检查日志上传为 `docs-site-check-logs` 产物。
- GitHub 新增 `docs_site` 路径输出，匹配 `docs-site/**`；站点、公共 CI 配置（`common`）变化或手动触发时运行。`CI / Required` 对其单独判定：被选中却不是 `success`（包括 `skipped`、`failure`、`cancelled`）都会失败，只有未被选中时允许 `skipped`。
- GitHub 外部 Actions 沿用仓库已有的完整提交 SHA 固定引用，满足 `make check-ci` 的 workflow 策略。
- 两侧都在安装成功后执行全部四项检查，一次暴露所有失败，再统一判定作业结果。

## 本地运行

```bash
npm ci --include=dev --prefix docs-site
npm run --prefix docs-site docs:check-api
npm run --prefix docs-site docs:check-examples
npm run --prefix docs-site docs:validate
npm run --prefix docs-site docs:links
```

安装依赖需要能访问 npm 源；完整严格构建还会从 `https://releases.mintlify.com` 下载 framework。预览方式见 [文档站源码说明](../docs-site/INTERNAL-README.md)。

### framework 下载与版本固定

`mint 4.3.8` 的 npm 锁文件不锁定运行时下载的 framework。晋级曾在下载 `mint-latest.tar.gz` 时连续收到 HTTP 403；只读复查该地址返回 Amazon S3 `AccessDenied`，而发布版本文本为 `0.0.4475`、对应 `mint-0.0.4475.tar.gz` 可访问。该证据不能进一步区分对象缺失、对象权限或发布端策略，也不能据此认定是 npm 源或内网网络封禁。

`docs-site/package.json` 的 `config.mintlifyFrameworkVersion` 因此固定为 `0.0.4475`，`docs:validate` 调用 `scripts/validate-site.cjs`，使用该 CLI 已支持的 `--client-version` 和 JSON 报告。包装脚本每次创建独立临时 HOME，结束后清理，避免 CLI 下载失败时静默复用旧缓存；只有进程成功且报告明确包含 `passed=true`、`build.ran=true`、`build.passed=true` 才通过，不接受外部参数覆盖版本或关闭检查。

Aone、GitHub 与本地沿用同一脚本，不使用 `--no-build`、不关闭规则，也不升级 mint、TypeScript 或 SDK 依赖。固定版本下载或验证失败仍阻塞准入。更新 framework 时，在单独 MR 中同步配置、回归断言和本文，确认具体版本下载可用并运行全部四项检查；不能只凭 HEAD 请求成功或 npm 安装成功宣称构建通过。

## 本次接入验证

- 锁定依赖安装成功，四项站点检查全部通过；API 生成页检查不再出现缺少 TypeScript 的错误。
- 示例语言检查通过：32 个任务分组、192 个语言入口、30 个特例代码块、221 个已生成或已分类参考页。
- 在本地临时向生成页加入不存在的页面链接，`docs:check-api` 与 `docs:links` 均失败，作业退出非零；随后恢复原文件，`docs-site/` 无持久改动。
- GitHub 聚合门禁的本地模拟验证通过：被选中时 `success` 通过，`skipped`、`failure`、`cancelled` 均阻断；未选中时 `skipped` 通过。路径匹配覆盖 `.mdx`、`docs.json`、来源清单及锁文件。
- `make check-docs`、`make check-ci` 通过。Aone CLI 直接校验入口时禁用了 include，不能据此判定入口失败；将本地片段展开后，两条入口均通过 `a1 ci yaml lint`。该结果只证明展开配置的静态合法性，不代表远端片段加载或作业运行已验证。
- 未触发远端流水线、部署、提交或推送；既有 `make check-parity` 接口对齐失败不属于本次站点检查修复范围。

## 覆盖边界

- `docs:check-api` 只证明站点内容与其锁定的声明快照一致，不读取当前 `packages/*` 源码，不能替代 `make check-parity` 等接口对齐检查。SDK 新提交不会自动更新站点快照，接口支持范围以 `docs-site` 来源清单为准。
- 不运行示例代码，不验证真实云服务行为、页面视觉效果或外部网址可达性。
- 不部署站点，不改变线上 Mintlify 的 Git 连接；现有维护文档检查（`docs-check` / `docs`）和发布权限策略保持不变。
- `.aoneci` include 片段从本次运行的同一提交读取，推送前无法在远端验证新片段；首次推送后应在 Aone 运行记录中确认 `docs-site-check` 已执行并被 `admission-gate` 依赖。

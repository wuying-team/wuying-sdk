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
| Aone | `.aoneci/ci-change.yml`（push/MR）与 `.aoneci/ci-certify.yml`（master） | `docs-site-check`，片段为 `.aoneci/include/jobs/docs-site-check.yaml` | 分别加入 `change-gate.needs` 与 `admission-gate.needs` |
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

安装依赖仍需要能访问配置的 npm 源；Mintlify framework 则由 active 的内部 docs 镜像注入并校验，不再在正式 Aone 文档任务中从 `https://releases.mintlify.com` 下载。预览方式见 [文档站源码说明](../docs-site/INTERNAL-README.md)。

### framework 下载与版本固定

`mint 4.3.8` 的 npm 锁文件不锁定运行时下载的 framework。晋级曾在下载 `mint-latest.tar.gz` 时连续收到 HTTP 403；只读复查该地址返回 Amazon S3 `AccessDenied`，而发布版本文本为 `0.0.4475`、对应 `mint-0.0.4475.tar.gz` 可访问。该证据不能进一步区分对象缺失、对象权限或发布端策略，也不能据此认定是 npm 源或内网网络封禁。

`docs-site/package.json` 的 `config.mintlifyFrameworkVersion` 因此固定为 `0.0.4475`，`docs:validate` 调用 `scripts/validate-site.cjs`，使用该 CLI 已支持的 `--client-version` 和 JSON 报告。包装脚本每次创建独立临时 HOME，结束后清理，避免 CLI 下载失败时静默复用旧缓存；只有进程成功且报告明确包含 `passed=true`、`build.ran=true`、`build.passed=true` 才通过，不接受外部参数覆盖版本或关闭检查。

仓库用 `.ci/toolchains/toolchain-lock.json` 固定来源 URL、大小和 SHA-256，并由 `scripts/ci/toolchain.py` 校验。当前 `active + registry-only` 的内网 docs 镜像设置 `WUYING_MINTLIFY_FRAMEWORK_DIR` 与 `WUYING_TOOLCHAIN_OFFLINE_REQUIRED=true`：脚本先核验镜像内 `mint-version.txt`，再把 runtime 复制到本次临时 HOME；缺失、版本漂移或符号链接均在启动 Mint CLI 前失败，不回退公网。active 校验还要求 `.aoneci/include/jobs/docs-site-check.yaml` 的实际 `image` 精确等于 lock 的 `repository@sha256:digest`，防止证书只记录 lock、任务却仍运行旧镜像。证据中的 `externalRuntimeDownloads` 必须为空。

人工候选入口 `.aoneci/toolchain-sync.yml` 只接受 lock 中的固定 URL，下载后再次校验大小和 SHA-256，安全解包并按 `base + docs` 构建候选镜像。入口默认 `execute_build=false`；正式构建必须显式提供内部基础镜像的完整 `@sha256`，也不持有 SDK 发布身份。候选 tag 使用 `failfast` 防覆盖。当前候选已从 Registry 回读 digest，并在 4-16Gi 与 8-32Gi 执行池完成离线四项检查，经人工审批后采用 Registry-only 激活；正式任务只消费固定 digest，不依赖候选 tag。

### 方案一：私有不可变 OSS（未来升级）

Registry-only 已消除正式文档任务的 framework 公网下载，但重新构建新候选镜像时仍需读取固定外部对象。只有需要把候选重建也变成内网闭环时，才升级到方案一：

1. 申请私有、无自动过期的自定义 OSS bucket 或专用前缀，使用 Aone Secret/平台服务身份，不使用个人 AK/SK。
2. 启用对象锁、WORM 或等效的“创建后不可覆盖”权限；对象 key 同时包含版本与 SHA-256。
3. 同步时使用 if-not-exists 语义，上传后从 OSS 回读大小和 SHA-256；已存在但内容不同必须失败。
4. 在独立 MR 中把 lock 的 `artifactStorageMode` 从 `registry-only` 改为 `internal-object`，填入 `internalObject`，候选构建只从该内网对象读取。
5. 重新完成双执行池离线验收和 Certification，再合入激活；失败时回退 lock MR，不覆盖旧对象或镜像。

Aone 默认 `upload-oss@0.0.12` 路径为公开读、默认 30 天且支持的保留期最长 90 天，不满足这里的私有、长期、不可变要求；方案一必须使用已确认权限与生命周期的自定义存储。它是未来增强项，不是当前 Registry-only 正式 CI 的运行依赖。

Aone、GitHub 与本地沿用同一脚本，不使用 `--no-build`、不关闭规则，也不升级 mint、TypeScript 或 SDK 依赖。固定版本下载、摘要校验或离线 runtime 验证失败仍阻塞准入。更新 framework 时，在单独 MR 中同步 lock、配置、回归断言和本文，运行候选同步、镜像扫描、断网构建与全部四项检查；不能只凭 HEAD 请求成功或 npm 安装成功宣称构建通过。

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

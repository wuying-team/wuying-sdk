# 适配版本与维护来源

本技能以 Wuying CLI 0.1.0 的真实命令和实现核对，源码基线 `ba16757305e027449ea208885550dcfc939d9fba`（2026-12-10），文档编写日期 2026-12-12。实际下载包的来源、摘要见 [发布记录](distribution.json)，不要仅凭相同版本号推断内容一致。

技能完整目录可直接分发给其他支持 Skill 的 Agent，不依赖作者机器路径、Gateway 仓库或其他本地技能。可用能力仍以该客户实际 CLI 的 `--help` 为准。未实现的命令不经由私有 Gateway/MindAgent API 绕过；需要 SDK 才能做的操作说明边界，不伪造 CLI 参数。

2026-12-24 更新安装选择：已有 CLI 先复用；npm CLI 精确版本经正式发布并核对后优先安装，未发布时继续使用记录中的已校验 tgz。`distribution.json` 是独立安装时的历史 bootstrap 记录；`npm.available:false` 是该日的检查结果，不代表永久不可用，也不描述当前已安装包的构建身份。同版本号的 npm 包不能继承旧 OSS 包的摘要或来源，npm 的实际版本与 integrity 从正式 registry 查询。

本技能的唯一维护目录为 CLI 包内的 `packages/cli/skills/wuying-cli/`，随 CLI 版本一起构建和分发；Gateway 不维护另一份。不要把发布包自身的最终 SHA256/integrity 写回同一包内的 Skill，避免摘要自引用。本技能的会话语义仍以上述固定包为已验证基线，使用新包需补验子命令和恢复行为。

维护者核对来源（以下相对完整 SDK 仓库）：

- `packages/cli/package.json`、`.npmrc`、`scripts/build-sdk.mjs`：包名、Node 范围、依赖安装和隔离构建。
- `packages/cli/src/main.mjs`、`desktops.mjs`：真实命令、必选参数、分页、输入限制。
- `packages/cli/src/tasks.mjs`、`profile.mjs`、`session.mjs`：终态/回答覆盖、回执、防重复、凭据与 profile。
- `packages/cli/src/conversations.mjs`：独立历史、Client 游标生命周期、归档。
- `packages/cli/README.md`、`CONTRACT.md`：授权/持久化与 ASP 的支持边界。

升级时集中更换 distribution.json 中的 URL、摘要、版本和来源，再用新包检查文档中使用到的各子命令 --help、offline doctor 与必要的兼容语义。文档事实或选项变化时更新对应 reference。不要把源码草稿、旧包内 SDK 或其他 SDK 的功能当作当前 CLI 已交付能力。

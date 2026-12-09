# Release v2 记录

正式批次使用 `releases/<batch>/` 目录，不再把计划和实际结果混在同一个文件中：

```text
releases/<batch>/
├── plan.json
├── notes.md
└── result.json   # 发布前不存在
```

- `plan.json` 是版本计划审批的对象，记录准备基线、各包准确版本、包级 tag、渠道和变更片段。它不记录最终 Release commit，避免文件自引用；合并后的 `S-release` 由 Certification 绑定。
- `notes.md` 从 Plan 和包 CHANGELOG 派生，供人审核 GitHub Release 信息，不从 commit 标题猜测。
- `result.json` 在正式发布后由各渠道回读生成，记录 S/P/Q、共同 tree、Plan 摘要、URL、远端摘要及 `completed`、`partial` 或 `failed` 状态。
- Result 归档只允许新增当前批次的 `result.json`。平台完成 schema、Plan digest、远端证据和文件白名单检查后可由可信机器人自动合并；异常才转人工。

当前根目录中的 `releases/20261202.1.json` 是尚未完成远端事实确认的 v1 首发计划。先运行只读渠道核验，再用下列命令生成迁移预览；不得直接覆盖旧记录：

```sh
python3 scripts/release/release-v2.py migrate-legacy \
  --legacy releases/20261202.1.json \
  --base-commit <40-hex-master-commit> \
  --output _output/release-v2/20261202.1
```

验证已经写入仓库的 v2 批次：

```sh
make release-verify BATCH=20261208.1
```

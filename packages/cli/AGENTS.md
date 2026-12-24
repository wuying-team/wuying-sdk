# Wuying CLI 工作约定

继承 [根 AGENTS.md](../../AGENTS.md)。CLI（Command Line Interface，命令行接口）委派任务给已授权云电脑 Agent，不提供本机鼠标控制或任意命令执行。

## 入口与依赖
- `bin/wuying.mjs` 为命令入口，`src/` 为实现，`test/` 为合同与持久化测试。
- 接入与行为边界见 [README](README.md)、[CONTRACT](CONTRACT.md)；安装/授权/会话指南在 `skills/wuying-cli/SKILL.md`，专项指南保留在 `skills/wuying-remote-desktop/` 和 `skills/wuying-cloud-resources/`。这些技能由 CLI 唯一维护，随 npm/tgz 发布。
- 依赖 `file:../js-sdk`，打包 Node SDK；运行时仅使用公开 `@wuying-team/wuying-sdk` 入口。
- 首发包名为 `@wuying-team/wuying-cli`，SDK 依赖为 `@wuying-team/wuying-sdk`；保持兄弟关系及锁文件的本地 `file:../js-sdk` 引用，不改依赖版本、命令和退出码。

## 命令（本包目录）
```sh
npm ci --include=dev --prefix ../js-sdk
npm ci --include=dev --install-links
npm run build:sdk
npm test
```

## 构建与安全边界
- `build:sdk` 在临时副本构建 Node SDK，不覆盖兄弟包工作区的 dist；制品校验通过后更新 CLI 的已安装 SDK 副本。
- 该命令更新被跟踪的 `src/sdk-build.json`，测试后不能把新的临时身份记录误提交为运行时改动。
- `test/storage-fixture.mjs` 对 Node 内部源码的引用只用于测试，不扩大用户公开面。
- `pack:release` 只在明确交付需求下执行；不自动发布或安装全局命令。
- 不运行真实 `run`、创建会话、登录导入或安装 Agent Skill，除非用户明确授权。
- 未知写入不自动重发，权限/问答不自动批准；不要用结构整理更改恢复合同。
- 不提交凭据、数据库、用户数据或构建产物。
- 修改关键文档后到仓库根运行 `make llms && make check-docs`。

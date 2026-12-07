# Node.js / 浏览器 SDK 工作约定

继承 [根 AGENTS.md](../../AGENTS.md)。本包是 `@wuying-team/wuying-sdk`，目录重构不得改变运行时源码、公开导出和现有分发格式。

## 入口与文档
- `src/index.ts` 为公开入口，`src/client.ts`、`src/manager/`、`src/model/` 承载业务接口。
- 接入以 [README](README.md) 和 [API V3](docs/NodeJS-SDK-API-V3.md) 为准；V3 是接口代际，不是 npm 版本。
- `src/internal/` 不属于稳定用户 API（Application Programming Interface，应用调用接口）。
- `docs/mindcenter-development/` 有历史设计与验收，不能把已退役的 OpenIM / Legacy 当成当前实现。

## 命令（本包目录）
```sh
npm ci --include=dev
npm test
npm run build
npm run typecheck:examples
npm run test:workflow
npm run test:demo-go-bridge
npm run test:smoke
```

## 构建与跨包约束
- `build` 会调用现有源码生成器；不得因目录调整重写生成文件或忽略其差异。
- `npm run lint` 目前只是占位；需要类型检查时用现有命令，不报告占位命令为有效检查。
- 与 Go 公开能力对齐用仓库根 `make check-parity`；浏览器专属能力不要求 Java/Go 伪造实现。
- CLI 从兄弟包 `../js-sdk` 打包；首发迁移为 `@wuying-team/wuying-sdk`，同步锁文件及消费者引用，不升级依赖或发布版本。
- `scripts/sdk-build-info.mjs` 必须认出 `packages/js-sdk` 的真实仓库，仍拒绝把宿主应用提交当成 SDK 构建号；修改后运行其同名测试。
- 不运行 `test:runtime-live` 或预发脚本，除非用户明确授权真实服务测试。
- 更新关键接入文档后到仓库根运行 `make llms && make check-docs`；生成合集不放运行时源码。

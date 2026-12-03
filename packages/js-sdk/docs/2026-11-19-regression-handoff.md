# 2026-11-19 SDK 回归修复协作交接

本分支基于 `codex/admin-aksk-client` 的 `86784f5c0efe4ea0640804dd47f5146fb85ec29f`，对应本地测试制品 `1.0.0-admin-aksk.86784f5.fix10`。这是尚未全部通过真实回归的修复候选，不是发布版本。`RuntimeManager.updateAgentInstance` 已由基线移除。

后续进度：上述 fix10 修复已通过提交 `d0a14e387c2f8fedaf28bc242bdff1b7b77fd694` 推送至 `codex/admin-aksk-client`。当前在该提交上增加历史用户消息附件投影候选；本候选在本说明写入时尚未打包、安装或完成新桌面真实复测，不用原 fix10 的通过数替代新增验证。

## 已验证范围

修复包含云 API 成功信封及技能字段兼容、发送参数前置校验、附件阶段请求关联、已移除成员的授权历史读取、原命令迟到受理回执恢复、断线后的当前 welcome 就绪等待，以及窄范围的瞬时心跳错误分类。具体行为和边界见同目录 API、Relay 文档及随代码提交的回归测试。

修复不重放未知结果的写请求，不把超时判为执行失败，也不以瞬时心跳异常代替明确的撤权或离线判断。

原 fix10 源码完成：121 个测试文件、1478 条 SDK 单元测试通过，4 条 build-info 检查通过，类型检查及 CJS/ESM/browser/DTS 构建通过。协作分支的源码必须与该制品补丁逐文件核对；以上数字不是当前自动化业务套件的通过数。

## 真实业务回归状态

- 最近完成的完整套件使用 fix9：195 条，184 通过、6 失败、5 受阻，Run `20261119T123641Z-sdk-current-live-bfd4cf6f`。
- fix10 后续定向测试仍失败，不能称为完整套件已通过。
- 已确认 SDK 历史 `Message.blocks` 缺少附件引用：同一消息的 canonical `user_message.inputParts` 和公开消息明细包含附件，但历史摘要没有。当前候选从原精确用户 Item span 补齐正式附件，保留摘要与原 revision，并拒绝撤回、显式摘要声明及冲突元数据。仍需最终独立审查、制品验证及新桌面真实复测；旧失败保留。
- Run `20261119T133538Z-sdk-current-live-bbb7344e` 的 `CUR-INPUT-PARTS-002` 已受理流式消息，其原生 Turn `f3b53d25-ac6e-473f-a5d8-fa754202f8e8` 的 StartedAt/FinishedAt 为 `1795095744679`/`1795095905217`，耗时 160.538 秒，超过测试等待预算 120 秒；原执行后来完成。原作者本地证据为测试仓库 `reports/admin-aksk-full/bbb-original-stream-readonly.json`（不随仓库提交）。保留原 TIMEOUT 失败。后续已按 fresh 同 owner 原生/公开终态证明解除该条执行足迹，并独立确认本轮两台 VM 缺席、释放本轮锁；未重发原消息、未生成成功命令回执。后续恢复证据为测试仓库本地 `reports/admin-aksk-full/bbb-stream-recovery-result.json`（同样不随源码提交）。
- 冷启动 Tool 增量观察、三种显式 Client 配置、凭据轮换、非空多页明细及 allow-once 等场景仍有验证或实现缺口。接口被调用不代表全部场景覆盖。

五条服务或数据受阻为：正式云文件远程 HTTPS 访问不受部署版本支持；预发场景链接返回 `Service.NotSupport`；无可投递的新 FOTA 版本；两条知识库用例缺少已授权非空文件且创建被 `KnowledgePrepaidServiceCeased` 拒绝。浏览器、越权负向用例由用户排除。

`WS-SY-002` 的两个获权账号正常并行没有被排除，仍缺第二账号测试基线；同一账号的两台新桌面不能替代该场景。

## 本地验证

在 `wuying-sdk-nodejs/` 按项目现有方式安装依赖，然后执行：

```sh
npx vitest run --maxWorkers=2
npm run typecheck
npm run build
npm run test:build-info
```

不要用上述本地检查替代新桌面的真实业务回归。测试脚本在 `cloudstreamquality/mc-sdk-automation-js` 仓库，协作交接文档记录其环境准备和剩余事项。账号登录及管理员凭据由参与者自行配置，仓库不包含任何凭据、业务运行日志或云桌面现场数据。

## 构建来源核对

首次附件候选的本地 fix11 制品因构建身份不一致未获准安装：tsup 加载配置时生成的临时 `tsup.config.bundled_*.mjs` 被 Git 计为 untracked，使 bundle 标识为 dirty，尽管业务源码已提交。保留该失败制品，不改其 manifest 掩盖结果。忽略规则仅覆盖 SDK 根目录这类 tsup/tsup.node 临时配置；其他未跟踪源码仍须标 dirty。构建检查覆盖真实配置加载的 before/during/after 身份及临时文件清理，并独立检查未跟踪源码仍可见；新制品须使用独立目录并重新核对 bundle、manifest 和已提交源码。

# SDK 目录迁移记录（2026-11-08）

2026-11-09 用户授权将当前 demo 提交并推送到已有 `feature/gateway-im-optimzie`。首次源码发布从远端 `6856410ed07cdfc229485ac72342ee307ba14194` 建立隔离工作区，只集成本目录源码、测试、脚本、文档、固定来源与 `package-lock.json`；不合入旧工作区其他改动，不提交缓存、依赖、运行产物、现场证据或凭据，也不推送 Gateway 仓库。原 Shell 与 SDK 锁定提交不变。下文“不提交、不推送”是迁移阶段的历史授权记录，由此次明确发布授权覆盖；发布成功状态以 Git 提交和远端 ref 为准。

当前源码位置：无影 SDK 仓库 `demos/agentshell-web-demo/`，已有分支 `feature/gateway-im-optimzie`，工作区 `/Users/zhaowenqiang/.ag-im/wuying-sdk`，迁入时分支 HEAD 为 `e220a5601df1511de93ddeacf70d2314ffd66ba7`。原固定 SDK 导出提交仍为 `f8b6dd4f86753af3777c7eb707d33c6b4c7a4a87`。本次不提交、不推送、不更新远端。

从 Gateway 的 `test-tools/agentshell-web-demo/` 迁入 114 个源文件，排除 10 个 Python 字节码缓存。业务源码、测试、脚本、依赖锁、固定上游版本与兼容变换保持原字节；README、TASK、VALIDATION 和忽略规则更新迁移位置。本文件是新增迁移记录。

独立源码导出暴露了既有类型检查依赖：plugin-agent-contract、suite-contracts 的类型原先来自上游工作区已生成的 dist。迁移后 tsconfig 增加与现有 rsbuild 相同的原 package 源码 alias，不依赖这些外部生成目录，也不修改 Shell。初次类型检查因这些依赖及尚未生成的原路由树失败；按 README 先 build 生成路由，再 typecheck 复验。

| 目录 | 内容 |
|---|---|
| `src/platform/` | 浏览器 Host 与原 Tauri 接口适配 |
| `src/sdk/` | 会话、消息事件、审批、附件、产物、工作区等 SDK 适配和测试 |
| `src/server/`、`scripts/` | 本机密码登录、受限预览桥、源码准备、构建和验证工具 |
| `sdk-compat/` | 可审查的固定 SDK 兼容变换；不等于已合入 SDK 公开接口 |
| `.cache/` | 可重建的原 Shell/SDK 导出和派生 overlay，不入库 |

原 AgentShell 前端继续零修改。SDK 拥有认证、连接与业务副本；Gateway 拥有路由、会话、执行和持久化事实。本次只迁移源码位置，不扩展权限或功能。已确认的 MCP/技能远程选择、steer、选择式上下文与未验收分叉仍不开放。

Gateway 的 Go 分叉序号修复、架构合同及历史 `evidence/` 留在 Gateway 仓库。旧 TASK/VALIDATION 的相对 evidence 路径指迁移前 Gateway 目录，不保证在全新 SDK checkout 存在。新验证写入本目录 `evidence/relocation/`，不把旧远端失败记录当作迁移后成功。

运行方式见 README。迁移后验证结果追加到 TASK/VALIDATION；合同与独立审查结论以最终验证记录为准。

用户后续明确选择已有分支，因此从临时 `im` 工作区整体移入已有分支工作区，不切换、重置或合并其已有196项改动。源码与缓存/产物一并移动，唯一需修正的是忽略缓存内指向旧 demo node_modules 的绝对链接。README/TASK/VALIDATION 的分支和当前位置同步更新；其他源码、版本与构建输出保持不变。此前 evidence/relocation 是临时工作区的真实历史证据；本次分支放置核验另存 evidence/branch-placement。

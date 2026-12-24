# 输出与排障

## 结果判读

默认单个 JSON；`--output jsonl` 为多行事件加最后结果/错误；text 是缩进 JSON。结果包含 schemaVersion，错误在 `error.code`、`error.outcome`、可选 `traceId`、`details`；标准输出作为业务结果消费，标准错误是诊断。保存必要的恢复 ID，不记录整份业务正文。

| exit | 含义和下一步 |
|---|---|
| 0 | 命令成功或受理；仍需区分 accepted / succeeded / completed 与结果覆盖 |
| 2 | 参数/输入错误；检查当前版本 --help |
| 3 | 认证/权限失败；检查身份来源及授权目标，不提权回退 |
| 4 | `INTERACTION_REQUIRED` 按真实卡片处理；`LOGIN_CHALLENGE_REQUIRED` 走正式登录流程 |
| 5 | 执行、本地存储、依赖等错误；看 code / details，不一律当远端执行失败 |
| 6 | 超时、未知、离线或同步未就绪；原身份只读恢复，不重发写入 |
| 130 | 本地中断或远端 cancelled/interrupted；结合 outcome 和原 Turn 判断 |

没有收到终态就报告仍在运行或结果未知；查询 `succeeded` 不转换成任务 completed。任务 completed 而 resultCoverage partial 时只补读。

## 常见阻断

| 问题 | 处理 |
|---|---|
| 找不到 wuying | 在 Agent 执行环境核对 PATH，使用已安装 node 完整入口；不要盲目重复安装 |
| npm engine 不满足 | 使用 CLI 要求的 Node 22.18+（22 线）或 >=24.11；不关闭 engine-strict |
| 原生依赖加载/编译失败 | 检查目标 OS/CPU 与安装日志，补预编译件所需网络或本平台工具链；不复制其他平台 node_modules |
| SDK 缺失 / build target 是符号链接 | 源码方式检查兄弟 js-sdk、锁文件与 install-links=true，按 setup 的 npm ci/build:sdk；安装包方式重新校验来源/摘要 |
| LOCAL_PERMISSIONS | 检查用户拥有的真实目录/普通文件及 POSIX 0700/0600；仅修复明确归属本 CLI 的路径，不递归放宽权限 |
| PROFILE_BUSY | 等持有命令正常退出；先确认 PID。活锁不删除，不重建同数据目录并发 owner |
| UNAUTHENTICATED / FORBIDDEN | auth status 看 source/mode，检查环境是否覆盖 profile；按支持方式重新授权或报告目标权限不足 |
| OAuth 拒绝调试环境 | 受控子进程去掉 NODE_DEBUG/NODE_DEBUG_NATIVE，勿调试输出官方令牌 |
| LOGIN_CHALLENGE_REQUIRED | CLI 未实现 MFA/SSO/改密续步，转客户正式登录；不循环密码重试 |
| RUNTIME_OFFLINE / SYNC_NOT_READY | 保持目标/原 profile，报告可用性或同步缺口；不把它当空历史、无资源或未执行 |
| CURSOR_EXPIRED | 常规列表从第一页重读；history 用同命令 --all，不能跨 CLI 进程恢复显示游标 |
| OUTCOME_UNKNOWN / TIMEOUT | 按原 Turn/消息查结果；保留 command ID，不能删请求日志强制重发 |
| DETAIL_NOT_SYNCHRONIZED / 版本冲突 | interactions list/refresh，读真实 writeVersion 和选项；不伪造版本或自动重复答复 |
| 资源/脚本查询失败 | 保存 desktopIds / regionId / invokeId；资源核实或 subscribe-command，不重新创建/运行 |

## 最小验收证据

安装层记录 Node/CLI 版本、安装包 SHA-256、安装入口与 offline doctor；授权层记录 profile 的 mode/source 与在线 doctor 是否成功；会话层记录实际 Runtime/Agent/Conversation/Turn、受理与终态、回答覆盖，以及是否存在待办交互。

安装、离线自检、在线认证、真实任务是不同验收层级。为验证安装不自动登录或执行远端写入；客户要求具体会话任务时在其既有授权范围完成。对外报告明确未完成层级与下一条原 ID 恢复命令。

# 退役 AoneCI 入口

本目录保存已经由八入口方案取代的 Aone PaC YAML。文件仍参与离线契约测试，便于审计历史行为和设计受控回退；它们不属于当前生产入口，也不能直接在 Code 平台注册。

必须将这些文件留在 `.aoneci/` 之外。Code 平台会扫描 `.aoneci/` 中的入口 YAML，并在后续 push 时自动恢复已从平台删除的任务。

| 归档文件 | 原平台 ID | 当前替代入口 |
| --- | --- | --- |
| `pipeline-ci.yml` | 341517 | `.aoneci/ci-change.yml`、`.aoneci/ci-certify.yml` |
| `security-scan.yml` | 343402 | `.aoneci/ci-change.yml`、`.aoneci/ci-certify.yml` 内的 YY 检查 |
| `bootstrap-github.yml` | 361321 | 首次迁移已经完成；常规流程使用 `.aoneci/promote-github.yml` |
| `promote-github-v2.yml` | 367035 | `.aoneci/promote-github.yml` |
| `release-plan-v2.yml` | 367036 | `.aoneci/release-prepare.yml` 的 `operation=plan` |
| `result-archive-v2.yml` | 367034 | `.aoneci/release-prepare.yml` 的 `operation=result` |
| `toolchain-acceptance.yml` | 367850 | `.aoneci/toolchain-sync.yml` 的 `operation=accept` |

需要回退时必须先提交 MR，说明恢复范围、时限和退出条件；只把经批准的单个入口移回 `.aoneci/` 并重新注册。不得批量恢复这些入口，也不得绕过现有 SHA、审批、身份隔离或 tree 等值门禁。

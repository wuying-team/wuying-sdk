# Aone CI 八入口收敛方案

> 历史方案：当前入口已进一步收敛，Release Control 与独立 evidence check 已由 Agentic Release CR 和授权契约取代。现行清单见 [CI/CD 与发布](ci-cd.md)。

## 目标

Code 平台只保留八个面向人和 AI 的稳定入口。复杂检查继续拆成 Job 和脚本，但不再把每个内部阶段注册成独立流水线。AI 负责选择入口、填写固定 SHA/运行编号并生成审批材料；人只在内网合并、公开晋级和正式发布三个写操作前审批。

```mermaid
flowchart LR
  A[AI 开发分支/MR] --> B[Change CI]
  B --> H1{人审：合入 master}
  H1 --> C[Certification]
  C --> D[GitHub Promote]
  D --> H2{人审：公开晋级}
  H2 --> G[GitHub main]
  C --> R[Release Control]
  R --> V[Release Evidence Verify]
  V --> P[Release Publish]
  P --> H3{人审：正式发布}
  X[GitHub 外部 PR] --> I[GitHub PR Import]
  I --> A
  T[Toolchain Maintenance] -. 固定 digest .-> C
```

## 保留的八个平台注册

| 平台 ID | 入口文件 | 统一职责 |
| --- | --- | --- |
| 367037 | `.aoneci/ci-change.yml` | 分支/MR 影响范围检查与 YY 扫描 |
| 367038 | `.aoneci/ci-certify.yml` | master 全量检查、YY、原制品和 Certification |
| 345120 | `.aoneci/promote-github.yml` | Certification 审批卡、公开预检和受控 PR 写入 |
| 347914 | `.aoneci/import-github-pr.yml` | 外部 PR 的隔离导入 |
| 361811 | `.aoneci/release-prepare.yml` | `prepare/archive/plan/result` 四种 Release Control 操作 |
| 361810 | `.aoneci/release-evidence-check.yml` | 独立只读发布证据复核 |
| 361320 | `.aoneci/publish-node-anpm.yml` | Certification 成功后由 AI 固定 SHA 显式运行的 Release Publish；当前渠道为 anpm |
| 367524 | `.aoneci/toolchain-sync.yml` | `sync/accept` 两种工具链维护操作 |

Import 与 Promote 不合并，因为前者处理外部不可信输入，后者持有公开写能力。Release Control 与 Evidence Verify 不合并，因为复核必须保持独立只读入口，不能与申请写身份共用任务边界。

## 退出的八个平台任务

| 平台 ID | 旧任务 | 退出原因与替代入口 |
| --- | --- | --- |
| 361321 | 首次迁移 GitHub 文档仓 | 一次性迁移已完成；只保留 Git 历史 |
| 340461 | 代码质量扫描（多语言） | 平台模板只执行过代码统计；由 Change/Certification/公开检查覆盖 |
| 367035 | GitHub 晋级准备 v2 | 已并入 `promote-github.yml` |
| 367036 | Release Plan 审批准备 v2 | 已并入 `release-prepare.yml operation=plan` |
| 367034 | Release Result 归档门禁 v2 | 已并入 `release-prepare.yml operation=result` |
| 367850 | CI Toolchain 候选验收 | 已并入 `toolchain-sync.yml operation=accept` |
| 343402 | YY 敏感信息扫描 | 已并入 Change CI；Certification 本来就执行全量 YY |
| 341517 | 旧 wuying-sdk CI | Change CI/Certification 稳定且 Release Publish Agent 无写预演通过后退出 |

旧入口 YAML 已移入 `docs/archive/cicd/legacy-aoneci/`，继续作为历史契约接受离线回归测试，但不会被 `.aoneci/` 的 PaC 扫描重新注册。禁止只删除平台任务却把旧入口留在 `.aoneci/`；后续 push 会让 Code 平台自动恢复它们。

## 切换顺序

1. 合入本次配置，严格 lint 八个保留入口。
2. 验证 Change CI、Certification、Promote、Release Control 与 Toolchain Maintenance 的无写 dry-run。
3. 先注销六个一次性或已合并任务：361321、340461、367035、367036、367034、367850。
4. Change CI 与 Certification 连续成功，且固定 master SHA 的 Release Publish Agent 无写预演成功后，再注销 343402 与 341517。
5. 删除前记录任务 ID、最后成功运行和替代入口；删除后核对默认列表恰好为八个任务。

## 回退

平台删除不删除 Git 中的归档 YAML。若保留入口在真实环境出现阻塞，必须先通过 MR 明确恢复哪个旧入口、为什么现有入口不可用，并固定配置来源后再重新注册；禁止直接把全部归档文件移回 `.aoneci/`，也禁止临时放宽 SHA、审批、身份隔离或 tree 等值门禁。

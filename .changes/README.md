# 变更片段

每个修改 SDK、CLI、构建或发布内容的业务 MR 都必须提交一个 `.changes/*.md`。片段与代码一起评审，内网发布准备流程用它生成版本、各包 CHANGELOG 和 Release Plan；流水线不会从源码或 commit 标题猜说明。

推荐从仓库根运行：

```sh
npm run change:add
npm run change:check
```

## 统一格式

```markdown
---
schema: 1
packages:
  js-sdk: minor
  cli: none
category: added
breaking: false
issues:
  - WUYING-1234
---

新增会话历史分页查询，并保留服务端返回的覆盖范围和游标语义。

用户不需要修改现有初始化代码；使用分页能力时应持久化并原样传回 cursor。
```

字段规则：

- 发布单元：`js-sdk`、`cli`、`java-sdk`、`go-mobile`。
- bump：`major`、`minor`、`patch`、`none`。
- category：`added`、`changed`、`fixed`、`deprecated`、`removed`、`security`、`docs`、`internal`。
- `breaking: true` 时正文必须包含非空的 `## Migration` 小节；第一个标题前还要有面向用户的具体变化说明。
- 纯测试、构建或内部重构仍写片段，相关发布单元使用 `none`，category 使用 `internal`，正文明确写出“无需发布”“不改变”或“不影响”现有行为的原因。
- 正文面向 SDK 用户说明具体影响，不能只写需求号、commit 标题或“优化若干问题”等无法形成 Release Notes 的描述。
- `category: security` 只描述已公开影响和修复结果，不记录未公开状态、漏洞利用细节、复现步骤或攻击载荷；漏洞公开前的材料不得提交到会晋级公开的片段。
- 每个业务 MR 必须新增至少一个直接位于 `.changes/` 下的片段；修改旧片段或使用嵌套路径不能代替新增片段。纯发布准备或归档申请必须按固定 master 来源重新生成并精确核对允许文件，不以分支名豁免业务修改。

## bump 判断

- `major`：破坏已公开兼容性，必须标记 breaking 和迁移说明；`0.x` 同样升主版本，不隐式降级为 minor。
- `minor`：新增向后兼容能力。
- `patch`：向后兼容修复。
- `none`：不改变分发制品行为或无需单独发布。

`README.md` 和 `template.md` 是说明文件，不会被当作待发布片段。日常 CI 只解析根目录的活跃片段，不遍历历史归档正文。

## 版本准备、逐单元去重与归档

- `.aoneci/release-prepare.yml` 人工选择固定 master SHA、批次、发布单元和必要的首版确认，默认预演。`scripts/release/release-plan.mjs` 一次读取固定来源的合法历史计划和归档清单，按“片段 ID + 发布单元”查表；草稿不占用。已纳入未成功的单元恢复原批次，不重复升版。
- 每包取待处理片段的最高 bump，只升一次；首次用审核初版，Go/移动端缺基线必须输入。已首发 CLI 随内嵌 Node 更新至少升 patch；Node/CLI 锁文件同步并保留 `file:../js-sdk`。
- 计划记录 `includedUnits`、原路径和内容摘要。跨包未完成单元仍可用于后续批次；不修改片段格式或原文，不将部分渠道成功或预览发布当成正式完成。
- 全部声明单元完成其正式渠道后，受控任务生成单独归档申请。原文移到 `releases/archive/<batch>/fragments/<id>.md`，`manifest.json` 记录映射、摘要、关联批次及验收引用。无正式证据、证据过期、摘要冲突或 master 前进时停止；不自动合并或改变发布时的 S/P/Q。
- 旧分支带回已归档 ID、改变旧摘要或重复纳入同一单元都会失败。历史计划需要原文时只按清单精确定位；不能因原路径不存在而静默忽略。

离线验证：`make check-release`。流水线入口及脚本已加入本地代码，不表示已配置受控身份、创建真实申请或发布成功。含前序完成证据或归档证据的申请需要隔离的权威只读回读；独立人工入口 `.aoneci/release-evidence-check.yml` 用固定 master 的程序重新生成报告，只比较候选 Git 对象并绑定申请编号、base/head、报告摘要和准备运行，不执行候选源码。平台配置来源限制、只读身份及合入门禁接入尚未验收；当前普通 MR 检查没有注入该身份，缺失时失败停止，禁止为业务分支开放密钥或关闭检查绕过。

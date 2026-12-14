# SkillHub 团队 Skill 迁移方案

## 1. 当前状态

- Release CR Agentic Pipeline 安装个人包 `liangxinyi-lxy-wuying-sdk-release`。
- Skill 源码名保持为 `wuying-sdk-release`；个人身份发布时，SkillHub 会自动增加登录名前缀。
- 在团队平台和无前缀包验证完成前，个人包必须保持在线，避免 Pipeline 出现安装空窗。

## 2. 团队平台前置条件

无前缀的 `wuying-sdk-release` 必须归属于团队 SkillHub 平台。目标平台 code 为 `wuying-sdk`，当前账号作为初始 Owner，后续按职责配置 Owner、Admin 和 Developer，使维护权限不绑定单个个人账号。

Aone 开放平台当前没有面向普通用户的团队平台自助创建入口。需要在 Aone 开放平台打开客服面板，向平台客服申请创建或授权 `wuying-sdk` 团队平台。申请时说明平台编码、平台用途、初始 Owner 和后续协作成员；平台未创建且当前账号未获得可写权限前，不得修改仓库中的平台配置或切换 Pipeline 依赖。

## 3. 迁移步骤

1. 通过 `a1 skill platforms` 确认当前账号对 `wuying-sdk` 具备 Owner、Admin 或 Developer 写权限，并确认 `wuying-sdk-release` 未被占用。
2. 在 Skill 包 `package.json` 中固化 `config.platform: wuying-sdk`，从现有源码执行平台迁移发布，保持 Skill 行为不变。
3. 回读 `wuying-sdk-release` 的所有权、版本、制品完整性和检查结果；确认目标版本可以按精确包名安装。
4. 将 `.aoneci/agentic/release-prep.md` 的依赖切换为 `wuying-sdk-release`，通过内网 MR 合入。
5. 在 Agentic Pipeline 中分别验证 no-op、blocker 和单 Release CR 路径，确认安装、执行和 side effect 均正常。
6. 新包验证完成后，下线 `liangxinyi-lxy-wuying-sdk-release`；下线只要求停止继续安装，不要求删除平台历史版本和审计记录。

## 4. 验收与回滚

- 活动配置只引用 `wuying-sdk-release`，且该包归属 `wuying-sdk` 团队平台。
- 团队成员可以按平台角色维护 Skill，个人账号不再是唯一维护入口。
- Release CR Pipeline 行为、版本算法和人工审批契约与迁移前一致。
- 若发布、安装、检查或真实 Pipeline 验证失败，保持或恢复个人包依赖，不下线个人包；修复后从失败步骤继续，不并行维护两套活动配置。

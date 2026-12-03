# 示例代码文档索引

## 示例代码列表

| # | 示例名称 | 文档链接 | 说明 |
|---|---------|---------|------|
| 1 | 01_auth_chain | [01_auth_chain.md](01_auth_chain.md) | 底层认证 API 完整演练 |
| 2 | 02_sdk_client | [02_sdk_client.md](02_sdk_client.md) | SDK 客户端生命周期 |
| 3 | 03_group_queries | [03_group_queries.md](03_group_queries.md) | 群组和会话查询 |
| 4 | 04_single_chat | [04_single_chat.md](04_single_chat.md) | 单聊：发送和接收消息 |
| 5 | 05_group_chat | [05_group_chat.md](05_group_chat.md) | 群聊：发送和接收消息 |
| 6 | 06_full_workflow | [06_full_workflow.md](06_full_workflow.md) | 交互式 CLI 聊天程序 |
| 7 | 07_pagination_test | [07_pagination_test.md](07_pagination_test.md) | 游标分页测试 |
| 8 | 07_stream_demo | [07_stream_demo.md](07_stream_demo.md) | 流式消息订阅演示 |
| 9 | 08_skill_demo | [08_skill_demo.md](08_skill_demo.md) | Skill 管理：分类查询、技能列表、启用/禁用 |

---

## 通用说明

### 环境变量要求

所有示例都需要设置以下环境变量：

```bash
export ALIBABA_CLOUD_ACCESS_KEY_ID="your-access-key-id"
export ALIBABA_CLOUD_ACCESS_KEY_SECRET="your-access-key-secret"
```

### 运行方式

```bash
cd wuying-sdk-go
go run examples/01_auth_chain/main.go
go run examples/02_sdk_client/main.go
# ... 其他示例
```

### 示例难度级别

| 示例 | 难度 | 适合人群 |
|------|------|---------|
| 01_auth_chain | 高级 | 需要理解底层认证流程的开发者 |
| 02_sdk_client | 中级 | 初次使用 SDK 的开发者 |
| 03_group_queries | 中级 | 需要查询会话和群组信息的开发者 |
| 04_single_chat | 初级 | 快速上手单聊功能 |
| 05_group_chat | 初级 | 快速上手群聊功能 |
| 06_full_workflow | 高级 | 构建完整聊天应用 |
| 07_pagination_test | 中级 | 需要实现分页功能 |
| 07_stream_demo | 中级 | 需要实现流式输出 |
| 08_skill_demo | 中级 | 需要管理 Skill 启用/禁用的开发者 |

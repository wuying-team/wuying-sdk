# JS SDK (wuying-sdk-nodejs) API 文档使用指南

## 当前对客文档

新接入与测试交付统一使用 [Node.js SDK API V3](../../packages/js-sdk/docs/NodeJS-SDK-API-V3.md)，后续新版接口在该文件中持续维护。文档以当前公开导出和实现为准，明确 Node.js 运行条件、接口返回及旧版迁移边界。

下列 PART1、PART2 和收集报告保留为 V1 历史参考，不代表当前新版接口签名或可用范围。

新流式能力： [Node.js / Web 接入指南 v1](../../packages/js-sdk/docs/流式消息接入指南-v1.md) 与 [Go / AG 宿主接入指南 v1](../../packages/go-sdk/docs/流式消息接入指南-v1.md)。覆盖原始流事件、发送确认、回放窗口、结束条件和升级验收，不改变已有业务 SendMessageStream 语义。

## 📚 文档清单

本次收集生成了 3 份完整的 API 文档：

### 1. JS_SDK_API_REFERENCE_PART1.md (13 KB, 597 行)
**快速参考手册** - 适合快速查询和入门

**内容包括：**
- SDK 初始化
- Client 类方法表
- AgentManager / SingleAgentManager / SkillManager / AspManager 方法速查表
- 基础类型和枚举
- 事件订阅选项
- 错误处理概览
- 快速示例代码

**使用场景：**
- 快速查找某个 API 的签名
- 初学者快速上手
- 测试工程师快速了解功能

### 2. JS_SDK_API_REFERENCE_PART2.md (20 KB, 756 行)
**详细参考手册** - 适合深入学习和实战开发

**内容包括：**
- Model 便捷方法详解
- 流化会话 (ASP) 30+ 功能方法详解
- 调用选项工作原理
- 10 个完整的实战示例：
  1. 基本多 Agent 聊天
  2. 同步消息等待响应
  3. SingleAgentManager 快速开发
  4. 技能管理
  5. 流化会话（ASP）
  6. 全局事件订阅
  7. 用户切换
  8. 异步调用模式
  9. 错误处理
  10. 模型便捷方法
- 10 个常见问题解答 (FAQ)

**使用场景：**
- 学习完整的功能工作流
- 处理复杂场景和高级用法
- 处理错误和异常情况
- 解答常见开发问题

### 3. JS_SDK_API_COLLECTION_REPORT.md (12 KB)
**收集总结报告** - 适合了解文档结构和API覆盖范围

**内容包括：**
- 完整收集清单（10 大类，100% 覆盖）
- API 覆盖统计
- 关键设计模式
- 文件位置导航
- 质量检查清单
- 改进建议

**使用场景：**
- 了解 SDK 的整体结构
- 定位具体组件的源代码位置
- 为文档维护做参考
- 了解 API 的设计思路

---

## 🚀 快速开始

### 对于测试工程师

1. **了解功能**
   - 阅读 REPORT.md 了解 SDK 整体结构
   - 查看 PART1.md 的"快速示例"部分

2. **设计测试用例**
   - 根据 PART1.md 的方法表设计覆盖测试
   - 参考 PART2.md 的 10 个示例设计场景测试

3. **验证错误处理**
   - 查看 PART2.md 的"错误处理"示例
   - 使用 `isRetryable()` 验证重试逻辑

### 对于客户开发者

1. **第一步：初始化** (5 分钟)
   - 阅读 PART1.md 的"SDK 初始化"
   - 复制"基本聊天"快速示例

2. **第二步：功能学习** (30 分钟)
   - 依次阅读 PART2.md 的 10 个示例
   - 根据需求选择 SingleAgentManager 或 AgentManager

3. **第三步：问题解决** (按需)
   - 查阅 PART2.md 的 FAQ
   - 查看对应示例的完整代码

### 对于架构师

1. **架构审视**
   - 阅读 REPORT.md 的"关键设计模式"
   - 理解全局单例、工厂模式、函数式选项等设计

2. **集成规划**
   - 查看 REPORT.md 的"文件位置导航"
   - 了解 SDK 的分层架构

3. **维护规划**
   - 参考 REPORT.md 的"建议"
   - 制定 API 文档维护策略

---

## 📖 文档查阅速查表

| 问题 | 查阅位置 |
|------|---------|
| 如何初始化 SDK? | PART1 初始化章节 |
| Client 有哪些方法? | PART1 Client 类表格 |
| 如何发送消息? | PART2 示例 1、2、3 |
| 如何管理技能? | PART2 示例 4 |
| 如何启动流化会话? | PART2 示例 5 |
| 如何订阅事件? | PART2 示例 6 |
| 如何切换用户? | PART2 示例 7 |
| 如何异步调用? | PART2 示例 8 |
| 如何处理错误? | PART2 示例 9 |
| 如何使用模型便捷方法? | PART2 示例 10 |
| Client 是单例吗? | PART2 FAQ Q1 |
| 有哪些错误类型? | PART1 错误处理章节 |
| SingleAgentManager vs AgentManager? | PART2 FAQ Q3 |
| Agent 在线状态如何获取? | PART2 FAQ Q8 |
| ASP 支持哪些功能? | PART1 AspManager 表格 |

---

## 🔍 按场景查找

### 聊天相关
- **发送文本消息**: PART2 示例 1、2、3
- **获取历史消息**: PART2 示例 1
- **发送图片/文件**: PART1 AgentManager 表格
- **同步等待响应**: PART2 示例 2

### 管理相关
- **Agent 列表**: PART2 示例 1
- **会话管理**: PART2 示例 1、3
- **技能管理**: PART2 示例 4

### 流化相关
- **启动流化**: PART2 示例 5
- **流化控制**: PART1 AspManager 方法表
- **流化事件**: PART2 示例 5

### 事件相关
- **全局事件订阅**: PART2 示例 6
- **会话事件订阅**: PART2 示例 1
- **事件过滤**: PART1 事件订阅选项表

### 用户相关
- **用户切换**: PART2 示例 7
- **登出清理**: PART1 Client 方法表

### 高级特性
- **异步调用**: PART2 示例 8
- **错误处理**: PART2 示例 9
- **模型便捷方法**: PART2 示例 10

---

## 💡 常用代码片段速查

### 初始化
```typescript
const client = Client.create({ authCode: 'code' });
const mgr = await client.buildAgentManager({});
```

### 发送消息
```typescript
const msg = await mgr.sendTextMessage({}, {
  sessionID: session.id,
  content: 'Hello!'
});
```

### 订阅事件
```typescript
const handle = client.subscribeEvent(
  (event) => console.log(event),
  withEventTypes(EventType.Message)
);
```

### 技能管理
```typescript
const skills = await skillMgr.listInstalledSkills({}, { desktopID: 'xxx' });
await skillMgr.setSkillEnabled({}, { skillNames: [name], enabled: true });
```

### 流化会话
```typescript
await aspMgr.startAspStream({}, {
  resourceId: 'desktop-id',
  containerElementId: 'container'
});
```

### 清理资源
```typescript
await client.close();  // 彻底销毁
// 或
await client.logout(); // 仅清理状态
```

---

## 📋 源代码文件导航

| 功能 | 源代码路径 |
|------|----------|
| 主入口 | `/wuying-sdk-nodejs/src/client.ts` |
| 多 Agent 管理 | `/wuying-sdk-nodejs/src/manager/agent-manager.ts` |
| 单 Agent 管理 | `/wuying-sdk-nodejs/src/manager/single-agent-manager.ts` |
| 技能管理 | `/wuying-sdk-nodejs/src/manager/skill-manager.ts` |
| 流化管理 | `/wuying-sdk-nodejs/src/manager/asp-manager.ts` |
| 类型定义 | `/wuying-sdk-nodejs/src/model/` |
| 事件系统 | `/wuying-sdk-nodejs/src/model/event.ts` |
| 错误处理 | `/wuying-sdk-nodejs/src/model/errors.ts` |
| 配置 | `/wuying-sdk-nodejs/src/config/config.ts` |
| 完整示例 | `/wuying-sdk-nodejs/examples/main-multi-agent-demo.ts` |

---

## ✅ 文档完整性检查

- [x] **Client 类** - 11 个公开方法，完全覆盖
- [x] **AgentManager 类** - 11 个公开方法，完全覆盖
- [x] **SingleAgentManager 类** - 11 个公开方法，完全覆盖
- [x] **SkillManager 类** - 4 个公开方法，完全覆盖
- [x] **AspManager 类** - 35+ 个公开方法，完全覆盖
- [x] **模型类型** - 40+ 类型，完全覆盖
- [x] **枚举类型** - 10+ 枚举，完全覆盖
- [x] **错误处理** - 9 个异常类，完全覆盖
- [x] **实战示例** - 10 个完整示例，涵盖所有主要场景
- [x] **常见问题** - 10 个 FAQ，解决常见问题

---

## 🎯 核心概念速记

### 1. 全局单例
```
Client.create() -> 全局唯一实例 -> 后续调用返回同一实例
```

### 2. Manager 构建
```
Client -> buildAgentManager()
       -> buildSingleAgentManager()
       -> buildSkillManager()
       -> buildAspManager()
```

### 3. 双重清理
```
close()  -> 彻底销毁 (不可重用)
logout() -> 仅清理状态 (可重用)
```

### 4. 异步模式
```
WithAsync(callback) -> 立即返回 null -> 结果通过回调传递
```

### 5. 事件过滤
```
withEventTypes()     -> 按事件类型过滤
withSessionIDs()     -> 按会话 ID 过滤
withCustomFilter()   -> 自定义过滤函数
```

---

## 📞 支持与反馈

- **问题反馈**: 如发现文档缺漏或错误，请提交 Issue
- **改进建议**: 参考 REPORT.md 的"建议"部分
- **版本更新**: 当 SDK 更新时，参考"收集完成清单"检查新增 API

---

## 🔗 0.4 - 0.6 新增 API 与 POP 接口映射

以下为 `feat/new_version_0427` 分支相对 master 新增的 11 个 Manager 方法与其背后的阿里云 POP API 映射关系。

### Credit 积分管理（0.4）

| Manager 方法 | 所属管理器 | POP API | 产品代码 / 版本 | 调用客户端 |
|--------------|------------|---------|-------------------|--------------|
| `describeCreditPackageAgents(req)` | AgentManager | `AnonymousDescribeCreditPackageAgents` | `ecd / 2020-10-02` | SalesClient |
| `describeCreditUsageInfo(req)` | AgentManager | `AnonymousDescribeCreditUsageInfo` | `ecd / 2020-10-02` | SalesClient |

### ModelManager 模型配置（0.5，独立管理器）

| Manager 方法 | 所属管理器 | POP API | 产品代码 / 版本 | 调用客户端 |
|--------------|------------|---------|-------------------|--------------|
| `getAgentInstanceModelConfig(req)` | ModelManager | `GetAgentInstanceModelConfig` | `appstream-center / 2021-09-03` | AppstreamClient |
| `setChannelGroupModel(req)` | ModelManager | `SetChannelGroupModel` | `appstream-center / 2021-09-03` | AppstreamClient |

### Skill 管理扩展（0.5 / 0.6）

| Manager 方法 | 所属管理器 | POP API | 产品代码 / 版本 | 调用客户端 |
|--------------|------------|---------|-------------------|--------------|
| `listAgentAuthedSkills(req)` | SkillManager | `ListAgentAuthedSkills` | `ecd / 2025-07-30` | SkillMgmtClient |
| `entInstallSkills(req)` | SkillManager | `EntInstallSkills` | `ecd / 2025-07-30` | SkillMgmtClient |
| `entUninstallSkills(req)` | SkillManager | `EntUninstallSkills` | `ecd / 2025-07-30` | SkillMgmtClient |

### Desktop / FOTA 升级支持（0.6）

| Manager 方法 | 所属管理器 | POP API | 产品代码 / 版本 | 调用客户端 |
|--------------|------------|---------|-------------------|--------------|
| `approveFotaUpdate(req)` | AgentManager | `ApproveFotaUpdate` | `appstream-center / 2021-09-03` | AppstreamClient |
| `dismissSession(req)` | AgentManager | `DismissAgentIMGroup` | `appstream-center / 2021-09-03` | AppstreamClient |

### 详细架构映射

完整的 `model → service → router → cloudapi → manager` 实现位置请参阅 [`IMPLEMENTATION_MAP.md`](IMPLEMENTATION_MAP.md) 中的「0.4-0.6 模块架构映射」章节。

### ⚠️ Breaking Changes

- `RuntimeResourceInfo.fotaVersion` 字段移除 → 使用 `agent.fotaUpdate.currentFotaVersion`。
- `createSession` 不再接受 `welcomeMessage` 入参（底层仍以 `SendWelcomeMessage=true` 发送默认欢迎语）。

---

## 📄 文档版本

| 版本 | 日期 | SDK 版本 | 覆盖范围 |
|------|------|--------|--------|
| 1.0 | 2026-04-19 | wuying-sdk-nodejs | 100% 公开 API |

---

**生成日期**: 2026-04-19
**文档类型**: 完整 API 参考
**适用版本**: wuying-sdk-nodejs (当前版本)
**维护者**: 研究员

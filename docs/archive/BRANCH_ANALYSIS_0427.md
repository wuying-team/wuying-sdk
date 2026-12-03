# feat/new_version_0427 分支代码差异完整分析报告

> 历史说明：本文记录当时版本。2026-11-19 已移除 updateAgentInstance 及其请求类型，当前客户接口以同版本声明为准。

**分析时间**：2026年5月27日
**对比基线**：origin/master 到 HEAD
**变更文件数**：135 个，涉及 +18,038 行，-1,146 行

---

## 一、功能变更清单

### 1.1 新增功能模块

#### 1.1.1 Credit（积分）管理模块
**新增文件**：
- `wuying-sdk-go/model/credit.go` - Credit 数据模型
- `wuying-sdk-go/internal/integrate/cloudapi/credit_api.go` - 阿里云 Credit API
- `wuying-sdk-go/internal/router/credit_routes.go` - Credit 路由
- `wuying-sdk-go/internal/service/credit_service.go` - Credit 业务逻辑
- `wuying-sdk-nodejs/src/model/credit.ts` - TypeScript 版本
- `wuying-sdk-nodejs/src/internal/integrate/cloudapi/credit-api.ts` - TypeScript 版本
- `wuying-sdk-nodejs/src/internal/router/credit-routes.ts` - TypeScript 版本
- `wuying-sdk-nodejs/src/internal/service/credit-service.ts` - TypeScript 版本

**新增 Manager 方法**（在 AgentManager 中）：
- `DescribeCreditPackageAgents(ctx, req, opts)` - 查询积分套餐绑定的 Agent 列表
- `DescribeCreditUsageInfo(ctx, req, opts)` - 查询积分使用信息

**数据模型**：
```
CreditPackageAgent:
  - agentId: string
  - usedCredit: string
  - totalCredit: string
  - expiredTime: string

CreditUsageInfo:
  - usageInfoList: CreditUsageInfoItem[]

CreditUsageInfoItem:
  - usageInfoKey: string
  - usageInfo: CreditUsageData

CreditUsageData:
  - totalCredit: number
  - totalUsedCredit: number
  - periodEndTime: string
```

#### 1.1.2 ModelManager（模型配置）管理模块
**新增文件**：
- `wuying-sdk-go/manager/model_manager.go` - Go 版本管理器
- `wuying-sdk-nodejs/src/manager/model-manager.ts` - TypeScript 版本管理器
- `wuying-sdk-go/model/model_config.go` - 模型配置数据模型
- `wuying-sdk-nodejs/src/model/model_config.ts` - TypeScript 版本

**新增 Manager 方法**（独立 ModelManager）：
- `GetAgentInstanceModelConfig(ctx, req, opts)` - 获取 Agent 实例的模型配置
- `SetChannelGroupModel(ctx, req, opts)` - 为会话组设置模型

**数据模型**：
```
ModelConfig:
  - modelTemplateId: string
  - modelTemplateName: string
  - defaultModel: string
  - channelSessionModel: string
  - modelProviderList: ModelProvider[]

ModelProvider:
  - modelProviderTemplateId: string
  - providerName: string
  - name: string
  - providerAvatarUrl: string
  - llmInfoList: LlmInfo[]

LlmInfo:
  - llmCode: string
  - name: string
  - description: string
  - publishedTime: string
  - features: string[]
  - riskType: string
  - inferenceMetadata: InferenceMetadata
  - modelInfo: map[string]interface{}
  - prices: PriceRange[]

InferenceMetadata:
  - requestModality: string[]
  - responseModality: string[]

PriceRange:
  - rangeName: string
  - prices: PriceItem[]

PriceItem:
  - priceName: string
  - price: string
  - priceUnit: string
```

#### 1.1.3 Desktop 相关模块（FOTA 升级支持）
**新增文件**：
- `wuying-sdk-go/internal/integrate/cloudapi/desktop_api.go` - 桌面 API
- `wuying-sdk-nodejs/src/internal/integrate/cloudapi/desktop-api.ts` - TypeScript 版本
- `wuying-sdk-go/internal/router/desktop_routes.go` - 桌面路由
- `wuying-sdk-nodejs/src/internal/router/desktop_routes.ts` - TypeScript 版本
- `wuying-sdk-go/internal/service/desktop_service.go` - 桌面服务
- `wuying-sdk-nodejs/src/internal/service/desktop-service.ts` - TypeScript 版本
- `wuying-sdk-go/model/desktop.go` - 桌面数据模型
- `wuying-sdk-nodejs/src/model/desktop.ts` - TypeScript 版本

**新增 Agent 模型字段**：
```
Agent {
  + AgentPlatform: string          // ENTERPRISE / ENTERPRISE_JVS
  + RuntimeResourceInfo: *RuntimeResourceInfo  // 运行时资源信息
  + FotaUpdate: *AgentFotaUpdate   // FOTA 升级信息
}

RuntimeResourceInfo {
  resourceId: string          // 桌面 ID
  resourceStatus: string      // 资源状态
  resourceName: string        // 资源名称
  localDeviceName: string     // 本地设备名
}

AgentFotaUpdate {
  newFotaVersion: string      // 可升级版本
  currentFotaVersion: string  // 当前版本
}
```

**新增 AgentManager 方法**：
- `ApproveFotaUpdate(ctx, req, opts)` - 批准 FOTA 升级
- `UpdateAgentInstance(ctx, req, opts)` - 更新 Agent 实例

### 1.2 现有模块扩展

#### 1.2.1 Agent 模型扩展
**新增字段**（在原有 Agent 基础上）：
- `AgentPlatform: string` - Agent 运行平台（ENTERPRISE / ENTERPRISE_JVS）
- `RuntimeResourceInfo: *RuntimeResourceInfo` - 运行时资源（桌面）信息
- `FotaUpdate: *AgentFotaUpdate` - FOTA 升级信息（QueryFotaUpdate=true 时填充）

**GetAgentListRequest 新增参数**：
- `AgentPlatform: string` - 过滤 Agent 平台
- `QueryFotaUpdate: bool` - 是否查询 FOTA 升级信息

#### 1.2.2 AgentManager 新增接口
- `DismissSession(ctx, req, opts)` - 解散会话
- `DescribeCreditPackageAgents(ctx, req, opts)` - 查询积分套餐 Agent
- `DescribeCreditUsageInfo(ctx, req, opts)` - 查询积分使用信息
- `ApproveFotaUpdate(ctx, req, opts)` - 批准 FOTA 升级
- `UpdateAgentInstance(ctx, req, opts)` - 更新 Agent 实例

#### 1.2.3 SkillManager 扩展（3 个新方法）
- `ListAgentAuthedSkills(ctx, req, opts)` - 查询 Agent 授权的技能列表
- `EntInstallSkills(ctx, req, opts)` - 企业级技能安装
- `EntUninstallSkills(ctx, req, opts)` - 企业级技能卸载

**新增数据模型**：
```
AgentAuthedSkill:
  - skillId: string
  - autoInstall: bool
  - channel: string
  - installed: bool
  - userEnabled: bool
  - ... (30+ 字段)

ListAgentAuthedSkillsResult:
  - skills: AgentAuthedSkill[]
  - totalCount: int

EntOperationTask:
  - skillId: string
  - taskId: string

EntInstallSkillsResult:
  - operationTasks: EntOperationTask[]
  - skippedSkillIds: string[]

EntUninstallSkillsResult:
  - operationTasks: EntOperationTask[]
  - skippedSkillIds: string[]
```

#### 1.2.4 InstalledSkill 模型扩展
- 新增 `AutoInstall: bool` 字段

### 1.3 架构变更

#### 1.3.1 内部容器（Container）扩展
- 新增 `CreditService()` 方法
- 新增 `ModelService()` 方法
- 新增 `DesktopService()` 方法

#### 1.3.2 接口定义（interfaces.go）扩展
- 新增 `CreditRouter` 接口定义
- 新增 `ModelRouter` 接口定义
- 新增 `DesktopRouter` 接口定义

#### 1.3.3 POP API 集成扩展
- `credit_api.go` - 积分套餐查询（ECD API ecd::2020-10-02）
- `model_api.go` - 模型配置查询（AppStream API appstream-center::2021-09-03）
- `desktop_api.go` - 桌面操作（ECD API）
- `agent_api.go` - Agent 相关 API 扩展（支持 AgentPlatform 参数）

### 1.4 安全性与错误处理改进

#### 1.4.1 异步调用安全化
所有异步回调统一改为 `safeGo()` 函数包装，避免 goroutine panic 导致整个 SDK 崩溃：
```go
// 变更前
go func() {
  o.asyncCallback(result, err)
}()

// 变更后
safeGo(o.asyncCallback, func() {
  o.asyncCallback(result, err)
})
```

#### 1.4.2 Auth Checker 扩展
- 新增 `auth_checker.go` 文件
- 统一权限检查逻辑

---

## 二、文档现状检查

### 2.1 设计文档覆盖情况（wuying-sdk-doc/）

#### 已覆盖的内容：

| 模块 | 文件 | 状态 | 备注 |
|------|------|------|------|
| Agent 模型 | `model/agent.md` | ✅ 已更新 | 包含 AgentPlatform、RuntimeResourceInfo、FotaUpdate |
| Credit 模型 | `model/credit.md` | ✅ 已新增 | 完整覆盖 Credit 数据模型 |
| ModelConfig 模型 | `model/model_config.md` | ✅ 已新增 | 完整覆盖模型配置数据结构 |
| Desktop 模型 | `model/desktop.md` | ✅ 已新增 | 完整覆盖桌面数据模型 |
| Skill 模型 | `model/skill.md` | ✅ 已更新 | 新增 AutoInstall 字段，AgentAuthedSkill 类型 |
| AgentManager | `manager/agent_manager.md` | ✅ 已更新 | 新增 6 个信用/FOTA 相关方法 |
| ModelManager | `manager/model_manager.md` | ✅ 已新增 | 完整的 Manager 文档 |
| SkillManager | `manager/skill_manager.md` | ✅ 已更新 | 新增 3 个企业级技能方法 |
| CreditService | `internal/service/credit_service.md` | ✅ 已新增 | 服务层文档 |
| ModelService | `internal/service/model_service.md` | ✅ 已新增 | 服务层文档 |
| DesktopService | `internal/service/desktop_service.md` | ✅ 已新增 | 服务层文档 |
| CreditRouter | `internal/router/credit_routes.md` | ✅ 已新增 | 路由层文档 |
| ModelRouter | `internal/router/model_routes.md` | ✅ 已新增 | 路由层文档 |
| DesktopRouter | `internal/router/desktop_routes.md` | ✅ 已新增 | 路由层文档 |
| AuthChecker | `internal/router/auth_checker.md` | ✅ 已新增 | 权限检查文档 |
| Container | `internal/container/container.md` | ✅ 已更新 | 新增 3 个 Service 获取方法 |
| Interfaces | `internal/interfaces/interfaces.md` | ✅ 已更新 | 新增 3 个 Router 接口定义 |
| CreditAPI | `internal/integrate/cloudapi/credit_api.md` | ✅ 已新增 | API 集成文档 |
| ModelAPI | `internal/integrate/cloudapi/model_api.md` | ✅ 已新增 | API 集成文档 |
| DesktopAPI | (无独立文档) | ⚠️ 缺少 | 建议新增 |
| README.md | `wuying-sdk-doc/README.md` | ✅ 已更新 | 更新了版本信息，新增功能描述 |

### 2.2 对客 Node.js 文档覆盖情况

**文件位置**：
- `/wuying-sdk-nodejs/dist-release/wuying-sdk-release/docs/无影SDK_NodeJS使用文档.md`（对客发布版）
- `/wuying-sdk-nodejs/无影SDK_NodeJS使用文档.md`（源码版）

#### 已覆盖的内容：

| 功能 | 状态 | 内容质量 | 备注 |
|------|------|---------|------|
| SDK 初始化 | ✅ | 优 | 全局单例模式详细说明 |
| Client 类 | ✅ | 优 | 包含新增的 buildCreditManager/buildModelManager |
| AgentManager | ✅ | 优 | 包含 dismissSession、FOTA 升级、approveFotaUpdate |
| DismissSession | ✅ | 优 | 详细的参数说明和示例 |
| FOTA 升级 | ✅ | 优 | 完整的使用流程和示例 |
| SkillManager | ✅ | 优 | 包含 3 个新方法（listAgentAuthedSkills、entInstallSkills、entUninstallSkills） |
| CreditManager | ✅ | 优 | 两个方法完整覆盖 |
| ModelManager | ✅ | 优 | 两个方法完整覆盖 |
| Agent 数据模型 | ✅ | 良好 | 包含新增字段（agentPlatform、runtimeResourceInfo、fotaUpdate） |
| 基础类型 | ✅ | 优 | 枚举、接口定义齐全 |

### 2.3 项目导航和 README 覆盖情况

| 文件 | 状态 | 说明 |
|------|------|------|
| `README.md`（根目录） | ⚠️ 需更新 | 未更新新增功能说明 |
| `IMPLEMENTATION_MAP.md` | ✅ 已更新 | 已包含新增模块映射 |
| `README_API_DOCS.md` | ⚠️ 需检查 | 需验证新增 API 文档链接 |
| `wuying-sdk-doc/README.md` | ✅ 已更新 | 版本更新到 2026-04-29 |

---

## 三、对客文档变更需求分析

### 3.1 对外提供的主要文档

#### 文档 1：无影SDK_NodeJS使用文档.md

**位置**：
- `/wuying-sdk-nodejs/dist-release/wuying-sdk-release/docs/无影SDK_NodeJS使用文档.md`（对客发布）
- `/wuying-sdk-nodejs/无影SDK_NodeJS使用文档.md`（源码版本）

**当前状态**：✅ 已完整更新

**包含内容**：
1. SDK 初始化和全局单例模式
2. Client 类（包含 4 个新增 build 方法）
3. AgentManager（包含所有新增方法）
4. DismissSession（完整文档）
5. FOTA 升级（完整文档）
6. SkillManager（包含 3 个新方法）
7. CreditManager（完整文档）
8. ModelManager（完整文档）
9. AspManager（流化管理）
10. 基础类型定义（包含所有新增数据类型）
11. 错误处理和 FAQ

**检验清单**：
- [x] Agent 新字段文档化（agentPlatform、runtimeResourceInfo、fotaUpdate）
- [x] DismissSessionRequest 文档化
- [x] DismissSession 方法示例
- [x] FOTA 升级流程详细说明
- [x] CreditManager 完整文档
- [x] ModelManager 完整文档
- [x] SkillManager 新方法（listAgentAuthedSkills、entInstallSkills、entUninstallSkills）
- [x] 所有新增数据类型（CreditPackageAgent、ModelConfig、AgentAuthedSkill 等）
- [x] 所有新增请求/响应类型

#### 文档 2：dist-release/README.md

**当前状态**：✅ 已存在

**建议改进**：
1. 补充新增功能简介（Credit、Model、Desktop 管理）
2. 补充最新更新日期
3. 补充对应的 API 版本

### 3.2 示例和 Demo

#### HTML 演示文件

**位置**：
- `/wuying-sdk-nodejs/dist-release/wuying-sdk-release/demos/`

**当前文件**：
- `single-agent-workflow.html` - ✅ 已更新（612 行）
- `multi-agent-workflow.html` - ✅ 已更新（1859 行）
- `serve-demo.py` - ✅ 已更新
- `wuying-sdk.mjs` - ✅ 已更新

**改进点**：
- 新增 Credit 查询演示
- 新增 ModelManager 演示
- 新增 FOTA 升级演示
- 新增 DismissSession 演示

---

## 四、具体缺失内容清单

### 4.1 设计文档（wuying-sdk-doc/）的缺失

#### 缺失项 1：Desktop API 独立文档
**当前情况**：Desktop 相关文档散落在多个地方
**建议**：新增 `internal/integrate/cloudapi/desktop_api.md`
**内容应包含**：
- DescribeDesktops API 调用
- 地域 ID 分组逻辑
- FOTA 版本映射规则

#### 缺失项 2：Platform Manager 文档
**当前情况**：缺少统一的平台管理文档
**建议**：在 `manager/` 目录新增 `platform_manager.md`（如果有）或在主文档中补充说明

#### 缺失项 3：调用选项（CallOption）文档详展
**当前情况**：`manager/call_options.md` 已存在但可能不够详细
**建议**：补充异步调用的完整示例和错误处理

### 4.2 对客文档的微调项

#### 微调项 1：dist-release README.md 补充
**缺失内容**：
- 新增功能模块介绍（Credit、Model、Desktop）
- API 版本说明（哪些接口对应哪个 API 版本）
- 更新日期

**建议改进**：
```markdown
### 新增功能（v0.4+）
- Credit 积分管理：查询积分套餐和使用情况
- ModelManager 模型配置：获取和设置 AI 模型
- FOTA 升级管理：查询和执行桌面固件升级
- 企业级技能管理：ListAgentAuthedSkills、EntInstallSkills、EntUninstallSkills
```

#### 微调项 2：Demo HTML 中的新功能演示
**缺失内容**：
- Credit Manager 使用示例
- ModelManager 使用示例
- FOTA 升级操作示例
- DismissSession 演示

**建议**：补充完整的使用示例块

#### 微调项 3：错误码和异常处理补充
**缺失内容**：
- Credit 查询失败的错误码
- Model 配置操作的错误码
- FOTA 升级失败的错误码

### 4.3 跨语言 API 一致性检查

#### 需验证项目：

| API 功能 | Go 版本 | Node.js 版本 | 一致性 |
|---------|--------|-----------|-------|
| DescribeCreditPackageAgents | ✅ 有 | ✅ 有 | ✅ |
| DescribeCreditUsageInfo | ✅ 有 | ✅ 有 | ✅ |
| GetAgentInstanceModelConfig | ✅ 有 | ✅ 有 | ✅ |
| SetChannelGroupModel | ✅ 有 | ✅ 有 | ✅ |
| ListAgentAuthedSkills | ✅ 有 | ✅ 有 | ✅ |
| EntInstallSkills | ✅ 有 | ✅ 有 | ✅ |
| EntUninstallSkills | ✅ 有 | ✅ 有 | ✅ |
| DismissSession | ✅ 有 | ✅ 有 | ✅ |
| ApproveFotaUpdate | ✅ 有 | ✅ 有 | ✅ |

---

## 五、建议的文档更新计划

### 优先级 1（必须）：立即更新

1. **根目录 README.md**
   - 补充新增功能简介
   - 更新版本号（v0.4 / 0.6）
   - 补充新增 Manager 类

2. **dist-release/README.md**
   - 补充新增模块说明
   - 更新最后更新日期
   - 补充对应的 API 文档链接

3. **dist-release/docs/无影SDK_NodeJS使用文档.md**
   - 确保已覆盖所有新增 API（已完成）
   - 补充新增功能的 FAQ

### 优先级 2（重要）：一周内完成

1. **wuying-sdk-doc/internal/integrate/cloudapi/desktop_api.md**
   - 补充 Desktop API 的完整文档
   - 说明地域 ID 分组逻辑
   - 补充 FOTA 版本更新规则

2. **wuying-sdk-doc/README.md 更新日志**
   - 完整记录 Credit/Model 模块新增
   - 记录 SkillManager 扩展
   - 记录内部架构改进

3. **Demo HTML 文件补充**
   - 新增 Credit Manager 演示
   - 新增 ModelManager 演示  
   - 新增 FOTA 升级演示
   - 新增 Enterprise Skill 演示

### 优先级 3（优化）：两周内完成

1. **API 文档映射表**
   - 创建 `API_MAPPING.md` 文件
   - 映射所有新增 Manager 方法到 POP API
   - 说明参数对应关系

2. **迁移指南**
   - 创建 `MIGRATION_GUIDE.md`
   - 说明从旧版本升级的变更点
   - 提供兼容性说明

3. **架构演进文档**
   - 更新 `ARCHITECTURE.md`（如存在）
   - 说明新增的 Router、Service 架构
   - 补充内部容器扩展说明

---

## 六、对客文档具体缺少的内容描述

### 问题 1：Desktop 管理文档缺失
**当前状态**：虽然在 Agent 文档中有提及，但缺乏独立的 Desktop 管理文档
**缺失内容**：
- `DesktopManager` 或 `DesktopService` 的完整 API 说明
- 桌面查询、更新、状态查询的详细流程
- 地域相关的参数说明

**建议补充**：在对客文档中添加新一章：
```markdown
## DesktopManager 类

管理云桌面/云资源相关操作。

### 主要方法
- queryDesktops(req) - 查询桌面列表
- updateDesktop(req) - 更新桌面配置
- queryDesktopStatus(req) - 查询桌面状态
```

### 问题 2：Agent 字段变更说明不够清晰
**当前状态**：Agent 新增了 3 个字段，但在对客文档中缺乏版本迁移说明
**缺失内容**：
- 这 3 个字段何时填充
- 如何判断字段有效性
- 各字段的用途说明

**建议补充**：在 Agent 数据模型章节添加：
```markdown
### 新增字段说明（v0.4+）

| 字段 | 类型 | 填充条件 | 用途 |
|------|------|--------|------|
| agentPlatform | string | 总是填充 | 判断 Agent 运行平台 |
| runtimeResourceInfo | object | 总是填充 | 获取关联的桌面/资源信息 |
| fotaUpdate | object | queryFotaUpdate=true | FOTA 升级决策 |

### 示例：检查是否有 FOTA 升级
```typescript
const agents = await agentMgr.listAgents({}, { queryFotaUpdate: true });
agents.forEach(agent => {
  if (agent.fotaUpdate?.newFotaVersion) {
    console.log(`Agent ${agent.name} 有可用升级`);
  }
});
```

### 问题 3：企业级技能操作缺乏完整示例
**当前状态**：虽然有方法文档，但缺乏企业场景下的端到端示例
**缺失内容**：
- 如何批量安装技能
- 如何处理部分失败的场景
- 如何轮询等待安装完成

**建议补充**：添加完整的企业场景示例：
```markdown
### 企业级技能管理示例

#### 场景：为多个 Agent 批量安装技能

```typescript
const skillMgr = await client.buildSkillManager({});

// 查询可授权的技能
const authedSkills = await skillMgr.listAgentAuthedSkills({}, {
  desktopID: 'ecd-xxx',
});

// 选择要安装的技能 ID
const skillIds = authedSkills.skills
  .filter(s => !s.installed)
  .map(s => s.skillId)
  .slice(0, 5); // 取前 5 个

// 执行批量安装（自动轮询）
const tasks = await skillMgr.entInstallSkills({}, {
  desktopID: 'ecd-xxx',
  skillIds,
});

// 检查结果
console.log(`成功: ${tasks.filter(t => t.operationStatus === 'SUCCESS').length}`);
console.log(`失败: ${tasks.filter(t => t.operationStatus === 'FAILED').length}`);
```

### 问题 4：错误处理和降级策略缺乏说明
**当前状态**：文档中未说明各功能在错误时的行为
**缺失内容**：
- Credit 查询不可用时的表现
- Model 配置查询失败时的影响
- FOTA 升级失败的重试策略

**建议补充**：添加"错误处理与降级"章节

### 问题 5：地域（RegionId）参数的说明不清晰
**当前状态**：FOTA 升级文档中有提及，但整体说明不系统
**缺失内容**：
- RegionId 的含义和常见取值
- 跨地域升级的配置方法
- 地域错误的处理方式

**建议补充**：添加专门章节"地域配置指南"

---

## 七、文档完整性评分

| 维度 | 评分 | 说明 |
|------|------|------|
| 设计文档（SDK 架构） | 95/100 | 几乎完整覆盖，仅缺 Desktop API 独立文档 |
| 对客 Node.js 文档 | 90/100 | 功能完整，缺乏部分企业场景示例和错误处理说明 |
| 示例 Demo | 75/100 | 有基础示例，缺乏新功能的完整演示 |
| API 映射表 | 60/100 | 缺乏统一的 API-POP 映射文档 |
| 迁移/升级指南 | 40/100 | 完全缺失，建议新增 |
| 根目录 README | 70/100 | 更新不及时，缺乏新增功能简介 |

---

## 八、总结与建议

### 8.1 核心发现

1. **设计文档状态良好**：wuying-sdk-doc 目录中新增了 15+ 个文档文件，覆盖了 Credit、Model、Desktop 等新增模块
2. **对客文档基本完整**：无影SDK_NodeJS使用文档.md 已包含所有新增功能和 API
3. **文档更新滞后**：根目录 README.md 和部分导航文档未及时更新
4. **跨语言 API 一致性好**：Go 和 Node.js 版本的 API 签名基本一致

### 8.2 优先级建议

**立即处理（本周）**：
- 更新根目录 README.md，补充新增功能简介
- 更新 dist-release/README.md
- 补充 Desktop API 文档

**近期处理（两周内）**：
- 补充企业级技能操作的完整示例
- 补充错误处理和降级策略文档
- 优化 Demo HTML 文件

**持续改进**：
- 建立 API 映射表
- 创建迁移升级指南
- 定期更新版本日志

---

## 附录：文件变更清单（关键文件）

### 新增对外接口文件（Go SDK）
```
✅ wuying-sdk-go/manager/model_manager.go (126 行)
✅ wuying-sdk-go/model/model_config.go (67 行)
✅ wuying-sdk-go/model/credit.go (34 行)
✅ wuying-sdk-go/model/desktop.go (52 行)
✅ wuying-sdk-go/internal/integrate/cloudapi/credit_api.go (87 行)
✅ wuying-sdk-go/internal/integrate/cloudapi/model_api.go (121 行)
✅ wuying-sdk-go/internal/integrate/cloudapi/desktop_api.go (120 行)
```

### 新增对外接口文件（Node.js SDK）
```
✅ wuying-sdk-nodejs/src/manager/model-manager.ts (125 行)
✅ wuying-sdk-nodejs/src/model/model_config.ts (59 行)
✅ wuying-sdk-nodejs/src/model/credit.ts (37 行)
✅ wuying-sdk-nodejs/src/model/desktop.ts (83 行)
✅ wuying-sdk-nodejs/src/internal/integrate/cloudapi/credit-api.ts (176 行)
✅ wuying-sdk-nodejs/src/internal/integrate/cloudapi/model-api.ts (240 行)
✅ wuying-sdk-nodejs/src/internal/integrate/cloudapi/desktop-api.ts (232 行)
```

### 新增设计文档文件
```
✅ wuying-sdk-doc/model/credit.md
✅ wuying-sdk-doc/model/model_config.md
✅ wuying-sdk-doc/model/desktop.md
✅ wuying-sdk-doc/manager/model_manager.md
✅ wuying-sdk-doc/internal/service/credit_service.md
✅ wuying-sdk-doc/internal/service/model_service.md
✅ wuying-sdk-doc/internal/router/credit_routes.md
✅ wuying-sdk-doc/internal/router/model_routes.md
✅ wuying-sdk-doc/internal/router/desktop_routes.md
✅ wuying-sdk-doc/internal/router/auth_checker.md
```


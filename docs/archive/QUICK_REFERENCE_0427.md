# 功能变更速查表

## 快速总结

| 指标 | 数值 |
|------|------|
| 总变更文件数 | 135 |
| 新增代码行数 | 18,038 |
| 删除代码行数 | 1,146 |
| 新增模块数 | 3（Credit、Model、Desktop） |
| 新增 Manager | 1（ModelManager） |
| 新增 Manager 方法 | 11（AgentManager +6，SkillManager +3，新增 ModelManager +2） |
| 新增数据模型 | 20+ |
| 新增设计文档 | 15+ |

---

## 新增对外 API（Manager 层）

### AgentManager 新增 6 个方法

| 方法名 | 签名 | 功能 | 同步 | 异步 |
|--------|------|------|------|------|
| DismissSession | `(ctx, req, opts) -> bool, error` | 解散会话 | ✅ | ✅ |
| DescribeCreditPackageAgents | `(ctx, req, opts) -> []*CreditPackageAgent, error` | 查询积分套餐 Agent | ✅ | ✅ |
| DescribeCreditUsageInfo | `(ctx, req, opts) -> *CreditUsageInfo, error` | 查询积分使用情况 | ✅ | ✅ |
| ApproveFotaUpdate | `(ctx, req, opts) -> error` | 批准 FOTA 升级 | ✅ | ✅ |
| GetAgentInstanceModelConfig | *(已移至 ModelManager)* | - | - | - |

### SkillManager 新增 3 个方法

| 方法名 | 签名 | 功能 |
|--------|------|------|
| ListAgentAuthedSkills | `(ctx, req, opts) -> *ListAgentAuthedSkillsResult, error` | 查询 Agent 授权技能 |
| EntInstallSkills | `(ctx, req, opts) -> []*OperationTask, error` | 企业级批量安装技能 |
| EntUninstallSkills | `(ctx, req, opts) -> []*OperationTask, error` | 企业级批量卸载技能 |

### 新增 ModelManager（独立管理器）

| 方法名 | 签名 | 功能 |
|--------|------|------|
| GetAgentInstanceModelConfig | `(ctx, req, opts) -> *ModelConfig, error` | 获取模型配置 |
| SetChannelGroupModel | `(ctx, req, opts) -> *SetChannelGroupModelResult, error` | 设置会话组模型 |

---

## 新增/扩展的数据模型

### 1. Agent 模型扩展（3 个新字段）

```typescript
interface Agent {
  // ... 原有字段 ...
  
  // 新增字段（v0.4+）
  agentPlatform?: string;           // ENTERPRISE / ENTERPRISE_JVS
  runtimeResourceInfo?: RuntimeResourceInfo;  // 桌面/资源信息
  fotaUpdate?: AgentFotaUpdate;      // FOTA 升级信息（queryFotaUpdate=true 时填充）
}
```

### 2. RuntimeResourceInfo（新）

```typescript
interface RuntimeResourceInfo {
  resourceId: string;         // 桌面 ID
  resourceStatus: string;     // 资源状态
  resourceName: string;       // 资源名称
  localDeviceName: string;    // 本地设备名
}
```

### 3. AgentFotaUpdate（新）

```typescript
interface AgentFotaUpdate {
  newFotaVersion: string;     // 可升级版本
  currentFotaVersion: string; // 当前版本
}
```

### 4. CreditPackageAgent（新）

```typescript
interface CreditPackageAgent {
  agentId: string;
  usedCredit: string;
  totalCredit: string;
  expiredTime: string;
}
```

### 5. ModelConfig（新，包含 5 个嵌套类型）

```typescript
interface ModelConfig {
  modelTemplateId: string;
  modelTemplateName: string;
  defaultModel: string;
  channelSessionModel: string;
  modelProviderList: ModelProvider[];
}

interface ModelProvider {
  modelProviderTemplateId: string;
  providerName: string;
  name: string;
  providerAvatarUrl: string;
  llmInfoList: LlmInfo[];
}

interface LlmInfo {
  llmCode: string;
  name: string;
  description: string;
  publishedTime: string;
  features: string[];
  riskType: string;
  inferenceMetadata?: InferenceMetadata;
  modelInfo?: Record<string, unknown>;
  prices: PriceRange[];
}
```

### 6. AgentAuthedSkill（新，31 个字段）

```typescript
interface AgentAuthedSkill {
  skillId: string;
  autoInstall: bool;           // ← 新增（也在 InstalledSkill 中）
  channel: string;
  skillName: string;
  installed: bool;
  userEnabled: bool;
  // ... 26 个其他字段 ...
}

interface ListAgentAuthedSkillsResult {
  skills: AgentAuthedSkill[];
  totalCount: int;
}
```

---

## 请求参数变更

### 1. GetAgentListRequest 新增参数

```typescript
interface GetAgentListRequest {
  pageNum?: number;
  pageSize?: number;
  keyword?: string;
  
  // 新增参数
  agentPlatform?: string;     // 按平台过滤（ENTERPRISE / ENTERPRISE_JVS）
  queryFotaUpdate?: bool;      // 是否查询 FOTA 升级信息
}
```

### 2. DismissSessionRequest（新）

```typescript
interface DismissSessionRequest {
  sessionID: string;  // 纯数字，不带 sg_ 前缀
}
```

### 3. ApproveFotaUpdateRequest（新）

```typescript
interface ApproveFotaUpdateRequest {
  resourceId: string;        // 来自 agent.runtimeResourceInfo.resourceId
  appVersion: string;        // 来自 agent.fotaUpdate.newFotaVersion
  uuid?: string;
  targetStatus?: string;
  regionId?: string;         // 默认 cn-shanghai
}
```

### 4. GetModelConfigRequest（新）

```typescript
interface GetModelConfigRequest {
  agentInstanceId: string;      // 必填
  agentProvider?: string;       // 默认 "OpenClaw"
  agentPlatform?: string;       // 默认 "ENTERPRISE"
  channelSessionId?: string;
}
```

### 5. ListAgentAuthedSkillsRequest（新）

```typescript
interface ListAgentAuthedSkillsRequest {
  desktopID: string;  // 必填
}
```

### 6. EntInstallSkillsRequest、EntUninstallSkillsRequest（新）

```typescript
interface EntInstallSkillsRequest {
  desktopID: string;
  skillIds: string[];
}

interface EntUninstallSkillsRequest {
  desktopID: string;
  skillInfos: UninstallSkillInfo[];
}
```

---

## 文档覆盖状态矩阵

### 设计文档（wuying-sdk-doc/）

| 模块 | 文件 | 状态 |
|------|------|------|
| Agent 模型 | model/agent.md | ✅ 已更新（包含 3 个新字段） |
| Credit 模型 | model/credit.md | ✅ 新增 |
| ModelConfig 模型 | model/model_config.md | ✅ 新增 |
| Desktop 模型 | model/desktop.md | ✅ 新增 |
| Skill 模型 | model/skill.md | ✅ 已更新（AgentAuthedSkill） |
| ModelManager | manager/model_manager.md | ✅ 新增 |
| AgentManager | manager/agent_manager.md | ✅ 已更新（6 个新方法） |
| SkillManager | manager/skill_manager.md | ✅ 已更新（3 个新方法） |
| CreditService | internal/service/credit_service.md | ✅ 新增 |
| ModelService | internal/service/model_service.md | ✅ 新增 |
| DesktopService | internal/service/desktop_service.md | ✅ 新增 |
| CreditRouter | internal/router/credit_routes.md | ✅ 新增 |
| ModelRouter | internal/router/model_routes.md | ✅ 新增 |
| DesktopRouter | internal/router/desktop_routes.md | ✅ 新增 |
| AuthChecker | internal/router/auth_checker.md | ✅ 新增 |
| Container | internal/container/container.md | ✅ 已更新 |
| Interfaces | internal/interfaces/interfaces.md | ✅ 已更新 |
| CreditAPI | internal/integrate/cloudapi/credit_api.md | ✅ 新增 |
| ModelAPI | internal/integrate/cloudapi/model_api.md | ✅ 新增 |
| DesktopAPI | internal/integrate/cloudapi/desktop_api.md | ⚠️ 缺少 |

### 对客 Node.js 文档

| 功能 | 文件 | 行数 | 状态 |
|------|------|------|------|
| 全部内容 | 无影SDK_NodeJS使用文档.md | 1784 | ✅ 完整 |
| - SDK 初始化 | - | 70 | ✅ 覆盖 |
| - Client 类 | - | 20 | ✅ 覆盖 |
| - AgentManager | - | 244 | ✅ 覆盖（含 DismissSession、FOTA） |
| - SkillManager | - | 155 | ✅ 覆盖（含新增 3 个方法） |
| - CreditManager | - | 92 | ✅ 覆盖 |
| - ModelManager | - | 145 | ✅ 覆盖 |
| - 基础类型 | - | 230 | ✅ 覆盖（含所有新增类型） |

---

## 文档缺失清单

### 优先级 1（必须立即处理）

- [ ] `根目录/README.md` - 补充新增功能简介
- [ ] `dist-release/README.md` - 补充新增模块说明
- [ ] `internal/integrate/cloudapi/desktop_api.md` - Desktop API 独立文档

### 优先级 2（重要）

- [ ] 企业级技能操作端到端示例
- [ ] 错误处理与降级策略文档
- [ ] Demo HTML 中补充新功能演示
- [ ] API 映射表（Manager 方法 -> POP API 映射）

### 优先级 3（优化）

- [ ] 迁移升级指南
- [ ] 地域配置指南
- [ ] FAQ 补充

---

## 文件变更统计

### Go SDK 变更

**新增文件**：17 个
- 4 个 model/
- 3 个 manager/
- 6 个 internal/integrate/cloudapi/
- 4 个 internal/router/
- 3 个 internal/service/

**已改动文件**：8 个

### Node.js SDK 变更

**新增文件**：17 个
- 结构与 Go SDK 对应

**已改动文件**：15 个

### 文档变更

**新增设计文档**：15+ 个

---

## 项目文件导航

### 核心变更文件

**关键源码文件**：
- `/wuying-sdk-go/manager/model_manager.go`
- `/wuying-sdk-nodejs/src/manager/model-manager.ts`
- `/wuying-sdk-go/manager/agent_manager.go`（6 个新方法）
- `/wuying-sdk-nodejs/src/manager/agent-manager.ts`

**关键文档文件**：
- `/BRANCH_ANALYSIS_0427.md`（此分析报告）
- `/wuying-sdk-doc/README.md`
- `/wuying-sdk-nodejs/dist-release/wuying-sdk-release/docs/无影SDK_NodeJS使用文档.md`
- `/README.md`（待更新）

### 新增设计文档位置

- `/wuying-sdk-doc/model/credit.md`
- `/wuying-sdk-doc/model/model_config.md`
- `/wuying-sdk-doc/model/desktop.md`
- `/wuying-sdk-doc/manager/model_manager.md`
- `/wuying-sdk-doc/internal/service/credit_service.md`
- `/wuying-sdk-doc/internal/service/model_service.md`
- `/wuying-sdk-doc/internal/router/credit_routes.md`
- `/wuying-sdk-doc/internal/router/model_routes.md`
- `/wuying-sdk-doc/internal/router/desktop_routes.md`


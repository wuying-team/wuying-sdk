# 08_skill_demo - Skill 管理演示

## 文件概述

**对应源码**: `wuying-sdk-go/examples/08_skill_demo/main.go`

本示例演示了 Skill 管理的完整流程，包括查询 Skill 分类列表、查询指定桌面已安装的 Skill、以及启用/禁用 Skill 操作。使用独立的 `SkillManager`（通过 `BuildSkillManager` 构建），无需 Agent/IM/Session 依赖。

> **注意**: `ListSkills` 已在 Manager 层改为 `listSkills`（小写未导出），暂时不对外暴露，测试用例已移除该步骤。内部链路保留不动，后续可能恢复。

**测试的 API**:
- GetAuthCode（AK/SK 签名，可选 — 也可直接提供 AuthCode）
- wuying.NewClient（SDK 客户端创建）
- BuildSkillManager（构建独立 Skill 管理器，轻量级）
- ListCategories（查询所有 Skill 分类）
- ListInstalledSkills（查询已安装的 Skill）
- SetSkillEnabled（启用/禁用 Skill）

**适用场景**:
- 查询可用的 Skill 分类
- 查询已安装的 Skill
- 实现 Skill 的启用和禁用管理
- 作为 Skill 管理功能的集成测试

## 依赖说明

### 环境变量

支持两种方式（二选一）：

**方式一：直接提供 AuthCode（无需 AK/SK）**
```bash
WUYING_AUTH_CODE="your-auth-code"
```

**方式二：提供 AK/SK 自动生成 AuthCode**
```bash
ALIBABA_CLOUD_ACCESS_KEY_ID="your-access-key-id"
ALIBABA_CLOUD_ACCESS_KEY_SECRET="your-access-key-secret"
```

**可选环境变量：**
```bash
WUYING_RUNTIME_ID="your-runtime-id"  # Agent 的运行时 ID，Steps 6-9 需要
```

### 前置条件
- 有效的 AuthCode 或阿里云 AK/SK
- 网络可达 appstream-center.cn-hangzhou.aliyuncs.com
- Go 运行环境（1.21+）
- SDK 依赖已安装（`go mod tidy`）

## 执行流程

```
开始
  ↓
[步骤 1] 获取 AuthCode
  ├─ 优先: 读取 WUYING_AUTH_CODE 环境变量
  └─ 备选: 读取 AK/SK → 调用 GetAuthCode 生成
     ├─ 输入: EndUserId="fengyu", TokenType="LoginToken", AutoCreateUser=true
     └─ 输出: AuthCode
  ↓
[步骤 2] 创建 SDK 客户端
  ├─ 输入: ClientOptions{AuthCode: authCode}
  └─ 输出: wuying.Client 实例
  ↓
[步骤 3] 构建 SkillManager（轻量级，无需 Agent/IM 初始化）
  ↓
[步骤 4] ListCategories — 查询所有 Skill 分类
  └─ 输出: 分类 ID 和名称列表
  ↓
[步骤 5] (已移除 — ListSkills 暂时未导出)
  ↓
[步骤 6] ListInstalledSkills — 查询已安装的 Skill
  ├─ 前置: 需要 WUYING_RUNTIME_ID 环境变量（未设置则跳过 Steps 6-9）
  ├─ 输入: RuntimeId
  └─ 输出: 已安装 Skill 列表（名称、显示名、用户启用状态、操作状态）
  ↓
[步骤 7] SetSkillEnabled (Disable) — 禁用已安装的 Skill
  ├─ 取已安装 Skill 的 SkillName 列表
  ├─ 输入: RuntimeId, SkillNames, Enabled=false
  └─ 输出: 操作任务结果列表（自动等待完成）
  ↓
[步骤 8] SetSkillEnabled (Enable) — 重新启用 Skill
  ├─ 输入: RuntimeId, SkillNames, Enabled=true
  └─ 输出: 操作任务结果列表（自动等待完成）
  ↓
[步骤 9] ListInstalledSkills (Verify) — 验证启用/禁用结果
  ├─ 输入: RuntimeId
  └─ 输出: 已安装 Skill 列表（验证状态变化）
  ↓
[步骤 10] 并发 SetSkillEnabled — 测试 TaskPoller 多 goroutine 并发
  ├─ 最多 5 个 goroutine，偶数 enable / 奇数 disable
  └─ 输出: 各 goroutine 结果汇总
  ↓
结束
```

## API 调用序列

| 步骤 | API/方法 | 客户端类型 | 签名方式 | 说明 |
|------|---------|-----------|---------|------|
| 1 | GetAuthCode（可选） | cloudapi.Client | AK/SK HMAC-SHA1 | 获取 AuthCode（也可直接提供） |
| 2 | NewClient | wuying.Client | 自动处理 | 创建 SDK 客户端 |
| 3 | BuildSkillManager | wuying.Client | 内部调用 | 构建独立 Skill 管理器 |
| 4 | ListCategories | SkillManager | CloudAPI 匿名 | 查询 Skill 分类列表 |
| 5 | ~~ListSkills~~ | — | — | 暂时未导出 (temporarily unexported)，已从测试用例移除 |
| 6 | ListInstalledSkills | SkillManager | CloudAPI 匿名 | 查询已安装的 Skill |
| 7 | SetSkillEnabled (Disable) | SkillManager | CloudAPI 匿名 | 禁用已安装 Skill |
| 8 | SetSkillEnabled (Enable) | SkillManager | CloudAPI 匿名 | 重新启用 Skill |
| 9 | ListInstalledSkills (Verify) | SkillManager | CloudAPI 匿名 | 验证启用/禁用结果 |
| 10 | SetSkillEnabled (Concurrent) | SkillManager | CloudAPI 匿名 | 并发测试 TaskPoller |

## 关键代码段说明

### 获取 AuthCode（两种方式）
```go
// 方式一：直接使用环境变量中的 AuthCode
authCode := os.Getenv("WUYING_AUTH_CODE")

// 方式二：使用 AK/SK 自动生成（仅在未提供 AuthCode 时）
if authCode == "" {
    akskClient := cloudapi.NewClient(endpoint, accessKeyID, accessKeySecret, 30*time.Second)
    authCodeResp, err := akskClient.GetAuthCode(ctx, &cloudapi.GetAuthCodeReq{
        EndUserId:      "fengyu",
        TokenType:      "LoginToken",
        AutoCreateUser: true,
    })
    authCode = authCodeResp.AuthModel.AuthCode
}

wuyingClient, err := wuying.NewClient(
    wuying.ClientOptions{AuthCode: authCode},
    nil, // use default config
)
defer wuyingClient.Close()
```
**说明**: 优先使用 `WUYING_AUTH_CODE` 环境变量直接提供 AuthCode（无需 AK/SK）；如未提供，则使用 AK/SK 签名客户端调用 GetAuthCode 生成。传入 `nil` 配置表示使用所有默认值。

### 构建 SkillManager
```go
mgr, err := wuyingClient.BuildSkillManager(ctx)
```
**说明**: `BuildSkillManager` 构建独立的 Skill 管理器，轻量级初始化，无需 Agent/IM/Session 依赖。与 `BuildSingleAgentManager` 不同，它只初始化 Skill 相关的路由和服务。

### 查询 Skill 分类
```go
categories, err := mgr.ListCategories(ctx, nil)
if err != nil {
    fmt.Printf("ListCategories failed: %v\n", err)
} else {
    fmt.Printf("Found %d categories:\n", len(categories))
    for i, cat := range categories {
        fmt.Printf("  [%d] ID: %s, Name: %s\n", i+1, cat.CategoryId, cat.CategoryName)
    }
}
```
**说明**: `ListCategories` 返回所有可用的 Skill 分类，每个分类包含 `CategoryId` 和 `CategoryName`。传入 `nil` 表示使用默认参数。

> **注意**: `ListSkills`（分页查询 Skill 列表）已在 Manager 层改为 `listSkills`（小写未导出），暂时不对外暴露，测试用例已移除该步骤。

### 查询已安装 Skill
```go
runtimeId := os.Getenv("WUYING_RUNTIME_ID")
if runtimeId == "" {
    fmt.Println("WUYING_RUNTIME_ID not set, skipping Step 6-9 (all require RuntimeId)")
} else {
    installedSkills, err := mgr.ListInstalledSkills(ctx, &manager.ListInstalledSkillsRequest{
        RuntimeId: runtimeId,
    })
    if err != nil {
        fmt.Printf("ListInstalledSkills failed: %v\n", err)
    } else {
        for i, skill := range installedSkills {
            fmt.Printf("  [%d] Name: %s, Display: %s, UserEnabled: %v, OperationStatus: %s\n",
                i+1, skill.SkillName, skill.DisplayName, skill.UserEnabled, skill.OperationStatus)
        }
    }
}
```
**说明**: `ListInstalledSkills` 查询已安装的 Skill，返回的 `InstalledSkill` 包含技能名称、显示名、用户启用状态、操作状态等信息。需要设置 `WUYING_RUNTIME_ID` 环境变量，未设置时跳过 Steps 6-9。

### 启用/禁用 Skill
```go
// 从已安装 Skill 中提取 SkillName 列表
var skillNames []string
for _, s := range installedSkills {
    skillNames = append(skillNames, s.SkillName)
}

// Step 7: 禁用所有已安装 Skill
tasks, err := mgr.SetSkillEnabled(ctx, &manager.SetSkillEnabledRequest{
    RuntimeId:  runtimeId,
    SkillNames: skillNames,
    Enabled:    false,
})
fmt.Printf("Disable tasks (%d):\n", len(tasks))
for i, t := range tasks {
    fmt.Printf("  [%d] SkillName: %s, OperationType: %s, OperationStatus: %s\n",
        i+1, t.SkillName, t.OperationType, t.OperationStatus)
}

// Step 8: 重新启用所有 Skill
tasks, err = mgr.SetSkillEnabled(ctx, &manager.SetSkillEnabledRequest{
    RuntimeId:  runtimeId,
    SkillNames: skillNames,
    Enabled:    true,
})
fmt.Printf("Enable tasks (%d):\n", len(tasks))

// Step 9: 验证结果
installedSkills2, err := mgr.ListInstalledSkills(ctx, &manager.ListInstalledSkillsRequest{
    RuntimeId: runtimeId,
})
for i, skill := range installedSkills2 {
    fmt.Printf("  [%d] Name: %s, UserEnabled: %v, OperationStatus: %s\n",
        i+1, skill.SkillName, skill.UserEnabled, skill.OperationStatus)
}
```
**说明**: 完整的 Disable → Enable → Verify 流程。先从已安装列表提取 SkillName 列表，然后批量禁用、批量启用，最后重新查询验证状态。`SetSkillEnabled` 内部自动轮询等待操作完成，返回包含最终状态的 `OperationTask` 列表。

## 数据流

```
AuthCode (WUYING_AUTH_CODE 环境变量 或 AK/SK → GetAuthCode)
  ↓
SDK Client
  ↓
SkillManager (BuildSkillManager)
  ↓
┌─── Skill 管理流程 ───┐
│                        │
│  ListCategories        │
│    → 分类 ID/名称列表  │
│  ↓                     │
│  (ListSkills 暂时未导出)│
│  ↓                     │
│  ListInstalledSkills   │
│    → 已安装 Skill 列表 │
│  ↓                     │
│  SetSkillEnabled (禁用) │
│    → 操作任务结果列表 │
│  ↓                     │
│  SetSkillEnabled (启用) │
│    → 操作任务结果列表 │
│  ↓                     │
│  ListInstalledSkills   │
│  (Verify)              │
│    → 验证状态变化      │
│  ↓                     │
│  SetSkillEnabled       │
│  (并发测试)            │
│    → 各 goroutine 结果 │
└────────────────────────┘
```

## 伪代码

```
函数 main():
  // 1. 获取 AuthCode
  authCode = 环境变量["WUYING_AUTH_CODE"]
  runtimeId = 环境变量["WUYING_RUNTIME_ID"]
  如果 authCode 为空:
    accessKeyID = 环境变量["ALIBABA_CLOUD_ACCESS_KEY_ID"]
    accessKeySecret = 环境变量["ALIBABA_CLOUD_ACCESS_KEY_SECRET"]
    如果为空: 报错退出("请设置 WUYING_AUTH_CODE 或 AK/SK")
    签名客户端 = 创建签名客户端(端点, accessKeyID, accessKeySecret, 超时30秒)
    AuthCode响应 = 签名客户端.GetAuthCode(EndUserId="fengyu", TokenType="LoginToken", AutoCreateUser=true)
    authCode = AuthCode响应.AuthModel.AuthCode
  
  // 2. 创建 SDK 客户端
  SDK客户端 = wuying.NewClient(AuthCode=authCode, 配置=nil)
  defer SDK客户端.Close()
  
  // 3. 构建 SkillManager（轻量级，无需 Agent/IM 初始化）
  管理器 = SDK客户端.BuildSkillManager()
  
  // 4. 查询 Skill 分类
  分类列表 = 管理器.ListCategories(nil)
  遍历 分类列表:
    打印 分类ID, 分类名称
  
  // 5. (已移除 — ListSkills 暂时未导出)
  
  // 6. 查询已安装 Skill（需要 WUYING_RUNTIME_ID）
  如果 runtimeId 为空:
    打印 "WUYING_RUNTIME_ID 未设置，跳过 Step 6-9"
  否则:
    已安装列表 = 管理器.ListInstalledSkills(RuntimeId=runtimeId)
    遍历 已安装列表:
      打印 技能名称, 显示名, 用户启用状态, 操作状态
    
    // 提取 SkillName 列表
    技能名称列表 = 从已安装列表提取所有 SkillName
    
    如果 技能名称列表非空:
      // 7. 禁用已安装 Skill
      任务结果列表 = 管理器.SetSkillEnabled(RuntimeId=runtimeId, SkillNames=技能名称列表, Enabled=false)
      遍历 任务结果列表:
        打印 技能名称, 操作类型, 操作状态
      
      // 8. 重新启用 Skill
      任务结果列表 = 管理器.SetSkillEnabled(RuntimeId=runtimeId, SkillNames=技能名称列表, Enabled=true)
      遍历 任务结果列表:
        打印 技能名称, 操作类型, 操作状态
      
      // 9. 验证结果
      已安装列表2 = 管理器.ListInstalledSkills(RuntimeId=runtimeId)
      遍历 已安装列表2:
        打印 技能名称, 显示名, 用户启用状态, 操作状态
    否则:
      打印 "无已安装技能，跳过 enable/disable 测试"
```

## 输出示例

```
=== Step 1: Using AuthCode from WUYING_AUTH_CODE (no AK/SK needed) ===
（或：=== Step 1: GetAuthCode (via AK/SK) ===）
AuthCode: abc123def456ghi789jkl012mno345pqr678stu901vwx234...

=== Step 2: Create SDK Client ===
SDK client created successfully!

=== Step 3: Build SkillManager ===
SkillManager initialized successfully!

=== Step 4: ListCategories ===
Found 3 categories:
  [1] ID: cat-001, Name: 效率工具
  [2] ID: cat-002, Name: 开发辅助
  [3] ID: cat-003, Name: 数据分析

=== Step 6: ListInstalledSkills ===
Found 3 installed skills:
  [1] Name: web-search, Display: 网页搜索, UserEnabled: true, OperationStatus: success
  [2] Name: data-chart, Display: 数据图表, UserEnabled: true, OperationStatus: success
  [3] Name: text-summary, Display: 文本摘要, UserEnabled: true, OperationStatus: success

=== Step 7: SetSkillEnabled (Disable) ===
Disabling 3 skills: [web-search data-chart text-summary]
Disable tasks (3):
  [1] SkillName: web-search, OperationType: disable, OperationStatus: success
  [2] SkillName: data-chart, OperationType: disable, OperationStatus: success
  [3] SkillName: text-summary, OperationType: disable, OperationStatus: success

=== Step 8: SetSkillEnabled (Enable) ===
Enabling 3 skills: [web-search data-chart text-summary]
Enable tasks (3):
  [1] SkillName: web-search, OperationType: enable, OperationStatus: success
  [2] SkillName: data-chart, OperationType: enable, OperationStatus: success
  [3] SkillName: text-summary, OperationType: enable, OperationStatus: success

=== Step 9: ListInstalledSkills (Verify) ===
Found 3 installed skills:
  [1] Name: web-search, Display: 网页搜索, UserEnabled: true, OperationStatus: success
  [2] Name: data-chart, Display: 数据图表, UserEnabled: true, OperationStatus: success
  [3] Name: text-summary, Display: 文本摘要, UserEnabled: true, OperationStatus: success

=== Test Completed ===
```

## 注意事项

1. **独立管理器**: 使用 `BuildSkillManager` 构建独立的 `SkillManager`，无需 Agent/IM/Session 依赖，初始化更轻量
2. **ListSkills 暂时未导出**: `ListSkills` 已在 Manager 层改为 `listSkills`（小写未导出），暂时不对外暴露。内部 Service/Router/CloudAPI 层保留不动，后续可能恢复
3. **双模式 AuthCode**: 支持直接提供 `WUYING_AUTH_CODE` 或通过 AK/SK 自动生成，前者无需服务端签名
4. **自动轮询**: `SetSkillEnabled` 内部自动轮询等待操作完成，返回包含最终状态的 `OperationTask` 列表，无需手动查询任务状态
5. **SkillName vs SkillId**: `SetSkillEnabled` 使用的是 `SkillName`（技能名称）而非 `SkillId`（技能 ID），需要注意区分
6. **批量操作**: `SetSkillEnabled` 支持同时操作多个 Skill（传入多个 SkillName），返回对应数量的任务 ID
7. **错误处理**: 示例中使用了非致命错误处理（打印错误后继续执行），生产环境应根据业务需求决定是否中断
8. **默认配置**: 传入 `nil` 作为 config 参数时使用所有默认值，包括默认的 IM 数据目录和平台 ID
9. **环境变量**: 设置 `WUYING_AUTH_CODE`，或设置 `ALIBABA_CLOUD_ACCESS_KEY_ID` 和 `ALIBABA_CLOUD_ACCESS_KEY_SECRET`；Steps 6-10 还需设置 `WUYING_RUNTIME_ID`
10. **WUYING_RUNTIME_ID**: Agent 的运行时 ID，ListInstalledSkills 和 SetSkillEnabled 操作需要。未设置时 Steps 6-10 会被跳过

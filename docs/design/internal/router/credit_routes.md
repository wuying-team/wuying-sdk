# CreditRouter 路由文档

## 文件概述

**对应源文件**: `wuying-sdk-go/internal/router/credit_routes.go`

`credit_routes.go` 实现了 `CreditRouter` 结构体，负责积分（Credit）相关操作的路由分发。它接收来自 `CreditService` 的调用，执行权限检查后，将请求路由到 `SalesClient`（CloudAPI 匿名客户端）。

**文件路径**: `internal/router/credit_routes.go`

---

## 结构体定义

```go
type CreditRouter struct {
    container   interfaces.Container
    authChecker *AuthChecker
    logger      *slog.Logger
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| container | interfaces.Container | 依赖注入容器 |
| authChecker | *AuthChecker | 权限检查器 |
| logger | *slog.Logger | 日志记录器（module: "credit-router"） |

### NewCreditRouter()

```go
func NewCreditRouter(c interfaces.Container) *CreditRouter
```

**功能描述**: 创建新的 CreditRouter 实例。内部创建 AuthChecker 和 logger。

---

## 方法说明

### DescribeCreditPackageAgents()

```go
func (r *CreditRouter) DescribeCreditPackageAgents(ctx context.Context, agentType string, agentIds []string, fillAgent bool) ([]*model.CreditPackageAgent, error)
```

**功能描述**: 查询积分包绑定的 Agent 列表。

**关键流程**:

1. 权限检查：`authChecker.Check(CapDescribeCreditPackageAgents, authType)`
2. 提取 AuthCodeCredential 的 LoginToken 和 SessionID
3. 调用 `SalesClient().AnonymousDescribeCreditPackageAgents()` 发起 API 请求
4. 将 cloudapi 响应类型转换为 model 类型（`convertCreditPackageAgent`）
5. 返回 `[]*model.CreditPackageAgent`

---

### DescribeCreditUsageInfo()

```go
func (r *CreditRouter) DescribeCreditUsageInfo(ctx context.Context, req *model.DescribeCreditUsageInfoRequest) (*model.CreditUsageInfo, error)
```

**功能描述**: 查询积分使用信息。Router 层负责将 Manager 层的参数映射为 POP API 参数：
- `req.AgentIds` → CloudAPI 的 `InstanceIds`
- `req.FillAgent` → CloudAPI 的 `FillInstance`

**关键流程**:

1. 权限检查：`authChecker.Check(CapDescribeCreditUsageInfo, authType)`
2. 提取 AuthCodeCredential 的 LoginToken 和 SessionID
3. 从 req 提取可选参数（UsageType、AgentIds、FillAgent），并映射为 POP API 参数
4. 调用 `SalesClient().AnonymousDescribeCreditUsageInfo()` 发起 API 请求
5. 将 cloudapi 响应转换为 `model.CreditUsageInfo`

---

## 类型转换辅助函数

### convertCreditPackageAgent()

```go
func convertCreditPackageAgent(src *cloudapi.CreditPackageAgentItem) *model.CreditPackageAgent
```

将 CloudAPI 响应类型转换为 model 层类型，字段映射：AgentId、UsedCredit、TotalCredit、ExpiredTime。

---

## 注意事项

1. **SalesClient**: Credit API 使用 `SalesClient`（ecd.cn-shanghai endpoint），与 AppstreamClient 不同
2. **API 版本**: 调用 ecd::2020-10-02 版本的匿名 API
3. **仅 AuthCode 认证**: 当前仅支持 AuthTypeAuthCode，其他认证类型返回 `errNotImplemented`
4. **类型转换**: Router 层负责将 CloudAPI 响应转换为 model 层的公开类型

# CreditService 服务文档

## 文件概述

**对应源文件**: `wuying-sdk-go/internal/service/credit_service.go`

`credit_service.go` 实现了 `CreditService` 结构体，提供积分（Credit）相关的业务逻辑层。它封装了重试机制和错误分类，委托给 `CreditRouter` 执行实际的 API 调用。

**文件路径**: `internal/service/credit_service.go`

---

## 结构体定义

```go
type CreditService struct {
    container    interfaces.Container
    retryer      *Retryer
    errorHandler *ErrorHandler
    logger       *slog.Logger
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| container | interfaces.Container | 依赖注入容器 |
| retryer | *Retryer | 重试器（指数退避） |
| errorHandler | *ErrorHandler | 错误分类处理器 |
| logger | *slog.Logger | 日志记录器（module: "credit-service"） |

### NewCreditService()

```go
func NewCreditService(c interfaces.Container) *CreditService
```

**功能描述**: 创建新的 CreditService 实例。从配置中读取 MaxRetries、RetryBaseDelay、RetryMaxDelay 初始化重试器。

---

## 方法说明

### DescribeCreditPackageAgents()

```go
func (s *CreditService) DescribeCreditPackageAgents(ctx context.Context, agentType string, agentIds []string, fillAgent bool) ([]*model.CreditPackageAgent, error)
```

**功能描述**: 查询积分包绑定的 Agent 列表，带重试支持。

**关键流程**:

1. 通过 `retryer.Do()` 包裹调用
2. 内部调用 `container.CreditRouter().DescribeCreditPackageAgents()`
3. 错误通过 `errorHandler.Classify()` 分类（决定是否重试）
4. 失败时记录 Debug 日志

---

### DescribeCreditUsageInfo()

```go
func (s *CreditService) DescribeCreditUsageInfo(ctx context.Context, req *model.DescribeCreditUsageInfoRequest) (*model.CreditUsageInfo, error)
```

**功能描述**: 查询积分使用信息，带重试支持。

**关键流程**:

1. 通过 `retryer.Do()` 包裹调用
2. 内部调用 `container.CreditRouter().DescribeCreditUsageInfo()`
3. 错误通过 `errorHandler.Classify()` 分类
4. 失败时记录 Debug 日志

---

## 注意事项

1. **重试机制**: 所有方法都通过 Retryer 包裹，支持指数退避重试
2. **错误分类**: ErrorHandler 决定哪些错误可重试（如网络超时），哪些不可重试（如参数错误）
3. **日志记录**: 操作失败时记录 Debug 级别日志，包含操作名称和错误信息

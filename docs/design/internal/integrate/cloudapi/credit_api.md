# Credit CloudAPI 文档

## 文件概述

**对应源文件**: `wuying-sdk-go/internal/integrate/cloudapi/credit_api.go`

`credit_api.go` 实现了积分（Credit）相关的 CloudAPI 调用，通过 `AnonymousClient` 发起匿名 RPC 请求。

**文件路径**: `internal/integrate/cloudapi/credit_api.go`

---

## 方法说明

### AnonymousDescribeCreditPackageAgents()

```go
func (c *AnonymousClient) AnonymousDescribeCreditPackageAgents(ctx context.Context, req *DescribeCreditPackageAgentsReq) (*DescribeCreditPackageAgentsResp, error)
```

**功能描述**: 调用 `AnonymousDescribeCreditPackageAgents` API（ecd::2020-10-02），查询积分包绑定的 Agent 列表。

**请求参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| LoginToken | string | 是 | 登录令牌 |
| SessionId | string | 是 | 会话 ID |
| LoginRegionId | string | 否 | 登录区域 ID |
| AgentType | string | 否 | Agent 类型过滤 |
| AgentIds | []string | 否 | Agent ID 列表（使用 `AgentIds.N` 格式序列化） |
| FillAgent | bool | 否 | 是否填充 Agent 详情 |

**关键流程**:

1. 构建参数 map（必填参数校验）
2. 调用 `doAnonymousRPC("AnonymousDescribeCreditPackageAgents", "2020-10-02", params)`
3. JSON 反序列化响应为 `DescribeCreditPackageAgentsResp`

---

### AnonymousDescribeCreditUsageInfo()

```go
func (c *AnonymousClient) AnonymousDescribeCreditUsageInfo(ctx context.Context, req *DescribeCreditUsageInfoReq) (*DescribeCreditUsageInfoResp, error)
```

**功能描述**: 调用 `AnonymousDescribeCreditUsageInfo` API（ecd::2020-10-02），查询积分使用信息。

**请求参数**:

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| LoginToken | string | 是 | 登录令牌 |
| SessionId | string | 是 | 会话 ID |
| LoginRegionId | string | 否 | 登录区域 ID |
| UsageType | string | 否 | 使用类型过滤 |
| InstanceIds | []string | 否 | 实例 ID 列表（由 Manager 层的 AgentIds 映射而来） |
| FillInstance | bool | 否 | 是否填充实例详情（由 Manager 层的 FillAgent 映射而来） |

**关键流程**:

1. 构建参数 map（必填参数校验）
2. 数组参数使用 `Xxx.N` 格式（从 1 开始）
3. 调用 `doAnonymousRPC("AnonymousDescribeCreditUsageInfo", "2020-10-02", params)`
4. JSON 反序列化响应为 `DescribeCreditUsageInfoResp`

---

## 注意事项

1. **匿名客户端**: 使用 `AnonymousClient` 发起请求，无需 AK/SK 签名
2. **API 版本**: ecd::2020-10-02
3. **SalesClient endpoint**: 这些 API 通过 SalesClient（ecd.cn-shanghai.aliyuncs.com）调用
4. **数组序列化**: 使用阿里云 POP 协议的 `Xxx.N` 格式（从 1 开始）
5. **错误包装**: 使用 `wrapAPIError` 和 `wrapDecodeError` 统一包装错误

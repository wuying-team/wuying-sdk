# pop_signer.go - POP RPC 签名算法

## 文件概述

本文件实现了阿里云 POP（Platform Open Platform）RPC V1 签名算法所需的工具函数和签名逻辑。POP 签名是阿里云 OpenAPI 的标准签名方式，用于验证请求的合法性和完整性。

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/pop_signer.go`

**所属包**: `cloudapi`

---

## 工具函数

### UUIDv4

```go
func UUIDv4() string
```

**功能**: 使用 `crypto/rand` 生成 UUID v4 格式的随机字符串，用于 `SignatureNonce` 参数。

**返回值**: `string` — UUID v4 字符串，格式如 `550e8400-e29b-41d4-a716-446655440000`

**算法**:
```
1. 生成 16 字节的随机数
2. 设置第 7 字节高 4 位为 0100 (version 4)
3. 设置第 9 字节高 2 位为 10 (variant 10)
4. 格式化为 8-4-4-4-12 的十六进制字符串
```

**示例输出**: `a3f1b2c4-d5e6-4789-a012-3456789abcde`

---

### CurrentTimestamp

```go
func CurrentTimestamp() string
```

**功能**: 获取当前 UTC 时间，格式化为阿里云 POP API 要求的时间戳格式。

**返回值**: `string` — 格式为 `2006-01-02T15:04:05Z` 的 UTC 时间字符串

**示例输出**: `2024-01-15T08:30:45Z`

---

### EncodeParams

```go
func EncodeParams(params map[string]string) string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `params` | `map[string]string` | 需要编码的参数映射 |

**返回值**: `string` — URL 查询字符串格式（`key1=value1&key2=value2&...`）

**功能**: 将参数映射编码为 URL 查询字符串，key 按字母顺序排序，value 进行 URL 编码。适用于 POST 请求体。

**注意**: 使用 `url.QueryEscape` 进行标准 URL 编码。

---

### percentEncode

```go
func percentEncode(s string) string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `s` | `string` | 需要编码的字符串 |

**返回值**: `string` — 按阿里云 POP 规范编码后的字符串

**功能**: 按阿里云 POP API 规范进行百分号编码。与标准 URL 编码的区别：

| 字符 | 标准 URL 编码 | POP percentEncode |
|------|--------------|-------------------|
| 空格 | `+` | `%20` |
| `*` | `*` | `%2A` |
| `~` | `%7E` | `~` |

---

### PopCommonParams

```go
func PopCommonParams(accessKeyID, action, version string) map[string]string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `accessKeyID` | `string` | AccessKey ID |
| `action` | `string` | API 操作名称 |
| `version` | `string` | API 版本号 |

**返回值**: `map[string]string` — 包含所有公共参数的映射

**功能**: 构建阿里云 POP RPC API 的标准公共参数。

**返回的公共参数**:

| 参数名 | 说明 | 示例值 |
|--------|------|--------|
| `Action` | API 操作名称 | `GetAuthCode` |
| `Version` | API 版本 | `2021-02-18` |
| `Format` | 响应格式 | `JSON` |
| `AccessKeyId` | AccessKey ID | `LTAI5t...` |
| `SignatureMethod` | 签名算法 | `HMAC-SHA1` |
| `SignatureVersion` | 签名版本 | `1.0` |
| `SignatureNonce` | 随机数（防重放） | `a3f1b2c4-...` |
| `Timestamp` | 请求时间戳 | `2024-01-15T08:30:45Z` |

---

### SignRPC

```go
func SignRPC(method string, params map[string]string, accessKeySecret string) string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `method` | `string` | HTTP 方法（如 `POST`、`GET`） |
| `params` | `map[string]string` | 所有请求参数（公共参数 + 业务参数） |
| `accessKeySecret` | `string` | AccessKey Secret |

**返回值**: `string` — Base64 编码的 HMAC-SHA1 签名字符串

**功能**: 计算阿里云 POP RPC V1 签名。这是本文件最核心的函数。

---

### buildCanonicalQueryString

```go
func buildCanonicalQueryString(params map[string]string) string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `params` | `map[string]string` | 请求参数映射 |

**返回值**: `string` — 规范化查询字符串

**功能**: 构建用于签名的规范化查询字符串。参数按 key 字母排序，每个 key 和 value 都经过 `percentEncode` 编码。

---

### BuildRPCURL

```go
func BuildRPCURL(endpoint, method string, params map[string]string, accessKeySecret string) string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `endpoint` | `string` | API 端点 URL |
| `method` | `string` | HTTP 方法 |
| `params` | `map[string]string` | 请求参数（不含签名） |
| `accessKeySecret` | `string` | AccessKey Secret |

**返回值**: `string` — 完整的带签名的请求 URL

**功能**: 构建完整的请求 URL（含签名的查询参数）。主要用于 GET 请求场景（本 SDK 主要使用 POST 请求，此函数为辅助函数）。

---

## 签名算法详细流程

### POP V1 签名完整步骤

```
输入: HTTP Method, 参数 map, AccessKeySecret

┌─────────────────────────────────────────────────────────────────┐
│ Step 1: 规范化参数                                               │
│   1.1 将所有参数按 key 的字母顺序排序                             │
│   1.2 对每个 key 和 value 执行 percentEncode 编码                │
│   1.3 拼接为 canonicalQueryString:                               │
│        "AccessKeyId%3DLTAIxxx&Action%3DGetAuthCode&..."          │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ Step 2: 构造待签名字符串 (StringToSign)                           │
│                                                                  │
│   StringToSign =                                                 │
│     HTTPMethod + "&" +                                           │
│     percentEncode("/") + "&" +                                   │
│     percentEncode(canonicalQueryString)                          │
│                                                                  │
│   示例:                                                          │
│   "POST&%2F&AccessKeyId%253DLTAIxxx%26Action%253DGetAuthCode..."  │
│                                                                  │
│   注意: percentEncode("/") = "%2F"                              │
│        canonicalQueryString 需要二次编码                          │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ Step 3: 计算 HMAC-SHA1 签名                                       │
│                                                                  │
│   signingKey = AccessKeySecret + "&"                             │
│   signature = Base64(HMAC-SHA1(signingKey, StringToSign))        │
│                                                                  │
│   注意: signingKey 末尾追加了一个 "&" 字符                        │
│         (即使 AccessKeySecret 本身以 & 结尾，也要再追加一个)        │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│ Step 4: 将签名添加到请求参数中                                     │
│                                                                  │
│   params["Signature"] = signature                                │
│                                                                  │
│   然后构建最终的 HTTP 请求                                        │
└─────────────────────────────────────────────────────────────────┘
```

### percentEncode 编码规则

```
输入字符串 s
  │
  ▼
url.QueryEscape(s)
  │
  ├── "+"  → "%20"   (空格编码为 %20 而不是 +)
  ├── "*"  → "%2A"   (* 需要编码)
  └── "%7E" → "~"    (~ 不需要编码)
  │
  ▼
输出编码后的字符串
```

---

## 伪代码示例

### 手动计算签名

```go
// 1. 构建参数
params := map[string]string{
    "Action":           "GetAuthCode",
    "Version":          "2021-02-18",
    "Format":           "JSON",
    "AccessKeyId":      "test-ak-id",
    "SignatureMethod":  "HMAC-SHA1",
    "SignatureVersion": "1.0",
    "SignatureNonce":   cloudapi.UUIDv4(),
    "Timestamp":        cloudapi.CurrentTimestamp(),
    "EndUserId":        "user_123",
}

// 2. 计算签名
accessKeySecret := "test-secret-key"
signature := cloudapi.SignRPC("POST", params, accessKeySecret)

// 3. 添加签名到参数
params["Signature"] = signature

// 4. 编码为 form 数据
formData := cloudapi.EncodeParams(params)
fmt.Println(formData)
// 输出: AccessKeyId=test-ak-id&Action=GetAuthCode&EndUserId=user_123&Format=JSON&...&Signature=xxxxx
```

### 构建完整请求 URL (GET 方式)

```go
params := map[string]string{
    "Action":    "DescribeRegions",
    "Version":   "2021-02-18",
    "Format":    "JSON",
    "AccessKeyId": "test-ak-id",
}

url := cloudapi.BuildRPCURL(
    "https://appstream-center.aliyuncs.com",
    "GET",
    params,
    "test-secret-key",
)

fmt.Println(url)
// 输出: https://appstream-center.aliyuncs.com/?AccessKeyId=...&Signature=...
```

### 生成 UUID 和时间戳

```go
// 生成唯一请求 ID
nonce := cloudapi.UUIDv4()
// 例如: "550e8400-e29b-41d4-a716-446655440000"

// 生成当前时间戳
timestamp := cloudapi.CurrentTimestamp()
// 例如: "2024-01-15T08:30:45Z"
```

---

## 注意事项

1. **SigningKey 的 "&" 后缀**: HMAC 计算的 key 是 `AccessKeySecret + "&"`。即使 `AccessKeySecret` 本身以 `&` 结尾，也必须再追加一个 `&`。这是阿里云 POP 签名的标准约定，如果缺少会导致签名验证失败。

2. **二次编码**: 在构造 `StringToSign` 时，`canonicalQueryString` 需要经过 `percentEncode` 二次编码。这是因为 `canonicalQueryString` 中已经包含了一次 `percentEncode` 编码的结果（如 `%3D`），二次编码后变为 `%253D`。

3. **参数排序**: 签名计算要求所有参数必须按 key 的字母顺序（ASCII 升序）排列。不同排序会导致签名不同，从而验证失败。

4. **空值处理**: 如果参数 value 为空字符串，仍然需要包含在签名计算中（`key=` 形式）。

5. **Nonce 唯一性**: `SignatureNonce` 必须在每次请求时唯一，用于防止重放攻击。本实现使用 UUID v4 保证唯一性。

6. **时间窗口**: `Timestamp` 与服务端时间差不能超过 15 分钟，否则请求会被拒绝。建议确保服务器时间同步。

7. **特殊字符编码**: `percentEncode` 函数处理了三个与标准 URL 编码不同的特殊情况：
   - 空格编码为 `%20` 而非 `+`
   - `*` 编码为 `%2A`
   - `~` 不编码（保持原样）

8. **BuildRPCURL 用途**: 该函数返回带签名的完整 URL，适用于 GET 请求。本 SDK 的 `Client` 和 `AnonymousClient` 使用 POST 请求，不直接使用此函数，而是使用 `SignRPC` + `EncodeParams` 的组合。

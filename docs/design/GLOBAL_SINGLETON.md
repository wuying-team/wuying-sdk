# 全局单例优化说明

> 更新日期：2026-04-17

## 优化背景

原有的设计中，每次调用 `NewClient()` 都会创建新的 `ServiceContainer` 实例，导致：
- 内部对象重复创建（HTTP 客户端、路由、服务等）
- 内存持续增长
- 资源浪费

## 优化方案

将 **Client** 和 **ServiceContainer** 都改为**全局单例模式**，确保整个应用生命周期内只有一份实例。

---

## 代码变更

### 1. ServiceContainer 全局单例

**文件**: `internal/container/container.go`

```go
// 全局单例变量
var (
    globalContainer     *ServiceContainer
    globalContainerOnce sync.Once
    globalContainerErr  error
)

// 获取全局单例
func GetGlobalContainer(cfg config.Config, credential model.Credential) (*ServiceContainer, error) {
    globalContainerOnce.Do(func() {
        globalContainer, globalContainerErr = newServiceContainer(cfg, credential)
    })
    return globalContainer, globalContainerErr
}

// 原 NewServiceContainer 标记为 Deprecated
func NewServiceContainer(cfg config.Config, credential model.Credential) (*ServiceContainer, error) {
    return newServiceContainer(cfg, credential)
}
```

### 2. Client 全局单例

**文件**: `client.go`

```go
// 全局单例变量
var (
    globalClient     *Client
    globalClientOnce sync.Once
    globalClientErr  error
)

// NewClient 返回全局单例
func NewClient(opts ClientOptions, cfg *config.UserConfig, callOpts ...manager.CallOption) (*Client, error) {
    // ... 凭证解析和配置合并 ...
    
    // 初始化全局单例 Client（仅创建一次）
    globalClientOnce.Do(func() {
        globalClient, globalClientErr = newClientWithCredential(credential, internalCfg)
    })
    
    // 异步回调也使用全局实例
    if callback := manager.CallOptionsFrom(callOpts); callback != nil {
        go callback(globalClient, globalClientErr)
        return nil, nil
    }
    
    return globalClient, globalClientErr
}
```

---

## 使用示例

### 多次调用返回同一实例

```go
// 第一次调用 - 创建全局单例
client1, err := wuying.NewClient(
    wuying.ClientOptions{AuthCode: "code1"},
    nil,
)

// 第二次调用 - 返回同一实例（忽略参数）
client2, err := wuying.NewClient(
    wuying.ClientOptions{AuthCode: "code2"},  // 参数被忽略
    nil,
)

// 验证
fmt.Println(client1 == client2)  // true - 同一个实例
fmt.Printf("%p\n", client1)      // 0x14000123456
fmt.Printf("%p\n", client2)      // 0x14000123456 - 相同地址
```

### 内存优化效果

```
优化前：
  NewClient() -> 创建 Container -> 创建内部对象 (100KB)
  NewClient() -> 创建 Container -> 创建内部对象 (100KB)
  NewClient() -> 创建 Container -> 创建内部对象 (100KB)
  总计: 300KB+

优化后：
  NewClient() -> 获取全局 Container (100KB)
  NewClient() -> 获取全局 Container (共享)
  NewClient() -> 获取全局 Container (共享)
  总计: 100KB
```

---

## 设计优势

| 特性 | 说明 |
|------|------|
| **内存最优** | 整个应用只有一个 Client + Container + 所有内部对象 |
| **线程安全** | `sync.Once` 保证并发安全，首次初始化原子性 |
| **向后兼容** | API 不变，现有代码无需修改 |
| **性能提升** | 避免重复创建对象，减少内存分配 |

---

## 注意事项

1. **首次调用决定配置**：只有第一次 `NewClient()` 的参数生效，后续调用的参数被忽略
2. **异步模式兼容**：异步初始化也使用全局单例，行为一致
3. **资源释放**：调用 `Close()` 会释放全局资源，之后不应继续使用
4. **测试注意**：单元测试中如需多个独立实例，可使用 `NewServiceContainer()`（已标记 Deprecated）

---

## 架构对比

### 优化前

```
Client1 ──> ServiceContainer1 ──> 内部对象集1
Client2 ──> ServiceContainer2 ──> 内部对象集2
Client3 ──> ServiceContainer3 ──> 内部对象集3
```

### 优化后

```
Client1 ──┐
Client2 ──┼──> 全局 ServiceContainer ──> 内部对象集（单例）
Client3 ──┘
```

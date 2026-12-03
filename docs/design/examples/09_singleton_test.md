# 09_singleton_test - 全局单例测试

## 测试目的

验证 Wuying SDK 的全局单例行为：
1. 多次调用 `NewClient()` 返回同一个实例
2. 并发调用 `NewClient()` 的线程安全性
3. 异步模式也返回全局单例
4. 内存优化效果

## 运行方式

```bash
# 使用真实 AuthCode（可选）
export WUYING_AUTH_CODE="your_auth_code"

# 运行测试
cd wuying-sdk-go
go run examples/09_singleton_test/main.go
```

## 测试场景

### Test 1: 多次调用返回同一实例

```go
client1, _ := wuying.NewClient(wuying.ClientOptions{AuthCode: "code1"}, nil)
client2, _ := wuying.NewClient(wuying.ClientOptions{AuthCode: "code2"}, nil)

// 验证
fmt.Println(client1 == client2)  // true - 同一个实例
```

### Test 2: 并发调用线程安全

10 个 goroutine 同时调用 `NewClient()`，验证：
- 所有 goroutine 都获得同一个实例
- 没有竞态条件
- `sync.Once` 保证只初始化一次

### Test 3: 异步模式返回单例

验证异步模式下的回调也收到全局单例：

```go
wuying.NewClient(
    wuying.ClientOptions{AuthCode: "code"},
    nil,
    manager.WithAsync(func(result interface{}, err error) {
        client := result.(*wuying.Client)
        // client == 全局单例
    }),
)
```

### Test 4: 内存优化

通过 `runtime.MemStats` 监控内存使用：
- 优化前：每次 NewClient 创建新对象，内存持续增长
- 优化后：所有 Client 共享同一实例，内存保持稳定

## 预期输出

```
=== Test 1: Multiple NewClient() returns same instance ===
[Before] Memory: Alloc=1 MB, TotalAlloc=1 MB, Sys=7 MB, NumGC=0
PASS: client1 == client2 (same pointer: 0x14000123456)

=== Test 2: Concurrent NewClient() calls (thread safety) ===
PASS: All 10 goroutines got the same instance

=== Test 3: Async mode returns singleton ===
PASS: Async client is same as sync client (0x14000123456)

=== Test 4: Memory optimization ===
[Final] Memory: Alloc=2 MB, TotalAlloc=2 MB, Sys=11 MB, NumGC=0

=== All Tests Completed ===

Summary:
- Client is a global singleton
- ServiceContainer is a global singleton
- All internal objects are shared
- Thread-safe with sync.Once
- Memory optimized - no duplicate objects
```

## 注意事项

1. **首次调用决定配置**：只有第一次 `NewClient()` 的参数生效
2. **错误缓存**：如果首次初始化失败，后续调用返回相同错误
3. **真实 AuthCode**：使用有效的 AuthCode 可以测试完整的初始化流程
4. **占位符测试**：即使 AuthCode 无效，也能验证单例行为（错误缓存机制）

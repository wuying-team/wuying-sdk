> 内部工程说明，不属于客户 API。下面的旧公开入口已移除，仅保留实现与协议背景。

# 群目录分页与元数据对账接入指南 V1

适用范围：统一 Go SDK 新链路。使用根包、config、model 和 Manager；已自行持有 IM Token/Store 的宿主可使用公开 `transport/agmessage`。不要导入 internal 或旧 agent-im-client-go。

## 1 初始化一次并复用 Client

```go
client, err := wuying.NewClient(loginOptions, &config.UserConfig{
    ClientID: "your-product",
    DataPath: sdkOwnedDatabasePath,
    InitialSync: &config.InitialSyncConfig{ReadyGroupLimit: 5},
    Directory: &config.DirectoryConfig{ReconcileIntervalMs: 30 * 60 * 1000},
})
if err != nil { return err }
defer client.Close()

conversations, err := client.BuildConversationManager(ctx)
if err != nil { return err }
```

示例中的 wuying、config、model 分别来自 `github.com/aliyun/wuying-sdk-go` 根包及对应子包。登录参数沿用现有流程，不在目录参数中传 Token 或 OwnerUserID。

Directory 缺省或 ReconcileIntervalMs 为零时使用 30 分钟；负数拒绝，零不表示关闭。该配置通过可选 DirectoryPolicy 读取，没有向既有 config.Config 增加必选方法。消息补拉和心跳周期不变。

热点五群继续预加载，首个完整接收并应用的群让消息链路 Ready，其他热点逐群完成。目录查询和后台对账不作为 Ready 前置条件。

## 2 查询一页或按会话过滤

```go
page, err := conversations.ListGroups(ctx, model.GroupDirectoryQuery{
    Limit: 50,
    Cursor: savedCursor, // 首次为空；业务翻页时再调用
})
if err != nil { return err }

filtered, err := conversations.ListGroups(ctx, model.GroupDirectoryQuery{
    RuntimeID: selectedRuntimeID,
    ConversationID: agConversationID,
    Limit: 50,
    Cursor: filteredCursor,
})
if err != nil { return err }
```

返回 `Groups / NextCursor / HasMore`。默认50、最大200；空页也可能 HasMore=true。不要在默认初始化中循环取完全部页，不能用返回条数判断是否结束。

无过滤时查询本人可见的新链路目录；按 AG 会话 ID 或建群实例过滤时必须有 Runtime 范围。ConversationID 是 AG 建群时绑定的原始 ID，不是 IM 的 agc_ ID，不能从任意业务子会话 ID 猜测根群。服务端先筛选再形成结果页；缺少完整建群实例 ID 时有界扫描，因此可能需要多页，或匹配多个群。

查询是只读元数据，不建群、不改成员、不下载历史。原 ListConversations 仍是本地业务视图，搜索/归档等语义没有改变。ListGroupSyncStates 只返回已知状态，不表示完整远端目录。

结果包含 GroupID、原始 ConversationID、ConversationIDIm、ControllerUserID、成员代际等。RuntimeID 仅在请求明确指定或已有授权目录中能唯一关联时提供；为空时不要选择第一台机器作为替代。

## 3 显式同步已选群

```go
if len(filtered.Groups) > 0 {
    chosen := filtered.Groups[0] // 由业务实际选择，不代表跨页已证明唯一
    state, err := conversations.SyncGroup(ctx, model.GroupRef{
        RuntimeID: selectedRuntimeID,
        GroupID: chosen.GroupID,
    })
    if err != nil { return err }
    // state.State == "ready" 表示本轮固定目标连续接收且应用完成。
    _ = state
}
```

SDK核实群属于指定Runtime，不能使用另一台AG的上下文。单群业务同步保留Runtime授权和处理器准备；纯目录查询不打开AG业务会话。

SyncConversation 保留，但改为按 AG 范围有界定位：多匹配报 CONFLICT，预算耗尽报 SYNC_NOT_READY，不会把未扫完当作唯一或 NOT_FOUND。已经拿到 GroupID 时优先 SyncGroup。

## 4 Token 宿主的低层入口

公开 `transport/agmessage.Client` 提供：

```go
page, err := transportClient.ListVirtualGroupsV1(ctx,
    controllerUserID, controllerClientInstanceID, agConversationID, cursor, 50)
batch, err := transportClient.GetVirtualGroupsV1(ctx, groupIDs) // 1..50个不同群
```

无过滤三个字符串均为空；AG会话过滤必须指定controllerUserID。此处的 controllerClientInstanceID 是 AG 建群实例，不是 Web 自己的 ClientInstanceID。无完整实例采用方案A有界扫描，完整绑定可点查。业务通常使用上层 Manager，由它解析 Runtime。

低层配置使用 `Config.DirectoryReconcileInterval`，单位 time.Duration；缺省30分钟。未提供目录持久化能力的自定义 Store 只有进程内恢复；接收型宿主须实现可选 `DirectoryStateStore`，一次保存完整检查点，并对账号及接收Client隔离。默认根SDK的本地State已实现。原 MessageStateStore 必选接口没有扩展。

只发布模式不启动目录扫描和对账，因此 AG 仅发布的已有接入不需要为本功能修改 Outbox 或增加目录 Store。不要让多个进程共用同一个未隔离的本地数据库。

## 5 恢复语义与发布范围

- 成员提示先批量权威核实；旧代际通知不能清理新成员状态。
- 可靠登记未完成任务后再推进变化游标，Ready或权威撤销后清理登记；已完成代际防止重启误激活旧群。
- 低频元数据对账只拉元数据；超过20页可以分片继续，不伪装完成。游标失效触发恢复，失败退避，不阻断已激活群收发。
- Redis变化记录默认7天窗口、7天空闲TTL、每用户10000条；记录是尽力写入，遗漏由对账补发现，不保证网络故障期间固定时间内恢复。
- 热点维护、消息accepted确认、seq、历史顺序、普通IM和中继协议不变。AG发布代码不在本轮范围。

IM须先部署三个v1管理操作，再升级SDK。旧SDK仍能调用原接口，但仍可能完整枚举目录。真实OTS、Redis Cluster Proxy、多Pod及消息延迟须另做环境验证；本地测试通过不是预发性能结论。

## 6 后台调度与慢查询隔离

后台全量元数据对账等热点群全部补齐再扫描，不改变首群Ready。后台目录扫描、增量与批量复核采用50条小页、最多1个后台请求在途、前一请求完成后至少250ms再请求。业务发送/历史/管理请求在途时让行，单次最多5秒后允许一页，防止后台永久饥饿；关闭或断线取消等待。用户主动ListGroups不受后台节流，公开分页上限仍200。只发布模式不新增后台任务。

实时 `group_changed` 通知不属于上述低频后台任务：由现有单个通知worker异步合并、批量权威核验，不等待250ms/5秒后台让行。确认成员身份后才登记并启动该群消息同步；不等待其余热点群，也不改变首群Ready条件。每批最多50条，沿用256条通知队列，不为每条通知创建协程。网关满额或临时核验失败时保留当前批次，从100ms指数退避至最多5秒重试；等待期间不阻塞消息worker，断线/关闭取消。该退避只发生在真实错误之后，不是正常通知的固定等待。断线及队列溢出的漏通知仍由已有增量/低频对账补发现。

需要同时部署Gateway新目录隔离：仅三个新目录call异步有界执行，每会话1个、每Server32个，RPC截止5秒；满额返回可重试OVERLOADED。主动翻页不要同时洪泛请求。旧管理、消息发送和历史接口处理方式不变。WS仍共用带宽与写队列，隔离解决慢目录RPC阻塞读循环，不承诺负载下零延迟影响。

> 内部工程说明，不属于客户 API。下面的旧公开入口已移除，仅保留实现与协议背景。

# 群目录分页与元数据对账接入指南 V1

适用范围：新链路虚拟群，统一 Node/Web SDK 根入口。IM 必须先部署 `list_virtual_groups_v1`、`get_virtual_groups_v1`、`list_group_changes_v1`；本指南不代表目标环境已部署。

## 1 初始化

```ts
import { Client } from '@wuying-team/wuying-sdk';

// authCode 由现有登录流程提供；不要写进源码、日志或群查询参数。
const client = new Client({ authCode }, {
  clientId: 'your-product',
  initialSync: { readyGroupLimit: 5 },
  directory: { reconcileIntervalMs: 30 * 60 * 1000 },
});
const conversations = await client.buildConversationManager({});
```

`directory.reconcileIntervalMs` 缺省为 30 分钟，必须是正安全整数。它控制低频完整元数据对账，不控制消息补拉、心跳或热点同步周期；不能用零关闭它。配置会复制，修改原对象不会改变已创建 Client。

继续保持热点五群、首个群完整接收并应用后 Ready，其余热点分别完成。目录未拉完或 Redis 变化记录故障，不作为 Ready 的前置条件。SDK 不因目录查询就下载非热点旧群历史；新入群及已登记的未完成任务另行恢复。

## 2 一次只取一页

```ts
let cursor: string | undefined;

async function loadNextPage() {
  const page = await conversations.listGroups({}, {
    limit: 50,
    cursor,
  });
  cursor = page.nextCursor ?? undefined;
  return page; // groups / nextCursor / hasMore
}
```

业务真正翻页时再调用，不要在初始化中用 while 循环把所有页取完。默认每页 50，最多 200；服务端存在过滤、扫描和字节预算，返回数可以小于 limit，甚至是空数组但 `hasMore=true`。是否结束只能看 hasMore。

结果是群元数据，不是业务消息，也不表示该群数据已可用。条目含 `groupId`、AG `conversationId`、IM `conversationIdIm`、`controllerUserId`、群名称、成员代际和加入时间等。SDK能在已授权 Runtime 目录中唯一关联时补充 `runtimeId`；缺失时不能猜测另一台 AG。

`listConversations` 仍是本地业务会话视图，搜索、归档、置顶规则没有改。`listConversationGroups` 是业务侧栏分组，也不是远端 IM 群目录。需要服务器分页时使用这里的 `listGroups`。

## 3 按 AG 会话 ID 过滤分页

```ts
const page = await conversations.listGroups({}, {
  runtimeId: selectedRuntimeId,
  conversationId: agConversationId,
  limit: 50,
  cursor: previousCursor, // 首次省略；换过滤条件后重置
});
```

- conversationId 是 AG 建群时绑定的原始会话 ID，不是 `agc_…` 或 `agv_…`。IM 不解析消息正文来反推子会话与根会话的关系。
- 按会话 ID 过滤必须有 runtimeId 范围；不能跨设备猜测。
- 相同业务会话 ID 在不同 AG 安装实例下可能对应多个群。没有完整建群实例上下文时，服务端有界扫描本人目录；可能需要翻多页。
- 用户、Runtime、会话过滤条件改变后，丢弃旧 cursor。cursor 是不透明值，不解析、不手工拼接。
- 查询不会创建群、加成员、推进消息 seq，也不会根据当前页缺项判退群。

## 4 打开单个群

```ts
const selected = page.groups[0]; // 先由业务确认本页非空并完成选择
const runtimeId = selected.runtimeId ?? selectedRuntimeId;
const state = await conversations.syncGroup({}, {
  runtimeId,
  groupId: selected.groupId,
});
// state.state === 'ready' 才表示本轮固定目标已完整接收和应用。
```

SDK 会验证 groupId 属于指定 Runtime 的 AG。不能给另一台机器的上下文。单群业务同步保留原 Runtime 授权准备；纯目录查询不要求 AG 在线。

原 `syncConversation` 仍可用，但现在按 Runtime 和 AG 会话 ID 有界定位，不再先拉完整群目录：多匹配报 CONFLICT，未查完不能证明唯一时报 SYNC_NOT_READY，只有范围查完且没有匹配才报 NOT_FOUND。已从分页得到 groupId 时优先使用 syncGroup。

`listGroupSyncStates` 返回当前已知的同步状态，不代表远端完整目录，也不再隐式刷新所有群。状态订阅、单群完整应用边界、已激活群实时收发和补洞规则保持。

## 5 后台恢复与异常

- 在线成员通知先权威复核；Redis短期变更记录用于断线补发现。记录是尽力写入，不是审计日志。
- 默认低频元数据对账带错峰、合并与退避；只扫描元数据，不自动把所有旧群拉成历史消息。
- 游标过期、epoch变化触发后台重建；Redis不可用时仍可扫描元数据，但不伪装增量连续。
- 默认 IndexedDB 保存目录游标、未完成登记和已完成成员代际。活跃 Client 的运行检查点隔离；新实例可恢复账号最近检查点和未完成任务。它们不参与 IM 群 ID 或 clientInstanceId 生成。
- 共享账号缓存不等于共享服务器消费组，不会删除其他设备未读取的 Redis 变化。
- 自定义 Store 需提供可选目录持久化能力并正确隔离 Client；缺失时只有进程内恢复，不承诺跨重启完整性。
- 首次安装已有群不会全部当作新入群。消息主体依然按照既有 received/applied 游标顺序处理。

目录错误不等于消息已丢失或全局连接断开；看对应 API 错误、连接状态和单群状态，不能据此重发所有业务消息。退出时调用 `await client.close()`；不要为每次翻页重建 Client。

## 6 发布与验收

### 后台调度与慢查询隔离

后台全量元数据对账等热点群全部补齐再扫描，不改变首群Ready。后台目录扫描、增量与批量复核采用50条小页、最多1个后台请求在途、前一请求完成后至少250ms再请求。业务发送/历史/管理请求在途时让行，单次最多5秒后允许一页，防止后台永久饥饿；关闭或断线取消等待。业务主动listGroups不受后台节流，公开分页上限仍200。

需要同时部署Gateway新目录隔离：仅三个新目录call异步有界执行，每会话1个、每Server32个，RPC截止5秒；满额返回可重试OVERLOADED。主动翻页不要同时洪泛请求。旧管理、消息发送和历史接口处理方式不变。WS仍共用带宽与写队列，隔离解决慢目录RPC阻塞读循环，不承诺负载下零延迟影响。

先完成 IM 模块滚动发布，再升级 SDK。旧 SDK 调用旧接口仍保持原语义，但不会自动获得按需目录优化。本轮不修改 AG 发布逻辑、不新增表/索引/Kafka 资源。

本地门禁覆盖分页、空页续拉、断线恢复、跨标签页检查点、热点 Ready 和消息回归。真实 OTS/Redis Cluster Proxy、共享资源压力及预发消息 P95/P99，须在目标环境另行验证，不能用模拟器耗时代替。

> 内部工程说明，不属于客户 API。下面的旧公开入口已移除，仅保留实现与协议背景。

> 当前定位：SDK 内部协议维护参考，不是公开接入指南。JS 只支持包根入口；原 `/ag-message`、`/relay`、`/mindcenter` 子路径已移除。低层示例需使用仓库源码和 tsx/Vite，不能用于 npm 制品。公开接入见 [SDK 目录与导出](../../../../../docs/SDK-目录与导出.md)。下文旧发布说明仅作历史记录。

# AG 虚拟群消息接入指南（Web / Node SDK 包）

## 2026-10-16 可选流式传输（本地实现，尚未预发验收）

对外接入以 [流式消息接入指南 v1](../../../../../docs/流式消息接入指南-v1.md) 为准；本文下方保留的底层 Client 示例不是包根 API。

本节描述新能力，不改变下方原durable接入要求。普通transient无历史；只有显式协商 `streamMode=replay_v1` 的 `transient+stream` 才使用独立Kafka与Redis Stream短期缓存。不引入IM原生SDK。

公开根Client在原初始化配置中增加 `streaming: { enabled: true }`（默认关闭），然后注册：

```ts
const stop = client.subscribeStreamEvents((event) => {
  // packet事件中的data原样交付；lifecycle事件须检查截断/清理/无保留证据。
  // 不把结束或socket写入解释为业务处理成功，也不从这里推进durable游标。
  consumeOpaqueStreamEvent(event);
});
// 不再使用时 stop(); 原业务 SendMessageStream 接口语义不变。
```

`StreamEvent`、`StreamDeliveryPacket`、`StreamLifecycleStatus` 已从包根导出。也可用 `streaming.onEvent` 配置回调。多订阅者异常隔离；回调必须快速返回，不能阻塞接收循环。未启用时不协商新能力。

底层消息Client的维护接口可用 `publish({groupId,deliveryClass:'transient',stream:{id,phase},data})` 或 `publishStream({groupId,streamId,phase,data})`。**不新增npm低层子入口，根Client没有新通用业务发布API**；AG宿主发布使用Go `transport/agmessage`，本轮未改AG。

- 调用方只提供流ID、start/delta/end及data；SDK冻结内部序号和包时间，unknown重试必须复用ID/正文/元数据。不能在未知结果后换ID继续发送，end不能越过未确认包。
- `data`仍为带非空type的JSON对象，最大32KiB；SDK不解释业务字段。accepted表示IM入口Kafka已接手，流式不写OTS，顶层seq为null；不能要求persisted=true。
- 每流Redis最多保留2000包／8MiB，空闲TTL1小时，读取/重复包不续期。这是保留窗口，不限制整个流累计发送量。end在线排空后可能立即清理；失败/无人在线保留至TTL。
- 同一Client的已跟踪流发生缺口或重连时自动有限补拉。截断先显式通知，再尝试保留尾部；closed/not_found不冒充完整恢复。新Client没有旧流内存游标，不主动枚举所有旧流，不能假设冷启动完整恢复流式过程。
- 查询结果的 `status=closed` 只代表服务端不再生产；SDK 会继续补到已知 `maxSeq`，连续交付完成后才发出接收侧 `closed` 事件。即使缺失尾包、乱序缓冲为空，也不能提前结束；短期重试用尽会明确报错，同一 Client 重连可再补拉。`truncated/not_found` 仍明确表示回放窗口不完整或已过期。
- 原durable Inbox和receivedSeq/appliedSeq不变；不因流式激活非热点群、不等流结束才Ready。
- IndexedDB新发送状态store使数据库版本1→2。升级需关闭旧标签页；旧SDK不支持降级打开v2库。禁止用删库解决未知发送状态。本地outbound保留不等于服务器1小时TTL。

上线前必须先发布配套IM、显式创建独立资源并启用，再升级接收SDK和AG发送接线。真实Kafka、Redis Cluster、多Pod、浏览器业务UI及性能验证尚未完成；本地测试不代表已上线。

旧私有包 `@wuying/agent-im-v2` 已退役并从仓库移除；不要使用旧文档中的 `/agent/v2/**` 接口、独立 V2 Client 或旧本地 relay 示例。以下为当前有效入口。

面向业务页面的新入口接入，请阅读 [MindCenter Web SDK 新增接口使用指南](../../../../../docs/MindCenter-WebSDK-新增接口使用指南.md)，包含当前签名、示例和能力边界。

公开应用使用包根 `@wuying-team/wuying-sdk` 的 Client/Manager；下面的底层Client描述仅作内部协议维护参考。它是新中继与虚拟群消息的**唯一业务 Client**：内部维护 `relay/v1` 与 `agmsg/v1` 两条独立长连接，对外同时提供中继控制方法与群消息方法。不创建普通 IM Client，不导入旧 OpenIM/WASM 客户端，也不使用旧 Agent IM V2 API。包名含 NodeJS，但本入口的生产存储依赖浏览器 IndexedDB；在纯 Node.js 进程中没有默认持久存储，测试时注入的 fake IndexedDB 不可用于生产。

## 连接级 SDK 元数据（2026-10-15）

公共根入口仍使用 `Client.create(options, {clientId: 'your-product'})`；业务不用填写 SDK 版本、构建号或设备指纹。消息和中继两条物理 WebSocket 分别在 hello 中自动携带 `clientInfo={clientId,sdkName,sdkVersion,sdkBuild,os,arch}`。未传/空接入方或通用默认 `sdk-client` 在该元数据中记为 `unknown`，不改变云 API 原有 ClientId。显式接入方限1–128字节可见 ASCII，不含空格或控制符。低层源码客户端可传可选 `clientId`，不要求业务拼接握手。

`sdkVersion` 来源于本 SDK package.json，常规 tsup/Vite 构建自动注入明确的 SDK 仓库提交号（SDK 子目录含修改或未跟踪源码时标记 `-dirty`）；直接运行源码为 `devel` 构建号，归档无 Git 信息、无法确认仓库归属或重命名 fork 为 `unknown`。不能用页面/App 的版本冒充 SDK 版本；SDK 每次正式发行应正确递增包版本并核对实际制品。运行环境仅粗粒度 OS/架构，不采集完整 UA、MAC/IMEI、硬件序列号，不用于生成实例 ID。

`clientInstanceId` 继续使用现有 IndexedDB 稳定实例标识，共享存储的标签页可以共享实例 ID；每条连接的服务端 ID 各自独立，断线重连会变化。新字段不进入 business data、群、Conversation、消息或双游标；IM 只在连接握手保存并记录一次有界日志。用户身份仍由验签 Token 得到。

部署顺序为 IM MsgGateway 在先、SDK 在后。新版 IM 允许旧 SDK 不携带该字段，统一 unknown，welcome 不加新字段；新 SDK 不能直连尚未支持该扩展的旧 IM。接入方、SDK 版本和环境是客户端声明，不是鉴权证明；未来用户级硬限流必须仍以验签身份为准。

## 发送回执：业务只判断 IM 是否接手

`client.publish({deliveryClass:'durable', ...})` 的业务合同与 Go SDK 一致：

| 返回结果 | 业务含义 | 本地待发送记录 |
|---|---|---|
| Promise 成功且 `receipt.state` 为 `'accepted'` 或 `'persisted'` | IM 已确认接手此消息；同 ID 恢复时可能已升级为 `persisted` | 可推进/清除 |
| `PERSISTENCE_UNKNOWN` | 无法证明 IM 是否接手，**不是**确定失败 | 保留原 `clientMessageId` 和原数据，使用 SDK 查询或同 ID 安全重试 |
| 明确拒绝错误 | 本次消息未获受理；按错误码修正身份、成员、参数或容量问题 | 不按成功推进 |

业务发送成功**不要求** `persisted=true` 或 `seq` 非空，也不必了解 IM 内部队列和数据库。`accepted` 不等于对端已收到、已读或业务 handler 已执行；这些结果不能由发送回执推断。`getPublishState` 的 `accepted` 同样表示 IM 已接手；`persisted` 是可选的后续诊断状态，不是推进发送游标的门槛。

若页面或业务模块维护自己的待发送队列，同一逻辑消息只用一个稳定 `clientMessageId`；收到有效 `accepted`（或同 ID 恢复后的 `persisted`）即可完成该队列项。结果未知则保留原 ID/数据，不清除也不换 ID 新发；不必每条消息再轮询内部持久化进度。

## 当前能接什么、不能假设什么

- 当前推荐只用 `durable` 消息；`transient` 暂不交业务使用。2026-10-09 的 SDK 技术探针已在预发验证双向 `accepted` 回执、实时 Push、后续持久化及空缓存历史恢复；这不等同于真实 AG 应用验收或高并发性能验收。
- **一个 AG + 一个用户仍可能落到两个网关。** 接收 SDK 会对断线或漏推做周期补拉，但发送回执本身不表示对端实时收到。每版发布均须以接收端回调重新验收实时投递。
- 预发网关地址：`https://jvs-im-ws-enterprise-test0.wuyinggw.com`。SDK自行连接 `wss://.../agmsg/v1/ws`；业务不拼帧、不调用普通 IM SDK。生产地址由部署方提供。
- 先确认你收到的包制品确实导出了 `@wuying-team/wuying-sdk/ag-message`。本仓库源码与构建产物已有此子入口，但不要假定旧 npm 版本已发布它。**不要从包根入口导入这个功能。**

## 接入前置条件

1. AG/MindCenter 及自然人先通过既有管控体系注册 IM 用户、获取各自 IM token；本 SDK **不提供用户注册/资料更新**。AG 用户 `user.ex.userType` 必须是 `"AI"`，其 `ex.wyId` 指向非 AI 的自然人 `user_id`。`agi-*`/`r-*` 前缀本身都不授予 AG 权限。
2. AG 使用 Go 消息 SDK 的 `CreateVirtualGroup(conversationId)` 把业务 Conversation 投影成 IM 虚拟群，服务端自动加入 AG 与对应人类群主。Web 端**不创建群**，通过 `listGroups()` 获得可见 `groupId` 后收发。移动端尚不在本期 SDK 范围内。
3. Web 端只提供 MsgGateway 地址和返回**自然人 IM token** 的 credentials provider。`userId`/`platformId` 可省略，由服务端从已验签 token 得出；token 仅进入首次连接的 hello，不放 URL、业务 `data`、日志或本地消息记录。
4. 浏览器必须支持可写 IndexedDB 和 WebSocket。SDK自己保持稳定 `clientInstanceId`、可见群列表、durable inbox、outbound envelope 与双游标；业务不要清理其数据库来“解决”漏消息。同一 Client 在重连时若验签身份改变会拒绝继续同步；换账号须关闭旧 Client 并新建。新 Client 从 IM 验签后的 `welcome.userId` 和当前 IM 网关地址自动选择隔离的本地消息库，业务不传 userID、不管理内部库；预发与生产也不共用消息缓存。安装 ID 仍存于原基础库；调试阶段的旧未分用户消息缓存保留在原库中，但**不会自动迁移或参与新版本补拉/发送**，新用户库从 IM 重新同步。如旧调试缓存内有结果未知的待发送记录，升级前须用旧版本核对，不能把新库为空解释为它们发送失败。多 OWNER 共用一份 AG 本地数据库仍待 AG Outbox/游标/GC 改造，不能仅凭 SDK 本地隔离宣称全链路可用。

由于业务只提供 Token、SDK 不信客户端自报 userID，新建 Client 必须先收到服务端 `welcome` 才能选择用户消息库。**离线冷启动且从未完成本次身份验证时，不会先展示本地缓存**；同一 Client 已验签后短暂断线仍保留其已绑定库并按原游标恢复。

## 唯一新 Client 与两条内部连接

| 导入入口 | 公开对象 | 负责什么 |
|---|---|---|
| `@wuying-team/wuying-sdk` | Client / ConversationManager | 公开业务接口及单会话按需同步 |
| 源码内部 AgMessageClient | 协议维护与离线测试 | 不作为npm子路径对外发布 |

`Client` 只创建**一条**中继连接和一条群消息连接，复用同一个 token provider 与 IndexedDB 中稳定的 `clientInstanceId`。`connect()` 等群消息连接 ready；中继连接的状态通过 `linkState('control_relay')` / `onStatus` 单独观察，业务中继方法会等待它完成鉴权。一个连接故障不自动判另一条失败。独立的 `@wuying-team/wuying-sdk/relay` 包导出已移除；不要再创建第二个 RelayClient。自动历史补拉先请求20条，再按返回记录的实际编码字节估算后续大小：小消息最多500条，大消息自动缩页，IM始终按 **200 KiB（204800 bytes）完整 JSON 帧**截页。SDK只跟随实际返回的 `nextAfterSeq`，不猜绝对偏移、不越过缺口。公开 `getHistory` 默认20条不变。单条 `data` 仍最多 **32 KiB（32768 bytes）**。

### 冷启动与同步完成

默认预加载全局最近活跃的 **5 个群**。每个群按seq完整恢复到本轮冻结目标，并完成SDK业务处理器应用后才是群ready；首个群完成时全局ready，其余热点继续。其余已有群只发现目录，不主动拉历史。Redis活动排名和7天空闲TTL保持现有实现，transient不参与排名。

公开业务接入使用包根Client的ConversationManager；不要导入已移除的子包：

```ts
import { Client, type GroupSyncState } from '@wuying-team/wuying-sdk';
const client = Client.create(loginOptions, {
  clientId: 'your-product',
  initialSync: { readyGroupLimit: 5, waitForAllGroups: false },
});
const manager = await client.buildConversationManager({});
const subscription = await manager.subscribeGroupSyncStates({}, { runtimeId }, (state: GroupSyncState) => {
  if (state.state === 'ready') {
    // 只对这个conversationId启用完整会话视图，不把其他群一起当作已完成。
  }
});
const groups = await manager.listGroupSyncStates({}, { runtimeId }); // 元数据，不下载全部历史
await manager.syncConversation({}, { runtimeId, conversationId }); // 等单群完整接收并应用
subscription.unsubscribe(); // 页面退出
// 注销或退出应用时 await client.close()。
```

readyGroupLimit未传或0默认5，合法整数1–100，控制预加载范围而非Ready计数。IM先升级；热点接口不支持、关闭或异常时明确报错/重试，**不自动回退全量历史**。显式waitForAllGroups=true保留旧全量接收模式；新的按需状态接口应配合默认模式使用。

单群状态为deferred/syncing/ready/failed/revoked，包含groupId、AG业务conversationId、controllerUserId、群名、成员代际、固定目标及接收/应用水位。监听注册后重放当前状态，随后逐群通知；全局Ready不意味着所有AG、控制中继或所有群就绪。相同会话ID在不同AG间按权威机器归属隔离，多个同机器绑定冲突时明确失败。

SDK内部/协议测试可用getGroupSyncState、listGroupSyncStates、onGroupSyncState和syncGroup；这些不是npm独立子路径。getInitialSyncProgress/onInitialSyncProgress的complete现在表示本轮热点预加载完成，而不是全部历史群完成。单群handler须在Connect之前注册，不能等Ready才注册；不等待UI渲染。

每群首张有效页冻结snapshotMaxSeq，必须连续接收且应用至目标。有缓存从可靠游标续拉；新消息不无限抬高初始化目标。单群错误不饿死其他群；无可见群需权威目录确认后Ready。两普通下载槽位加一前台槽位，手动和新入群任务不被大热点群长期占满。

新入群由IM成员变更通知触发，SDK再次验证权限，漏通知由目录对账兜底。首次目录基线与热点缓存独立持久化，不能把所有旧群当作新入群。未激活旧群的Push只标记有更新，不入Inbox、不触发缺口补拉和业务预览；手动同步后持续跟进。短断线保留当前Client激活集合；新Client不自动激活全部历史访问群。退群和重新入群按成员代际隔离在途任务。

IndexedDB分页事务、200 KiB完整JSON帧上限、最多500条以及data 32 KiB限制保持。提高条数不等于大消息能突破字节预算；大群完整恢复仍需实际传输和业务处理时间，不能承诺固定秒数。取消一次等待不取消共享任务，Close取消Client生命周期。

## 从 AG 建群到 Web 收发的完整顺序

200 KiB Gateway 与两端 SDK 必须配套升级：旧100 KiB解码器会拒绝新大页，不能先单独更新Gateway后继续使用旧SDK。此次不增加业务必填参数，分页上限500和data32 KiB不变。200 KiB版本的预发验收需单独执行，不能引用旧100 KiB版本的耗时作为本版结果。

MindCenter 收到同一来源的 AG outbox 批量消息时，在一次 IndexedDB 事务中按行顺序提交，并在事务成功后推进该来源检查点。界面订阅在提交后读取业务投影；写入失败不确认该条 IM 消息，重试仍使用原始序号。这样减少高频 Hub 帧造成的事务与订阅重算次数，同时保持业务数据的持久化事实源。

实时文本另有一条临时展示路径：远端 durable 帧通过群校验并写入 SDK inbox 后，`onReceived` 携带已验证的根会话 ID 通知 MindCenter，不再为每个 Hub delta 单独调用远程 `get_virtual_group`。MindCenter 仅把已授权会话的公开 Hub 文本帧放进有界内存预览（最多 2048 行，单帧 Payload 最多 32768 字符，读取时仅取 120 秒内的行），并通知原有消息订阅。预览不推进 `appliedSeq` 或业务检查点，也不替代 `onDelivery` 的顺序写库；对应持久行提交后移除临时行，Store 正式消息仍负责最终内容与状态。重启后临时预览丢失，按原有补拉重建。逐帧 inbox 查询使用序号键，避免每条消息扫描整份 inbox。
指定会话的查询和订阅在解码前按 AG 根会话 ID 过滤原始归档行；IndexedDB 仍只按用户隔离，其他会话数据不会被删除或另建物理分区。账号级会话列表继续读取全量会话索引。

```text
管控注册 AG 与自然人 IM 用户，并给双方 IM token
  → AG 创建自己的业务 Conversation，得到业务 conversationId
  → AG Go SDK 调 CreateVirtualGroup({ConversationID: 业务 conversationId})
  → IM 创建特殊虚拟群，加入 AG 和 ex.wyId 对应的人类群主，返回 groupId=agv_*
  → Web 的统一 Client.connect()，listGroups() 看见该 groupId
  → AG 或 Web publish({groupId, deliveryClass:'durable', data})
  → IM 确认接手后返回 accepted；另一端在线收取或稍后补拉
```

Web **不调用**普通 IM `create_group`，也不通过本入口创建虚拟群。AG 的业务 `conversationId` 与 IM 内部的 `agc_*` ID 是两回事；Web 最稳妥的定位方式是使用 `listGroups()` 返回的 `groupId`。若页面需要以 AG 业务 Conversation 定位群，可在 `listGroups()` 的 `VisibleGroup.conversationId` 中匹配。`getGroup({conversationId})` 当前代码校验的是 **`agc_*` IM ID**，不是任意 AG 业务 ID；一般请用 `getGroup({groupId})`，不要把 AG 业务 ID 直接塞进去。

## 安装与运行环境

确认交付给你们的 `@wuying-team/wuying-sdk` 包版本包含 `./ag-message` export；本地源码构建可用 `npm run build`，产物应有 `dist/ag-message/index.mjs` 与声明文件。**当前仓库工作区有此代码，不代表旧 npm 制品已有。**浏览器请从子入口导入：

```ts
import { Client } from '@wuying-team/wuying-sdk/ag-message';
```

无需导入包根目录 `Client`，也无需安装/初始化旧 OpenIM/WASM SDK。浏览器提供 `globalThis.indexedDB` 和 `WebSocket`；受支持的 Node `>=22.12.0` 默认提供 WebSocket，但没有默认 IndexedDB，必须由应用提供真实持久化适配，不能把测试 fake 当生产方案。公网使用 HTTPS/WSS，不把 IM token 放进 URL 或查询参数。

## 最小接入示例（浏览器 TypeScript）

下面的 `getIMToken` 与 `applyBusinessMessageOnce` 由你们实现；前者只取当前自然人的 IM token，后者负责把 AG 业务 `data` 转成自己的业务表/流式 UI。IM SDK **不解析**这些业务结构。

```ts
import { Client, isAgMessageError } from '@wuying-team/wuying-sdk/ag-message';
import type { DeliveryMessage } from '@wuying-team/wuying-sdk/ag-message';

export async function openAGMessageLink(
  getIMToken: () => Promise<string>,
  applyBusinessMessageOnce: (message: DeliveryMessage) => Promise<void>,
) {
  const client = new Client({
    gateway: 'https://jvs-im-ws-enterprise-test0.wuyinggw.com',
    credentials: async () => ({ token: await getIMToken() }),
    advanced: {
      // 当前服务端 durable 回执最长等待 10s；预发网络留一些余量。
      timing: { acceptTimeoutMs: 20_000 },
    },
  });

  const stopStatus = client.onStatus(({ link, state }) => {
    if (link === 'group_message') console.info('AG 消息连接状态', state);
    // control_relay 是独立链路；它失败不代表群消息失败。
  });
  const stopErrors = client.onError((error) => {
    console.warn('AG 消息链路异常', error.code); // 不打印 token 或业务 data
  });
  const stopDelivery = client.onDelivery(async (delivery) => {
    if (delivery.deliveryClass !== 'durable') return; // 当前版本不接 transient
    // 按 messageId 做业务幂等。回调失败时 SDK 不推进该群 appliedSeq，
    // 稍后重试同一 seq；其他群继续，不要在这里手动跳过消息。
    await applyBusinessMessageOnce(delivery);
  });

  try {
    await client.connect({ signal: AbortSignal.timeout(45_000) });
    const groups = await client.listGroups({ refresh: true });
    return { client, groups, close: async () => {
      stopDelivery(); stopErrors(); stopStatus();
      await client.close();
    } };
  } catch (error) {
    stopDelivery(); stopErrors(); stopStatus();
    await client.close();
    if (isAgMessageError(error)) console.error('AG 消息连接失败', error.code);
    throw error;
  }
}
```

`connect()` 在群消息连接鉴权和首次列表/历史同步完成后返回，不等待中继 ready。建议在页面进入会话前注册 `onDelivery` 和所需 `onRelayRequest/onRelayMessage`，退出/注销时调用 `close()`；`close()` 为终态，重新登录要建新 Client。`listGroups({refresh:true})` 返回当前人类身份可见的群及 `persistedSeq`；`groupId` 是不透明通道句柄，不要拿它调用普通 IM 群聊 API。

## Web 发起 AG 业务会话：同一个 Client 的中继方法

如果是 AG 端先创建业务 Conversation，Web 只需下一节的 `listGroups()`。如果是 Web 触发 AG 创建，则用**同一个 `client`** 的在线中继方法请求 AG；中继传输的 `data` 完全由你们与 AG 约定，下面的 `action`/响应形状只是示意，不是 IM 固定协议：

```ts
import { isRelayError } from '@wuying-team/wuying-sdk/ag-message';

try {
  const result = await client.relayRequest({
    targetUserId: agIMUserId, // 已有管控注册的 AG 身份
    data: { action: 'create_conversation', title: '新会话' },
    timeoutMs: 30_000,
    timeoutPolicy: 'cancel',
  });
  if (result.status !== 'completed') throw new Error('AG 业务处理失败');
  // AG 接到请求后，先完成自己的 Conversation，再调用 Go SDK CreateVirtualGroup。
  // 业务方自行从 result.data 解析 AG conversationId；IM SDK 不规定 data 结构。
  const groups = await client.listGroups({ refresh: true });
  // 从 groups 中找业务 conversationId 对应的 groupId；建群投影稍慢时继续有界刷新。
  void groups;
} catch (error) {
  if (isRelayError(error)) {
    // PEER_OFFLINE / RESPONSE_TIMEOUT 等按中继合同处理；
    // 此错误不是虚拟群 durable 发布失败。
    console.warn('中继请求失败', error.code);
  }
  throw error;
}

const accepted = await client.relaySend({
  targetUserId: agIMUserId,
  data: { event: 'refresh' },
});
// accepted.requestId/acceptedAt 只证明 IM 受理异步中继，不证明 AG 已执行。
```

接入方若作为中继接收端，应在 `connect()` 前注册 `client.onRelayRequest(async (request, context) => resultData)` 或 `client.onRelayMessage(async (message) => { ... })`；每类业务 handler 只允许一个。`onRelayLateResponse` 可观察超时后的迟到结果，`onRelayError` 观察中继本地异常。中继请求结果未知时使用 `relayGetRequest`/`relayRetry` 的原 `requestId`；**不能用虚拟群的 `getPublishState` 查中继请求**。两条连接复用 token 和稳定实例 ID，但状态与错误码仍独立。

## Web 查询和监听 AI 设备在线

业务方维护自己的设备列表，给 SDK 的是设备在 IM 中真实注册的 `userId`，不是 `runtimeId`、普通 IM 群 ID 或用户姓名。列表变更时调用一次 `updateDevices` **全量替换**；SDK 不创建、发现或注册设备。

```ts
import { Client, isRelayError } from '@wuying-team/wuying-sdk/ag-message';
import type { DevicePresence } from '@wuying-team/wuying-sdk/ag-message';

// 由接入方已有登录体系提供；SDK 不注册用户、不取得或保存管控账号密码。
declare function getIMToken(): Promise<string>;
declare function currentBusinessDevices(): Array<{ imUserId: string }>;

const client = new Client({
  gateway: 'https://jvs-im-ws-enterprise-test0.wuyinggw.com',
  credentials: async () => ({ token: await getIMToken() }),
});

const stopPresence = client.onDevicePresence((item: DevicePresence) => {
  // state: online / offline / unknown；unknown 不可展示为离线。
  console.info('设备中继状态', item.userId, item.state);
});
const stopRelayError = client.onRelayError(error => {
  console.warn('设备在线查询异常', error.code); // 不打印 Token/ex
});
const refreshDevices = () => client.updateDevices(currentBusinessDevices().map(device => device.imUserId));

try {
  await client.connect(); // 群消息 ready；设备 API 自己等待独立的中继连接 ready
  // 服务端先核验整批设备都属于当前登录人，再原子替换监听列表。
  const initial = await refreshDevices();
  console.info('设备初始状态', initial.map(item => ({ userId: item.userId, state: item.state })));
  if (initial.length) {
    const one = await client.getDevicePresence(initial[0].userId); // 主动查询，不修改列表
    console.info('单设备状态', one.state);
  }
} catch (error) {
  if (isRelayError(error)) console.warn('设备列表未更新', error.code);
  stopPresence(); stopRelayError(); await client.close();
  throw error;
}

// 页面运行期间，由业务方在设备新增/移除事件中调用；传当前完整列表，不是增量。
async function onBusinessDeviceListChanged() { await refreshDevices(); }

// 页面卸载/退出登录时由业务方调用；不要在初始化成功后立即关闭。
async function closeDeviceMonitor() {
  stopPresence(); stopRelayError(); await client.close();
}
```

设备身份必须满足 `user.ex.userType="AI"` 且 `ex.wyId` 精确等于当前 Token 对应的自然人 IM userId。IM 服务端每次查询都重新校验，客户端不能凭本地列表绕过；任一设备不符，`updateDevices` 整批报 `FORBIDDEN` 并指出本次列表里首个不合格的 userId，旧列表不变。最多 100 个不重复 userId；`[]` 清空列表。`onDevicePresence` 给出首值及状态变化，同一列表由一个 5 秒批量轮询共享；若此前没有监听，重新订阅会先报 `unknown`、随即主动复核，不把旧缓存的 `online` 当现时事实。中继断线/查询故障也报告 `unknown`，重连后立即复核，最后一个监听取消或 `close()` 后停止轮询。`checkedAtMs=null` 表示 SDK 仅能判断当前状态未知，没有服务端检查时间。

这里的 `online` 只表示设备有 ready、租约未过期且节点存活的 **relay session**，并不保证下一次业务请求一定成功；发送时 IM 仍重新准入。普通 IM 在线、虚拟群消息连接在线及设备已注册都不能替代此判断。预发 IM 镜像 `v3.6.wuying.merge.0924.e6ee38f` 已验证此协议；**Web SDK 补丁目前仍在本地工作区，须提交并交付新版制品，旧 SDK 不支持这些接口。**

## Web 怎么找到 AG 创建的 IM 虚拟群

```ts
// AG Go SDK 已经调用 CreateVirtualGroup；这里不需要 Web 再建群。
const groups = await client.listGroups({ refresh: true });
const selected = groups.find((g) => g.conversationId === agBusinessConversationId);
if (!selected) {
  // AG 尚未完成建群/入人，或当前自然人未获成员资格；不要猜测 groupId。
  throw new Error('当前 AG 会话尚无可见虚拟群');
}
const groupId = selected.groupId;
const detail = await client.getGroup({ groupId }); // 可返回 null
if (!detail || detail.status !== 'ready') throw new Error('虚拟群不可用');
```

上例 `client` 是上一节 `openAGMessageLink` 返回的对象，`agBusinessConversationId` 来自你们已有的 AG 业务会话。`listGroups()` 只返回当前人类身份可见的群，不返回普通 IM 群；其返回元素 `VisibleGroup` 的主要字段：

| 字段 | 用途 |
|---|---|
| `groupId` | `agv_*`，Web/AG 双向发送与读取的主键；视作不透明值 |
| `conversationId` | AG 的**业务** Conversation ID；用于页面与 AG 会话对应 |
| `conversationIdIm` | IM 内部 `agc_*`；业务一般不用 |
| `status` | 当前应为 `ready`；`closing/closed` 会从普通列表隐藏 |
| `persistedSeq` | IM 已确认的群持久水位，十进制字符串；可用于状态展示/排障 |
| `memberRevision` / `membershipGeneration` | 成员版本/代际；Web 只读，不自行改成员 |
| `groupName` / `faceURL` | 可选展示字段 |
| `localState` | `ok` 或 `store_blocked`；后者说明本地存储无法安全推进 |

如果 `listGroups({refresh:true})` 的在线刷新失败，当前实现可能回退到 IndexedDB 中的旧列表，并通过 `onError` 报错；因此不要把“本地列表里出现”单独当作现时成员授权证明，发送时服务端仍会再次鉴权。AG 刚建群后如暂未列出，应保持消息连接、重试刷新；不要自行调用普通 IM 建群接口。

## Web 怎么发送 durable 消息

公开方法是 `client.publish(options): Promise<PublishReceipt>`；本期明确传 `deliveryClass:'durable'`，不要使用 transient。

| `PublishOptions` 字段 | 必填 | 说明 |
|---|---|---|
| `groupId` | 推荐 | 建群/列表得到的 `agv_*`。也可用 IM `agc_*` `conversationId` 定位，但不要传 AG 原始业务 ID |
| `conversationId` | 二选一 | 与 `groupId` 至少有一个；同时传必须指向同一群 |
| `deliveryClass` | 推荐显式 | 本阶段只使用 `durable`；省略时默认也是 durable |
| `data` | 是 | 含非空 `type` 的任意 JSON 对象；其余字段由 AG 与 Web 自己定义/解析 |
| `clientMessageId` | 否 | SDK默认生成并存入本地 outbound；逻辑重试必须复用原 ID，不能换新值 |

```ts
const data = { type: 'entity_upsert', data_msg: { id: 'example' } };
try {
  const receipt = await client.publish({ groupId, deliveryClass: 'durable', data });
  if (receipt.state !== 'accepted' && receipt.state !== 'persisted') {
    throw new Error('IM 未确认接手消息');
  }
  // 已发送到 IM；业务可推进本地发送游标，不必等待 persisted 或 seq。
} catch (error) {
  if (!isAgMessageError(error) || error.code !== 'PERSISTENCE_UNKNOWN' || !error.retry) {
    throw error; // 如 UNAUTHORIZED、NOT_VIRTUAL_GROUP_MEMBER、VIRTUAL_GROUP_CLOSED
  }
  const state = await client.getPublishState(error.retry.clientMessageId);
  if (state === 'accepted' || state === 'persisted') {
    // IM 已接手；不要再次发送。
  } else {
    // 交给有界后台重试；必须使用原 clientMessageId 和原 data。
    // 不能生成新 ID，也不能因查询暂时无结果就断言“IM没有收到”。
    const retryReceipt = await client.publish({
      groupId, deliveryClass: 'durable',
      clientMessageId: error.retry.clientMessageId, data,
    });
    if (retryReceipt.state !== 'accepted' && retryReceipt.state !== 'persisted') {
      throw new Error('IM 未确认接手消息');
    }
  }
}

```

示例中的 `client`/`groupId` 来自前两节。`PublishReceipt` 的字段如下：

| 字段 | durable 成功时含义 |
|---|---|
| `groupId` / `conversationId` | 解析后的 IM 群/会话定位值 |
| `clientMessageId` | 本次逻辑消息的客户端幂等 ID；用于故障查询和同 ID 重试 |
| `serverMessageId` | IM 生成的服务端 ID；可用于排障，不作为业务去重键；未知结果重试后最终记录可能采用更早一次受理的 ID |
| `deliveryClass` | `durable` |
| `state` | `accepted` 即 IM 已接手；同 ID 恢复时也可能为 `persisted`，不必等待它 |
| `persisted` | 当前成功回执为 `false`；仅用于后续诊断，不作为发送成功条件 |
| `seq` | 当前成功回执为 `null`；历史消息有群内序号，不作为发送成功条件 |

一个示意回执（ID仅为示意，真实 `groupId` 由 IM 生成）：

```json
{
  "groupId": "agv_<IM生成的64位hex>",
  "conversationId": "agc_<对应的64位hex>",
  "clientMessageId": "client-msg-001",
  "serverMessageId": "im-msg-001",
  "deliveryClass": "durable",
  "state": "accepted",
  "persisted": false,
  "seq": null
}
```

生产代码应持有最初 `data`、`clientMessageId` 和本地 outbound 事实，配置有界重试；二次调用也可能返回未知，不能无界循环。`data_msg` 等是 AG 与页面自行约定的业务字段，IM/通用 SDK 不做实体转换。单条 `data` 最多 32 KiB、完整帧最多 200 KiB，大对象由业务分片。不要把 IM token 或密钥放进 `data`。

## Web 怎么收消息、补历史

先注册 `onDelivery(handler)`，再 `connect()`。每次交给业务的 `DeliveryMessage` 包含：

| 字段 | 说明 |
|---|---|
| `deliveryClass` | 本阶段处理 `durable` |
| `groupId` | 所属 `agv_*` 虚拟群 |
| `messageId` | IM 服务端消息 ID；建议作为业务实体入库的幂等键 |
| `clientMessageId` | 发送端逻辑消息 ID，便于与发送回执关联 |
| `senderUserId` | IM 鉴权后的发送者；不要由 `data` 自报 |
| `seq` | durable 群内连续十进制序号；本阶段不应为 `null` |
| `data` | AG/Web 约定的业务 JSON，业务自行按 `data.type` 解析 |
| `localOrigin` | `true` 只表示本地发送回执合并；SDK不会把它伪装成远端 handler 调用 |

一个接收回调中的示意对象：

```json
{
  "deliveryClass": "durable",
  "groupId": "agv_<IM生成的64位hex>",
  "messageId": "im-msg-001",
  "clientMessageId": "client-msg-001",
  "senderUserId": "AG的真实IM用户ID",
  "seq": "12",
  "data": { "type": "entity_upsert", "data_msg": { "id": "e-1" } },
  "localOrigin": false
}
```

SDK先把 durable 写入 IndexedDB inbox 并推进连续 `receivedSeq`，再按群顺序调用业务 handler；handler成功后推进 `appliedSeq`。handler失败则该群稍后重试同一 seq，不跳过，其他群继续。业务库写入与 SDK IndexedDB 游标不是跨库事务，因此 `messageId` 幂等是接入方责任。断线/漏推时 SDK 会自动补拉；也可主动只读历史：

```ts
let afterSeq = '0';
for (;;) {
  const page = await client.getHistory({ groupId, afterSeq, limit: 100 });
  for (const record of page.records) {
    // record: { seq, messageId, clientMessageId, senderUserId, data }
    // 此处仅展示历史；不要无条件再对业务实体执行一遍副作用。
    console.info(record.seq, record.messageId);
  }
  if (!page.more) break;
  if (page.nextAfterSeq === afterSeq) throw new Error('历史游标未前进');
  afterSeq = page.nextAfterSeq;
}
```

`getHistory` 查询 `seq > afterSeq`；`limit` 必须是正整数，超过 100 会被限制为 100。返回 `groupId`、`records`、`snapshotMaxSeq`、`nextAfterSeq`、`more`；它是查询接口，**不会替代自动 inbox/handler 流程**。新链路可返回 IM 已接手但尚待最终落库的连续消息；`snapshotMaxSeq` 是本页可读取上界，不代表 OTS 持久水位。SDK 不会用它推进群的 `persistedSeq`。新成员只读入群后的历史。发送者当前消息 session 不收自己的实时回推，但可主动查询已接手的自身消息；同一身份其他 session 可正常收到/补拉。

服务端还会随可见群给出入群时已分配的 `joinedAfterSeq`；浏览器 IndexedDB 的新群游标以它为起点，不会要求补齐入群前不可见的消息。业务不需要直接处理该字段，也不要清库重置游标。

## 结果未知时怎么闭环

`publish` 调用超时、WebSocket断开、回执帧丢失时，SDK不能证明消息是否已进 IM，也不能换个 ID 重新发一条。此时捕获 `AgMessageError`：

1. 若 `code==='PERSISTENCE_UNKNOWN'` 且 `retry` 非空，保存 `retry.clientMessageId` 和**原始同一份** `data`。它只是“结果未证实”，不是确定失败。
2. 网络恢复后调用 `getPublishState(clientMessageId)`；`accepted` 或 `persisted` 都表示 IM 已接手，不要重发。`unknown` 表示仍无法证明；暂时查不到也不能断言消息没到 IM。
3. 仍不能证明时，再调用 `publish({groupId, deliveryClass:'durable', clientMessageId:原ID, data:原数据})`。SDK会检查本地冻结的 envelope/hash，同一 ID 改数据或改群返回 `MESSAGE_CONFLICT`。使用有界后台重试，不要在一次点击事件里无界循环。
4. 本地 IndexedDB 不可写、事务失败或 `store_blocked` 时，先修复本地存储；不要清库、跳 seq 或凭服务器状态强行宣称业务已应用。

`persisted` 与业务 handler 的成功仍是两个不同事实。即使接收页面 handler 已写业务库，尚未推进 SDK `appliedSeq` 就崩溃，恢复后可能再次调用 handler；按 `messageId` 幂等才能闭环。

## 当前 SDK 公开能力总表

下表是统一 `Client` **实际公开的方法/属性**；Web 不存在建虚拟群或成员增删方法。

| 方法/属性 | 输入 | 输出与用途 |
|---|---|---|
| `new Client(options)` | `gateway`、`credentials`；可选 `advanced` | 创建实例；浏览器默认用 IndexedDB，构造时不连网 |
| `connect({signal?})` | 可选 AbortSignal | 群消息连接鉴权、首次列表/历史同步到 ready；**不等待中继业务可用** |
| `close()` | 无 | 关闭两条内部连接、停止对账；该实例不可再次使用 |
| `linkState(link?)` | `'group_message'` 或 `'control_relay'`，缺省前者 | 返回某条连接的当前状态 |
| `onStatus(handler)` | `(status: {link,state}) => void` | 监听两条连接状态，返回取消订阅函数 |
| `onError(handler)` | `(error: AgMessageError) => void` | 监听后台/异步异常，返回取消订阅函数 |
| `onDelivery(handler)` | `(message: DeliveryMessage) => Promise<void> \| void` | 唯一业务消息 handler；应在 `connect` 前注册，返回取消订阅函数 |
| `onReceived(handler)` | `(message: DeliveryMessage) => void` | 已验证并进入本地 inbox 的远端 durable 帧的临时通知；`verifiedConversationId` 非空时来自已验证的本地可见群状态，不代表业务应用成功，异常与正式投递隔离 |
| `listGroups({refresh?})` | `refresh` 缺省为在线刷新 | 当前人类身份可见的 `VisibleGroup[]`，在线失败可回退本地列表 |
| `getGroup({groupId})` | 推荐 `agv_*` | 单群详情或 `null`；离线时可回退本地，不能据此证明现时权限 |
| `getGroup({conversationId})` | **当前只接受 `agc_*` IM ID** | 不接收 AG 原始业务 ID；一般用 `groupId`，业务 ID 从 `listGroups` 匹配 |
| `publish(options)` | 推荐 `{groupId, deliveryClass:'durable', data}` | 新消息成功通常返回 `accepted`；同 ID 恢复也可能返回 `persisted`；两者都表示 IM 已接手，不以 `seq` 判断发送成功 |
| `getPublishState(clientMessageId)` | 原始客户端消息 ID | `'not_accepted' \| 'accepted' \| 'persisted' \| 'unknown' \| 'internal'`；用于同 ID 恢复 |
| `getHistory({groupId,afterSeq?,limit?})` | `afterSeq` 十进制字符串，缺省`'0'`；`limit`缺省20 | `HistoryPage`；仅 durable，按 `seq` 顺序分页 |
| `clientInstanceId` / `userId` / `sessionId` | 只读属性 | 稳定实例 ID、已验签身份、当前连接 session ID；不由业务伪造 |

| `relayRequest(options,callOptions?)` | 中继同步请求，`targetUserId`、任意 JSON `data`、可选期限 | 等对端业务结果，**不是**虚拟群 durable 回执 |
| `relaySend(options,callOptions?)` | 中继异步请求 | 返回 IM 受理回执，不代表对端执行完成 |
| `relayRetry`、`relayCancel`、`relayGetRequest`、`relayGetHistory` | 中继请求 ID/重试 envelope/历史查询 | 中继状态恢复与控制操作，和虚拟群 `getHistory` 分开 |
| `onRelayRequest`、`onRelayMessage` | 入站同步/异步控制 handler | 每类只注册一个，建议在 `connect` 前注册 |
| `onRelayLateResponse`、`onRelayError` | 中继迟到结果/错误观察者 | 与群消息 `onError` 分开观察 |
| `updateDevices(userIds)` | 业务方提供的全量 AI 设备 IM userId 列表 | 服务端整批归属鉴权成功后替换监听列表，返回首次状态；空数组清空 |
| `getDevicePresence(userId)` | 单台 AI 设备 IM userId | 主动查询中继在线状态，不改监听列表 |
| `onDevicePresence(handler)` | `(presence: DevicePresence) => void` | 已知首值、在线变化及故障 `unknown`，返回取消订阅函数 |

不公开：`CreateVirtualGroup`、Add/Remove/ListMembers、UpdateProfile、Close、Audit；这些由 Go AG SDK或服务端授权入口承担。**无需创建第二个中继 Client。**

## 投递与页面展示规则

- `accepted` 表示 IM 已接手，业务可推进发送游标；`persisted` 是后续诊断事实。两者都不代表对方在线、已收到、已读或业务 handler 已处理。离线接收者之后补拉；漏推时 SDK 周期对账补拉。
- 同群 durable 按连续 `seq` 应用，SDK本地保存 `receivedSeq`/`appliedSeq`；业务 handler 失败会阻塞该群 `appliedSeq`、重试同一消息，不自动跳过。接入方应以 `messageId` 做幂等，避免“业务库写成功但SDK游标未更新”导致重复副作用。
- 发送者当前**群消息 session**不收到自己的实时回推；SDK 在后续状态/历史确认后把自己发送的 durable 合并到本地 inbox。`onDelivery` 不会把本地合并伪装成远端回调。同一身份的其他 session 仍可收到或补拉。
- 新成员只看入群后的历史；被移除或群关闭后不再可见。Web SDK不导出加/移成员、建群、资料更新或关闭接口，当前由 AG Go SDK/服务端操作。
- **当前版本不要选择 `deliveryClass:'transient'`。** 它不落库、离线不补，预发还未验收。不要用旧 OpenIM 群消息 API 发送/读取虚拟群数据。
- 云电脑和本地 MindCenter 在线状态由本版 `getDevicePresence` / `onDevicePresence` 按**中继 session**查询。不要用普通 IM `get_users_online_status` 冒充，也不要为了“探活”发送有业务副作用的中继请求。

页面至少区分“正在发送”“IM 已接手”“对方业务已确认”三个事实；最后一项当前**没有通用 SDK 回执**，不能仅凭 `accepted` 或 `persisted` 显示“对方已看到”。漏推时接收 SDK 会自动补拉，业务不应绕过 SDK 去读普通 IM 表。

## 常见错误与验收

| 现象/错误 | 应对 |
|---|---|
| `UNAUTHORIZED` | 检查 IM token、token刷新与被管控注册的身份；Web 用自然人 token，不要用 AG token 冒充 |
| `NOT_VIRTUAL_GROUP_MEMBER` | AG 尚未把此人加入该虚拟群，或其成员资格已失效；由 AG 同步成员 |
| `PERSISTENCE_UNKNOWN` | 保留原 `clientMessageId` 和数据，先查 `getPublishState`，仍未证实时安全重试；不能直接报已成功/确定失败 |
| `MESSAGE_CONFLICT` | 同一 `clientMessageId` 被用于不同数据/群，修正调用方幂等键使用 |
| `VIRTUAL_GROUP_CLOSED` | 停止发送；初版不重开旧群，AG 使用新业务 Conversation 建新群 |
| 本地存储 `store_blocked` | 检查 IndexedDB 权限/容量；不要清空消息或强行推进游标 |
| `accepted` 后对方暂未看到 | 发送方只能证明 IM 已接手；由接收方回调和补拉结果判断实际到达，不把等待误判为发送失败 |

接入验收至少覆盖：两个真实 token、AG建群并自动入人类群主、Web `listGroups` 可见、双方 `accepted` 回执与接收回调分别留证、Web关闭/重开后补拉、handler重复调用幂等、异常 `PERSISTENCE_UNKNOWN` 同 ID 恢复。新版镜像仍须重新验证跨网关实时到达。测试入口：`npm run typecheck`、`npm run test:ag-message`、`npm run build`；预发写入测试必须使用受控专用 Conversation，不能把 fake IndexedDB 单测当真实浏览器验收。

### 2026-09-28 浏览器验证记录

会话 `630c1f5b-da9c-47bb-b45f-5a3a1b4c1266` 通过 Demo 实际发送纯文本测试。诊断复现了 Store 提交使内存基线版本落后、预览被拒绝的情况。Database 增量事务现在返回实际接受和替换的行，Replica 同步更新基线；快照切换仍走数据库重读，持久游标语义不变。

同机浏览器时间（UTC）：正文首帧 `15:21:06.670`；消息订阅 `15:21:08.460`（237字、streaming）；DOM 更新 `15:21:08.461`；`15:21:09.468` 显示491字。页面已经在结束前展示，首帧至展示约1.8秒，订阅至DOM约1毫秒。日志有每秒抽样，不能据此计算每帧百分位；本轮尚不能证明接收持久化与投影之间的剩余延迟全部消除。

验证：MindCenter 106项测试、TypeScript检查、Demo脚本语法与diff检查通过；增量独立审查PASS，覆盖跨来源业务主键替换、旧归档删除和tombstone一致性。

历史收件箱应用在业务处理前读取 SDK 当前本地群状态，不再每帧调用远端 get_virtual_group；Runtime 恢复等待之后再次检查成员可见性及群关闭状态，避免使用等待前的过期授权。未知群仍通过远程查询确认，根会话校验、失败重试与 appliedSeq 顺序提交保持不变。

恢复实测：不清空浏览器数据库，重连同一会话后，Demo 显示38条消息，与 AG 当前消息数一致；最后回复为 completed，原“正在生成”占位消失。2026-09-28 15:36:27 UTC 订阅与DOM日志确认。验证：107项 MindCenter、52项agMessage、类型检查通过，恢复增量代码及文档独立审查PASS。

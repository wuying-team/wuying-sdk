> 内部历史记录：旧 IM Admin 包路径和 ConversationManager 管理扩展只描述当时的内部接线，不属于首版对客 API；实现已迁入 internal 命名空间。客户使用统一 Client 的 AK/SK 或用户态入口，现行范围见 Java SDK docs/customer-api-boundary.md。

# MC 管理员消息：Java SDK 只读 HTTP 接入示例 V1

更新：2026-11-06。示例使用统一的 `WuyingClient → ConversationManager` 入口；真实管理员 IM/预发联调仍为 NOT_RUN，当前本地验证不代表生产上线验收。

管理员认证由 `ClientOptions.adminAuthentication(...)` 选择，服务地址由 `SdkConfig.adminIm(...)` 提供。该模式不能混入 AuthCode 或普通用户登录三元组，也不授予 Runtime、Turn 或云资源权限。`AdminTokenProvider` 只提供 IM 颁发的管理员凭据，最终可见用户、群和历史范围由 IM 决定。

以下完整类可使用 Java 8 编译。调用方注入 Token provider、稳定的管理员命名空间和幂等处理函数；构造 Client 不会自动订阅任何群。

```java
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.WuyingClient;
import com.aliyun.wuying.sdk.admin.AdminTokenProvider;
import com.aliyun.wuying.sdk.admin.DurableMessage;
import com.aliyun.wuying.sdk.admin.DurableMessageHandler;
import com.aliyun.wuying.sdk.admin.HistoryPage;
import com.aliyun.wuying.sdk.admin.HistoryQuery;
import com.aliyun.wuying.sdk.admin.HistorySnapshot;
import com.aliyun.wuying.sdk.config.AdminAuthentication;
import com.aliyun.wuying.sdk.config.AdminImConfig;
import com.aliyun.wuying.sdk.config.ClientOptions;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import com.aliyun.wuying.sdk.model.AuthorizedGroupRef;
import java.net.URI;
import java.time.Duration;

public final class AdminHistoryExample {
    public static void export(
            URI manageEndpoint, URI gatewayEndpoint,
            String cursorNamespace, AdminTokenProvider tokens,
            String targetUserId, String groupId,
            DurableMessageHandler processIdempotently) throws Exception {
        ClientOptions options = ClientOptions.builder()
                .adminAuthentication(AdminAuthentication.of(cursorNamespace, tokens))
                .build();
        SdkConfig config = SdkConfig.builder()
                .adminIm(AdminImConfig.builder()
                        .manageEndpoint(manageEndpoint)
                        .gatewayEndpoint(gatewayEndpoint)
                        .build())
                .build();

        try (WuyingClient client = new WuyingClient(options, config);
                CallContext context = CallContext.withTimeout(Duration.ofMinutes(5))) {
            ConversationManager conversations = client.buildConversationManager(context);
            AuthorizedGroupRef group = new AuthorizedGroupRef();
            group.targetUserId = targetUserId;
            group.groupId = groupId;
            conversations.getAuthorizedGroup(group, context).toCompletableFuture().get();

            HistorySnapshot snapshot = null;
            long afterSeq = 0;
            while (true) {
                HistoryPage page = conversations.exportGroupHistory(
                        new HistoryQuery(targetUserId, groupId, snapshot, afterSeq, 100),
                        context).toCompletableFuture().get();
                for (DurableMessage message : page.messages()) {
                    processIdempotently.onDurableMessage(message);
                }
                if (!page.more()) {
                    break;
                }
                snapshot = page.snapshot();
                afterSeq = page.nextAfterSeq();
            }
        }
    }
}
```

`manageEndpoint` 和 `gatewayEndpoint` 都是无路径、查询、片段或用户信息的基础 URI，例如 `https://your-private-manage-api.example` 和 `https://your-private-msg-gateway.example`。只读和发送 HTTP 使用前者，显式 WS 订阅使用后者；即使本例只读，也要显式配置两者。仅 `127.0.0.1`/`localhost` 可使用明文 HTTP，其他地址必须使用 HTTPS。Token 仅进入 Bearer Header，不写入 URL、正文或日志；HTTP 和 WS 都拒绝重定向。

`cursorNamespace` 是接入方为该管理员身份分配的稳定、非秘密标识，不能使用 Token 或 Token 派生值。更换管理员应新建 Client 和命名空间；同一管理员可以通过 provider 提供轮换后的凭据。只读调用不需要 `GroupCursorStore`；长期订阅必须额外注入调用方拥有的持久游标存储，见 [实时订阅与系统发送接入](./05-实时订阅与系统发送接入-V1.md)。低层 `AdminImClient`/`HttpAdminTransport` 兼容入口继续保留，新业务接入优先使用统一 Manager。

统一入口的只读扩展如下，均接收 `CallContext` 并返回 `CompletionStage`：

| 方法 | 请求 | 结果 |
| --- | --- | --- |
| `listAuthorizedUsers` | `AuthorizedUserQuery` | `Page<AuthorizedUser>` |
| `listAuthorizedGroups` | `AuthorizedGroupQuery` | `Page<UserGroup>` |
| `getAuthorizedGroup` | `AuthorizedGroupRef` | `UserGroup` |
| `exportGroupHistory` | `HistoryQuery` | `HistoryPage` |

列表使用共享 `Page.items` / `Page.nextCursor` 合同；历史导出保留其授权快照合同。导出首页由 IM 固定 `persistedSeq` 快照，续页必须传回同一 `HistorySnapshot` 和服务端 `nextAfterSeq`。单页上限 100；示例的五分钟 context 限制整个导出过程，各次调用还受 `SdkConfig.timeout` 限制。收到超时、断线或快照变化时不要擅自扩大上界，也不要将 `ACCEPTED` 消息视为已持久化。

本地 Mock 的管理员→自然人授权映射和开启方式沿用 IM 仓库 `docs/wuying/MC管理员消息接入/03-管理员只读HTTP协议-V1.md`。该引用是外部依赖说明，本轮未重新固定或验收对应 IM 部署版本；联调前由 IM owner 确认部署版本、入口及授权配置。该 Mock 不支持真实业务历史转属的群级截止 seq，不能用于验收真实业务方权限。

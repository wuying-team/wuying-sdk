package com.aliyun.wuying.sdk.internal.admin;

/**
 * Protocol adapter port. J0 deliberately does not define production paths, frames, HTTP headers or
 * WebSocket handshakes.
 *
 * <p>Implementations must call administrator-only IM capabilities, must treat the IM service as the
 * final authorization decision maker, and must never route these calls through ordinary member APIs
 * or query OTS/Redis directly. Methods are blocking and may be invoked from SDK subscription
 * threads. The SDK owns and closes the transport with the client.
 */
public interface AdminTransport extends AutoCloseable {

    AdminPage<AuthorizedUser> listAuthorizedUsers(AdminToken token, String cursor, int limit);

    AdminPage<UserGroup> listGroups(AdminToken token, String targetUserId, String cursor, int limit);

    UserGroup getGroup(AdminToken token, String targetUserId, String groupId);

    HistoryPage exportHistory(AdminToken token, HistoryQuery query);

    TransportPublishResult publishDurable(AdminToken token, PublishRequest request);

    BackfillPage backfill(AdminToken token, BackfillRequest request);

    SubscriptionStream openSubscription(
            AdminToken token,
            SubscriptionOpenRequest request,
            SubscriptionTransportListener listener);

    @Override
    default void close() {
    }
}

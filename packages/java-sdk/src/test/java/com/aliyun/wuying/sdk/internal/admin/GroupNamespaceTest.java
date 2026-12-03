package com.aliyun.wuying.sdk.internal.admin;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class GroupNamespaceTest {

    private FakeAdminTransport transport;
    private AdminImClient client;

    @BeforeEach
    void setUp() {
        transport = new FakeAdminTransport();
        client = AdminImClient.builder()
                .transport(transport)
                .tokenProvider(() -> AdminToken.of("unit-test-token"))
                .build();
    }

    @AfterEach
    void tearDown() {
        client.close();
    }

    @ParameterizedTest
    @ValueSource(strings = {"rlg_relay_group", "ordinary_group", "agv_"})
    void publicEntryPointsRejectNonVirtualGroupIds(String groupId) {
        AdminSdkException getFailure = assertThrows(
                AdminSdkException.class, () -> client.getGroup("u1", groupId));
        assertEquals(AdminSdkException.ErrorCode.INVALID_ARGUMENT, getFailure.code());

        AdminSdkException subscribeFailure = assertThrows(
                AdminSdkException.class,
                () -> client.subscribeGroup("u1", groupId, message -> {
                }));
        assertEquals(AdminSdkException.ErrorCode.INVALID_ARGUMENT, subscribeFailure.code());

        assertThrows(
                IllegalArgumentException.class,
                () -> new HistoryQuery("u1", groupId, null, 0, 10));
        assertThrows(
                IllegalArgumentException.class,
                () -> new PublishRequest(
                        "u1",
                        groupId,
                        "client-message-1",
                        new DurablePayload("payload".getBytes(StandardCharsets.UTF_8))));
        assertThrows(
                IllegalArgumentException.class,
                () -> new SubscriptionOpenRequest("u1", groupId, 0));
        assertThrows(
                IllegalArgumentException.class,
                () -> new BackfillRequest("u1", groupId, 0, 1, 10));

        assertEquals(0, transport.openCount(groupId));
        assertEquals(0, transport.historyQueries.size());
        assertEquals(0, transport.publishRequests.size());
    }

    @ParameterizedTest
    @ValueSource(strings = {"rlg_relay_group", "ordinary_group", "agv_"})
    void serverResponseModelsRejectNonVirtualGroupIds(String groupId) {
        assertThrows(
                IllegalArgumentException.class,
                () -> new UserGroup(
                        "u1",
                        groupId,
                        GroupState.ACTIVE,
                        AssociationState.CURRENT,
                        GroupReadScope.empty()));
        assertThrows(
                IllegalArgumentException.class,
                () -> new DurableMessage(groupId, 1, "message-1", new byte[] {1}));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HistorySnapshot(groupId, "snapshot-1", 1));
        assertThrows(
                IllegalArgumentException.class,
                () -> new BackfillPage(groupId, java.util.Collections.<DurableMessage>emptyList(), 0, false));
    }
}

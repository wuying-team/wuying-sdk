package com.aliyun.wuying.sdk.internal.admin;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class PublishTest {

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

    @Test
    void unknownKeepsOriginalRequestForManualSameIdRecovery() {
        transport.enqueuePublishResult(new TransportPublishResult(PublishStatus.UNKNOWN, null, null));
        transport.enqueuePublishResult(
                new TransportPublishResult(PublishStatus.PERSISTED, "server-message-1", null));

        byte[] data = "durable-payload".getBytes(StandardCharsets.UTF_8);
        PublishRequest original = new PublishRequest(
                "u1", "agv_publish", "client-message-stable-1", new DurablePayload(data));

        PublishReceipt first = client.publishDurable(original);
        assertEquals(PublishStatus.UNKNOWN, first.status());
        assertSame(original, first.request());
        assertEquals("client-message-stable-1", first.request().clientMessageId());
        assertArrayEquals(data, first.request().payload().data());
        assertNull(first.messageId());
        assertEquals(1, transport.publishRequests.size());

        PublishReceipt retry = client.publishDurable(first.request());
        assertEquals(PublishStatus.PERSISTED, retry.status());
        assertEquals("server-message-1", retry.messageId());
        assertEquals(2, transport.publishRequests.size());
        assertEquals(
                "client-message-stable-1",
                transport.publishRequests.get(1).clientMessageId());
        assertArrayEquals(
                data,
                transport.publishRequests.get(1).payload().data());
        assertSame(transport.publishRequests.get(0), transport.publishRequests.get(1));
    }

    @Test
    void closedGroupIsDefinitelyRejectedWithoutChangingRequest() {
        transport.enqueuePublishResult(new TransportPublishResult(
                PublishStatus.REJECTED,
                null,
                new PublishRejection(
                        PublishRejectionCode.GROUP_CLOSED,
                        "group is closed",
                        false)));
        PublishRequest request = new PublishRequest(
                "u1",
                "agv_closed",
                "client-message-closed",
                new DurablePayload("payload".getBytes(StandardCharsets.UTF_8)));

        PublishReceipt receipt = client.publishDurable(request);

        assertEquals(PublishStatus.REJECTED, receipt.status());
        assertEquals(PublishRejectionCode.GROUP_CLOSED, receipt.rejection().code());
        assertSame(request, receipt.request());
        assertEquals(1, transport.publishRequests.size());
    }
}

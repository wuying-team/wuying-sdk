package com.aliyun.wuying.sdk.internal.transport;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.model.BusinessException;
import com.aliyun.wuying.sdk.internal.transport.AgMessageConfig;
import com.aliyun.wuying.sdk.internal.transport.DurableBatchOptions;

import org.junit.jupiter.api.Test;

class DurableBatchOptionsTest {
    @Test
    void defaultsMatchNodeAndBooleanCompatibilityIsRetained() {
        AgMessageConfig human = AgMessageConfig.builder("https://example.com").build();
        assertFalse(human.durableBatch);
        assertNull(human.durableBatchOptions);
        AgMessageConfig machine =
                AgMessageConfig.builder("https://example.com")
                        .role(AgMessageConfig.Role.MACHINE)
                        .build();
        assertTrue(machine.durableBatch);
        DurableBatchOptions o = machine.durableBatchOptions;
        assertArrayEquals(
                new int[] {2, 32, 196608, 1024, 33554432, 128, 4, 5, 100, 2000, 10000}, values(o));
        assertNull(
                AgMessageConfig.builder("https://example.com")
                        .role(AgMessageConfig.Role.MACHINE)
                        .durableBatch(false)
                        .build()
                        .durableBatchOptions);
        assertThrows(
                BusinessException.class,
                () -> AgMessageConfig.builder("https://example.com").durableBatch(true).build());
        assertThrows(
                BusinessException.class,
                () -> AgMessageConfig.builder("https://example.com").durableBatch(o).build());
        assertThrows(
                BusinessException.class,
                () ->
                        AgMessageConfig.builder("https://example.com")
                                .durableBatch((DurableBatchOptions) null));
    }

    @Test
    void allOptionsAreImmutableSnapshotsAndHostWiringPreservesThem() {
        DurableBatchOptions.Builder builder =
                DurableBatchOptions.builder()
                        .waitMs(5)
                        .maxItems(3)
                        .maxRequestBytes(1000)
                        .maxQueuedItems(8)
                        .maxQueuedBytes(9000)
                        .maxGroups(2)
                        .maxInFlightGroups(2)
                        .maxRetriesPerConnection(1)
                        .retryInitialBackoffMs(13)
                        .retryMaxBackoffMs(31)
                        .claimLeaseMs(300);
        DurableBatchOptions options = builder.build();
        AgMessageConfig config =
                AgMessageConfig.builder("https://example.com")
                        .role(AgMessageConfig.Role.MACHINE)
                        .durableBatch(options)
                        .build();
        builder.waitMs(0).maxItems(1);
        assertArrayEquals(
                new int[] {5, 3, 1000, 8, 9000, 2, 2, 1, 13, 31, 300},
                values(config.durableBatchOptions));
        assertSame(options, new HostSettings(config).durableBatchOptions);
        assertEquals(
                32,
                AgMessageConfig.builder("https://example.com")
                        .role(AgMessageConfig.Role.MACHINE)
                        .durableBatch(options)
                        .durableBatch(true)
                        .build()
                        .durableBatchOptions
                        .maxItems);
    }

    @Test
    void eachExplicitOptionEnforcesTheNodeBoundsAndCrossFieldRules() {
        invalid(() -> DurableBatchOptions.builder().waitMs(-1).build());
        invalid(() -> DurableBatchOptions.builder().waitMs(6).build());
        invalid(() -> DurableBatchOptions.builder().maxItems(0).build());
        invalid(() -> DurableBatchOptions.builder().maxItems(33).build());
        invalid(() -> DurableBatchOptions.builder().maxRequestBytes(0).build());
        invalid(() -> DurableBatchOptions.builder().maxRequestBytes(196609).build());
        invalid(() -> DurableBatchOptions.builder().maxQueuedItems(0).build());
        invalid(() -> DurableBatchOptions.builder().maxQueuedItems(1025).build());
        invalid(() -> DurableBatchOptions.builder().maxQueuedBytes(0).build());
        invalid(() -> DurableBatchOptions.builder().maxQueuedBytes(33554433).build());
        invalid(() -> DurableBatchOptions.builder().maxGroups(0).build());
        invalid(() -> DurableBatchOptions.builder().maxGroups(129).build());
        invalid(() -> DurableBatchOptions.builder().maxInFlightGroups(0).build());
        invalid(() -> DurableBatchOptions.builder().maxGroups(2).maxInFlightGroups(3).build());
        invalid(() -> DurableBatchOptions.builder().maxRetriesPerConnection(-1).build());
        invalid(() -> DurableBatchOptions.builder().maxRetriesPerConnection(6).build());
        invalid(() -> DurableBatchOptions.builder().retryInitialBackoffMs(0).build());
        invalid(() -> DurableBatchOptions.builder().retryInitialBackoffMs(60001).build());
        invalid(
                () ->
                        DurableBatchOptions.builder()
                                .retryInitialBackoffMs(10)
                                .retryMaxBackoffMs(9)
                                .build());
        invalid(() -> DurableBatchOptions.builder().retryMaxBackoffMs(600001).build());
        invalid(() -> DurableBatchOptions.builder().claimLeaseMs(99).build());
        invalid(() -> DurableBatchOptions.builder().claimLeaseMs(600001).build());
        assertArrayEquals(
                new int[] {0, 1, 1, 1, 1, 1, 1, 0, 1, 1, 100},
                values(
                        DurableBatchOptions.builder()
                                .waitMs(0)
                                .maxItems(1)
                                .maxRequestBytes(1)
                                .maxQueuedItems(1)
                                .maxQueuedBytes(1)
                                .maxGroups(1)
                                .maxInFlightGroups(1)
                                .maxRetriesPerConnection(0)
                                .retryInitialBackoffMs(1)
                                .retryMaxBackoffMs(1)
                                .claimLeaseMs(100)
                                .build()));
        // Node validates supplied fields, retaining defaults for omitted dependent fields.
        assertEquals(4, DurableBatchOptions.builder().maxGroups(1).build().maxInFlightGroups);
        assertEquals(
                2000,
                DurableBatchOptions.builder()
                        .retryInitialBackoffMs(3000)
                        .build()
                        .retryMaxBackoffMs);
    }

    private static void invalid(org.junit.jupiter.api.function.Executable work) {
        assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class, work).getCode());
    }

    private static int[] values(DurableBatchOptions o) {
        return new int[] {
            o.waitMs,
            o.maxItems,
            o.maxRequestBytes,
            o.maxQueuedItems,
            o.maxQueuedBytes,
            o.maxGroups,
            o.maxInFlightGroups,
            o.maxRetriesPerConnection,
            o.retryInitialBackoffMs,
            o.retryMaxBackoffMs,
            o.claimLeaseMs
        };
    }
}

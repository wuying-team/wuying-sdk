package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.transport.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;

class HostDiagnosticsFakeIT {
    @TempDir Path temp;
    static final class Sink implements Logger {
        final List<Map<?, ?>> events = new CopyOnWriteArrayList<>();
        public void info(String message, Object... values) { fail("Unexpected diagnostic level"); }
        public void warn(String message, Object... values) { fail("Unexpected diagnostic level"); }
        public void error(String message, Object... values) { fail("Unexpected diagnostic level"); }
        public void debug(String message, Object... values) {
            assertEquals("relay_request_write", message);
            events.add(new LinkedHashMap<>((Map<?, ?>)values[0]));
            throw new IllegalStateException("diagnostic sink failure must be isolated");
        }
    }

    @Test void actualSocketWritesReportOnlyWhitelistedMetadataAndDoNotAwaitLogger() throws Exception {
        Sink sink = new Sink();
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("diagnostics.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = HostTestFactory.create(
                        AgMessageConfig.builder(peer.server.url("/").toString()).disableGroupMessage(true)
                                .sdk(SdkConfig.builder().logger(sink).build()).build(),
                        c -> new AgMessageClient.Credential("human", "credential-secret"), store, peer.environment())) {
            peer.broadcast = true;
            get(client.connect(ctx));
            Map<String, Object> options = new HashMap<>();
            options.put("requestId", "diagnostic-request"); options.put("targetUserId", "machine");
            options.put("data", Collections.singletonMap("secret-payload", "payload-secret"));
            assertNotNull(get(client.relayRequest(options, ctx)));
            HostFakeIT.waitFor(() -> sink.events.size() == 4);
            List<String> stages = new ArrayList<>();
            Set<String> fields = new HashSet<>(Arrays.asList("requestId", "sessionId", "clientInstanceId",
                    "attempt", "atMs", "createdAtMs", "issuedAtMs", "elapsedUs", "failed",
                    "writeBoundary", "droppedEvents", "stage"));
            for (Map<?, ?> event : sink.events) {
                assertEquals(fields, event.keySet());
                assertEquals("diagnostic-request", event.get("requestId"));
                assertEquals("socket_send_call", event.get("writeBoundary"));
                assertEquals(Boolean.FALSE, event.get("failed"));
                stages.add((String)event.get("stage"));
                assertFalse(event.toString().contains("credential-secret"));
                assertFalse(event.toString().contains("payload-secret"));
            }
            assertEquals(Arrays.asList("created", "enqueued", "write_started", "write_finished"), stages);
            assertEquals(1, peer.relayRequests.size());
            assertNull(peer.failure.get());
        }
    }

    @Test void disabledDiagnosticsPreserveTheSameRequestAndResult() throws Exception {
        Sink sink = new Sink();
        assertTrue(SdkConfig.builder().build().isRelayRequestDiagnostics());
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("disabled.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = HostTestFactory.create(
                        AgMessageConfig.builder(peer.server.url("/").toString()).disableGroupMessage(true)
                                .sdk(SdkConfig.builder().logger(sink).relayRequestDiagnostics(false).build()).build(),
                        c -> new AgMessageClient.Credential("human", "credential-secret"), store, peer.environment())) {
            peer.broadcast = true;
            get(client.connect(ctx));
            Map<String, Object> options = new HashMap<>();
            options.put("requestId", "disabled-request"); options.put("targetUserId", "machine");
            options.put("data", Collections.singletonMap("opaque", true));
            Map<String, Object> response = get(client.relayRequest(options, ctx));
            assertEquals("disabled-request", response.get("requestId"));
            assertEquals(1, peer.relayRequests.size());
            assertTrue(sink.events.isEmpty());
            assertNull(peer.failure.get());
        }
    }
}

package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

class LiveProcessToolActivityTest {
    private JsonNode fixture() throws Exception {
        // Exact metadata-only output of the frozen Gateway catalog/eventHandler serializer.
        return ToolActivityFixtures.read("gateway-tool-activity.json");
    }

    private JsonNode row(JsonNode frame) {
        return NodeParityTest.row("hub", "hub_frame", text(frame, "sequence"), frame);
    }

    @Test
    void generatedPublishedSnapshotKeepsOneToolAndUsesOnlyExplicitTerminalStatus() throws Exception {
        JsonNode frames = fixture();
        LiveProcessProjection p = new LiveProcessProjection("runtime", "root");
        p.accept(row(frames.get(0)), true);
        assertEquals(1, p.snapshot().items.size());
        JsonNode first = Json.tree(p.snapshot()).path("items").get(0);
        assertEquals("tool", text(first, "kind"));
        assertEquals("running", text(first, "state"));
        assertEquals("exec_command", text(first.path("payload"), "name"));
        assertEquals("functions.exec_command:0", text(first, "toolCallId"));
        JsonNode watermark = first.path("liveProgress").deepCopy();
        p.accept(row(frames.get(0)), false);
        assertEquals(watermark, Json.tree(p.snapshot()).path("items").get(0).path("liveProgress"));
        p.accept(row(frames.get(1)), true);
        assertEquals(1, p.snapshot().items.size());
        assertEquals("completed", p.snapshot().items.get(0).state);
        assertEquals(1, Json.tree(p.snapshot()).path("diagnostics").path("tools").asInt());
    }

    @Test
    void unknownActivityTypesRemainIgnoredEvenWhenTheirContentLooksLikeATool() throws Exception {
        for (String type : Arrays.asList("other", "agent-gateway.tool-activity.v2")) {
            ObjectNode frame = fixture().get(0).deepCopy();
            ((ObjectNode) frame.path("body")).put("activityType", type);
            LiveProcessProjection p = new LiveProcessProjection("runtime", "root");
            p.accept(row(frame), true);
            assertTrue(p.snapshot().items.isEmpty());
        }
    }

    @Test
    void originalPrivateAndRootGuardsAndRequiredToolIdentityStillApply() throws Exception {
        for (String invalid : Arrays.asList("private", "root", "toolId")) {
            ObjectNode frame = fixture().get(0).deepCopy();
            if (invalid.equals("private")) frame.put("visibility", "private");
            if (invalid.equals("toolId")) {
                ObjectNode content = (ObjectNode) frame.path("body").path("content");
                content.remove("toolCallId");
                content.remove("tool_call_id");
            }
            ObjectNode row = (ObjectNode) row(frame);
            if (invalid.equals("root")) row.put("RootConversationID", "foreign");
            LiveProcessProjection p = new LiveProcessProjection("runtime", "root");
            p.accept(row, true);
            assertTrue(p.snapshot().items.isEmpty());
        }
    }

    @Test
    void thePreviouslySupportedExactCustomToolAliasIsRetained() {
        LiveProcessProjection p = new LiveProcessProjection("runtime", "root");
        p.accept(NodeParityTest.hub(1, "CUSTOM", "name", "agent-gateway.tool.v1", "value",
                object("toolCallId", "legacy", "status", "cancelled")), true);
        assertEquals(1, p.snapshot().items.size());
        assertEquals("cancelled", p.snapshot().items.get(0).state);
    }
}

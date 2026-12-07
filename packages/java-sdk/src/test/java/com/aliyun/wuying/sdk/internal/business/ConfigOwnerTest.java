package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.EffectiveConfig;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.TestFactory;

class ConfigOwnerTest {
    @TestFactory
    List<DynamicTest> desiredModelUsesConversationModeOwner() {
        String[][] cases = {
            {"primary_stale_coordinator", "primary", "new/model", "old/model", "coordinator", "active", "new/model"},
            {"primary_absent_model", "primary", "", "old/model", "coordinator", "active", ""},
            {"group_active_coordinator", "group", "root/hint", "coordinator/model", "coordinator", "active", "coordinator/model"},
            {"group_removed_coordinator", "group", "root/hint", "old/model", "coordinator", "removed", "root/hint"},
            {"group_participant", "group", "root/hint", "other/model", "participant", "active", "root/hint"},
            {"child_not_owner", "child", "child/model", "old/model", "coordinator", "active", ""},
            {"delegated_not_owner", "child_delegated", "child/model", "old/model", "coordinator", "active", ""},
            {"internal_not_owner", "internal", "internal/model", "old/model", "coordinator", "active", ""},
            {"unknown_not_owner", "new-role", "unknown/model", "old/model", "coordinator", "active", ""},
            {"missing_role_not_owner", "", "unknown/model", "old/model", "coordinator", "active", ""}
        };
        List<DynamicTest> tests = new ArrayList<>();
        for (String[] tc : cases) {
            tests.add(DynamicTest.dynamicTest(tc[0], () -> {
                List<JsonNode> rows = new ArrayList<>(Arrays.asList(
                    row("conversation", "360", "root", object("op", "upsert", "conversation_id", "root", "root_conversation_id", "root", "conversation_role", tc[1], "model", tc[2], "permission_preset", "ask", "group_config_revision", "7", "status", "idle")),
                    row("conversation_member", "357", "member", object("op", "upsert", "conversation_id", "root", "root_conversation_id", "root", "member_id", "member", "role", tc[4], "status", tc[5], "model", tc[3], "agent_identity_id", "agent"))));
                for (int order = 0; order < 2; order++) {
                    if (order == 1) Collections.reverse(rows);
                    Projector.View view = Projector.project("runtime", rows);
                    EffectiveConfig config = view.configs.get("root");
                    if (!tc[1].equals("primary") && !tc[1].equals("group")) {
                        assertNull(config, "non-owner role must not gain config");
                        assertTrue(view.conversations.isEmpty());
                        continue;
                    }
                    assertNotNull(config);
                    assertEquals(tc[6], config.desired.modelId == null ? "" : config.desired.modelId);
                    String version = tc[1].equals("group") ? "7" : "cfg:" + Json.hash((tc[2] + "\0ask").getBytes(StandardCharsets.UTF_8)).substring(7);
                    assertEquals(version, config.writeVersion, "original owner writeVersion must remain unchanged");
                    assertEquals(version, view.members.get("root").get(0).writeVersion);
                    assertEquals("unknown", config.application);
                }
            }));
        }
        return tests;
    }

    private static JsonNode row(String type, String id, String key, JsonNode payload) {
        return object("ID", id, "Source", "store", "DataType", type, "EntityKey", key, "RootConversationID", "root", "Payload", payload.toString());
    }
}

package com.aliyun.wuying.sdk.internal.business;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import org.junit.jupiter.api.*;
import java.io.*;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

class ProjectionTest {
    @TestFactory List<DynamicTest> frozenGoJsProjectionVectors() throws Exception {
        byte[] fixture;
        try (InputStream input = getClass().getResourceAsStream("/protocol/business/projection.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] bytes = new byte[4096]; int n;
            while ((n = input.read(bytes)) != -1) { out.write(bytes, 0, n); } fixture = out.toByteArray();
        }
        List<DynamicTest> tests = new ArrayList<>();
        for (JsonNode test : Json.parse(fixture).path("cases")) {
            tests.add(DynamicTest.dynamicTest(test.path("name").asText(), () -> {
                List<JsonNode> rows = new ArrayList<>(); test.path("rows").forEach(rows::add);
                Projector.View view = Projector.project("runtime", rows); JsonNode actual = normalized(test.path("name").asText(), view);
                assertEquals(test.path("expected"), actual);
                Collections.reverse(rows); assertEquals(actual, normalized(test.path("name").asText(), Projector.project("runtime", rows)));
            }));
        } assertEquals(4, tests.size()); return tests;
    }
    private static JsonNode normalized(String name, Projector.View v) {
        List<JsonNode> conversations = new ArrayList<>(), messages = new ArrayList<>(), turns = new ArrayList<>(); ObjectNode configs = Json.object();
        for (Conversation c : v.conversations) { conversations.add(object("conversationId", c.conversationId, "name", c.name, "mode", c.mode, "revision", c.revision)); }
        for (Message m : v.messages) { messages.add(object("conversationId", m.conversationId, "messageId", m.messageId, "turnId", m.turnId, "state", m.state, "position", m.position, "revision", m.revision, "blocks", m.blocks, "actor", m.sender.actor, "displayName", m.sender.displayName)); }
        for (Turn t : v.turns) { turns.add(object("conversationId", t.conversationId, "turnId", t.turnId, "state", t.state, "revision", t.revision)); }
        v.configs.forEach((id,c) -> configs.set(id, object("desired", c.desired, "writeVersion", c.writeVersion, "application", c.application)));
        Comparator<JsonNode> order = Comparator.comparing(n -> stable(n).toString()); conversations.sort(order); messages.sort(order); turns.sort(order);
        return object("name", name, "conversations", conversations, "messages", messages, "turns", turns, "configs", configs);
    }
}

package com.aliyun.wuying.sdk.internal.protocol;

import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.DoubleNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import static org.junit.jupiter.api.Assertions.*;

class ProtocolTest {
    private static byte[] utf8(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    private static JsonNode fixture(String s) { return FrameRules.resource("/protocol/" + s); }
    private static String repeat(String s, int n) { return String.join("", Collections.nCopies(n, s)); }

    @TestFactory List<DynamicTest> envelopes() {
        List<DynamicTest> tests = new ArrayList<>();
        for (String path : new String[]{"agmsg/agmsg/vectors.json", "relay/protocol/golden/envelope-valid.json", "relay/protocol/golden/envelope-invalid.json"}) {
            boolean ag = path.startsWith("agmsg");
            for (JsonNode v : fixture(path).path("vectors")) {
                tests.add(DynamicTest.dynamicTest(path + "/" + v.path("id").asText(), () -> {
                    byte[] wire = v.has("raw") ? utf8(v.get("raw").asText()) : Json.bytes(v.get("frame"));
                    boolean outbound = !v.path("direction").asText().equals("im_to_sdk");
                    check(v.get("expect"), () -> { if (ag) { AgMessageCodec.decode(wire, outbound); } else { RelayCodec.decode(wire, outbound); } });
                }));
            }
        }
        return tests;
    }
    @TestFactory List<DynamicTest> canonical() {
        List<DynamicTest> tests = new ArrayList<>();
        for (String path : new String[]{"agmsg/agmsg/vectors.json", "relay/protocol/golden/canonical-json.json"}) {
            for (JsonNode v : fixture(path).path(path.startsWith("agmsg") ? "canonical" : "vectors")) {
                tests.add(DynamicTest.dynamicTest(v.path("id").asText(), () -> {
                    JsonNode input = Json.parse(utf8(v.path(v.has("raw") ? "raw" : "data").asText()));
                    byte[] got = Json.canonical(input);
                    assertEquals(v.path("canonical").asText(), new String(got, StandardCharsets.UTF_8));
                    if (v.has("hash")) { assertEquals(v.get("hash").asText(), Json.hash(got)); }
                }));
            }
        }
        return tests;
    }
    @TestFactory List<DynamicTest> recentWireExtensions() {
        List<DynamicTest> tests = new ArrayList<>();
        for (String file : new String[]{"on-demand-vectors", "client-info-vectors", "stream-vectors"}) {
            for (JsonNode v : fixture("agmsg/agmsg/" + file + ".json").path("cases")) {
                tests.add(DynamicTest.dynamicTest(file + "/" + v.path("name").asText(), () -> {
                    Runnable action;
                    if (file.equals("stream-vectors")) { action = () -> AgMessageCodec.stream(Json.parse(utf8(v.path("meta").asText()))); }
                    else if (file.equals("client-info-vectors")) { action = () -> FrameRules.clientInfo(v.get("value")); }
                    else { action = () -> AgMessageCodec.decode(utf8(v.path("wire").asText()), v.path("direction").asText().equals("sdk_to_im")); }
                    if (v.path("valid").asBoolean()) { action.run(); } else { assertThrows(BusinessException.class, action::run); }
                }));
            }
        }
        return tests;
    }
    @TestFactory List<DynamicTest> relayDataBoundaries() {
        List<DynamicTest> tests = new ArrayList<>();
        for (JsonNode v : fixture("relay/protocol/golden/data-boundaries.json").path("vectors")) {
            tests.add(DynamicTest.dynamicTest(v.path("id").asText(), () -> {
                String raw;
                if (v.has("build")) {
                    JsonNode b = v.get("build");
                    if (b.path("kind").asText().equals("string")) {
                        String c = b.path("char").asText("a"); raw = "\"" + repeat(c, (b.path("canonicalBytes").asInt() - 2) / utf8(c).length) + "\"";
                    } else { int n = b.path("depth").asInt(); raw = repeat("[", n) + "\"x\"" + repeat("]", n); }
                } else { raw = new String(Json.bytes(v.get("data")), StandardCharsets.UTF_8); }
                byte[] wire = utf8("{\"version\":1,\"type\":\"request\",\"requestId\":\"r\",\"targetUserId\":\"u\",\"mode\":\"async\",\"issuedAt\":1,\"dedupEpoch\":\"e\",\"data\":" + raw + "}");
                check(v.get("expect"), () -> RelayCodec.decode(wire, true));
            }));
        }
        return tests;
    }
    @TestFactory List<DynamicTest> recentSelection() {
        List<DynamicTest> tests = new ArrayList<>();
        for (JsonNode v : fixture("agmsg/agmsg/recent-vectors.json").path("cases")) {
            tests.add(DynamicTest.dynamicTest("recent/" + v.path("name").asText(), () -> {
                if (v.path("valid").asBoolean()) { RecentGroups.validate(v.get("result"), 5); }
                else { assertThrows(BusinessException.class, () -> RecentGroups.validate(v.get("result"), 5)); }
            }));
        }
        return tests;
    }
    @Test void rejectsMalformedUtf8AndLoneSurrogatesWithoutEchoingData() {
        assertThrows(BusinessException.class, () -> Json.parse(new byte[]{34, (byte) 0xc0, (byte) 0xaf, 34}));
        for (String raw : new String[]{"\"\\ud800\"", "{\"\\udc00\":0}", "{}{}", "{\"a\":1,\"a\":2}"}) {
            BusinessException e = assertThrows(BusinessException.class, () -> Json.parse(utf8(raw)));
            assertEquals("wuying: PROTOCOL_ERROR (outcome=not_started)", e.getMessage());
        }
    }
    @Test void localLimitOnlyTightensAndPersistLimitIsIndependent() {
        JsonNode value = Json.tree(repeat("x", 1048575));
        RelayCodec.data(value, 0, false);
        assertEquals("DATA_TOO_LARGE", assertThrows(BusinessException.class, () -> RelayCodec.data(value, 0, true)).getCode());
        assertThrows(BusinessException.class, () -> RelayCodec.data(value, RelayCodec.MAX_DATA_BYTES + 1, false));
    }
    @Test void versionCannotWrapToOneAndHandshakeNullIsNotAbsence() {
        String hello = "{\"version\":1,\"type\":\"hello\",\"frameId\":\"f\",\"peerKind\":\"human\",\"auth\":{\"token\":\"t\"},\"data\":null}";
        for (String version : new String[]{"4294967297", "1.0", "\"1\"", "null"}) {
            assertEquals("UNSUPPORTED_VERSION", assertThrows(BusinessException.class,
                    () -> RelayCodec.decode(utf8(hello.replace("\"version\":1", "\"version\":" + version)), true)).getCode());
        }
        for (String field : new String[]{"\"userId\":null", "\"platformId\":null"}) {
            assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class,
                    () -> RelayCodec.decode(utf8(hello.replace("\"token\":\"t\"", "\"token\":\"t\"," + field)), true)).getCode());
        }
        assertEquals("PROTOCOL_ERROR", assertThrows(BusinessException.class, () -> RelayCodec.decode(
                utf8(hello.replace("\"data\":null", "\"data\":null,\"acceptSyncRequests\":null")), true)).getCode());
    }
    @Test void rejectsNonFiniteValuesWithoutConvertingThemToStrings() {
        for (double number : new double[]{Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY}) {
            assertThrows(BusinessException.class, () -> Json.tree(number));
            assertThrows(BusinessException.class, () -> Json.bytes(number));
            assertThrows(BusinessException.class, () -> Json.canonical(DoubleNode.valueOf(number)));
            ObjectNode frame = (ObjectNode) Json.parse(utf8("{\"version\":1,\"type\":\"request\",\"requestId\":\"r\",\"targetUserId\":\"u\",\"mode\":\"async\",\"issuedAt\":1,\"dedupEpoch\":\"e\",\"data\":null}"));
            frame.set("data", Json.array().add(DoubleNode.valueOf(number)));
            assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class, () -> RelayCodec.encode(frame)).getCode());
        }
        assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class,
                () -> Json.canonical(Json.tree(new java.math.BigInteger("9007199254740992")))).getCode());
    }
    @Test void preservesRelayEscapeAndAsyncDeliveryErrorClasses() {
        String request = "{\"version\":1,\"type\":\"request\",\"requestId\":\"r\",\"targetUserId\":\"u\",\"mode\":\"async\",\"issuedAt\":1,\"dedupEpoch\":\"e\",\"data\":null}";
        for (String escape : new String[]{"\\x", "\\u12xz", "\\u0"}) {
            assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class,
                    () -> RelayCodec.decode(utf8(request.replace("\"data\":null", "\"data\":\"" + escape + "\"")), true)).getCode());
        }
        String delivery = request.replace("\"type\":\"request\"", "\"type\":\"delivery\",\"senderUserId\":\"s\",\"groupId\":\"g\",\"deliveryId\":\"d\",\"acceptedAt\":1,\"timeoutMs\":0");
        assertEquals("PROTOCOL_ERROR", assertThrows(BusinessException.class, () -> RelayCodec.decode(utf8(delivery), false)).getCode());
        ObjectNode page = (ObjectNode) Json.parse(utf8("{\"version\":1,\"type\":\"history_page\",\"frameId\":\"f\",\"groupId\":\"g\",\"data\":{\"records\":[],\"nextCursor\":null,\"snapshotMaxSeq\":\"0\"}}"));
        ((ObjectNode) page.get("data")).put("nextCursor", repeat("x", 2049));
        assertEquals("PROTOCOL_ERROR", assertThrows(BusinessException.class, () -> RelayCodec.decode(Json.bytes(page), false)).getCode());
    }
    private static void check(JsonNode expected, Runnable action) {
        if (expected.path("verdict").asText().equals("accept")) { action.run(); }
        else { assertEquals(expected.path("errorCode").asText(), assertThrows(BusinessException.class, action::run).getCode()); }
    }
}

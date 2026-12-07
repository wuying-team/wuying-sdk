package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.object;
import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.manager.SkillManager;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.Path;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** Real public managers and local TLS CloudService transport; synthetic credentials only. */
class SkillSubAgentProviderFakeIT {
    @TempDir Path directory;
    private CloudContractFakeIT peer;
    private static final List<String> ACTIONS = Arrays.asList("ListInstalledSkills", "ListAgentAuthedSkills", "SetSkillEnabled", "EntInstallSkills", "EntUninstallSkills");
    @BeforeEach void before() throws Exception { peer = new CloudContractFakeIT(); peer.temp = directory; peer.before(); }
    @AfterEach void after() { peer.after(); }

    @TestFactory List<DynamicTest> explicitProviderReachesAllFiveCloudActions() {
        List<DynamicTest> tests = new ArrayList<>();
        for (String action : ACTIONS) tests.add(DynamicTest.dynamicTest(action, () -> {
            call(action, object("subAgentProvider", "Mind-Agent"));
            Map<String,String> request = latest(action);
            assertEquals("Mind-Agent", request.get("SubAgentProvider"));
            assertEquals("2025-07-30", request.get("Version"));
            assertEquals("runtime", request.get(action.equals("ListInstalledSkills") || action.equals("SetSkillEnabled") ? "DesktopId" : "IdentityId"));
            assertEquals(1, peer.received.stream().filter(r -> action.equals(r.get("Action"))).count(), "one original cloud action; no replay");
            assertNoProviderOnTaskObservation();
        }));
        return tests;
    }

    @TestFactory List<DynamicTest> omittedAndNullProviderKeepExistingCloudWire() {
        List<DynamicTest> tests = new ArrayList<>();
        for (String action : ACTIONS) tests.add(DynamicTest.dynamicTest(action, () -> {
            for (JsonNode optional : Arrays.asList(object(), object("subAgentProvider", null))) {
                call(action, optional);
                assertFalse(latest(action).containsKey("SubAgentProvider"), "default routing remains server-owned");
            }
            assertNoProviderOnTaskObservation();
        }));
        return tests;
    }

    @TestFactory List<DynamicTest> invalidProviderIsRejectedBeforeAnyCloudRequest() {
        List<DynamicTest> tests = new ArrayList<>();
        for (String action : ACTIONS) tests.add(DynamicTest.dynamicTest(action, () -> {
            for (String invalid : Arrays.asList("", " ", "../other", "MindAgent2", "a_b", "é", "A\n", String.join("", Collections.nCopies(65,"a")))) {
                int before = peer.received.size();
                java.util.concurrent.ExecutionException wrapper = assertThrows(java.util.concurrent.ExecutionException.class, () -> call(action, object("subAgentProvider", invalid)));
                assertTrue(wrapper.getCause() instanceof BusinessException);
                BusinessException error = (BusinessException) wrapper.getCause();
                assertEquals("INVALID_ARGUMENT", error.getCode());
                assertEquals("not_started", error.getOutcome());
                assertEquals(before, peer.received.size(), "invalid native provider cannot dispatch");
            }
        }));
        return tests;
    }

    @Test void dtoFieldIsOptionalAndFreezesCamelPascalSnakeAliases() throws Exception {
        for (Class<?> type : Arrays.asList(ListInstalledSkillsRequest.class, ListAgentAuthedSkillsRequest.class, SetSkillEnabledRequest.class, EntInstallSkillsRequest.class, EntUninstallSkillsRequest.class)) {
            assertEquals(String.class, type.getField("subAgentProvider").getType());
            Object absent = type.getDeclaredConstructor().newInstance();
            assertNull(type.getField("subAgentProvider").get(absent));
            assertFalse(Json.tree(absent).has("subAgentProvider"));
            for (String name : Arrays.asList("subAgentProvider", "SubAgentProvider", "sub_agent_provider")) {
                Object decoded = Json.convert(object(name, "MindAgent"), type);
                assertEquals("MindAgent", type.getField("subAgentProvider").get(decoded));
                assertEquals("MindAgent", Json.tree(decoded).path("subAgentProvider").asText());
            }
        }
    }

    @Test void providerBoundariesAreExactAndDoNotSupplyADefault() throws Exception {
        for (String valid : Arrays.asList("-", "A", String.join("",Collections.nCopies(64,"a")))) {
            call("ListInstalledSkills", object("subAgentProvider",valid));
            assertEquals(valid,latest("ListInstalledSkills").get("SubAgentProvider"));
        }
    }

    private Map<String,String> latest(String action) {
        for (int i=peer.received.size()-1; i>=0; i--) if (action.equals(peer.received.get(i).get("Action"))) return peer.received.get(i);
        throw new AssertionError("actual cloud action not observed");
    }
    private void assertNoProviderOnTaskObservation() { for (Map<String,String> row : peer.received) if ("BatchGetOperationTask".equals(row.get("Action"))) assertFalse(row.containsKey("SubAgentProvider")); }
    private void call(String action, JsonNode optional) throws Exception {
        com.fasterxml.jackson.databind.node.ObjectNode args = object("runtimeId", "runtime", "skillNames", Collections.singletonList("skill"), "enabled", false, "skillIds", Collections.singletonList("skill"), "skillInfos", Collections.singletonList(object("skillId", "skill")));
        optional.fields().forEachRemaining(e -> args.set(e.getKey(), e.getValue()));
        try (CallContext ctx = CallContext.defaults()) {
            SkillManager manager = peer.client.buildSkillManager(ctx);
            switch(action) {
                case "ListInstalledSkills": get(manager.listInstalledSkills(Json.convert(args,ListInstalledSkillsRequest.class),ctx)); break;
                case "ListAgentAuthedSkills": get(manager.listAgentAuthedSkills(Json.convert(args,ListAgentAuthedSkillsRequest.class),ctx)); break;
                case "SetSkillEnabled": get(manager.setSkillEnabled(Json.convert(args,SetSkillEnabledRequest.class),ctx)); break;
                case "EntInstallSkills": get(manager.entInstallSkills(Json.convert(args,EntInstallSkillsRequest.class),ctx)); break;
                case "EntUninstallSkills": get(manager.entUninstallSkills(Json.convert(args,EntUninstallSkillsRequest.class),ctx)); break;
                default: throw new AssertionError("unexpected local test action");
            }
        }
    }
}

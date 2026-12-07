package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.model.Runtime;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.object;
import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.Function;
import mockwebserver3.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** Real HTTPS cloud requests: Node response shapes, scope, defaults and mutation boundaries. */
class CloudNodeParityFakeIT {
    @TempDir Path directory;
    private CloudContractFakeIT peer;
    private final List<Map<String, String>> requests = new CopyOnWriteArrayList<>();

    @BeforeEach void before() throws Exception {
        peer = new CloudContractFakeIT();
        peer.temp = directory;
        peer.before();
    }

    @AfterEach void after() { peer.after(); }

    private void serve(Function<Map<String, String>, MockResponse> response) {
        peer.server.setDispatcher(new Dispatcher() {
            public MockResponse dispatch(RecordedRequest request) {
                try {
                    Map<String, String> values = new LinkedHashMap<>();
                    for (String part : request.getBody().utf8().split("&")) {
                        String[] pair = part.split("=", 2);
                        values.put(URLDecoder.decode(pair[0], "UTF-8"), URLDecoder.decode(pair[1], "UTF-8"));
                    }
                    requests.add(values);
                    return response.apply(values);
                } catch (Exception failure) { return new MockResponse.Builder().code(500).build(); }
            }
        });
    }

    private static MockResponse json(Object value) {
        return new MockResponse.Builder().body(new String(Json.bytes(value), StandardCharsets.UTF_8)).build();
    }

    private List<Map<String, String>> calls(String action) {
        List<Map<String, String>> result = new ArrayList<>();
        for (Map<String, String> row : requests) if (action.equals(row.get("Action"))) result.add(row);
        return result;
    }

    private static Object row(String id, String name, String status, String region) {
        return object("AgentInstanceId", id, "AgentInstanceName", name, "AgentProvider", "provider",
                "AgentInstanceStatus", status, "RegionId", region, "AgentImId", "im-" + id,
                "AliUid", "123", "RuntimeId", "runtime-" + id, "RuntimeType", "CloudDesktop", "OsType", "linux",
                "AvatarUrl", "https://avatar.example/" + id, "SimplePersonaType", "persona",
                "SimpleModelType", "model", "AgentPlatform", "ENTERPRISE",
                "RuntimeResourceInfo", object("ResourceId", "desktop-" + id));
    }

    @Test void runtimeDirectoryUsesTheInternalCloudActionWithoutOpeningIm() throws Exception {
        serve(p -> "ListAgentInstances".equals(p.get("Action"))
                ? json(object("Data", Collections.singletonList(row("a", "Alpha", "Running", "cn-a"))))
                : new MockResponse.Builder().code(400).build());
        try (CallContext ctx = CallContext.defaults()) {
            List<Runtime> result = get(peer.client.buildRuntimeManager(ctx).listRuntimes(ctx)).items;
            assertEquals(1, result.size());
            assertEquals("runtime-a", result.get(0).runtimeId);
            assertEquals("ENTERPRISE_AGENTIC_COMPUTER", calls("ListAgentInstances").get(0).get("AgentPlatform"));
            assertNotNull(calls("ListAgentInstances").get(0).get("LoginToken"));
            assertEquals(0, calls("ConsumerUserGetExtToken").size());
        }
    }

    @Test void everySceneFeatureIsAttemptedAndOneFailureKeepsOtherFeatureResults() throws Exception {
        serve(p -> {
            if ("DescribeUserResourceFeatures".equals(p.get("Action"))) return json(object("data", Collections.singletonList(
                    object("resourceFeatures", Arrays.asList(
                            object("featureList", Arrays.asList(object("featureId", "one", "featureName", "One", "icon", "i1"), object("featureId", "bad"))),
                            object("featureList", Collections.singletonList(object("featureId", "three", "featureName", "Three"))))))));
            if ("GenerateSceneUrl".equals(p.get("Action"))) {
                if ("bad".equals(p.get("Scene"))) return new MockResponse.Builder().code(503).body("{\"Code\":\"Unavailable\"}").build();
                return json(object("requestId", "request-" + p.get("Scene"), "url", "https://scene.example/" + p.get("Scene"), "expireTime", "later"));
            }
            return new MockResponse.Builder().code(400).build();
        });
        try (CallContext ctx = CallContext.defaults()) {
            GenerateSceneUrlRequest request = new GenerateSceneUrlRequest(); request.desktopId = "desktop";
            GenerateSceneUrlResponse result = get(peer.client.buildRuntimeManager(ctx).generateSceneUrl(request, ctx));
            assertEquals(2, result.items.size());
            assertEquals("one", result.items.get(0).feature.featureId);
            assertEquals("One", result.items.get(0).feature.featureName);
            assertEquals("i1", result.items.get(0).feature.icon);
            assertEquals("three", result.items.get(1).feature.featureId);
            assertEquals(result.items.get(0).url, result.url, "retain the old flat Java response as a compatibility view");
            assertEquals(3, calls("GenerateSceneUrl").size(), "no automatic retry of unknown URL writes");
            assertEquals("Web", calls("GenerateSceneUrl").get(0).get("ClientType"));
        }
    }

    @Test void emptyFeatureDirectoryFallsBackToOneEmptyScene() throws Exception {
        serve(p -> "DescribeUserResourceFeatures".equals(p.get("Action")) ? json(object("Data", Collections.emptyList()))
                : json(object("RequestId", "r", "Url", "https://scene.example/default")));
        try (CallContext ctx = CallContext.defaults()) {
            GenerateSceneUrlRequest request = new GenerateSceneUrlRequest(); request.desktopId = "desktop";
            GenerateSceneUrlResponse result = get(peer.client.buildRuntimeManager(ctx).generateSceneUrl(request, ctx));
            assertEquals(1, result.items.size());
            assertEquals("", result.items.get(0).feature.featureId);
            assertEquals(1, calls("GenerateSceneUrl").size());
        }
    }
    @Test void runtimeManagerDoesNotExposeTheProviderListName() {
        for (java.lang.reflect.Method method : com.aliyun.wuying.sdk.manager.RuntimeManager.class.getMethods()) {
            assertNotEquals("listAgentInstances", method.getName());
        }
    }

    @Test void skillMutationForwardsExplicitProviderPlatformWithoutGuessingFromProductIds() throws Exception {
        serve(p -> "BatchGetOperationTask".equals(p.get("Action"))
                ? json(object("operationTasks", Collections.singletonList(object("taskId", "task", "operationStatus", "success"))))
                : json(object("operationTasks", Collections.singletonList(object("taskId", "task", "skillId", "skill")))));
        try (CallContext ctx = CallContext.defaults()) {
            EntInstallSkillsRequest install = new EntInstallSkillsRequest();
            install.runtimeId = "service-confirmed-identity"; install.skillIds.add("skill");
            install.agentProvider = "provider-a"; install.agentPlatform = "platform-a";
            assertEquals(1, get(peer.client.buildSkillManager(ctx).entInstallSkills(install, ctx)).size());
            EntUninstallSkillsRequest uninstall = new EntUninstallSkillsRequest();
            uninstall.runtimeId = install.runtimeId; uninstall.agentProvider = "provider-b"; uninstall.agentPlatform = "platform-b";
            UninstallSkillInfo info = new UninstallSkillInfo(); info.skillId = "skill"; uninstall.skillInfos.add(info);
            get(peer.client.buildSkillManager(ctx).entUninstallSkills(uninstall, ctx));
            assertEquals("provider-a", calls("EntInstallSkills").get(0).get("AgentProvider"));
            assertEquals("platform-a", calls("EntInstallSkills").get(0).get("AgentPlatform"));
            assertEquals("provider-b", calls("EntUninstallSkills").get(0).get("AgentProvider"));
            assertEquals("platform-b", calls("EntUninstallSkills").get(0).get("AgentPlatform"));
            assertEquals(1, calls("EntInstallSkills").size()); assertEquals(1, calls("EntUninstallSkills").size());
        }
    }

    @Test void directCreditQueryDefaultsAndValidationDoNotChangeCloudCompatibilityAliases() throws Exception {
        serve(p -> json(object("Agents", Collections.emptyList(), "UsageInfoList", Collections.emptyList())));
        try (CallContext ctx = CallContext.defaults()) {
            CreditPackageQuery request = new CreditPackageQuery(); request.agentType = "billing"; request.agentIds.add("id");
            get(peer.client.buildCreditManager(ctx).describeCreditPackageAgents(request, ctx));
            assertEquals("true", calls("AnonymousDescribeCreditPackageAgents").get(0).get("FillAgent"));
            request.fillAgent = false;
            get(peer.client.buildCreditManager(ctx).describeCreditPackageAgents(request, ctx));
            assertFalse(calls("AnonymousDescribeCreditPackageAgents").get(1).containsKey("FillAgent"));
            get(peer.client.buildRuntimeManager(ctx).describeCreditPackageAgents(null, ctx));
            assertFalse(calls("AnonymousDescribeCreditPackageAgents").get(2).containsKey("FillAgent"));
            CreditPackageQuery bad = new CreditPackageQuery(); bad.agentType = "billing"; bad.agentIds.add(" ");
            assertEquals("INVALID_ARGUMENT", BusinessService.unwrap(assertThrows(ExecutionException.class,
                    () -> get(peer.client.buildCreditManager(ctx).describeCreditPackageAgents(bad, ctx)))).getCode());
            DescribeCreditUsageInfoRequest usage = new DescribeCreditUsageInfoRequest(); usage.usageType = "Agent";
            assertEquals("INVALID_ARGUMENT", BusinessService.unwrap(assertThrows(ExecutionException.class,
                    () -> get(peer.client.buildCreditManager(ctx).describeCreditUsageInfo(usage, ctx)))).getCode());
            assertEquals(3, calls("AnonymousDescribeCreditPackageAgents").size());
            assertEquals(0, calls("AnonymousDescribeCreditUsageInfo").size());
        }
    }

    @Test void camelEnvelopesAndNumericFieldsNormalizeLikeNodeWithoutScalingUnrelatedCredit() throws Exception {
        serve(p -> {
            if ("AnonymousDescribeCreditUsageInfo".equals(p.get("Action"))) return json(object("data", object("usageInfoList", Collections.singletonList(
                    object("usageInfoKey", "user", "usageInfo", object("periodTotalCredit", 125000, "periodUsedCredit", 25000, "totalUsedCredit", 19))))));
            return json(object("data", object("wyDrives", Collections.singletonList(object("wyDriveId", "drive")), "totalSize", 123, "usedSize", 7)));
        });
        try (CallContext ctx = CallContext.defaults()) {
            WyDrivePage drives = get(peer.client.buildAgentManager(ctx).describeWyDrives(new DescribeWyDrivesRequest(), ctx));
            assertEquals("drive", drives.items.get(0).wyDriveId); assertEquals(123, drives.totalSize);
            DescribeCreditUsageInfoRequest request = new DescribeCreditUsageInfoRequest(); request.usageType = "User";
            CreditUsageData usage = get(peer.client.buildCreditManager(ctx).describeCreditUsageInfo(request, ctx)).usageInfoList.get(0).usageInfo;
            assertEquals(1.25, usage.periodTotalCredit); assertEquals(0.25, usage.periodUsedCredit); assertEquals(19, usage.totalUsedCredit);
        }
    }

    @Test void transientReadsRetryWithinTheOriginalBudgetButWritesAreNotReplayed() throws Exception {
        AtomicInteger reads = new AtomicInteger();
        serve(p -> {
            if ("ListCategories".equals(p.get("Action"))) return reads.incrementAndGet() < 3
                    ? new MockResponse.Builder().code(503).body("{\"Code\":\"Unavailable\"}").build()
                    : json(object("Categories", Collections.emptyList()));
            return new MockResponse.Builder().code(503).body("{\"Code\":\"Unavailable\"}").build();
        });
        try (CallContext ctx = CallContext.defaults()) {
            assertEquals(0, get(peer.client.buildSkillManager(ctx).listCategories(ctx)).items.size());
            assertEquals(3, reads.get());
            ApproveFotaUpdateRequest update = new ApproveFotaUpdateRequest(); update.resourceId = "desktop"; update.appVersion = "2";
            assertThrows(ExecutionException.class, () -> get(peer.client.buildRuntimeManager(ctx).approveFotaUpdate(update, ctx)));
            assertEquals(1, calls("ApproveFotaUpdate").size());
        }
    }

    @Test void knowledgeListsAcceptCamelAndDataArraysAndRejectMissingRequiredLists() throws Exception {
        AtomicBoolean malformed = new AtomicBoolean();
        serve(p -> {
            if (malformed.get()) return json(object("data", object("files", null)));
            switch (p.get("Action")) {
                case "AnonymousListAgentKnowledgeSpaces": return json(object("data", Collections.singletonList(object("spaceId", "space"))));
                case "AnonymousListKnowledgeFiles": return json(object("requestId", "r", "data", Collections.singletonList(object("fileId", "file", "fileSize", 42))));
                case "AnonymousInitKnowledgeFileDownloadTasks": return json(object("data", object("tasks", Collections.singletonList(object("taskId", "task", "fileName", "server-name")))));
                case "AnonymousStartKnowledgeFileDownloadTasks": return json(object("data", Collections.singletonList(object("taskId", "task", "url", "https://download.example/file"))));
                default: return new MockResponse.Builder().code(400).build();
            }
        });
        try (CallContext ctx = CallContext.defaults()) {
            ListAgentKnowledgeSpacesRequest spaces = new ListAgentKnowledgeSpacesRequest(); spaces.agentId = "id"; spaces.agentType = "type";
            assertEquals("space", get(peer.client.buildAgentManager(ctx).listAgentKnowledgeSpaces(spaces, ctx)).items.get(0).spaceId);
            ListKnowledgeFilesRequest files = new ListKnowledgeFilesRequest(); files.knowledgeSpaceId = "space";
            Page<KnowledgeFile> result = get(peer.client.buildAgentManager(ctx).listKnowledgeFiles(files, ctx));
            assertEquals("file", result.items.get(0).fileId); assertNull(result.nextCursor);
            DownloadKnowledgeFilesRequest download = new DownloadKnowledgeFilesRequest(); download.knowledgeSpaceId = "space";
            DownloadFileRef file = new DownloadFileRef(); file.fileId = "file"; file.fileName = "caller-name"; download.files.add(file);
            assertEquals("server-name", get(peer.client.buildAgentManager(ctx).downloadKnowledgeFiles(download, ctx)).get(0).fileName);
            malformed.set(true);
            assertEquals("PROTOCOL_ERROR", BusinessService.unwrap(assertThrows(ExecutionException.class,
                    () -> get(peer.client.buildAgentManager(ctx).listKnowledgeFiles(files, ctx)))).getCode());
        }
    }
}

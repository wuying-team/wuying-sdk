package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import mockwebserver3.*;
import okhttp3.Protocol;
import okhttp3.tls.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
class CloudContractFakeIT {
    @TempDir Path temp;
    MockWebServer server; HandshakeCertificates trust; WuyingClient client; final List<Map<String,String>> received = new CopyOnWriteArrayList<>();
    @BeforeEach void before() throws Exception {
        HeldCertificate cert = new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build(); trust = new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build(); server = new MockWebServer(); server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1)); server.useHttps(new HandshakeCertificates.Builder().heldCertificate(cert).build().sslSocketFactory());
        server.setDispatcher(new Dispatcher() { @Override public MockResponse dispatch(RecordedRequest request) { try { Map<String,String> params = new LinkedHashMap<>(); for (String part : request.getBody().utf8().split("&")) { String[] pair = part.split("=",2); params.put(URLDecoder.decode(pair[0],"UTF-8"),URLDecoder.decode(pair[1],"UTF-8")); } received.add(params); Object data;
            switch(params.get("Action")) {
                case "DeleteWyDriveFile": data = object("RequestId","request"); break;
                case "AnonymousDescribeCreditUsageInfo": data = object("UsageInfoList",Collections.singletonList(object("UsageInfoKey","user","UsageInfo",object("PeriodTotalCredit",123456,"PeriodUsedCredit",100000,"TotalUsedCredit",7)))); break;
                case "AnonymousDescribeCreditPackageAgents": data = object("Agents",Collections.singletonList(object("AgentId","billing-agent","UsedCredit",1))); break;
                case "ListCategories": data = object("Categories",Collections.singletonList(object("CategoryId","category","CategoryName","Category"))); break;
                case "ListInstalledSkills": data = object("InstalledSkills",Collections.singletonList(object("SkillId","skill","SkillName","Skill","SupportOSList",Collections.singletonList(object("TagId","os","TagValue","linux"))))); break;
                case "ListAgentAuthedSkills": data = object("Skills",Collections.singletonList(object("SkillId","skill","UserEnabled",true)),"TotalCount",1); break;
                case "SetSkillEnabled": data = object("Data",object("TaskIds",Collections.singletonList("task"))); break;
                case "EntInstallSkills": case "EntUninstallSkills": data = object("OperationTasks",Collections.singletonList(object("TaskId","task","SkillId","skill"))); break;
                case "BatchGetOperationTask": data = object("OperationTasks",Collections.singletonList(object("TaskId","task","OperationStatus","success","SkillName","Skill"))); break;
                case "DescribeWyDrives": data = object("RequestId","r","Data",object("WyDrives",Collections.singletonList(object("WyDriveId","drive","TotalSize",123)),"TotalSize",123)); break;
                case "DescribeWyDriveFiles": data = object("RequestId","r","Data",object("WyDriveFiles",Collections.singletonList(object("FileId","file","ETag","tag")),"TotalCount",1)); break;
                case "AnonymousListAgentKnowledgeSpaces": data = object("KnowledgeSpaces",Collections.singletonList(object("SpaceId","space","WyDriveId","drive"))); break;
                case "AnonymousListKnowledgeFiles": data = object("Data",object("Files",Collections.singletonList(object("FileId","file","FileSize",42)),"TotalCount",1)); break;
                case "AnonymousInitKnowledgeFileDownloadTasks": data = object("Tasks",Collections.singletonList(object("TaskId","download"))); break;
                case "AnonymousStartKnowledgeFileDownloadTasks": data = object("TaskResults",Collections.singletonList(object("TaskId","download","Url","https://download.example/file"))); break;
                default: return new MockResponse.Builder().code(400).body("{\"Code\":\"UnexpectedAction\"}").build();
            } return new MockResponse.Builder().body(new String(Json.bytes(data),StandardCharsets.UTF_8)).build(); } catch (Exception e) { return new MockResponse.Builder().code(500).build(); } } }); server.start();
        String endpoint = server.url("/").toString(); SdkConfig config = SdkConfig.builder().dataPath(temp.resolve("cloud.db")).appStreamEndpoint(endpoint).salesEndpoint(endpoint).skillEndpoint(endpoint).build();
        client = new WuyingClient(ClientOptions.builder().loginToken("fake-token").sessionId("fake-session").endUserId("fake-user").build(),config,new ClientEnvironment() { @Override public HttpRpc http(SdkConfig c,Lifetime life) { return HttpTestFactory.trusted(trust,life); } });
    }
    @AfterEach void after() { client.close(); server.close(); }
    Map<String,String> action(String action) { return received.stream().filter(p -> p.get("Action").equals(action)).findFirst().orElseThrow(AssertionError::new); }
    @Test void cloudModelAndCreditContractsKeepDefaultsAndScaleOnlyPeriodFields() throws Exception { try (CallContext ctx = CallContext.defaults()) {
        DescribeCreditUsageInfoRequest usage = new DescribeCreditUsageInfoRequest(); usage.usageType = "User"; usage.agentIds.add("must-not-forward"); usage.fillAgent = true; CreditUsageData credit = ClientFakeIT.get(client.buildCreditManager(ctx).describeCreditUsageInfo(usage,ctx)).usageInfoList.get(0).usageInfo; assertEquals(1.23456,credit.periodTotalCredit,0.00000001); assertEquals(1,credit.periodUsedCredit); assertEquals(7,credit.totalUsedCredit); assertFalse(action("AnonymousDescribeCreditUsageInfo").containsKey("InstanceIds.1")); assertFalse(action("AnonymousDescribeCreditUsageInfo").containsKey("FillInstance"));
    } }
    @Test void skillsUseCorrectIdentityAndWaitWithoutRepeatingMutation() throws Exception { try (CallContext ctx = CallContext.defaults()) {
        assertEquals("category",ClientFakeIT.get(client.buildSkillManager(ctx).listCategories(ctx)).items.get(0).categoryId); ListInstalledSkillsRequest query = new ListInstalledSkillsRequest(); query.runtimeId = "runtime"; query.desktopId = "ignored"; assertEquals("linux",ClientFakeIT.get(client.buildSkillManager(ctx).listInstalledSkills(query,ctx)).items.get(0).supportOsList.get(0).tagValue); assertEquals("runtime",action("ListInstalledSkills").get("DesktopId"));
        SetSkillEnabledRequest enabled = new SetSkillEnabledRequest(); enabled.runtimeId = "runtime"; enabled.skillNames.add("Skill"); enabled.enabled = true; assertEquals("success",ClientFakeIT.get(client.buildSkillManager(ctx).setSkillEnabled(enabled,ctx)).get(0).operationStatus); assertEquals("Skill",action("SetSkillEnabled").get("SkillNames.1")); assertEquals(1,received.stream().filter(p -> p.get("Action").equals("SetSkillEnabled")).count()); assertEquals("task",action("BatchGetOperationTask").get("TaskIds.1"));
        EntInstallSkillsRequest install = new EntInstallSkillsRequest(); install.runtimeId = "runtime"; install.skillIds.add("skill"); ClientFakeIT.get(client.buildSkillManager(ctx).entInstallSkills(install,ctx)); assertEquals("runtime",action("EntInstallSkills").get("IdentityId")); assertEquals("2025-07-30",action("EntInstallSkills").get("Version"));
    } }
    @Test void cloudFilesAndKnowledgePreserveFieldMappingsAndDownloadTaskBinding() throws Exception { try (CallContext ctx = CallContext.defaults()) {
        WyDrivePage drives = ClientFakeIT.get(client.buildAgentManager(ctx).describeWyDrives(new DescribeWyDrivesRequest(),ctx)); assertEquals("drive",drives.items.get(0).wyDriveId); assertEquals(123,drives.totalSize); assertEquals("AIAgentProducts",action("DescribeWyDrives").get("ProductType"));
        DescribeWyDriveFilesRequest files = new DescribeWyDriveFilesRequest(); files.regionId = "cn-shanghai"; files.wyDriveId = "drive"; assertEquals("file",ClientFakeIT.get(client.buildAgentManager(ctx).describeWyDriveFiles(files,ctx)).items.get(0).fileId);
        ListAgentKnowledgeSpacesRequest spaces = new ListAgentKnowledgeSpacesRequest(); spaces.agentId = "billing-agent"; spaces.agentType = "type"; assertEquals("space",ClientFakeIT.get(client.buildAgentManager(ctx).listAgentKnowledgeSpaces(spaces,ctx)).items.get(0).spaceId);
        DownloadKnowledgeFilesRequest request = new DownloadKnowledgeFilesRequest(); request.knowledgeSpaceId = "space"; request.uuid = "request"; DownloadFileRef file = new DownloadFileRef(); file.fileId = "file"; request.files.add(file); assertEquals("file",ClientFakeIT.get(client.buildAgentManager(ctx).downloadKnowledgeFiles(request,ctx)).get(0).fileId); assertEquals("request-0",action("AnonymousInitKnowledgeFileDownloadTasks").get("Uuid")); assertEquals("download",action("AnonymousStartKnowledgeFileDownloadTasks").get("TaskIds.1")); assertEquals("file",action("AnonymousInitKnowledgeFileDownloadTasks").get("Files.1.FileId"));
    } }
}

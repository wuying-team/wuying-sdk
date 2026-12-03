package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class NodeParityFakeIT {
    private static ReadOptions refreshRead(){ReadOptions o=new ReadOptions();o.consistency="refresh";return o;}

    @TempDir Path temp;

    ClientOptions options() {
        return ClientOptions.builder()
                .loginToken("secret")
                .sessionId("s")
                .endUserId("end-user")
                .build();
    }

    WuyingClient client(ClientFakeIT.Peer peer, String name) {
        return new WuyingClient(
                options(),
                SdkConfig.builder()
                        .appStreamEndpoint(peer.server.url("/").toString())
                        .dataPath(temp.resolve(name + ".db"))
                        .build(),
                peer.environment());
    }

    ConversationRef create(ConversationManager manager, CallContext ctx) throws Exception {
        CreateRequest request = new CreateRequest();
        request.runtimeId = "runtime";
        request.mode = "single";
        request.name = "Parity";
        request.agentId = "agent";
        return get(manager.createConversation(request, ctx));
    }

    @Test
    void mutationIdsReturnSameCreateAndSendWithoutRepeatingWrites() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = client(peer, "idempotent");
                CallContext ctx = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(ctx);
            CreateRequest request = new CreateRequest();
            request.runtimeId = "runtime";
            request.mode = "single";
            request.name = "Parity";
            request.agentId = "agent";
            request.workspaceId = "workspace";
            request.subAgentId = "expert";
            request.config = new ConversationSettings();
            request.config.thinkingLevel = "high";
            MutationOptions options = new MutationOptions();
            options.mutationId = "create-once";
            CreatedConversation first = get(manager.createConversation(request, options, ctx)),
                    second = get(manager.createConversation(request, options, ctx));
            assertEquals(first.conversationId, second.conversationId);
            get(InternalClientTestFactory.synchronize(manager,first, ctx));
            SendRequest send = new SendRequest();
            send.runtimeId = first.runtimeId;
            send.conversationId = first.conversationId;
            send.text = "hello";
            send.clientCommandId = "send-once";
            MessageAccepted accepted = get(manager.sendMessage(send, ctx));
            assertEquals(accepted.messageId, get(manager.sendMessage(send, ctx)).messageId);
            assertEquals(1, peer.sends.get());
            send.text = "different";
            assertEquals(
                    "CONFLICT",
                    BusinessService.unwrap(
                                    assertThrows(
                                            ExecutionException.class,
                                            () -> get(manager.sendMessage(send, ctx))))
                            .getCode());
            CommandReceiptRef receipt = new CommandReceiptRef();
            receipt.runtimeId = first.runtimeId;
            receipt.conversationId = first.conversationId;
            receipt.clientCommandId = "send-once";
            assertEquals("succeeded", get(manager.getCommandReceipt(receipt, ctx)).data.state);
            assertNull(peer.failure.get());
        }
    }

    @Test
    void timedOutMutationRecoversOriginalResultAndNeverRepeatsWrite() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = client(peer, "unknown");
                CallContext ctx = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(ctx);
            ConversationRef ref = create(manager, ctx);
            get(InternalClientTestFactory.synchronize(manager,ref, ctx));
            peer.dropMethod = "gateway.sendMessage";
            SendRequest send = new SendRequest();
            send.runtimeId = ref.runtimeId;
            send.conversationId = ref.conversationId;
            send.text = "hello";
            send.clientCommandId = "unknown-send";
            peer.sendEntered = new CountDownLatch(1);
            peer.sendRelease = new CountDownLatch(0);
            try (CallContext shortWait = CallContext.withTimeout(Duration.ofSeconds(3))) {
                CompletionStage<MessageAccepted> pending = manager.sendMessage(send, shortWait);
                assertTrue(peer.sendEntered.await(3, TimeUnit.SECONDS),
                        "The write must reach the server before testing a lost-response timeout");
                BusinessException failure = BusinessService.unwrap(assertThrows(
                        ExecutionException.class, () -> get(pending)));
                assertEquals("TIMEOUT", failure.getCode());
                assertEquals("unknown", failure.getOutcome());
            }
            assertEquals(1, peer.sends.get());
            peer.dropMethod = "";
            CommandReceiptRef receipt = new CommandReceiptRef();
            receipt.runtimeId = ref.runtimeId;
            receipt.conversationId = ref.conversationId;
            receipt.clientCommandId = "unknown-send";
            assertEquals("succeeded", get(manager.getCommandReceipt(receipt, ctx)).data.state);
            assertEquals("message", get(manager.sendMessage(send, ctx)).messageId);
            assertEquals(1, peer.sends.get());
            assertNull(peer.failure.get());
        }
    }

    @Test
    void historyAndDirectoryReadsDoNotOpenGatewayExecutionSession() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                CallContext ctx = CallContext.defaults()) {
            peer.conversation = "history";
            peer.row(
                    "conversation",
                    "history",
                    object(
                            "op",
                            "upsert",
                            "conversation_id",
                            "history",
                            "name",
                            "History",
                            "conversation_role",
                            "primary",
                            "created_at",
                            1,
                            "updated_at",
                            1));
            peer.row(
                    "conversation_message",
                    "m",
                    object(
                            "op",
                            "upsert",
                            "conversation_id",
                            "history",
                            "id",
                            "m",
                            "member_id",
                            "__user__",
                            "turn_id",
                            "t",
                            "status",
                            "completed",
                            "message_sequence",
                            1,
                            "summary_output_json",
                            object("text", "old")));
            try (WuyingClient client = client(peer, "history")) {
                ConversationManager manager = client.buildConversationManager(ctx);
                ConversationHistoryQuery query = new ConversationHistoryQuery();
                query.conversationId = "history";
                ConversationHistory history =
                        get(manager.listConversationHistory(query, ctx));
                assertEquals(1, history.items.size());
                assertEquals("old", history.items.get(0).blocks.get(0).text);
                assertEquals(0, peer.rpcCalls.get());
                GroupDirectoryQuery directory = new GroupDirectoryQuery();
                directory.limit = 1;
                assertEquals(1, get(InternalClientTestFactory.directory(manager,directory, ctx)).items.size());
                assertEquals(0, peer.rpcCalls.get());
                assertNull(peer.failure.get());
            }
        }
    }

    @Test
    void remoteQueriesUsePublicFieldNamesAndActiveExecutionVersion() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = client(peer, "reads");
                CallContext ctx = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(ctx);
            ConversationRef ref = create(manager, ctx);
            get(InternalClientTestFactory.synchronize(manager,ref, ctx));
            peer.rpcHandlers.put(
                    "initialize",
                    p ->
                            object(
                                    "methods",
                                    Arrays.asList(
                                            "gateway.prepareConversationAttachmentTarget",
                                            "gateway.listSidebarConversations",
                                            "gateway.attachImGroupFile",
                                            "gateway.getImGroupAttachmentOperation")));
            peer.rpcHandlers.put(
                    "gateway.getSession",
                    p ->
                            object(
                                    "conversation",
                                    object(
                                            "id",
                                            ref.conversationId,
                                            "name",
                                            "Summary",
                                            "conversationRole",
                                            "primary",
                                            "status",
                                            "running",
                                            "pinned",
                                            1,
                                            "updatedAt",
                                            4,
                                            "createdAt",
                                            1),
                                    "turns",
                                    Collections.singletonList(
                                            object(
                                                    "ConversationID",
                                                    ref.conversationId,
                                                    "ID",
                                                    "turn",
                                                    "Status",
                                                    "active"))));
            assertTrue(get(manager.getConversation(ref, refreshRead(), ctx)).data.pinned);
            ActiveExecution execution =
                    get(manager.listActiveExecutions(ref, ctx)).items.get(0);
            assertEquals("single", execution.role);
            AtomicInteger cancels = new AtomicInteger();
            peer.rpcHandlers.put(
                    "gateway.cancelConversationTurn",
                    p -> {
                        cancels.incrementAndGet();
                        return object("cancelled", true);
                    });
            CancelExecutionRequest cancel = new CancelExecutionRequest();
            cancel.runtimeId = ref.runtimeId;
            cancel.conversationId = ref.conversationId;
            cancel.executionId = execution.executionId;
            cancel.expectedVersion = "bad";
            assertThrows(ExecutionException.class, () -> get(manager.cancelExecution(cancel, ctx)));
            assertEquals(0, cancels.get());
            cancel.expectedVersion = execution.revision;
            assertEquals("cancelled", get(manager.cancelExecution(cancel, ctx)).state);
            peer.rpcHandlers.put(
                    "gateway.prepareConversationAttachmentTarget",
                    p ->
                            object(
                                    "schemaVersion",
                                    1,
                                    "conversationId",
                                    ref.conversationId,
                                    "state",
                                    "ready",
                                    "productType",
                                    "AIStorage",
                                    "driveType",
                                    "imGroup",
                                    "imGroupId",
                                    "ordinary-im-group",
                                    "storageConversationId",
                                    "sg_ordinary-im-group",
                                    "groupPlatform",
                                    "ENTERPRISE_AGENTIC_COMPUTER",
                                    "storageEnvironment",
                                    "pre"));
            assertEquals(
                    "ordinary-im-group",
                    get(manager.prepareConversationAttachmentTarget(ref, ctx)).imGroupId);
            List<JsonNode> imports = new ArrayList<>();
            peer.rpcHandlers.put(
                    "gateway.attachImGroupFile",
                    p -> {
                        imports.add(p.deepCopy());
                        assertFalse(p.has("file"));
                        assertFalse(p.has("clientCommandId"));
                        assertEquals("region",p.path("regionId").asText());
                        assertEquals("drive",p.path("driveId").asText());
                        assertEquals("file",p.path("fileId").asText());
                        return object(
                                    "schemaVersion",
                                    1,
                                    "conversationId",
                                    ref.conversationId,
                                    "operationId",
                                    p.path("operationId"),
                                    "state",
                                    "ready",
                                    "attachmentId",
                                    "file",
                                    "fileName",
                                    "hello.txt",
                                    "mimeType",
                                    "text/plain",
                                    "sizeBytes",
                                    10);
                    });
            AttachCloudFileRequest file = new AttachCloudFileRequest();
            file.file = new CloudFileRef();
            file.runtimeId = ref.runtimeId;
            file.conversationId = ref.conversationId;
            file.clientCommandId = UUID.randomUUID().toString();
            file.file.regionId = "region";
            file.file.driveId = "drive";
            file.file.fileId = "file";
            Attachment attached =
                    get(client.buildAttachmentManager(ctx).attachCloudFile(file, ctx));
            assertEquals("hello.txt", attached.name);
            assertEquals("10", attached.size);
            assertEquals(attached.attachmentId,get(client.buildAttachmentManager(ctx).attachCloudFile(file,ctx)).attachmentId);
            assertEquals(2,imports.size());
            assertEquals(imports.get(0),imports.get(1));
            assertEquals(file.clientCommandId,imports.get(0).path("operationId").asText());
            for(String field:Arrays.asList("schemaVersion","operationId","state","runtimeId","conversationId","imGroupId"))
                assertFalse(Json.tree(attached).has(field));



            assertNull(peer.failure.get());
        }
    }

    @Test
    void expertDirectoryAndModelCatalogKeepDisabledProfilesAndThinkingOptions() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = client(peer, "experts");
                CallContext ctx = CallContext.defaults()) {
            peer.rpcHandlers.put(
                    "gateway.listDirectoryAgents",
                    p -> {
                        if (!p.has("profileResolution"))
                            return Json.tree(
                                    Arrays.asList(
                                            object(
                                                    "id",
                                                    "agent",
                                                    "catalogId",
                                                    "catalog",
                                                    "envType",
                                                    "desktop",
                                                    "envId",
                                                    "env",
                                                    "type",
                                                    "acp",
                                                    "adapterType",
                                                    "acp"),
                                            object(
                                                    "id",
                                                    "expert-agent",
                                                    "subAgentId",
                                                    "expert",
                                                    "name",
                                                    "Expert",
                                                    "catalogId",
                                                    "catalog",
                                                    "envType",
                                                    "desktop",
                                                    "envId",
                                                    "env",
                                                    "type",
                                                    "acp",
                                                    "adapterType",
                                                    "acp")));
                        return object(
                                "schemaVersion",
                                1,
                                "primaryAgentId",
                                "agent",
                                "catalogId",
                                "catalog",
                                "envType",
                                "desktop",
                                "envId",
                                "env",
                                "profiles",
                                Collections.singletonList(
                                        object(
                                                "subAgentId",
                                                "expert",
                                                "agentId",
                                                "expert-agent",
                                                "status",
                                                "disabled")));
                    });
            ExpertQuery query = new ExpertQuery();
            query.runtimeId = "runtime";
            query.primaryAgentId = "agent";
            AgentManager agents = client.buildAgentManager(ctx);
            ExpertDirectory directory = get(agents.getExpertDirectory(query, ctx)).data;
            assertTrue(directory.complete);
            assertEquals("disabled", directory.experts.get(0).status);
            assertFalse(directory.experts.get(0).capabilities.privateChat.supported);
            assertEquals(1, get(agents.listExperts(query, ctx)).items.size());
            peer.rpcHandlers.put(
                    "gateway.listAgentModels",
                    p ->
                            object(
                                    "models",
                                    Collections.singletonList(
                                            object(
                                                    "id",
                                                    "model",
                                                    "default",
                                                    true,
                                                    "thinkingConfig",
                                                    object(
                                                            "supported",
                                                            true,
                                                            "options",
                                                            Collections.singletonList(
                                                                    object(
                                                                            "value", "high",
                                                                            "label", "High")))))));
            ModelCatalogQuery models = new ModelCatalogQuery();
            models.runtimeId = "runtime";
            models.agentId = "agent";
            models.consistency = "refresh";
            AgentModelCatalog catalog = get(agents.getAgentModelCatalog(models, ctx)).data;
            assertEquals("model", catalog.defaultModelId);
            assertTrue(catalog.models.get(0).thinking.supported);
            assertNull(peer.failure.get());
        }
    }

    @Test
    void draftUploadIsIdempotentAndCommittedIdCanBeSentImmediately() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = client(peer, "draft");
                CallContext ctx = CallContext.defaults()) {
            ConversationManager conversations = client.buildConversationManager(ctx);
            ConversationRef ref = create(conversations, ctx);
            get(InternalClientTestFactory.synchronize(conversations,ref, ctx));
            AttachmentManager resources = client.buildAttachmentManager(ctx);
            StageDraftAttachmentRequest stage = new StageDraftAttachmentRequest();
            stage.runtimeId = ref.runtimeId;
            stage.draftId = "draft";
            stage.uploadId = "upload";
            stage.name = "a.txt";
            stage.mime = "text/plain";
            stage.data = "hello".getBytes(java.nio.charset.StandardCharsets.UTF_8);
            StagedAttachment first = get(resources.stageDraftAttachment(stage, ctx));
            assertEquals(
                    first.attachmentId,
                    get(resources.stageDraftAttachment(stage, ctx)).attachmentId);
            stage.data = "changed".getBytes(java.nio.charset.StandardCharsets.UTF_8);
            assertEquals(
                    "CONFLICT",
                    BusinessService.unwrap(
                                    assertThrows(
                                            ExecutionException.class,
                                            () -> get(resources.stageDraftAttachment(stage, ctx))))
                            .getCode());
            DraftAttachmentRequest commit = new DraftAttachmentRequest();
            commit.runtimeId = ref.runtimeId;
            commit.conversationId = ref.conversationId;
            commit.draftId = "draft";
            commit.attachmentIds.add(first.attachmentId);
            CommittedAttachment attachment =
                    get(resources.commitDraftAttachments(commit, ctx)).get(0);
            SendRequest send = new SendRequest();
            send.runtimeId = ref.runtimeId;
            send.conversationId = ref.conversationId;
            send.attachmentIds.add(attachment.attachmentId);
            assertEquals("message", get(conversations.sendMessage(send, ctx)).messageId);
            assertEquals(1, peer.sends.get());
            assertNull(peer.failure.get());
        }
    }

    @Test
    void scopedSummaryDoesNotWaitForAgentCatalogAndSelectionSyncsOnlyItsGroup() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                CallContext ctx = CallContext.defaults()) {
            peer.conversation = "selected";
            peer.row(
                    "conversation",
                    "selected",
                    object(
                            "op",
                            "upsert",
                            "conversation_id",
                            "selected",
                            "name",
                            "Selected",
                            "conversation_kind",
                            "standard",
                            "conversation_role",
                            "primary",
                            "agent_id",
                            "agent",
                            "created_at",
                            1,
                            "updated_at",
                            1));
            peer.rpcHandlers.put(
                    "gateway.listAgents",
                    p -> {
                        throw new AssertionError("A summary must not load the Agent catalog");
                    });
            peer.rpcHandlers.put(
                    "gateway.getSession",
                    p ->
                            object(
                                    "conversation",
                                    object(
                                            "id",
                                            "selected",
                                            "name",
                                            "Summary",
                                            "conversationRole",
                                            "primary",
                                            "updatedAt",
                                            1)));
            SdkConfig config =
                    SdkConfig.builder()
                            .readinessMode("scoped")
                            .appStreamEndpoint(peer.server.url("/").toString())
                            .dataPath(temp.resolve("scoped.db"))
                            .build();
            try (WuyingClient client = new WuyingClient(options(), config, peer.environment())) {
                ConversationManager conversations = client.buildConversationManager(ctx);
                ConversationRef ref = new ConversationRef();
                ref.runtimeId = "runtime";
                ref.conversationId = "selected";
                assertEquals(
                        "Summary", get(conversations.getConversation(ref, refreshRead(), ctx)).data.name);
                Snapshot<Conversation> selected = get(conversations.getConversation(ref, ctx));
                assertEquals("Selected", selected.data.name);
                assertEquals("conversation", selected.projection.readinessDomain);
                assertEquals(Boolean.TRUE, selected.projection.controlReady);
                assertNull(peer.failure.get());
            }
        }
    }

    @Test
    void groupCreationReturnsClientMemberMappingsAndRefusesAmbiguousDefaultCoordinator()
            throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = client(peer, "group-mapping");
                CallContext ctx = CallContext.defaults()) {
            AtomicReference<JsonNode> wire = new AtomicReference<>();
            peer.rpcHandlers.put(
                    "gateway.newSession",
                    p -> {
                        wire.set(p.deepCopy());
                        List<JsonNode> members = new ArrayList<>();
                        int i = 0;
                        for (JsonNode member : p.path("group").path("members")) {
                            members.add(
                                    object(
                                            "id",
                                            "member-" + (++i),
                                            "agentCard",
                                            member.path("agentCard"),
                                            "memberRole",
                                            member.path("memberRole")));
                        }
                        return object(
                                "conversation",
                                object("id", p.path("conversationId")),
                                "members",
                                members);
                    });
            peer.rpcHandlers.put(
                    "gateway.listAgents",
                    p ->
                            Json.tree(
                                    Arrays.asList(
                                            object(
                                                    "id",
                                                    "a",
                                                    "enabled",
                                                    true,
                                                    "available",
                                                    true,
                                                    "routing",
                                                    object(
                                                            "role",
                                                            "primary",
                                                            "mode",
                                                            "direct",
                                                            "primaryAgentId",
                                                            "a")),
                                            object(
                                                    "id",
                                                    "b",
                                                    "enabled",
                                                    true,
                                                    "available",
                                                    true,
                                                    "routing",
                                                    object(
                                                            "role",
                                                            "primary",
                                                            "mode",
                                                            "direct",
                                                            "primaryAgentId",
                                                            "b")))));
            ConversationManager manager = client.buildConversationManager(ctx);
            CreateRequest create = new CreateRequest();
            create.runtimeId = "runtime";
            create.mode = "group";
            create.name = "Group";
            create.workspaceId = "workspace";
            CreateMember member = new CreateMember();
            member.agentId = "a";
            member.clientMemberKey = "caller-a";
            member.modelId = "model";
            member.responsibility = new ResponsibilityPatch();
            member.responsibility.mode = "override";
            member.responsibility.text = "Review";
            create.members.add(member);
            CreatedConversation result = get(manager.createConversation(create, ctx));
            assertEquals("complete", result.mappingState);
            assertEquals("caller-a", result.memberMappings.get(0).clientMemberKey);
            assertEquals("member-1", result.memberMappings.get(0).memberId);
            assertEquals("workspace", text(wire.get().path("workspaceSelection"), "workspaceRef"));
            assertEquals(
                    "Review",
                    text(
                            wire.get().path("group").path("members").get(0).path("agentCard"),
                            "description"));
            create.members.clear();
            wire.set(null);
            assertEquals(
                    "UNSUPPORTED",
                    BusinessService.unwrap(
                                    assertThrows(
                                            ExecutionException.class,
                                            () -> get(manager.createConversation(create, ctx))))
                            .getCode());
            assertNull(wire.get());
            assertNull(peer.failure.get());
        }
    }
}

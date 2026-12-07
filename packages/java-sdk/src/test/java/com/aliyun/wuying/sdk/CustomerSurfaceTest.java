package com.aliyun.wuying.sdk;

import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import org.junit.jupiter.api.Test;

class CustomerSurfaceTest {
    @Test void attachmentAndWorkspaceManagersHaveSeparatePublicOwnership() {
        assertThrows(ClassNotFoundException.class, () -> Class.forName("com.aliyun.wuying.sdk.manager.ResourceManager"));
        Arrays.stream(WuyingClient.class.getMethods()).forEach(m -> assertNotEquals("buildResourceManager",m.getName()));
        Arrays.stream(com.aliyun.wuying.sdk.manager.AttachmentManager.class.getMethods()).forEach(m -> assertFalse(m.getName().equals("listWorkspaces")||m.getName().equals("createWorkspace")));
        Arrays.stream(com.aliyun.wuying.sdk.manager.WorkspaceManager.class.getMethods()).forEach(m -> assertFalse(m.getName().contains("Attachment")));
    }

    @Test void agentProductGroupingIsNotPublic() throws Exception {
        Arrays.stream(com.aliyun.wuying.sdk.manager.AgentManager.class.getMethods()).forEach(m -> assertNotEquals("listAgentProducts", m.getName()));
        assertTrue(Arrays.stream(com.aliyun.wuying.sdk.manager.AgentManager.class.getMethods()).anyMatch(m -> m.getName().equals("listAgents")));
        for (String name : Arrays.asList("Product", "ProductCatalog", "ProductPage"))
            assertThrows(ClassNotFoundException.class, () -> Class.forName("com.aliyun.wuying.sdk.model." + name));
    }
    @Test void reservedResourceDesignIsNotPublic() {
        Set<String> removed = new HashSet<>(Arrays.asList("attachImGroupFile", "getImGroupAttachmentOperation", "listResources", "subscribeResources", "getConversationResources", "setConversationResources", "subscribeConversationResources"));
        Arrays.stream(com.aliyun.wuying.sdk.manager.AttachmentManager.class.getMethods()).forEach(m -> assertFalse(removed.contains(m.getName()),m.toString()));
        for(String name:Arrays.asList("IMGroupFileRequest","IMGroupAttachmentResult","Resource","ResourceSelection","ResourceQuery","ResourceRequest"))
            assertThrows(ClassNotFoundException.class,()->Class.forName("com.aliyun.wuying.sdk.model."+name));
    }
    @Test void hostFacadesAreTestSupportOnly() throws Exception {
        for (String name : Arrays.asList("AgMessageClient", "SqliteTransportStore")) {
            Class<?> type = Class.forName("com.aliyun.wuying.sdk.internal.transport." + name);
            assertTrue(type.getProtectionDomain().getCodeSource().getLocation().getPath().contains("test-classes"));
        }
    }
    @Test void lowLevelManagementAndCredentialMethodsAreNotPublic() {
        Set<String> hidden = new HashSet<>(Arrays.asList("buildModelManager", "getIMCredentials", "refreshLogin", "subscribeStreamEvents"));
        Arrays.stream(WuyingClient.class.getMethods()).forEach(m -> assertFalse(hidden.contains(m.getName()), m.toString()));
        Set<String> im = new HashSet<>(Arrays.asList("getConversationStorageContext", "getMutation", "subscribeMutation", "listAuthorizedUsers", "listAuthorizedGroups", "getAuthorizedGroup", "exportGroupHistory", "publishGroupMessage", "subscribeGroup", "unsubscribeGroup", "listGroups", "listGroupSyncStates", "subscribeGroupSyncStates", "syncGroup", "syncConversation"));
        Arrays.stream(ConversationManager.class.getMethods()).forEach(m -> assertFalse(im.contains(m.getName()), m.toString()));
        for (String name : Arrays.asList("manager.ModelManager", "model.GetModelConfigRequest", "model.ModelConfig", "model.ModelProvider", "model.LlmInfo", "model.InferenceMetadata", "model.PriceRange", "model.PriceItem", "CloudClient", "AuthApi", "config.CloudClientOptions", "config.AdminAuthentication", "config.AdminImConfig", "admin.AdminImClient", "model.IMCredentials", "model.MutationRef", "model.MutationStatus", "model.SetChannelGroupModelRequest", "model.SetChannelGroupModelResult", "transport.AgMessageClient", "transport.AgMessageConfig", "transport.TransportStore", "transport.SqliteTransportStore", "transport.DurableBatchOptions"))
            assertThrows(ClassNotFoundException.class, () -> Class.forName("com.aliyun.wuying.sdk." + name));
    }
}

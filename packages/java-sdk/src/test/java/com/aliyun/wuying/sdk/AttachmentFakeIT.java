package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import static org.junit.jupiter.api.Assertions.*;
class AttachmentFakeIT {
    @TempDir Path temp;
    @Test void signedHttpsPutCommitPreparedReferenceAccessAndDiscardAreBoundToConversation() throws Exception {
        try(ClientFakeIT.Peer peer=new ClientFakeIT.Peer(); WuyingClient client=new WuyingClient(ClientOptions.builder().loginToken("seed").sessionId("session").endUserId("user").build(),SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve("attachments.db")).build(),peer.environment()); CallContext context=CallContext.defaults()) {
            ConversationManager conversations=client.buildConversationManager(context); AttachmentManager resources=client.buildAttachmentManager(context); CreateRequest create=new CreateRequest(); create.runtimeId="runtime"; create.agentId="agent"; create.mode="single"; create.name="Attachments"; ConversationRef ref=ClientFakeIT.get(conversations.createConversation(create,context));
            StageAttachmentRequest request=new StageAttachmentRequest(); request.runtimeId=ref.runtimeId; request.conversationId=ref.conversationId; request.name="hello.txt"; request.mime="text/plain"; request.data="local upload bytes".getBytes(StandardCharsets.UTF_8); StagedAttachment staged=ClientFakeIT.get(resources.stageAttachment(request,context)); assertArrayEquals(request.data,peer.uploadedBytes);
            AttachmentAccessRequest access=new AttachmentAccessRequest(); access.runtimeId=ref.runtimeId; access.conversationId=ref.conversationId; access.attachmentId=staged.attachmentId; access.purpose="download"; assertTrue(ClientFakeIT.get(resources.getAttachmentAccess(access,context)).url.startsWith("https://"));
            SendRequest send=new SendRequest(); send.runtimeId=ref.runtimeId; send.conversationId=ref.conversationId; send.text="read attachment"; send.attachmentIds.add(staged.attachmentId); ClientFakeIT.get(conversations.sendMessage(send,context)); assertEquals("committed-"+staged.attachmentId,peer.lastSend.path("inputParts").get(1).path("attachmentId").asText()); assertEquals(1,peer.sends.get());
            StagedAttachment discard=ClientFakeIT.get(resources.stageAttachment(request,context)); AttachmentRef discardRef=new AttachmentRef(); discardRef.runtimeId=ref.runtimeId; discardRef.conversationId=ref.conversationId; discardRef.attachmentId=discard.attachmentId; assertEquals("discarded",ClientFakeIT.get(resources.discardAttachment(discardRef,context)).state); assertNull(peer.failure.get());
        }
    }
}

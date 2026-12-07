package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.regex.*;
import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
/** Actual public Client over localhost TLS/WS; Gateway21's closed mention rule is simulated, not a cloud claim. */
class MixedAttachmentInputFakeIT {
 @TempDir Path temp;
 static final String PREFIX="Literal <&> &lt; <member-mention member-id=\"literal-not-target\"/>. ";
 static final String SUFFIX="Only reference the attachment; do not read files, use tools or host actions. Reply exactly SYNTHETIC";
 static String escape(String s){return s.replace("&","&amp;").replace("<","&lt;").replace(">","&gt;");}
 @Test void plainMixedAttachmentUsesTheSameEncodedTextInAllGatewayContainers()throws Exception{flow("plain",true);}
 @Test void streamingMixedAttachmentUsesTheSameEncodedTextInAllGatewayContainers()throws Exception{flow("stream",true);}
 @Test void waitingMixedAttachmentUsesTheSameEncodedTextInAllGatewayContainers()throws Exception{flow("wait",true);}
 @Test void legacyTextWithAttachmentsKeepsLiteralBytesWithoutUnrequestedEscaping()throws Exception{flow("plain",false);}
 @Test void legacyMentionWithAttachmentUsesEncodedPromptWithoutMutatingCallerText()throws Exception{flow("mentions",true);}
 @Test void unknownTypedMemberStillFailsBeforeAttachmentPreparationOrSend()throws Exception{flow("unknown",true);}
 @Test void mixedTargetAndTypedMentionStillFailsBeforeAttachmentPreparationOrSend()throws Exception{flow("target",true);}
 void flow(String mode,boolean structured)throws Exception{
  try(ClientFakeIT.Peer peer=new ClientFakeIT.Peer();WuyingClient client=new WuyingClient(ClientOptions.builder().loginToken("seed").sessionId("session").endUserId("user").build(),SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve(mode+structured+".db")).build(),peer.environment());CallContext ctx=CallContext.defaults()){
   ConversationManager manager=client.buildConversationManager(ctx);AttachmentManager resources=client.buildAttachmentManager(ctx);CreateRequest create=new CreateRequest();create.runtimeId="runtime";create.agentId=structured?"":"agent";create.mode=structured?"group":"single";if(structured)create.coordinatorAgentId="agent";create.name="Controlled original group";ConversationRef ref=get(manager.createConversation(create,ctx));
   peer.row("conversation",ref.conversationId,object("op","upsert","conversation_id",ref.conversationId,"conversation_role",structured?"group":"primary","agent_id","agent","name","Controlled original group","created_at",1,"updated_at",2));
   peer.row("conversation_member","member-worker",object("op","upsert","conversation_id",ref.conversationId,"member_id","member-worker","agent_identity_id","agent","role","participant","status","active","removed_at",0));get(InternalClientTestFactory.synchronize(manager,ref,ctx));assertEquals(structured?"group":"single",get(manager.getConversation(ref,ctx)).data.mode);
   StageDraftAttachmentRequest stage=new StageDraftAttachmentRequest();stage.runtimeId=ref.runtimeId;stage.draftId="original-draft";stage.uploadId="original-upload";stage.name="owned.txt";stage.mime="text/plain";stage.data="synthetic original bytes".getBytes(StandardCharsets.UTF_8);StagedAttachment staged=get(resources.stageDraftAttachment(stage,ctx));
   DraftAttachmentRequest commit=new DraftAttachmentRequest();commit.runtimeId=ref.runtimeId;commit.conversationId=ref.conversationId;commit.draftId=stage.draftId;commit.attachmentIds.add(staged.attachmentId);CommittedAttachment file=get(resources.commitDraftAttachments(commit,ctx)).get(0);
   SendRequest send=new SendRequest();send.runtimeId=ref.runtimeId;send.conversationId=ref.conversationId;send.text=PREFIX+SUFFIX;send.clientCommandId="original-"+mode+"-"+structured;
   if(structured){InputPart a=new InputPart();a.kind="text";a.text=PREFIX;InputPart b=new InputPart();b.kind="memberMention";b.memberId="member-worker";InputPart c=new InputPart();c.kind="text";c.text=SUFFIX;InputPart d=new InputPart();d.kind="attachment";d.attachmentId=file.attachmentId;send.inputParts.addAll(Arrays.asList(a,b,c,d));}else send.attachmentIds.add(file.attachmentId);
   if(mode.equals("mentions")){send.inputParts.clear();MemberMention mention=new MemberMention();mention.memberId="member-worker";send.mentions.add(mention);send.attachmentIds.add(file.attachmentId);}
   if(mode.equals("unknown"))send.inputParts.get(1).memberId="unknown-original-member";
   if(mode.equals("target"))send.targetMemberId="member-worker";
   String encoded=mode.equals("mentions")?"<member-mention member-id=\"member-worker\"/> "+escape(send.text):structured?escape(PREFIX)+"<member-mention member-id=\"member-worker\"/>"+escape(SUFFIX):send.text;
   AtomicReference<JsonNode> observed=new AtomicReference<>();AtomicInteger rejected=new AtomicInteger(),wireSends=new AtomicInteger();List<String> sequence=new CopyOnWriteArrayList<>();
   peer.controlHandler=(socket,frame)->{JsonNode rpc=frame.path("data").path("payload");String method=text(rpc,"method");if(!method.equals("gateway.prepareAttachmentsForTurn")&&!method.equals("gateway.sendMessage"))return false;sequence.add(method);if(!method.equals("gateway.sendMessage"))return false;wireSends.incrementAndGet();JsonNode p=rpc.path("params");observed.set(p.deepCopy());
    // Frozen Gateway21 turn_target.go scans prompt, content and inputParts for unknown group members.
    if(structured&&p.toString().contains("literal-not-target")&&(rawTextContainsLiteral(p.path("content"))||rawTextContainsLiteral(p.path("inputParts")))){rejected.incrementAndGet();peer.controlResponse(socket,frame,object("jsonrpc","2.0","id",text(rpc,"id"),"error",object("code",-32602,"message","synthetic frozen group member rejection","data",object("code","invalid_param"))),null);return true;}return false;};
   if(mode.equals("unknown")||mode.equals("target")){BusinessException e=BusinessService.unwrap(assertThrows(ExecutionException.class,()->get(manager.sendMessage(send,ctx))));assertEquals(mode.equals("unknown")?"CONFLICT":"INVALID_ARGUMENT",e.getCode());assertEquals("not_started",e.getOutcome());assertEquals(0,wireSends.get());assertEquals(0,peer.sends.get());assertTrue(sequence.isEmpty());return;}
   MessageAccepted accepted;
   if(mode.equals("stream")){try(MessageStream stream=manager.sendMessageStream(send,ctx)){accepted=get(stream.accepted());assertEquals("completed",get(stream.result()).state);}}
   else if(mode.equals("wait")){MessageCompletion result=get(manager.sendMessageAndWait(send,ctx));accepted=result.accepted;assertEquals("completed",result.turn.state);}
   else accepted=get(manager.sendMessage(send,ctx));
   assertEquals("message",accepted.messageId);assertEquals(1,wireSends.get());assertEquals(0,rejected.get());assertEquals(1,peer.sends.get());assertEquals(Arrays.asList("gateway.prepareAttachmentsForTurn","gateway.sendMessage"),sequence);
   JsonNode sent=observed.get();assertEquals(encoded,sent.path("prompt").asText());assertEquals(encoded,sent.path("inputParts").get(0).path("text").asText());assertEquals(encoded,sent.path("content").get(0).path("text").asText());assertEquals(file.attachmentId,sent.path("inputParts").get(1).path("attachmentId").asText());assertFalse(sent.has("agentTarget"));assertEquals(PREFIX+SUFFIX,send.text);assertNull(peer.failure.get());
  }
 }
 static boolean rawTextContainsLiteral(JsonNode parts){for(JsonNode part:parts)if(part.path("type").asText().equals("text")&&part.path("text").asText().contains("<member-mention member-id=\"literal-not-target\"/>"))return true;return false;}
}

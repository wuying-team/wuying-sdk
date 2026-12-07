package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.config.*;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** Original schema compatibility, not a new cloud result or raw payload repair. */
class AttachmentTimestampFakeIT {
 @TempDir Path temp;
 static ObjectNode row(String type,Object created,Object updated){ObjectNode p=object("op","upsert","conversation_id","original-conversation","attachment_id","formal-original","id","original-message","member_id","__user__","turn_id","original-turn","created_at",created,"updated_at",updated);return object("Source","store","DataType",type,"EntityKey","original-entity","ID","3","RootConversationID","original-conversation","GroupID","original-group","Payload",p.toString());}
 static void protocol(ObjectNode row){BusinessException e=assertThrows(BusinessException.class,()->Projector.payload(row));assertEquals("PROTOCOL_ERROR",e.getCode());assertEquals("not_started",e.getOutcome());}
 @Test void canonicalAttachmentStringsWithNanosecondsAndOffsetsValidate(){for(String t:new String[]{"2026-11-21T05:35:36Z","2026-11-21T05:35:36.1234567Z","2024-02-29T23:59:59.123456789+08:00","2026-11-21T05:35:36-23:59"}){JsonNode p=Projector.payload(row("attachment",t,t));assertEquals(t,p.path("created_at").asText());assertEquals(t,p.path("updated_at").asText());}}
 @Test void originalUnsignedDecimalAbiIsRetained(){for(Object value:new Object[]{0,1L,"0","1795239336123","18446744073709551615"})assertDoesNotThrow(()->Projector.payload(row("attachment",value,value)));}
 @Test void badDatesZonesPrecisionAndContainersStillFail(){for(Object invalid:new Object[]{"2026-02-30T05:35:36Z","2026-11-21T24:00:00Z","2026-11-21T05:35:60Z","2026-11-21T05:35:36+24:00","2026-11-21T05:35:36+08:60","2026-11-21T05:35:36.1234567890Z","2026-11-21T05:35:36z","2026-11-21 05:35:36Z"," 2026-11-21T05:35:36Z","2026-11-21T05:35:36Z ","2026-11-21",-1,1.5,true,object("date","2026-11-21T05:35:36Z"),Collections.singletonList("2026-11-21T05:35:36Z")}){protocol(row("attachment",invalid,"1"));protocol(row("attachment","1",invalid));}}
 @Test void otherKindsAndAttachmentIntegerFieldsRemainStrict(){String date="2026-11-21T05:35:36.1234567Z";for(String kind:new String[]{"conversation","conversation_member","conversation_message","turn"})protocol(row(kind,date,date));for(String field:new String[]{"revision","position","message_sequence"}){ObjectNode r=row("attachment",date,date);ObjectNode p=(ObjectNode)Json.parse(r.path("Payload").asText().getBytes(StandardCharsets.UTF_8));p.put(field,date);r.put("Payload",p.toString());protocol(r);}}
 @Test void validationPreservesOriginalPayloadBytesAndIdentity(){ObjectNode r=row("attachment","2026-11-21T05:35:36.1234567Z","2026-11-21T05:35:36.1234567Z");byte[] before=Json.bytes(r);String payload=r.path("Payload").asText();Projector.payload(r);assertArrayEquals(before,Json.bytes(r));assertEquals(payload,r.path("Payload").asText());assertEquals("original-entity",r.path("EntityKey").asText());}
 @Test void actualPublicCommitSendThenTurnAppliesCanonicalAttachmentBeforeTurnRows()throws Exception{flow(false);}
 @Test void actualPublicBadAttachmentStillStopsGroupInsteadOfSkippingToTurn()throws Exception{flow(true);}
 void flow(boolean malformed)throws Exception{
  try(ClientFakeIT.Peer peer=new ClientFakeIT.Peer();WuyingClient client=new WuyingClient(ClientOptions.builder().loginToken("synthetic-login").sessionId("synthetic-session").endUserId("user").build(),SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve("client.db")).readinessMode("scoped").streamingEnabled(true).build(),peer.environment());CallContext ctx=CallContext.withTimeout(java.time.Duration.ofSeconds(15))){
   ConversationManager conversations=client.buildConversationManager(ctx);AttachmentManager attachments=client.buildAttachmentManager(ctx);CreateRequest create=new CreateRequest();create.runtimeId="runtime";create.agentId="agent";create.mode="single";create.name="Controlled attachment timestamp";ConversationRef ref=get(conversations.createConversation(create,ctx));get(conversations.getConversation(ref,ctx));
   StageDraftAttachmentRequest stage=new StageDraftAttachmentRequest();stage.runtimeId=ref.runtimeId;stage.draftId="original-draft";stage.uploadId="original-upload";stage.name="original.txt";stage.mime="text/plain";stage.data="synthetic owned bytes".getBytes(StandardCharsets.UTF_8);StagedAttachment staged=get(attachments.stageDraftAttachment(stage,ctx));
   DraftAttachmentRequest commit=new DraftAttachmentRequest();commit.runtimeId=ref.runtimeId;commit.conversationId=ref.conversationId;commit.draftId=stage.draftId;commit.attachmentIds.add(staged.attachmentId);CommittedAttachment formal=get(attachments.commitDraftAttachments(commit,ctx)).get(0);AtomicBoolean inserted=new AtomicBoolean();
   peer.controlHandler=(socket,frame)->{JsonNode rpc=frame.path("data").path("payload");if(text(rpc,"method").equals("gateway.sendMessage")&&inserted.compareAndSet(false,true)){String date=malformed?"invalid-date":"2026-11-21T05:35:36.1234567Z";peer.row("attachment",formal.attachmentId,object("op","upsert","conversation_id",ref.conversationId,"attachment_id",formal.attachmentId,"created_at",date,"updated_at",date));}return false;};
   SendRequest send=new SendRequest();send.runtimeId=ref.runtimeId;send.conversationId=ref.conversationId;send.clientCommandId="original-attachment-caller";send.text="controlled original input";InputPart text=new InputPart();text.kind="text";text.text=send.text;InputPart file=new InputPart();file.kind="attachment";file.attachmentId=formal.attachmentId;send.inputParts.addAll(Arrays.asList(text,file));MessageAccepted accepted=get(conversations.sendMessage(send,ctx));assertEquals("turn",accepted.turnId);assertEquals("message",accepted.messageId);assertTrue(inserted.get());
   TurnRef query=new TurnRef();query.runtimeId=ref.runtimeId;query.conversationId=ref.conversationId;query.turnId=accepted.turnId;Turn terminal=null;BusinessException failure=null;
   for(int i=0;i<250;i++){try{Snapshot<Turn> observed=get(conversations.getTurn(query,ctx));if(observed.data!=null&&observed.data.state.equals("completed")){terminal=observed.data;break;}}catch(ExecutionException e){failure=BusinessService.unwrap(e);break;}Thread.sleep(20);}
   if(malformed){assertNotNull(failure,"Bad attachment cannot be skipped to a ready Turn");assertEquals("PROTOCOL_ERROR",failure.getCode());assertNull(terminal);}else{assertNull(failure);assertNotNull(terminal);assertEquals(accepted.turnId,terminal.turnId);assertEquals(ref.conversationId,terminal.conversationId);assertTrue(terminal.messageIds.contains(accepted.messageId));}
   assertEquals(1,peer.sends.get());assertEquals("original-attachment-caller",send.clientCommandId);assertEquals("controlled original input",send.text);assertNull(peer.failure.get());
  }
 }
}

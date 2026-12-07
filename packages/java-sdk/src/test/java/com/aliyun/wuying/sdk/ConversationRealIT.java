package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.model.Runtime;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
/** Explicit real-write-e2e only: creates one marked conversation, sends one test prompt, then archives it. */
class ConversationRealIT {
 @TempDir Path temp;
 @Test void markedConversationSendSyncAndTerminalTurn() throws Exception {
  assertEquals("true",System.getProperty("wuying.realWrite")); String file=System.getenv("WUYING_DEMO_LOGIN_FILE"); Path path=file==null ? Paths.get(System.getProperty("user.home"),"Library/Application Support/com.mindcenter.shell/auth/auth.json") : Paths.get(file); JsonNode auth=Json.parse(Files.readAllBytes(path)).path("credential");
  ClientOptions login=ClientOptions.builder().loginToken(auth.path("login").path("accessToken").asText()).sessionId(auth.path("login").path("sessionId").asText()).endUserId(auth.path("principal").path("end_user_id").asText()).build(); SdkConfig.Builder config=SdkConfig.builder().clientId("java-sdk-validation").dataPath(temp.resolve("conversation.db")).timeout(Duration.ofSeconds(45)).streamingEnabled(true); String endpoint=System.getenv("WUYING_APPSTREAM_ENDPOINT"); if(endpoint!=null) { config.appStreamEndpoint(endpoint); }
  try(WuyingClient client=new WuyingClient(login,config.build()); CallContext ctx=CallContext.withTimeout(Duration.ofMinutes(3))) { AgentManager agents=client.buildAgentManager(ctx); ConversationManager manager=client.buildConversationManager(ctx); Agent selected=null; String wanted=System.getenv("WUYING_RUNTIME_ID");
   for(Runtime runtime:client.buildRuntimeManager(ctx).listRuntimes(ctx).toCompletableFuture().get(50,TimeUnit.SECONDS).items) { if(wanted!=null && !wanted.equals(runtime.runtimeId)) { continue; } RuntimeRef ref=new RuntimeRef(); ref.runtimeId=runtime.runtimeId; try { for(Agent agent:agents.listAgents(ref,ctx).toCompletableFuture().get(50,TimeUnit.SECONDS).items) { if(agent.enabled && agent.availability.equals("available") && agent.category.equals("primary")) { selected=agent; break; } } } catch(ExecutionException e) { if(!Arrays.asList("PEER_OFFLINE","LOCAL_OFFLINE","TIMEOUT").contains(BusinessService.unwrap(e).getCode())) { throw e; } } if(selected!=null) { break; } }
   assertNotNull(selected,"No online authorized primary Agent"); CreateRequest create=new CreateRequest(); create.runtimeId=selected.runtimeId; create.agentId=selected.agentId; create.mode="single"; create.name="Java SDK integration "+UUID.randomUUID().toString().substring(0,8); ConversationRef conversation=manager.createConversation(create,ctx).toCompletableFuture().get(50,TimeUnit.SECONDS); boolean archived=false;
   try {  SendRequest send=new SendRequest(); send.runtimeId=conversation.runtimeId; send.conversationId=conversation.conversationId; send.text="这是 Java SDK 集成测试，请仅回复：Java SDK 联调成功。不要调用工具或修改任何文件。"; MessageCompletion result=manager.sendMessageAndWait(send,ctx).toCompletableFuture().get(120,TimeUnit.SECONDS); assertNotNull(result.accepted); assertFalse(result.accepted.messageId.isEmpty()); assertEquals("completed",result.turn.state); MessageQuery query=new MessageQuery(); query.runtimeId=conversation.runtimeId; query.conversationId=conversation.conversationId; assertFalse(manager.listMessages(query,ctx).toCompletableFuture().get(50,TimeUnit.SECONDS).items.isEmpty()); System.out.println("REAL_CONVERSATION_PASS terminal=completed"); }
   finally { try(CallContext cleanup=CallContext.withTimeout(Duration.ofSeconds(45))) { try { manager.archiveConversation(conversation,cleanup).toCompletableFuture().get(50,TimeUnit.SECONDS); archived=true; } catch(Exception e) { System.out.println("REAL_CONVERSATION_CLEANUP_FAILED code="+BusinessService.unwrap(e).getCode()); } } assertTrue(archived,"Test conversation archive failed"); }
  } catch(ExecutionException e) { BusinessException error=BusinessService.unwrap(e); fail("REAL_CONVERSATION_FAILED code="+error.getCode()+" outcome="+error.getOutcome()); }
 }
}

package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
class MessageStreamFakeIT {
    @TempDir Path temp;
    WuyingClient client(ClientFakeIT.Peer peer) { return new WuyingClient(ClientOptions.builder().loginToken("seed").sessionId("s").endUserId("u").build(),SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve("stream.db")).build(),peer.environment()); }
    SendRequest create(WuyingClient client,CallContext ctx) throws Exception { CreateRequest request = new CreateRequest(); request.runtimeId = "runtime"; request.agentId = "agent"; request.mode = "single"; request.name = "Stream"; ConversationManager manager = client.buildConversationManager(ctx); ConversationRef ref = ClientFakeIT.get(manager.createConversation(request,ctx));  SendRequest send = new SendRequest(); send.runtimeId = ref.runtimeId; send.conversationId = ref.conversationId; send.text = "hello"; return send; }
    @Test void cancelWaitingForAcceptanceHonorsItsOwnShortDeadline() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer(); WuyingClient client = client(peer); CallContext ctx = CallContext.defaults()) { SendRequest send = create(client,ctx); peer.sendEntered = new CountDownLatch(1); peer.sendRelease = new CountDownLatch(1);
            try (MessageStream stream = client.buildConversationManager(ctx).sendMessageStream(send,ctx); CallContext cancel = CallContext.withTimeout(Duration.ofMillis(40))) {
                assertTrue(peer.sendEntered.await(5,TimeUnit.SECONDS)); CompletionStage<StateResult> result = stream.cancel(cancel); ExecutionException failure = assertThrows(ExecutionException.class,() -> result.toCompletableFuture().get(1,TimeUnit.SECONDS)); assertEquals("TIMEOUT",BusinessService.unwrap(failure).getCode()); assertEquals(1,peer.sends.get()); peer.sendRelease.countDown(); assertEquals("turn",ClientFakeIT.get(stream.accepted()).turnId);
            } finally { peer.sendRelease.countDown(); }
        }
    }
    @Test void expiredNextWaiterDoesNotConsumeFutureTurnUpdate() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer(); WuyingClient client = client(peer); CallContext ctx = CallContext.defaults()) { SendRequest send = create(client,ctx); peer.terminal = false;
            try (MessageStream stream = client.buildConversationManager(ctx).sendMessageStream(send,ctx)) {
                ClientFakeIT.get(stream.accepted()); assertTrue(ClientFakeIT.get(stream.next(ctx)).isPresent()); assertTrue(ClientFakeIT.get(stream.next(ctx)).isPresent()); CountDownLatch timedOut = new CountDownLatch(1), release = new CountDownLatch(1);
                try (CallContext shortWait = CallContext.withTimeout(Duration.ofMillis(30))) {
                    CompletionStage<Optional<StreamChunk>> waiting = stream.next(shortWait); waiting.whenComplete((v,e) -> { timedOut.countDown(); try { release.await(5,TimeUnit.SECONDS); } catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); } }); assertTrue(timedOut.await(2,TimeUnit.SECONDS));
                    peer.row("turn","turn",object("op","upsert","conversation_id",peer.conversation,"turn_id","turn","status","completed")); peer.push(); StreamChunk terminal = ClientFakeIT.get(stream.next(ctx)).get(); assertEquals("turn",terminal.kind); assertEquals("completed",terminal.turn.state); release.countDown(); assertEquals("completed",ClientFakeIT.get(stream.result()).state); assertFalse(ClientFakeIT.get(stream.next(ctx)).isPresent());
                } finally { release.countDown(); }
            }
        }
    }
}

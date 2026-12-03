package com.aliyun.wuying.sdk;

import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;
import java.util.ArrayDeque;
import java.util.concurrent.Executor;

public class ClientTest {
    static final String SNAPSHOT = "{\"kind\":\"snapshot\",\"data\":{\"revision\":\"9223372036854775807\"},\"terminal\":false}";
    static final String RESULT = "{\"kind\":\"result\",\"data\":{},\"terminal\":true}";
    static class Queue implements Executor {
        ArrayDeque<Runnable> tasks = new ArrayDeque<>();
        public void execute(Runnable r) { tasks.add(r); }
        void drain() { while (!tasks.isEmpty()) tasks.remove().run(); }
    }
    static class Fake implements MobileEngine {
        Events events; String method; int starts; String json; byte[] bytes; int closes; boolean canceled; String synchronous;
        public LocalOperation start(String method, String envelope, byte[] data, long timeout, Events events) {
            this.events=events;this.method=method;starts++;json=envelope;bytes=data;if(synchronous!=null)events.onEvent(synchronous);return () -> canceled=true;
        }
        public void close() { closes++; }
    }
    @Test public void preservesUnknownAndInt64() throws Exception {
        SDKEvent e=SDKEvent.decode("{\"kind\":\"error\",\"error\":{\"code\":\"TIMEOUT\",\"outcome\":\"unknown\",\"retryable\":false,\"traceId\":\"t\"},\"terminal\":true}");
        assertEquals("unknown",e.error.outcome);assertEquals("t",e.error.traceId);assertFalse(e.error.retryable);
        assertEquals("9223372036854775807",((JSONObject)SDKEvent.decode(SNAPSHOT).data).getString("revision"));
    }
    @Test public void envelopeAndQueuedDelivery() throws Exception {
        Fake f=new Fake();Queue q=new Queue();Client c=new Client(f,q);int[] calls={0};
        c.request(Methods.conversationCreateConversation,new JSONObject().put("runtimeId","r"),"mutation-1",new byte[]{1},0,e->calls[0]++);
        assertEquals("mutation-1",new JSONObject(f.json).getJSONArray("options").getJSONObject(0).getString("mutationId"));
        assertEquals(1,f.bytes[0]);f.events.onEvent(SNAPSHOT);assertEquals(0,calls[0]);q.drain();assertEquals(1,calls[0]);c.close();
    }
    @Test public void cancelSuppressesQueuedEvents() throws Exception {
        Fake f=new Fake();Queue q=new Queue();Client c=new Client(f,q);Client.Request r=c.request(Methods.runtimeSubscribeRuntimes,null,e->fail("after cancel"));
        f.events.onEvent(SNAPSHOT);r.cancel();q.drain();assertTrue(f.canceled);
    }
    @Test public void terminalBeforeStartReturns() throws Exception {
        Fake f=new Fake();f.synchronous=RESULT;Queue q=new Queue();Client c=new Client(f,q);int[] calls={0};
        c.request(Methods.runtimeListRuntimes,null,e->{assertTrue(e.terminal);calls[0]++;});assertTrue(f.canceled);q.drain();assertEquals(1,calls[0]);
    }
    @Test public void queueBudgetReportsGap() throws Exception {
        Fake f=new Fake();Queue q=new Queue();Client c=new Client(f,q);int[] calls={0};
        c.request(Methods.runtimeSubscribeRuntimes,null,e->{assertEquals("CALLBACK_OVERFLOW",e.error.code);assertTrue(e.terminal);calls[0]++;});
        for(int i=0;i<=64;i++)f.events.onEvent(SNAPSHOT);assertTrue(f.canceled);q.drain();assertEquals(1,calls[0]);
    }
    @Test public void closeIsReentrantAndIdempotent() throws Exception {
        Fake f=new Fake();Queue q=new Queue();Client c=new Client(f,q);
        c.request(Methods.runtimeSubscribeRuntimes,null,e->{try{c.close();}catch(Exception ex){throw new RuntimeException(ex);}});
        f.events.onEvent(SNAPSHOT);q.drain();c.close();assertEquals(1,f.closes);
        try { c.request(Methods.runtimeListRuntimes,null,e->{});fail(); } catch(SDKFailure e) { assertEquals("CLIENT_CLOSED",e.code); }
    }
    @Test public void malformedEventIsTerminal() throws Exception {
        Fake f=new Fake();Queue q=new Queue();Client c=new Client(f,q);
        c.request(Methods.runtimeListRuntimes,null,e->{assertEquals("PROTOCOL_ERROR",e.error.code);assertTrue(e.terminal);});f.events.onEvent("bad");q.drain();assertTrue(f.canceled);
    }
    @Test public void callbackExceptionReleasesOperation() throws Exception {
        Fake f=new Fake();Queue q=new Queue();Client c=new Client(f,q);
        c.request(Methods.runtimeSubscribeRuntimes,null,e->{throw new RuntimeException("caller");});f.events.onEvent(SNAPSHOT);q.drain();assertTrue(f.canceled);
    }

    @Test public void imOnlyHistoryDoesNotInventRuntimeOrOptions() throws Exception {
        Fake f=new Fake();Client c=new Client(f,Runnable::run);
        c.request(Methods.conversationListConversationHistory,new JSONObject().put("conversationId","root").put("cursor","opaque"),e->{});
        JSONObject envelope=new JSONObject(f.json),request=envelope.getJSONObject("request");
        assertEquals("conversation.listConversationHistory",f.method);assertFalse(request.has("runtimeId"));assertFalse(envelope.has("options"));assertEquals("opaque",request.getString("cursor"));c.close();
    }
    @Test public void questionMutationAndReceiptUseSameStableIdentity() throws Exception {
        Fake f=new Fake();Client c=new Client(f,Runnable::run);
        c.request(Methods.conversationRespondQuestion,new JSONObject().put("runtimeId","r").put("conversationId","root").put("interactionId","q").put("expectedVersion","9223372036854775807").put("answer",new JSONObject().put("skip",true)),"answer-stable",null,0,e->{});
        assertEquals("answer-stable",new JSONObject(f.json).getJSONArray("options").getJSONObject(0).getString("mutationId"));
        c.request(Methods.conversationGetQuestionResponseReceipt,new JSONObject().put("runtimeId","r").put("conversationId","root").put("interactionId","q").put("ownerConversationId","child").put("turnId","turn").put("expectedVersion","9223372036854775807").put("clientCommandId","answer-stable"),e->{});
        JSONObject request=new JSONObject(f.json).getJSONObject("request");assertEquals("answer-stable",request.getString("clientCommandId"));assertEquals("child",request.getString("ownerConversationId"));assertEquals("9223372036854775807",request.getString("expectedVersion"));c.close();
    }
    @Test public void unknownCloudFileWriteIsNotAutomaticallyRetried() throws Exception {
        Fake f=new Fake();Queue q=new Queue();Client c=new Client(f,q);int[] calls={0};
        c.request(Methods.attachmentAttachCloudFile,new JSONObject().put("runtimeId","r").put("conversationId","root").put("clientCommandId","55b829f2-6eb8-4c6f-a137-c149de99434d").put("file",new JSONObject().put("regionId","region").put("driveId","drive").put("fileId","file").put("storageEnvironment","pre")),e->{assertEquals("unknown",e.error.outcome);calls[0]++;});
        f.events.onEvent("{\"kind\":\"error\",\"error\":{\"code\":\"TIMEOUT\",\"outcome\":\"unknown\",\"retryable\":false},\"terminal\":true}");q.drain();assertEquals(1,f.starts);assertEquals(1,calls[0]);assertEquals("pre",new JSONObject(f.json).getJSONObject("request").getJSONObject("file").getString("storageEnvironment"));c.close();
    }
    @Test public void liveProcessMetadataSurvivesConversionAndCancel() throws Exception {
        Fake f=new Fake();Queue q=new Queue();Client c=new Client(f,q);int[] calls={0};
        Client.Request token=c.request(Methods.conversationSubscribeLiveProcess,new JSONObject().put("runtimeId","r").put("conversationId","root"),e->{try{JSONObject snapshot=(JSONObject)e.data;assertEquals("conversation",snapshot.getJSONObject("projection").getString("readinessDomain"));assertEquals("9223372036854775807",snapshot.getJSONObject("data").getString("revision"));assertFalse(e.terminal);calls[0]++;}catch(Exception ex){throw new RuntimeException(ex);}});
        String event="{\"kind\":\"snapshot\",\"data\":{\"data\":{\"revision\":\"9223372036854775807\",\"items\":[]},\"projection\":{\"readinessDomain\":\"conversation\",\"controlReady\":false}},\"terminal\":false}";
        f.events.onEvent(event);q.drain();assertEquals(1,calls[0]);f.events.onEvent(event);token.cancel();q.drain();assertEquals(1,calls[0]);assertTrue(f.canceled);c.close();
    }
}

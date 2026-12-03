package com.aliyun.wuying.smoke;

import android.test.InstrumentationTestCase;
import android.os.Looper;
import com.aliyun.wuying.sdk.AndroidClient;
import com.aliyun.wuying.sdk.Client;
import com.aliyun.wuying.sdk.GoEngine;
import com.aliyun.wuying.sdk.Methods;
import com.aliyun.wuying.sdk.SDKEvent;
import com.aliyun.wuying.sdk.SDKFailure;
import org.json.JSONObject;
import java.io.File;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/** Loads the real JNI AAR and Go SDK on Android; no fake engine or live credentials. */
@SuppressWarnings("deprecation")
public final class NativeRuntimeTest extends InstrumentationTestCase {
    private Client client;
    private File database;
    @Override protected void setUp() throws Exception {
        super.setUp();
        database = new File(getInstrumentation().getTargetContext().getFilesDir(), "native-数据库-😀-" + System.nanoTime() + ".db");
        // Initialization is local. Invalid business requests below must never authenticate remotely.
        GoEngine engine = new GoEngine(new JSONObject().put("authCode", "local-smoke-not-a-real-credential").put("dataPath", database.getAbsolutePath()));
        client = new Client(engine, Runnable::run);
        assertTrue("Go must create the exact UTF-8 database path across JNI", database.isFile());
    }
    @Override protected void tearDown() throws Exception {
        if (client != null) client.close();
        if (database != null) database.delete();
        super.tearDown();
    }
    public void testAllAlignedMethodsReachRealGoDispatch() throws Exception {
        int count = 0;
        for (java.lang.reflect.Field field : Methods.class.getFields()) {
            if (field.getType() != String.class) continue;
            String method = (String) field.get(null);
            LinkedBlockingQueue<SDKEvent> events = new LinkedBlockingQueue<>();
            // Unknown request fields fail locally, before any login or remote command.
            client.request(method, new JSONObject().put("unknownField", true), events::add);
            SDKEvent event = events.poll(10, TimeUnit.SECONDS);
            assertNotNull(method, event);
            assertTrue(method, event.terminal);
            assertEquals(method, "INVALID_ARGUMENT", event.error.code);
            count++;
        }
        assertEquals("Every generated business method must reach native dispatch", 113, count);
    }
    public void testRealJNIRejectsMalformedBusinessRequest() throws Exception {
        LinkedBlockingQueue<SDKEvent> events = new LinkedBlockingQueue<>();
        client.request(Methods.conversationSendMessage, new JSONObject().put("unknownField", true), events::add);
        SDKEvent event = events.poll(10, TimeUnit.SECONDS);
        assertNotNull("JNI callback did not arrive",event);
        assertTrue(event.terminal);assertEquals("INVALID_ARGUMENT",event.error.code);assertEquals("not_started",event.error.outcome);
        assertNull("duplicate terminal", events.poll(200,TimeUnit.MILLISECONDS));
    }
    public void testRealAttachmentBytesReachGoValidation() throws Exception {
        LinkedBlockingQueue<SDKEvent> events = new LinkedBlockingQueue<>();
        client.request(Methods.attachmentStageAttachment,new JSONObject(),null,new byte[]{1,2,3},0,events::add);
        SDKEvent event=events.poll(10,TimeUnit.SECONDS);
        assertNotNull(event);assertTrue(event.terminal);assertEquals("INVALID_ARGUMENT",event.error.code);
    }
    public void testRealByteArraySizeBudgetIsCheckedInGo() throws Exception {
        try {
            client.request(Methods.attachmentStageAttachment,new JSONObject(),null,new byte[16*1024*1024+1],0,event->fail("rejected input must not produce a callback"));
            fail("Go attachment budget did not reject byte[] synchronously");
        } catch(SDKFailure e) {
            assertEquals("INVALID_ARGUMENT",e.code);assertEquals("not_started",e.outcome);
        }
    }
    public void testCloseInsideNativeCallbackIsReentrant() throws Exception {
        LinkedBlockingQueue<Boolean> closed = new LinkedBlockingQueue<>();
        client.request(Methods.conversationSendMessage,new JSONObject().put("unknownField",true),event->{
            try { client.close(); closed.add(true); } catch(SDKFailure e) { closed.add(false); }
        });
        assertEquals(Boolean.TRUE,closed.poll(10,TimeUnit.SECONDS));
    }
    public void testAndroidFactoryDeliversRealCallbackOnMainLooper() throws Exception {
        File factoryDatabase=new File(database.getAbsolutePath()+".factory");
        Client factory=AndroidClient.connect(new JSONObject().put("authCode","local-smoke-not-a-real-credential").put("dataPath",factoryDatabase.getAbsolutePath()));
        try {
            LinkedBlockingQueue<Boolean> mainThread=new LinkedBlockingQueue<>();
            factory.request(Methods.conversationSendMessage,new JSONObject().put("unknownField",true),event->mainThread.add(Looper.myLooper()==Looper.getMainLooper()));
            assertEquals(Boolean.TRUE,mainThread.poll(10,TimeUnit.SECONDS));
        } finally { factory.close(); factoryDatabase.delete(); }
    }
    public void testNativeConfigurationErrorAndClose() throws Exception {
        try { new GoEngine(new JSONObject().put("authCode","local").put("dataPath","relative.db"));fail("relative path accepted"); }
        catch(SDKFailure e){assertEquals("INVALID_ARGUMENT",e.code);assertEquals("not_started",e.outcome);}
        client.close();client.close();
        try{client.request(Methods.runtimeListRuntimes,null,event->{});fail("closed client accepted");}
        catch(SDKFailure e){assertEquals("CLIENT_CLOSED",e.code);}
    }
}

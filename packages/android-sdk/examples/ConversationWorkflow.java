package com.aliyun.wuying.examples;

import com.aliyun.wuying.sdk.Client;
import com.aliyun.wuying.sdk.Methods;
import com.aliyun.wuying.sdk.SDKEvent;
import com.aliyun.wuying.sdk.SDKFailure;
import org.json.JSONObject;

/** The app owns login, private storage, UI, and explicit user consent to sending. */
public final class ConversationWorkflow {
    private final Client client;
    private Client.Request messages;
    private Client.Request process;
    private Client.Request history;
    public ConversationWorkflow(Client client) { this.client = client; }
    public void observe(String runtimeId, String conversationId, Client.Listener listener) throws Exception {
        if (messages != null) messages.cancel();
        messages = client.request(Methods.conversationSubscribeMessages,
            new JSONObject().put("runtimeId",runtimeId).put("conversationId",conversationId).put("limit",20),listener);
    }
    // Keep the same command ID if acceptance is unknown; query GetCommandReceipt.
    public Client.Request send(String runtimeId, String conversationId, String text, String clientCommandId, Client.Listener listener) throws Exception {
        return client.request(Methods.conversationSendMessage,
            new JSONObject().put("runtimeId",runtimeId).put("conversationId",conversationId)
                .put("text",text).put("clientCommandId",clientCommandId),listener);
    }
    /** IM-only history: runtimeId is optional and must not be invented from the selected desktop. */
    public Client.Request readHistory(String conversationId, String runtimeId, String cursor, Client.Listener listener) throws Exception {
        JSONObject request = new JSONObject().put("conversationId", conversationId).put("limit", 20);
        if (runtimeId != null) request.put("runtimeId", runtimeId);
        if (cursor != null) request.put("cursor", cursor);
        return client.request(Methods.conversationListConversationHistory, request, listener);
    }
    public void observeHistory(String conversationId, Client.Listener listener) throws Exception {
        if (history != null) history.cancel();
        history = client.request(Methods.conversationSubscribeConversationHistory,
            new JSONObject().put("conversationId", conversationId).put("limit", 20), listener);
    }
    /** Process snapshots do not establish Message/Turn completion. Cancel only the local observer. */
    public void observeProcess(String runtimeId, String conversationId, Client.Listener listener) throws Exception {
        if (process != null) process.cancel();
        process = client.request(Methods.conversationSubscribeLiveProcess, reference(runtimeId, conversationId), listener);
    }
    public Client.Request prepareAttachmentTarget(String runtimeId, String conversationId, Client.Listener listener) throws Exception {
        return client.request(Methods.conversationPrepareConversationAttachmentTarget, reference(runtimeId, conversationId), listener);
    }
    /** Retain the UUID and complete file reference; call this again after an unknown result. */
    public Client.Request attachCloudFile(String runtimeId, String conversationId, String clientCommandId, String regionId,
            String driveId, String fileId, String storageEnvironment, Client.Listener listener) throws Exception {
        JSONObject file = new JSONObject().put("regionId",regionId).put("driveId",driveId).put("fileId",fileId);
        if (storageEnvironment != null) file.put("storageEnvironment",storageEnvironment);
        JSONObject request=reference(runtimeId,conversationId).put("clientCommandId",clientCommandId).put("file",file);
        return client.request(Methods.attachmentAttachCloudFile,request,listener);
    }
    public Client.Request answerQuestion(String runtimeId, String conversationId, String interactionId,
            String expectedVersion, JSONObject answer, String clientCommandId, Client.Listener listener) throws Exception {
        return client.request(Methods.conversationRespondQuestion, reference(runtimeId, conversationId)
            .put("interactionId", interactionId).put("expectedVersion", expectedVersion).put("answer", answer),
            clientCommandId, null, 0, listener);
    }
    public Client.Request questionReceipt(String runtimeId, String conversationId, String interactionId,
            String ownerConversationId, String turnId, String expectedVersion, String clientCommandId, Client.Listener listener) throws Exception {
        return client.request(Methods.conversationGetQuestionResponseReceipt, reference(runtimeId, conversationId)
            .put("interactionId", interactionId).put("ownerConversationId", ownerConversationId)
            .put("turnId", turnId).put("expectedVersion", expectedVersion).put("clientCommandId", clientCommandId), listener);
    }
    private static JSONObject reference(String runtimeId, String conversationId) throws Exception {
        return new JSONObject().put("runtimeId", runtimeId).put("conversationId", conversationId);
    }
    // Call on page disposal; close Client separately only when its account/session is released.
    public void stopObserving() {
        if (messages != null) { messages.cancel(); messages=null; }
        if (process != null) { process.cancel(); process=null; }
        if (history != null) { history.cancel(); history=null; }
    }
}

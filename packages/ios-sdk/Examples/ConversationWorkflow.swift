import Foundation
import WuyingSDK

// Login and GoEngine initialization belong to an app worker, outside the UI queue.
final class ConversationWorkflow {
    private let client: Client
    private var messages: Request?
    private var process: Request?
    private var history: Request?
    init(client: Client) { self.client = client }
    func observe(runtimeId: String, conversationId: String, onEvent: @escaping (SDKEvent) -> Void) throws {
        messages?.cancel()
        messages = try client.request(method: Methods.conversationSubscribeMessages,
            request: ["runtimeId":runtimeId,"conversationId":conversationId,"limit":20], onEvent:onEvent)
    }
    // An unknown acceptance is reconciled using the same clientCommandId receipt.
    func send(runtimeId: String, conversationId: String, text: String, clientCommandId: String, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        try client.request(method: Methods.conversationSendMessage,
            request: ["runtimeId":runtimeId,"conversationId":conversationId,"text":text,"clientCommandId":clientCommandId], onEvent:onEvent)
    }
    // Runtime is only an authorized disambiguation hint for IM-only history.
    func readHistory(conversationId: String, runtimeId: String? = nil, cursor: String? = nil, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        var request: [String: Any] = ["conversationId": conversationId, "limit": 20]
        if let value = runtimeId { request["runtimeId"] = value }
        if let value = cursor { request["cursor"] = value }
        return try client.request(method: Methods.conversationListConversationHistory, request: request, onEvent: onEvent)
    }
    func observeHistory(conversationId: String, onEvent: @escaping (SDKEvent) -> Void) throws {
        history?.cancel()
        history = try client.request(method: Methods.conversationSubscribeConversationHistory,
            request: ["conversationId": conversationId, "limit": 20], onEvent: onEvent)
    }
    // Process events are read-only and cannot establish Message/Turn completion.
    func observeProcess(runtimeId: String, conversationId: String, onEvent: @escaping (SDKEvent) -> Void) throws {
        process?.cancel()
        process = try client.request(method: Methods.conversationSubscribeLiveProcess,
            request: reference(runtimeId, conversationId), onEvent: onEvent)
    }
    func prepareAttachmentTarget(runtimeId: String, conversationId: String, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        try client.request(method: Methods.conversationPrepareConversationAttachmentTarget,
            request: reference(runtimeId, conversationId), onEvent: onEvent)
    }
    // Keep the original UUID and complete file reference for explicit recovery.
    func attachCloudFile(runtimeId: String, conversationId: String, clientCommandId: String, regionId: String,
                   driveId: String, fileId: String, storageEnvironment: String? = nil, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        var file: [String: Any] = ["regionId":regionId,"driveId":driveId,"fileId":fileId]
        if let environment = storageEnvironment { file["storageEnvironment"] = environment }
        var request = reference(runtimeId,conversationId)
        request.merge(["clientCommandId":clientCommandId,"file":file]) { _, new in new }
        return try client.request(method: Methods.attachmentAttachCloudFile,request:request,onEvent:onEvent)
    }
    func answerQuestion(runtimeId: String, conversationId: String, interactionId: String, expectedVersion: String,
                        answer: [String: Any], clientCommandId: String, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        var request = reference(runtimeId, conversationId)
        request.merge(["interactionId": interactionId, "expectedVersion": expectedVersion, "answer": answer]) { _, new in new }
        return try client.request(method: Methods.conversationRespondQuestion, request: request,
            mutationId: clientCommandId, onEvent: onEvent)
    }
    func questionReceipt(runtimeId: String, conversationId: String, interactionId: String, ownerConversationId: String,
                         turnId: String, expectedVersion: String, clientCommandId: String, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        var request = reference(runtimeId, conversationId)
        request.merge(["interactionId": interactionId, "ownerConversationId": ownerConversationId, "turnId": turnId,
            "expectedVersion": expectedVersion, "clientCommandId": clientCommandId]) { _, new in new }
        return try client.request(method: Methods.conversationGetQuestionResponseReceipt, request: request, onEvent: onEvent)
    }
    private func reference(_ runtimeId: String, _ conversationId: String) -> [String: Any] {
        ["runtimeId": runtimeId, "conversationId": conversationId]
    }
    // Page disposal stops local observers; the account owner closes the shared Client separately.
    func stopObserving() {
        messages?.cancel(); messages=nil
        process?.cancel(); process=nil
        history?.cancel(); history=nil
    }
}

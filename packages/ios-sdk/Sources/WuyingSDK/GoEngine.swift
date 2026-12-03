#if canImport(WuyingMobile)
import Foundation
import WuyingMobile

private func failure(_ e: WYMobileFailure) -> SDKFailure {
    SDKFailure(code: e.code, outcome: e.outcome, retryable: e.retryable, traceId: e.traceID.isEmpty ? nil : e.traceID)
}
private final class GoCallback: NSObject, WYMobileCallbackProtocol {
    let receive: (String) -> Void
    init(_ receive: @escaping (String) -> Void) { self.receive = receive }
    func onEvent(_ eventJSON: String?) { receive(eventJSON ?? "") }
}
private final class GoOperation: LocalOperation {
    let operation: WYMobileOperation
    // Keep the callback alive until the local operation releases it.
    let callback: GoCallback
    init(_ operation: WYMobileOperation, _ callback: GoCallback) { self.operation = operation; self.callback = callback }
    func cancel() { operation.cancel() }
}
public final class GoEngine: MobileEngine {
    private let client: WYMobileClient
    // Initialize off the UI thread; config contains authCode or the full login tuple,
    // and dataPath must be an absolute app-private file path.
    public init(configuration: [String: Any]) throws {
        let bytes = try JSONSerialization.data(withJSONObject: configuration)
        guard let json = String(data: bytes, encoding: .utf8), let result = WYMobileNewClient(json) else { throw SDKFailure(code: "SDK_ERROR", outcome: "not_started") }
        if let error = result.error { throw failure(error) }
        guard let client = result.client else { throw SDKFailure(code: "SDK_ERROR", outcome: "not_started") }
        self.client = client
    }
    public func start(method: String, envelope: String, data: Data?, timeoutMillis: Int64, onEvent: @escaping (String) -> Void) throws -> LocalOperation {
        let callback = GoCallback(onEvent)
        guard let operation = client.start(withData: method, requestJSON: envelope, data: data, timeoutMillis: timeoutMillis, callback: callback) else { throw SDKFailure(code: "SDK_ERROR", outcome: "not_started") }
        if let error = operation.startError() { throw failure(error) }
        return GoOperation(operation, callback)
    }
    public func close() throws { if let error = client.close() { throw failure(error) } }
}
#endif

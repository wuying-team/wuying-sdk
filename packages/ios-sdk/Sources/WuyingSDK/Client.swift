import Foundation

public struct SDKFailure: Error, Equatable {
    public let code: String
    public let outcome: String
    public let retryable: Bool
    public let traceId: String?
    public init(code: String, outcome: String = "unknown", retryable: Bool = false, traceId: String? = nil) {
        self.code = code; self.outcome = outcome; self.retryable = retryable; self.traceId = traceId
    }
}
public struct SDKEvent {
    public let kind: String
    public let data: Any?
    public let error: SDKFailure?
    public let terminal: Bool
    public static func decode(_ json: String) throws -> SDKEvent {
        guard let bytes = json.data(using: .utf8),
              let value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              let kind = value["kind"] as? String, ["result", "snapshot", "accepted", "chunk", "completed", "error"].contains(kind),
              let terminal = value["terminal"] as? Bool else { throw SDKFailure(code: "PROTOCOL_ERROR") }
        var failure: SDKFailure?
        if let e = value["error"] as? [String: Any] {
            guard let code = e["code"] as? String, let outcome = e["outcome"] as? String,
                  let retryable = e["retryable"] as? Bool else { throw SDKFailure(code: "PROTOCOL_ERROR") }
            failure = SDKFailure(code: code, outcome: outcome, retryable: retryable, traceId: e["traceId"] as? String)
        }
        if kind == "error" && (failure == nil || !terminal) { throw SDKFailure(code: "PROTOCOL_ERROR") }
        return SDKEvent(kind: kind, data: value["data"], error: failure, terminal: terminal)
    }
}
public protocol LocalOperation: AnyObject { func cancel() }
// Protocol injection allows native conversion/lifecycle tests without loading a Go runtime.
public protocol MobileEngine: AnyObject {
    func start(method: String, envelope: String, data: Data?, timeoutMillis: Int64, onEvent: @escaping (String) -> Void) throws -> LocalOperation
    func close() throws
}
public final class Request: LocalOperation {
    private let lock = NSLock()
    private let queue: DispatchQueue
    private let listener: (SDKEvent) -> Void
    private let finish: () -> Void
    private var native: LocalOperation?
    private var pending: [(SDKEvent, Int)] = []
    private var pendingBytes = 0
    private var stopped = false
    private var draining = false
    private var ending = false
    init(queue: DispatchQueue, listener: @escaping (SDKEvent) -> Void, finish: @escaping () -> Void) {
        self.queue = queue; self.listener = listener; self.finish = finish
    }
    func attach(_ operation: LocalOperation) {
        lock.lock(); if stopped || ending { lock.unlock(); operation.cancel(); return }; native = operation; lock.unlock()
    }
    func receive(_ json: String) {
        let event = (try? SDKEvent.decode(json)) ?? SDKEvent(kind: "error", data: nil, error: SDKFailure(code: "PROTOCOL_ERROR"), terminal: true)
        lock.lock(); if stopped || ending { lock.unlock(); return }
        var cancel: LocalOperation?
        if pending.count >= 64 || pendingBytes + json.utf8.count > 8 * 1024 * 1024 {
            pending = [(SDKEvent(kind: "error", data: nil, error: SDKFailure(code: "CALLBACK_OVERFLOW"), terminal: true), 0)]
            pendingBytes = 0
            ending = true; cancel = native; native = nil
        } else { pending.append((event, json.utf8.count)); pendingBytes += json.utf8.count; if event.terminal { ending = true } }
        let schedule = !draining; draining = true; lock.unlock(); cancel?.cancel()
        if schedule { queue.async { self.drain() } }
    }
    private func drain() {
        lock.lock(); if stopped || pending.isEmpty { draining = false; lock.unlock(); return }
        let (event, size) = pending.removeFirst(); pendingBytes -= size; lock.unlock()
        listener(event)
        if event.terminal { cancel(); return }
        queue.async { self.drain() }
    }
    public func cancel() {
        lock.lock(); if stopped { lock.unlock(); return }; stopped = true; pending.removeAll(); pendingBytes = 0; let operation = native; native = nil; lock.unlock()
        operation?.cancel(); finish()
    }
}
public final class Client {
    private let engine: MobileEngine
    private let callbackQueue: DispatchQueue
    private let lock = NSLock()
    private var closed = false
    private var requests: [UUID: Request] = [:]
    public init(engine: MobileEngine, callbackQueue: DispatchQueue = .main) { self.engine = engine; self.callbackQueue = callbackQueue }
    @discardableResult
    public func request(method: String, request: [String: Any] = [:], mutationId: String? = nil, data: Data? = nil, timeoutMillis: Int64 = 0, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        var envelope: [String: Any] = ["request": request]
        if let id = mutationId { envelope["options"] = [["mutationId": id]] }
        let bytes = try JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys])
        guard let json = String(data: bytes, encoding: .utf8) else { throw SDKFailure(code: "INVALID_ARGUMENT", outcome: "not_started") }
        let id = UUID()
        let token = Request(queue: callbackQueue, listener: onEvent) { [weak self] in
            guard let self = self else { return }; self.lock.lock(); self.requests.removeValue(forKey: id); self.lock.unlock()
        }
        lock.lock(); if closed { lock.unlock(); throw SDKFailure(code: "CLIENT_CLOSED", outcome: "not_started") }
        if requests.count >= 64 { lock.unlock(); throw SDKFailure(code: "RESOURCE_EXHAUSTED", outcome: "not_started") }
        requests[id] = token; lock.unlock()
        do { token.attach(try engine.start(method: method, envelope: json, data: data, timeoutMillis: timeoutMillis) { [weak token] in token?.receive($0) }) }
        catch { token.cancel(); throw error }
        return token
    }
    public func close() throws {
        lock.lock(); if closed { lock.unlock(); return }; closed = true; let active = Array(requests.values); lock.unlock()
        active.forEach { $0.cancel() }; try engine.close()
    }
    deinit { try? close() }
}

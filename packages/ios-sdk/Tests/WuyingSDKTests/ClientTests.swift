import XCTest
@testable import WuyingSDK

final class FakeOperation: LocalOperation { var canceled = false; func cancel() { canceled = true } }
final class FakeEngine: MobileEngine {
    var receive: ((String) -> Void)?
    var operation = FakeOperation()
    var envelope = ""
    var data: Data?
    var closeCount = 0
    var synchronous: String?
    func start(method: String, envelope: String, data: Data?, timeoutMillis: Int64, onEvent: @escaping (String) -> Void) throws -> LocalOperation {
        self.envelope = envelope; self.data = data; receive = onEvent
        if let value = synchronous { onEvent(value) }
        return operation
    }
    func close() throws { closeCount += 1 }
}
final class ClientTests: XCTestCase {
    let snapshot = #"{"kind":"snapshot","data":{"revision":"9223372036854775807"},"terminal":false}"#
    let result = #"{"kind":"result","data":{},"terminal":true}"#
    func testUnknownOutcomeIsStructuredAndInt64RemainsString() throws {
        let e = try SDKEvent.decode(#"{"kind":"error","error":{"code":"TIMEOUT","outcome":"unknown","retryable":false,"traceId":"t"},"terminal":true}"#)
        XCTAssertEqual(e.error, SDKFailure(code: "TIMEOUT", outcome: "unknown", traceId: "t"))
        let data = try SDKEvent.decode(snapshot).data as? [String: Any]
        XCTAssertEqual(data?["revision"] as? String, "9223372036854775807")
        XCTAssertThrowsError(try SDKEvent.decode(#"{"kind":"error","terminal":true}"#))
    }
    func testEnvelopeAndMainQueueDelivery() throws {
        let engine = FakeEngine(); let client = Client(engine: engine)
        let delivered = expectation(description: "main callback")
        let token = try client.request(method: Methods.conversationCreateConversation, request: ["runtimeId":"r", "mode":"single"], mutationId: "mutation-1", data: Data([1,2])) { event in
            XCTAssertTrue(Thread.isMainThread); XCTAssertEqual(event.kind, "snapshot"); delivered.fulfill()
        }
        let envelope = try JSONSerialization.jsonObject(with: Data(engine.envelope.utf8)) as! [String: Any]
        XCTAssertEqual((envelope["options"] as! [[String:String]])[0]["mutationId"], "mutation-1")
        XCTAssertEqual(engine.data, Data([1,2])); engine.receive?(snapshot)
        wait(for: [delivered], timeout: 2); token.cancel(); XCTAssertTrue(engine.operation.canceled)
    }
    func testCancelSuppressesAlreadyQueuedEvents() throws {
        let engine = FakeEngine(); let queue = DispatchQueue(label: "suspended"); queue.suspend()
        let client = Client(engine: engine, callbackQueue: queue)
        let token = try client.request(method: Methods.runtimeSubscribeRuntimes) { _ in XCTFail("callback after cancel") }
        engine.receive?(snapshot); token.cancel(); queue.resume(); queue.sync {}
        XCTAssertTrue(engine.operation.canceled)
    }
    func testTerminalBeforeStartReturnsReleasesNativeHandle() throws {
        let engine = FakeEngine(); engine.synchronous = result
        let client = Client(engine: engine)
        let done = expectation(description: "terminal")
        _ = try client.request(method: Methods.runtimeListRuntimes) { e in XCTAssertTrue(e.terminal); done.fulfill() }
        XCTAssertTrue(engine.operation.canceled)
        wait(for: [done], timeout: 2)
    }
    func testBoundedQueueFailsWithGapAndStopsNative() throws {
        let engine = FakeEngine(); let queue = DispatchQueue(label: "bounded"); queue.suspend()
        let client = Client(engine: engine, callbackQueue: queue)
        let done = expectation(description: "overflow")
        _ = try client.request(method: Methods.runtimeSubscribeRuntimes) { e in XCTAssertEqual(e.error?.code,"CALLBACK_OVERFLOW"); XCTAssertTrue(e.terminal); done.fulfill() }
        for _ in 0...64 { engine.receive?(snapshot) }
        XCTAssertTrue(engine.operation.canceled); queue.resume(); wait(for: [done], timeout: 2)
    }
    func testCloseInsideCallbackAndRepeatedClose() throws {
        let engine = FakeEngine(); let client = Client(engine: engine)
        let done = expectation(description: "close reentrant")
        _ = try client.request(method: Methods.runtimeSubscribeRuntimes) { _ in try? client.close(); done.fulfill() }
        engine.receive?(snapshot); wait(for: [done], timeout: 2)
        try client.close(); XCTAssertEqual(engine.closeCount,1)
        XCTAssertThrowsError(try client.request(method: Methods.runtimeListRuntimes) { _ in })
    }
    func testMalformedCallbackIsTerminalProtocolError() throws {
        let engine=FakeEngine();let client=Client(engine:engine);let done=expectation(description:"protocol")
        _ = try client.request(method: Methods.runtimeListRuntimes) { e in XCTAssertEqual(e.error?.code,"PROTOCOL_ERROR");XCTAssertTrue(e.terminal);done.fulfill() }
        engine.receive?("not JSON");wait(for:[done],timeout:2)
    }
}

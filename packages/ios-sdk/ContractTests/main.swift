// Executable contract tests for hosts with Command Line Tools but no XCTest platform.
import Foundation

final class FakeOperation: LocalOperation { var canceled=false;func cancel(){canceled=true} }
final class FakeEngine: MobileEngine {
    var receive:((String)->Void)?;var operation=FakeOperation();var json="";var method="";var starts=0;var closes=0;var synchronous:String?
    func start(method:String,envelope:String,data:Data?,timeoutMillis:Int64,onEvent:@escaping(String)->Void)throws->LocalOperation {
        self.method=method;starts+=1;json=envelope;receive=onEvent;if let value=synchronous{onEvent(value)};return operation
    }
    func close()throws{closes+=1}
}
func check(_ condition:@autoclosure()->Bool,_ label:String){if !condition(){fatalError(label)}}
func spin(_ condition:()->Bool){let until=Date().addingTimeInterval(3);while !condition() && Date()<until {_ = RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.01))};check(condition(),"callback timed out")}
let snapshot = #"{"kind":"snapshot","data":{"revision":"9223372036854775807"},"terminal":false}"#
let result = #"{"kind":"result","data":{},"terminal":true}"#
let failure = try SDKEvent.decode(#"{"kind":"error","error":{"code":"TIMEOUT","outcome":"unknown","retryable":false,"traceId":"trace"},"terminal":true}"#)
check(failure.error?.outcome=="unknown" && failure.error?.traceId=="trace","error details")
let decodedSnapshot = try SDKEvent.decode(snapshot)
check((decodedSnapshot.data as? [String:Any])?["revision"] as? String == "9223372036854775807","int64 string")
do {_ = try SDKEvent.decode("{}");fatalError("malformed accepted")}catch{}
var tests=2
// Main-queue delivery and request conversion.
do {let f=FakeEngine();let c=Client(engine:f);var count=0
let token=try c.request(method:Methods.conversationCreateConversation,request:["runtimeId":"runtime"],mutationId:"mutation-1"){e in check(Thread.isMainThread,"main thread");check(e.kind=="snapshot","snapshot");count+=1}
let envelope=try JSONSerialization.jsonObject(with:Data(f.json.utf8)) as! [String:Any];check((envelope["options"] as! [[String:String]])[0]["mutationId"]=="mutation-1","mutation envelope")
f.receive?(snapshot);spin{count==1};token.cancel();check(f.operation.canceled,"cancel");try c.close();tests+=1}
// Cancel suppresses already queued callbacks.
do {let f=FakeEngine();let q=DispatchQueue(label:"suspended");q.suspend();let c=Client(engine:f,callbackQueue:q)
let token=try c.request(method:Methods.runtimeSubscribeRuntimes){_ in fatalError("callback after cancel")};f.receive?(snapshot);token.cancel();q.resume();q.sync{};check(f.operation.canceled,"local stop");try c.close();tests+=1}
// A synchronous terminal callback before native attach does not leak the handle.
do {let f=FakeEngine();f.synchronous=result;let c=Client(engine:f);var done=false
_ = try c.request(method:Methods.runtimeListRuntimes){e in check(e.terminal,"terminal");done=true};check(f.operation.canceled,"early terminal handle");spin{done};try c.close();tests+=1}
// Bounded callback queue reports a gap; it never silently drops stream content.
do {let f=FakeEngine();let q=DispatchQueue(label:"bounded");q.suspend();let c=Client(engine:f,callbackQueue:q);let done=DispatchSemaphore(value:0)
_ = try c.request(method:Methods.runtimeSubscribeRuntimes){e in check(e.error?.code=="CALLBACK_OVERFLOW" && e.terminal,"overflow");done.signal()}
for _ in 0...64 {f.receive?(snapshot)};check(f.operation.canceled,"overflow stop");q.resume();check(done.wait(timeout:.now()+3) == .success,"overflow callback");try c.close();tests+=1}
// Reentrant close, duplicate close, and close rejection.
do {let f=FakeEngine();let c=Client(engine:f);var done=false
_ = try c.request(method:Methods.runtimeSubscribeRuntimes){_ in try? c.close();done=true};f.receive?(snapshot);spin{done};try c.close();check(f.closes==1,"idempotent close")
do{_ = try c.request(method:Methods.runtimeListRuntimes){_ in};fatalError("closed accepted")}catch let e as SDKFailure{check(e.code=="CLIENT_CLOSED","closed code")};tests+=1}
// Malformed payload becomes one terminal error and releases the operation.
do {let f=FakeEngine();let c=Client(engine:f);var done=false
_ = try c.request(method:Methods.runtimeListRuntimes){e in check(e.error?.code=="PROTOCOL_ERROR" && e.terminal,"protocol failure");done=true};f.receive?("bad");spin{done};check(f.operation.canceled,"protocol stop");try c.close();tests+=1}

// IM history does not require an execution Runtime or mutation options.
do {let f=FakeEngine();let c=Client(engine:f)
_ = try c.request(method:Methods.conversationListConversationHistory,request:["conversationId":"root","cursor":"opaque"]){_ in}
let envelope=try JSONSerialization.jsonObject(with:Data(f.json.utf8)) as! [String:Any]
let request=envelope["request"] as! [String:Any]
check(f.method=="conversation.listConversationHistory" && request["runtimeId"]==nil && envelope["options"]==nil,"IM-only history locator")
try c.close();tests+=1}
// Stable answer identity must also be supplied to its exact owner/Turn receipt query.
do {let f=FakeEngine();let c=Client(engine:f)
_ = try c.request(method:Methods.conversationRespondQuestion,request:["runtimeId":"r","conversationId":"root","interactionId":"q","expectedVersion":"9223372036854775807","answer":["skip":true]],mutationId:"answer-stable"){_ in}
let envelope=try JSONSerialization.jsonObject(with:Data(f.json.utf8)) as! [String:Any]
check((envelope["options"] as! [[String:String]])[0]["mutationId"]=="answer-stable","question mutation")
_ = try c.request(method:Methods.conversationGetQuestionResponseReceipt,request:["runtimeId":"r","conversationId":"root","interactionId":"q","ownerConversationId":"child","turnId":"turn","expectedVersion":"9223372036854775807","clientCommandId":"answer-stable"]){_ in}
let receipt=try JSONSerialization.jsonObject(with:Data(f.json.utf8)) as! [String:Any]
let request=receipt["request"] as! [String:String]
check(request["clientCommandId"]=="answer-stable" && request["ownerConversationId"]=="child" && request["expectedVersion"]=="9223372036854775807","question receipt")
try c.close();tests+=1}
// Unknown attachment writes are surfaced once, never automatically resent.
do {let f=FakeEngine();let c=Client(engine:f);var done=false
_ = try c.request(method:Methods.attachmentAttachCloudFile,request:["runtimeId":"r","conversationId":"root","clientCommandId":"55b829f2-6eb8-4c6f-a137-c149de99434d","file":["regionId":"region","driveId":"drive","fileId":"file","storageEnvironment":"pre"]]){e in check(e.error?.outcome=="unknown","attachment uncertainty");done=true}
f.receive?(#"{"kind":"error","error":{"code":"TIMEOUT","outcome":"unknown","retryable":false},"terminal":true}"#)
spin{done};check(f.starts==1,"unknown attachment replayed");try c.close();tests+=1}
// Live projection metadata and Int64 strings survive native delivery.
do {let f=FakeEngine();let c=Client(engine:f);var calls=0
let token=try c.request(method:Methods.conversationSubscribeLiveProcess,request:["runtimeId":"r","conversationId":"root"]){e in
let snapshot=e.data as! [String:Any];let projection=snapshot["projection"] as! [String:Any];let data=snapshot["data"] as! [String:Any]
check(projection["readinessDomain"] as? String == "conversation" && data["revision"] as? String == "9223372036854775807" && !e.terminal,"live projection");calls+=1}
let live = #"{"kind":"snapshot","data":{"data":{"revision":"9223372036854775807","items":[]},"projection":{"readinessDomain":"conversation","controlReady":false}},"terminal":false}"#
f.receive?(live);spin{calls==1};f.receive?(live);token.cancel();_ = RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.02));check(calls==1 && f.operation.canceled,"live cancellation");try c.close();tests+=1}
print("PASS: \(tests) Swift mobile contract tests")

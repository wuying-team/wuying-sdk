import { afterEach, describe, expect, it, vi } from 'vitest';
import { RelayClient } from './client';
import { MemorySession } from './memory-session';
import { PendingOutboundRegistry } from './pending';
import { decodeFrame, encodeClientFrame } from './protocol';
import { FakeRelayServer, type FakeConnection } from './testing/fake-relay-server';

const clients: RelayClient[] = [];
afterEach(async () => { await Promise.all(clients.splice(0).map(c => c.close())); vi.useRealTimers(); });
const registry = (c: RelayClient) => (c as unknown as { pending: PendingOutboundRegistry }).pending;
const budget = (c: RelayClient) => registry(c).budgetSnapshot();
const delay = (ms = 1) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn: () => boolean) {
  const until = Date.now() + 3000;
  while (!fn()) { if (Date.now() >= until) throw new Error('协议条件等待超时'); await delay(); }
}
type Frame = Record<string, any>;
function fixture() {
  const server = new FakeRelayServer({ serverOnce: true, requestFence: true, serverTime: Date.now(), routeDeliveries: false, ackOrder: 'never' });
  const state = { enabled: true, rejectResume: false, unsupported: false };
  const endpoints = new Map<string, { id: string; token: string; connection: FakeConnection }>();
  let next = 0;
  const factory = (url: string) => {
    const socket = server.factory(url), connection = server.latest;
    socket.addEventListener?.('close', () => { connection.closed = true; });
    const send = connection.send.bind(connection);
    let own: { id: string; token: string; connection: FakeConnection } | undefined;
    connection.send = (frame: Frame, wait = 0) => {
      if (frame.type === 'welcome') {
        const hello = connection.framesOfType<Frame>('hello').at(-1)!;
        if (hello.deliveryMode) {
          if (state.unsupported) { send({version:1,type:'error',frameId:hello.frameId,error:{code:'PROTOCOL_ERROR',message:'envelope-unknown-field: deliveryMode'},data:null}); return; }
          const key = `${connection.userId}:${hello.clientInstanceId}`;
          const existing = endpoints.get(key);
          if (hello.resumeToken ? state.rejectResume || existing?.token !== hello.resumeToken : !state.enabled) {
            send({version:1,type:'error',error:{code:'FORBIDDEN',message:'relay delivery mode negotiation rejected'},data:null}); return;
          }
          own = hello.resumeToken ? existing! : {id:`endpoint-${++next}`,token:`private-resume-${next}`,connection};
          own.connection = connection; endpoints.set(key, own);
          send({...frame,deliveryMode:'memory_wait_v1',returnEndpointId:own.id,returnEndpointExpiresAt:Date.now()+3600000,resumeToken:own.token},wait);
          return;
        }
      }
      // 模拟服务端按逻辑端点寻址回包，不把原物理连接当作恢复地址。
      if (own && own.connection !== connection && ['ack','response'].includes(frame.type)) { own.connection.send(frame,wait); return; }
      send(frame, wait);
    };
    return socket;
  };
  const make = (user = 'human', legacy = false) => {
    const client = new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:user==='target'?'desktop':'human',
      credentials:async()=>({userId:user,token:'test',platformId:5}),
      advanced:{webSocketFactory:factory,random:()=>0,memoryDelivery:!legacy}});
    clients.push(client); return client;
  };
  return {server,state,make,endpoints};
}
function request(c: RelayClient, id: string, signal?: AbortSignal, timeoutMs = 30000) {
  const p = c.request({requestId:id,targetUserId:'target',data:{id},timeoutMs,timeoutPolicy:'continue'},{signal});
  void p.catch(()=>undefined); return p;
}
function queued(id: string, requestExpiresAt = Date.now()+30000, replyExpiresAt = requestExpiresAt) {
  return {version:1,type:'queued',requestId:id,requestExpiresAt,replyExpiresAt,dedupExpiresAt:replyExpiresAt+1000,data:null};
}
function ack(id: string, at = Date.now()) { return {version:1,type:'ack',requestId:id,groupId:'rlg_test',status:'accepted',acceptedAt:at,dedupExpiresAt:at+31000,persisted:false,data:null}; }
function response(id: string) { return {version:1,type:'response',requestId:id,groupId:'rlg_test',deliveryId:`d-${id}`,senderUserId:'target',status:'completed',persisted:false,data:{ok:true}}; }

async function connected() {
  const f=fixture(), source=f.make(), target=f.make('target'); await source.connect(); await target.connect();
  return {...f,source,target};
}

describe('内存模式协议与兼容', () => {
  it.each([
    { kind: 'ASCII', token: 'a'.repeat(2048) },
    { kind: '多字节', token: '😀'.repeat(512) },
  ])('hello 和 welcome 的 $kind 恢复凭据只允许最多 2048 个 UTF-8 字节', ({ token }) => {
    const common = {
      version: 1, frameId: 'f', data: null, deliveryMode: 'memory_wait_v1', requestFenceMode: 'session_seq_v1',
    } as const;
    const encodeHello = (resumeToken: string) => encodeClientFrame({
      ...common, type: 'hello', peerKind: 'human', auth: { token: 't'.repeat(4096) }, clientInstanceId: 'client', resumeToken,
    });
    const decodeWelcome = (resumeToken: string) => decodeFrame(JSON.stringify({
      ...common, type: 'welcome', sessionId: 's', userId: 'u', serverTime: 1, dedupEpoch: 'e',
      limits: { dataBytes: 10, frameBytes: 100, maxSyncTimeoutMs: 120000 },
      returnEndpointId: 'ep', returnEndpointExpiresAt: 1000, resumeToken,
    }), { direction: 'im_to_sdk' });

    expect(() => encodeHello(token)).not.toThrow();
    expect(decodeWelcome(token).type).toBe('welcome');
    for (const validate of [encodeHello, decodeWelcome]) {
      expect(() => validate(token + 'a')).toThrow(/resumeToken too long/);
    }
  });

  it('严格验证 queued 方向、期限及 welcome 恢复字段，不输出凭据内容', () => {
    expect(decodeFrame(JSON.stringify(queued('q')), {direction:'im_to_sdk'}).type).toBe('queued');
    expect(()=>decodeFrame(JSON.stringify(queued('q')), {direction:'sdk_to_im'})).toThrow();
    expect(()=>decodeFrame(JSON.stringify(queued('q',200,100)))).toThrow();
    const f={version:1,type:'welcome',frameId:'f',sessionId:'s',userId:'u',serverTime:1,dedupEpoch:'e',limits:{dataBytes:10,frameBytes:100,maxSyncTimeoutMs:120000},data:null,
      deliveryMode:'memory_wait_v1',returnEndpointId:'ep',returnEndpointExpiresAt:1000,resumeToken:'private-proof',requestFenceMode:'session_seq_v1'};
    expect(decodeFrame(JSON.stringify(f)).type).toBe('welcome');
    expect(()=>decodeFrame(JSON.stringify({...f,returnEndpointId:undefined}))).toThrow();
    expect(()=>decodeFrame(JSON.stringify({...f,returnEndpointExpiresAt:0}))).toThrow();
    expect(()=>decodeFrame(JSON.stringify({...f,deliveryMode:undefined}))).toThrow();
  });

  it('开关开启仍兼容旧 hello，新模式凭据不进入公开连接信息', async () => {
    const f=fixture(), modern=f.make(), legacy=f.make('old',true);
    await modern.connect(); await legacy.connect();
    expect(modern.connectionInfo?.deliveryMode).toBe('memory_wait_v1');
    expect(legacy.connectionInfo?.deliveryMode).toBeUndefined();
    expect(JSON.stringify(modern.connectionInfo)).not.toContain('private-resume');
    const session=(modern as unknown as {memorySession:MemorySession}).memorySession;
    expect(JSON.stringify(session)).toBe('{}');
  });

  it.each(['disabled','unsupported'] as const)('服务端 %s 时只降级握手，不产生业务错误或重发', async reason => {
    const f=fixture(); if(reason==='disabled')f.state.enabled=false; else f.state.unsupported=true;
    const c=f.make();const errors:unknown[]=[];c.onError(e=>errors.push(e));
    await c.connect(); expect(c.connectionInfo?.deliveryMode).toBeUndefined();
    expect(f.server.framesOfType('hello')).toHaveLength(2);
    expect(f.server.framesOfType('request')).toHaveLength(0);expect(errors).toHaveLength(0);
  });

  it('queued 归还网络未确认额度，保留业务等待，不把排队冒充成功', async () => {
    const {source,server}=await connected();let finished=0;
    for(let i=0;i<64;i++)void request(source,`q-${i}`).then(()=>finished++,()=>undefined);
    await waitFor(()=>server.framesOfType('request').length===64);
    await expect(request(source,'full')).rejects.toMatchObject({code:'BUSY'});
    const q=queued('q-0');server.connectionFor('human')!.send(q);server.connectionFor('human')!.send(q);
    await waitFor(()=>budget(source).pendingSyncAdmission===63);
    request(source,'next');expect(budget(source).replyWaiters).toBe(65);expect(finished).toBe(0);
    server.connectionFor('human')!.send(response('q-0'));
    await waitFor(()=>finished===1);expect(budget(source).replyWaiters).toBe(64);
  });

  it('异步 send 也必须等目标 ACK，不能在 queued 时返回受理成功', async () => {
    const {source,server}=await connected();let done=false;
    const p=source.send({requestId:'async',targetUserId:'target',data:null});void p.then(()=>done=true);
    await waitFor(()=>server.framesOfType('request').length===1);
    server.connectionFor('human')!.send(queued('async'));
    await waitFor(()=>budget(source).pendingAsyncAdmission===0);expect(done).toBe(false);
    server.connectionFor('human')!.send(ack('async'));
    await expect(p).resolves.toMatchObject({requestId:'async'});expect(budget(source).replyWaiters).toBe(0);
  });

  it('同一 Client 断线恢复同一端点，旧请求完成且不自动重发', async () => {
    const {source,server}=await connected();const p=request(source,'resume');
    await waitFor(()=>server.framesOfType('request').length===1);
    const old=server.connectionFor('human')!, oldSession=source.connectionInfo!.sessionId, endpoint=source.connectionInfo!.returnEndpointId;
    old.send(queued('resume'));await waitFor(()=>budget(source).pendingSyncAdmission===0);old.drop();
    await waitFor(()=>source.isConnected&&source.connectionInfo?.sessionId!==oldSession);
    expect(source.connectionInfo?.returnEndpointId).toBe(endpoint);
    expect(server.framesOfType<Frame>('hello').at(-1)?.resumeToken).toMatch(/^private-resume/);
    expect(server.framesOfType('request')).toHaveLength(1);
    old.send(response('resume'));await expect(p).resolves.toMatchObject({data:{ok:true}});
    expect(budget(source).replyWaiters).toBe(0);
  });

  it('服务端关闭新准入后仍可用原凭据恢复在途回包', async () => {
    const {source,server,state}=await connected();const p=request(source,'off-resume');
    await waitFor(()=>server.framesOfType('request').length===1);const old=server.connectionFor('human')!;
    old.send(queued('off-resume'));state.enabled=false;const sid=source.connectionInfo!.sessionId;old.drop();
    await waitFor(()=>source.isConnected&&source.connectionInfo?.sessionId!==sid);
    old.send(response('off-resume'));await expect(p).resolves.toMatchObject({requestId:'off-resume'});
  });

  it('恢复失败结束旧关联，再建新端点；旧重试信封不能跨端点执行', async () => {
    const {source,server,state}=await connected();const p=request(source,'lost');
    await waitFor(()=>server.framesOfType('request').length===1);const endpoint=source.connectionInfo!.returnEndpointId;
    server.connectionFor('human')!.send(queued('lost'));state.rejectResume=true;server.connectionFor('human')!.drop();
    const error=await p.catch(e=>e);expect(error).toMatchObject({code:'REQUEST_STATE_LOST',execution:'unknown'});
    expect(JSON.stringify(error)).not.toContain('private-resume');
    await waitFor(()=>source.isConnected&&source.connectionInfo?.returnEndpointId!==endpoint);
    await expect(source.retry(error.retryEnvelope)).rejects.toMatchObject({code:'REQUEST_STATE_LOST'});
    expect(server.framesOfType('request')).toHaveLength(1);expect(budget(source).replyWaiters).toBe(0);
  });

  it('取消后仅保留有限元数据接收晚结果，到期归还预算，不被普通历史淘汰', async () => {
    const {source,server}=await connected();const c=new AbortController(),p=request(source,'late',c.signal);
    await waitFor(()=>server.framesOfType('request').length===1);
    server.connectionFor('human')!.send(queued('late',Date.now()+80,Date.now()+150));
    await waitFor(()=>budget(source).pendingSyncAdmission===0);c.abort();
    await expect(p).rejects.toMatchObject({code:'CANCELLED'});
    expect(budget(source)).toMatchObject({replyWaiters:1,retainedReplyBytes:1024});
    expect(registry(source).find('late')?.retryEnvelope.data).toBeNull();
    const late:unknown[]=[];source.onLateResponse(x=>late.push(x));
    server.connectionFor('human')!.send(response('late'));await waitFor(()=>late.length===1);
    await waitFor(()=>budget(source).replyWaiters===0);expect(budget(source).retainedReplyBytes).toBe(0);
  });

  it('重复 queued 和较晚 ACK 不延长同步根截止时间', async () => {
    const {source,server}=await connected();const p=request(source,'deadline',undefined,1000);
    await waitFor(()=>server.framesOfType('request').length===1);
    const original=registry(source).get('deadline')!.deadlineMono!;
    const q=queued('deadline',Date.now()+30000,Date.now()+30000);server.connectionFor('human')!.send(q);
    await waitFor(()=>budget(source).pendingSyncAdmission===0);
    server.connectionFor('human')!.send(q);server.connectionFor('human')!.send(ack('deadline',Date.now()+5000));
    await delay(5);expect(registry(source).get('deadline')!.deadlineMono).toBeLessThanOrEqual(original);
    await expect(p).rejects.toMatchObject({code:'RESPONSE_TIMEOUT'});
  });

  it('持久化请求仍走旧协议，不占内存回包关联', async () => {
    const {source,server}=await connected();const p=source.request({requestId:'durable',targetUserId:'target',data:null,persist:true});void p.catch(()=>undefined);
    await waitFor(()=>server.framesOfType('request').length===1);
    expect(registry(source).get('durable')?.memoryEndpointId).toBeUndefined();
    server.connectionFor('human')!.send(response('durable'));await p;
  });
  it('端点临近到期先等待原关联，再无重发轮换；暂存调用共用原预算且冻结正文', async () => {
    const {source,server}=await connected();const first=request(source,'before-rotate');
    await waitFor(()=>server.framesOfType('request').length===1);
    server.connectionFor('human')!.send(queued('before-rotate'));
    await waitFor(()=>budget(source).pendingSyncAdmission===0);
    const memory=(source as unknown as {memorySession:MemorySession}).memorySession;
    const expiry=vi.spyOn(memory,'expiresAt','get').mockReturnValue(Date.now()+30000);
    const old=source.connectionInfo!.returnEndpointId;
    const data={v:1};const second=source.request({requestId:'after-rotate',targetUserId:'target',data,timeoutMs:3000});void second.catch(()=>undefined);
    data.v=2;await waitFor(()=>budget(source).replyWaiters===2);
    expect(server.framesOfType('request')).toHaveLength(1);
    server.connectionFor('human')!.send(response('before-rotate'));await first;
    await waitFor(()=>source.isConnected&&source.connectionInfo?.returnEndpointId!==old&&server.framesOfType('request').length===2);
    expiry.mockRestore();
    expect(server.framesOfType<Frame>('request').at(-1)?.data).toEqual({v:1});
    expect(server.framesOfType<Frame>('hello').at(-1)?.resumeToken).toBeUndefined();
    server.connectionFor('human')!.send(response('after-rotate'));await second;
    expect(budget(source)).toMatchObject({replyWaiters:0,retainedReplyBytes:0,pendingSyncAdmission:0});
  });

  it('端点轮换等待可取消和关闭，未发送调用不发远端取消且配额唯一归还', async () => {
    const {source,server}=await connected();request(source,'held-during-rotation');
    await waitFor(()=>server.framesOfType('request').length===1);
    const memory=(source as unknown as {memorySession:MemorySession}).memorySession;
    vi.spyOn(memory,'expiresAt','get').mockReturnValue(Date.now()+30000);
    const controller=new AbortController();const cancelled=request(source,'cancel-rotation',controller.signal);
    controller.abort();await expect(cancelled).rejects.toMatchObject({code:'CANCELLED',acceptance:'not_accepted',execution:'not_started'});
    expect(server.cancelIntents).toHaveLength(0);expect(budget(source).replyWaiters).toBe(1);
    const closing=request(source,'close-rotation');await source.close();
    await expect(closing).rejects.toMatchObject({code:'CLIENT_CLOSED'});
    expect(budget(source)).toMatchObject({replyWaiters:0,retainedReplyBytes:0,pendingSyncAdmission:0});
    expect(server.framesOfType('request')).toHaveLength(1);
    await delay(15);
  });

});

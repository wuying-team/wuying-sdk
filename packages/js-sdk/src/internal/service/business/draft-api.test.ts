import { expect, it, vi } from 'vitest';
import { AttachmentAdapter } from './attachments';
import { testScope } from './test-fixture';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
const opts = { loginToken: 'synthetic', sessionId: 'synthetic', endUserId: 'user' };
function harness() { const p = new ProductionIntegration(opts, { clientId: 'test' }), calls: any[] = []; Object.assign(p, { targets: new Map([[testScope.runtimeId, { scope: testScope, target: 'machine', session: 'session', agents: [] }]]), messages: { close: async () => { }, relayRequest: async (req: any) => { const { id, method, params } = req.data.payload; calls.push({ method, params }); const result = method === 'gateway.listDraftAttachments' ? { draftId: params.draftId, remoteUploadSupported: true, items: [{ draftId: params.draftId, createdAt: 1, attachment: { id: 'staged', kind: 'text', name: 'test.txt', mime: 'text/plain', size: 3 } }] } : method === 'gateway.getAttachment' ? { attachmentId: 'staged', kind: 'text', text: 'abc', localPath: '/private/path' } : method === 'gateway.stageAttachmentRemote' ? { staged: { draftId: params.draftId, status: 'ready', attachment: { id: 'staged', kind: 'text', name: 'test.txt', mime: 'text/plain', size: 3 } }, transfer: { state: 'ready' } } : method === 'gateway.commitDraftAttachments' ? [{ id: 'formal', kind: 'text', name: 'test.txt', mime: 'text/plain', size: 3 }] : { ok: true }; return { status: 'completed', data: { jsonrpc: '2.0', id, result } }; } } }); return { p, calls }; }
it('uses a durable draft handle without creating a conversation and denies unrelated preview IDs', async () => {
    const { p, calls } = harness();
    try {
        const result = await p.command.execute({ scope: testScope, key: 'operation', traceId: 'trace', kind: 'draft.stage', params: { draftId: 'home', uploadId: 'upload', file: new Blob(['abc'], { type: 'text/plain' }), name: 'test.txt' } });
        expect(result).toMatchObject({ state: 'succeeded', result: { attachmentId: 'staged' } });
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ method: 'gateway.stageAttachmentRemote', params: { draftId: 'home', conversationId: '' } });
        const again = await p.command.execute({ scope: testScope, key: 'new-operation', traceId: 'trace', kind: 'draft.stage', params: { draftId: 'home', uploadId: 'upload', file: new Blob(['abc'], { type: 'text/plain' }), name: 'test.txt' } });
        expect(again).toEqual(result);
        expect(calls[1].params.idempotencyKey).toBe(calls[0].params.idempotencyKey);
        expect(await p.read(testScope, 'draft.list', { draftId: 'home' })).toMatchObject({ draftId: 'home', items: [{ attachment: { id: 'staged' } }] });
        await expect(p.read(testScope, 'draft.preview', { draftId: 'home', attachmentId: 'unrelated' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect(calls.filter(c => c.method === 'gateway.getAttachment')).toHaveLength(0);
        expect(await p.command.execute({ scope: testScope, key: 'commit', traceId: 'trace', kind: 'draft.commit', params: { draftId: 'home', conversationId: 'conversation', attachmentIds: ['staged'] } })).toMatchObject({ state: 'succeeded', result: [{ id: 'formal' }] });
        expect(await p.command.execute({ scope: testScope, key: 'discard', traceId: 'trace', kind: 'draft.discard', params: { draftId: 'home', attachmentIds: ['staged'] } })).toEqual({ state: 'succeeded', result: { state: 'discarded' } });
    }
    finally {
        await p.close();
    }
});
it('prepares committed formal IDs only after Store proves conversation ownership', async () => { const adapter = new AttachmentAdapter(); const ports = { check() { }, owns: vi.fn(async () => true), rpc: vi.fn(async (_method,params) => { expect(params.parts).toEqual([{type:'attachment',attachmentId:'formal'}]); for(const part of params.parts) expect(Object.values(part).every(value=>value!==undefined)).toBe(true); return [{ type: 'local_path', attachmentId: 'formal', path: '/owner/file' }]; }) }; expect(await adapter.prepare(testScope, 'conversation', ['formal'], '', ports)).toMatchObject({ inputParts: [{ type: 'attachment', attachmentId: 'formal' }] }); expect(ports.rpc).toHaveBeenCalledWith('gateway.prepareAttachmentsForTurn', expect.anything(), expect.any(String)); ports.owns.mockResolvedValue(false); await expect(adapter.prepare(testScope, 'other', ['formal'], '', ports)).rejects.toMatchObject({ code: 'NOT_FOUND' }); });
it('prepares confirmed commit IDs before Store arrives, with scope isolation and receipt cleanup', async () => {
 const { p } = harness();
 try {
  expect(await p.command.execute({ scope:testScope,key:'commit',traceId:'trace',kind:'draft.commit',params:{draftId:'home',conversationId:'c',attachmentIds:['staged']} })).toMatchObject({state:'succeeded'});
  const adapter=(p as any).attachments as AttachmentAdapter;
  const ports={check(){},owns:vi.fn(async()=>false),rpc:vi.fn(async()=>[{type:'local_path',attachmentId:'formal',path:'/owner/file'}])};
  expect(await adapter.prepare(testScope,'c',['formal'],'',ports)).toMatchObject({inputParts:[{type:'attachment',attachmentId:'formal'}]});
  expect(ports.owns).not.toHaveBeenCalled();
  for(const [scope,conversation,id] of [[testScope,'other','formal'],[{...testScope,authGeneration:'next'},'c','formal'],[testScope,'c','staged']] as const) await expect(adapter.prepare(scope,conversation,[id],'',ports)).rejects.toMatchObject({code:'NOT_FOUND'});
  expect(ports.rpc).toHaveBeenCalledTimes(1);
  adapter.accepted(testScope,'c',['formal']);
  await expect(adapter.prepare(testScope,'c',['formal'],'',ports)).rejects.toMatchObject({code:'NOT_FOUND'});
 } finally {await p.close();}
});
it('expires and bounds receipts and validates batches atomically', async()=>{
 const adapter=new AttachmentAdapter(), ports={check(){},owns:async()=>false,rpc:vi.fn(async()=>[])};
 const now=vi.spyOn(Date,'now').mockReturnValue(1000);
 try {
  adapter.committed(testScope,'c',[{id:'a'}]);now.mockReturnValue(601000);
  await expect(adapter.prepare(testScope,'c',['a'],'',ports)).rejects.toMatchObject({code:'NOT_FOUND'});
  expect(()=>adapter.committed(testScope,'c',[{id:'a'},{}])).toThrow();
  await expect(adapter.prepare(testScope,'c',['a'],'',ports)).rejects.toMatchObject({code:'NOT_FOUND'});
  for(let i=0;i<129;i++)adapter.committed(testScope,'c',[{id:String(i)}]);
  await expect(adapter.prepare(testScope,'c',['0'],'',ports)).rejects.toMatchObject({code:'NOT_FOUND'});
  adapter.close();await expect(adapter.prepare(testScope,'c',['128'],'',ports)).rejects.toMatchObject({code:'NOT_FOUND'});
  expect(ports.rpc).not.toHaveBeenCalled();
 }finally{now.mockRestore();}
});
it('does not recreate receipts from commit replies after close or login generation change', async()=>{
 for(const invalidation of ['close','generation']) {
  const {p}=harness();const adapter=(p as any).attachments as AttachmentAdapter;
  let reply!:(value:any)=>void;
  (p as any).messages.relayRequest=(req:any)=>new Promise(resolve=>{reply=result=>resolve({status:'completed',data:{jsonrpc:'2.0',id:req.data.payload.id,result}})});
  const pending=p.command.execute({scope:testScope,key:'late',traceId:'trace',kind:'draft.commit',params:{draftId:'home',conversationId:'c',attachmentIds:['staged']}});
  await vi.waitFor(()=>expect(reply).toBeTypeOf('function'));
  let finishClose:undefined|(()=>void),closing:undefined|Promise<void>;
  if(invalidation==='close') { (p as any).messages.close=()=>new Promise<void>(resolve=>{finishClose=resolve});closing=p.close(); }
  else (p as any).targets.get(testScope.runtimeId).scope={...testScope,authGeneration:'next'};
  reply([{id:'formal'}]);await pending;
  await expect(adapter.prepare(testScope,'c',['formal'],'',{check(){},owns:async()=>false,rpc:async()=>[]})).rejects.toMatchObject({code:'NOT_FOUND'});
  if(closing){finishClose!();await closing;}else await p.close();
 }
});

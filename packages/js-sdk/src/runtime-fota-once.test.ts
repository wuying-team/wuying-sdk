import {afterEach,expect,it} from 'vitest';
import {createServer,type Server,type ServerResponse,type IncomingMessage} from 'node:http';
import type {AddressInfo} from 'node:net';
import {Client} from './client';
import {AnonymousClient} from './internal/integrate/cloudapi/anonymous-client';

const servers:Server[]=[],clients:Client[]=[];
afterEach(async()=>{for(const c of clients.splice(0))await c.close();for(const s of servers.splice(0)){s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}});
const quiet={debug(){},info(){},warn(){},error(){}};
async function server(reply:(req:IncomingMessage,res:ServerResponse,p:URLSearchParams)=>void) {
  const requests:URLSearchParams[]=[];
  const s=createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;const p=new URLSearchParams(body);requests.push(p);reply(req,res,p);});servers.push(s);
  await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
  return {requests,endpoint:`http://127.0.0.1:${(s.address() as AddressInfo).port}/`};
}
async function runtime(endpoint:string) {
  const c=Client.create({loginToken:'fixture-login-secret',sessionId:'fixture-session-secret',endUserId:'fixture-user',loginRegionId:'cn-hangzhou'},
    {salesEndpoint:endpoint,maxRetries:4,logger:quiet});clients.push(c);return c.buildRuntimeManager({});
}
const request={resourceId:'ecd-original-fixture',appVersion:'original-offered-version',regionId:'cn-hangzhou',uuid:'original-device-id'};
for(const status of [307,308]) it(`public FOTA rejects HTTP ${status} without credential forwarding or a repeated POST`,async()=>{
  const sink=await server((_r,res)=>res.end(JSON.stringify({RequestId:'must-not-reach'})));
  const source=await server((_r,res)=>{res.writeHead(status,{Location:sink.endpoint});res.end();});
  const m=await runtime(source.endpoint),e=await m.approveFotaUpdate({timeout:1000},request).catch(e=>e);
  expect(e).toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown',retryable:false});expect(source.requests).toHaveLength(1);expect(sink.requests).toHaveLength(0);
  expect(String(e)).not.toContain('fixture-login-secret');expect(String(e)).not.toContain(source.endpoint);
});
for(const failure of ['drop','503','408','invalid-json','missing-receipt','oversize','invalid-code','invalid-success']) it(`public FOTA preserves ${failure} as unknown after exactly one original submission`,async()=>{
  const source=await server((req,res)=>{if(failure==='drop'){req.socket.destroy();return;}res.statusCode=failure==='503'?503:failure==='408'?408:200;
    res.end(failure==='invalid-json'?'malformed fixture-login-secret':JSON.stringify(failure==='invalid-code'?{RequestId:'receipt',Code:0}:failure==='invalid-success'?{RequestId:'receipt',Success:'false'}:failure==='oversize'?{RequestId:'receipt',padding:'x'.repeat(1024*1024)}:failure==='missing-receipt'?{}:{Code:'InternalFailure',Message:'fixture-login-secret'}));});
  const m=await runtime(source.endpoint),e=await m.approveFotaUpdate({timeout:1000},request).catch(e=>e);
  expect(e).toMatchObject({code:failure==='missing-receipt'?'PROTOCOL_ERROR':'OUTCOME_UNKNOWN',outcome:'unknown',retryable:false});expect(source.requests).toHaveLength(1);expect(String(e)).not.toContain('fixture-login-secret');
});
it('public FOTA preserves ordinary request fields, client device UUID and void acknowledgement',async()=>{
  const source=await server((_r,res)=>res.end(JSON.stringify({RequestId:'original-approval-receipt'}))),m=await runtime(source.endpoint);
  await expect(m.approveFotaUpdate({},request)).resolves.toBeUndefined();expect(source.requests).toHaveLength(1);
  const p=source.requests[0];expect(Object.fromEntries([...p].filter(([k])=>['DesktopId','AppVersion','clientUuid','Version','RegionId'].includes(k))))
    .toEqual({DesktopId:request.resourceId,AppVersion:request.appVersion,clientUuid:request.uuid,Version:'2020-10-02',RegionId:'cn-hangzhou'});
});
for(const code of ['InvalidParameter','MissingParameter','Forbidden','Unauthorized','NOT_LOGIN']) it(`public FOTA retains ${code} only with its safe original receipt and does not retry it`,async()=>{
  const source=await server((_r,res)=>{res.statusCode=400;res.end(JSON.stringify({Code:code,RequestId:'原始拒绝回执',Message:'fixture-login-secret'}));});
  const m=await runtime(source.endpoint);await expect(m.approveFotaUpdate({},request)).rejects.toMatchObject({code:'BUSINESS_REJECTED',outcome:'confirmed',retryable:false});expect(source.requests).toHaveLength(1);
});
for(const variant of ['missing-id','echo-id','control-id','unicode-control-id','oversize-id','unknown-code','400-internal-error','429']) it(`public FOTA keeps ${variant} rejection evidence unknown`,async()=>{
  const id=variant==='missing-id'?undefined:variant==='echo-id'?'prefix-fixture-login-secret-suffix':variant==='control-id'?'r\n':variant==='unicode-control-id'?'r\u0085':variant==='oversize-id'?'原'.repeat(171):'original-safe-id';
  const source=await server((_r,res)=>{res.statusCode=variant==='429'?429:400;res.end(JSON.stringify({Code:variant==='unknown-code'?'UnclassifiedDesktopError':variant==='400-internal-error'?'InternalError':'InvalidParameter',RequestId:id}));});
  const m=await runtime(source.endpoint);await expect(m.approveFotaUpdate({},request)).rejects.toMatchObject({outcome:'unknown',retryable:false});expect(source.requests).toHaveLength(1);
});
for(const id of ['fixture-session-secret','原'.repeat(171),'r\u0085']) it('unsafe successful receipt remains unknown without replay',async()=>{
  const source=await server((_r,res)=>res.end(JSON.stringify({RequestId:id}))),m=await runtime(source.endpoint);
  await expect(m.approveFotaUpdate({},request)).rejects.toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown',retryable:false});expect(source.requests).toHaveLength(1);
});
for(const part of ['RequestId','Message']) it(`malformed UTF8 in ${part} cannot become a synthetic Unicode acknowledgement`,async()=>{
  const source=await server((_r,res)=>res.end(Buffer.concat([Buffer.from(part==='RequestId'?'{"RequestId":"original-':'{"RequestId":"original","Message":"'),Buffer.from([0xff]),Buffer.from('"}')]))),m=await runtime(source.endpoint);
  await expect(m.approveFotaUpdate({},request)).rejects.toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown',retryable:false});expect(source.requests).toHaveLength(1);
});
it('a legitimate UTF8 replacement-codepoint character is preserved as an opaque receipt',async()=>{
  const source=await server((_r,res)=>res.end(JSON.stringify({RequestId:'原始-\uFFFD-回执'}))),m=await runtime(source.endpoint);
  await expect(m.approveFotaUpdate({},request)).resolves.toBeUndefined();expect(source.requests).toHaveLength(1);
});
it('bounded opaque Unicode successful receipt is preserved, not ASCII-rewritten',async()=>{
  const source=await server((_r,res)=>res.end(JSON.stringify({RequestId:'原'.repeat(170)+'ab'}))),m=await runtime(source.endpoint);
  await expect(m.approveFotaUpdate({},request)).resolves.toBeUndefined();expect(source.requests).toHaveLength(1);
});
it('pre-aborted approval does not submit; timeout after submission is unknown and not retried',async()=>{
  const source=await server(()=>{}),m=await runtime(source.endpoint),c=new AbortController();c.abort();
  await expect(m.approveFotaUpdate({signal:c.signal},request)).rejects.toMatchObject({code:'CANCELLED',outcome:'not_started'});expect(source.requests).toHaveLength(0);
  await expect(m.approveFotaUpdate({timeout:40},request)).rejects.toMatchObject({outcome:'unknown',retryable:false});expect(source.requests).toHaveLength(1);
});
it('the call-local resource policy does not change a subsequent legacy read on the same AnonymousClient',async()=>{
  const sink=await server((_r,res)=>res.end(JSON.stringify({RequestId:'read-followed',Desktops:[]}))),source=await server((_r,res)=>{res.writeHead(307,{Location:sink.endpoint});res.end();});
  const client=new AnonymousClient({endpoint:source.endpoint,version:'2020-10-02',timeout:1000,logger:quiet});
  try {await expect(client.doAnonymousRPC({},'ApproveFotaUpdate','2020-10-02',{}, {resourceOperation:true})).rejects.toMatchObject({outcome:'unknown'});
    expect(sink.requests).toHaveLength(0);await expect(client.doAnonymousRPC({},'DescribeDesktops','2020-10-02',{})).resolves.toMatchObject({RequestId:'read-followed'});expect(sink.requests).toHaveLength(1);
  }finally{client.close();}
});

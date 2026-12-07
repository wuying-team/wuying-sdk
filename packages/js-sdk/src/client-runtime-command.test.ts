import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from './client';
import type { RuntimeCommandEvent, RuntimeCommandListener } from './model/runtime-command';
import { commandRows } from './internal/integrate/cloudapi/runtime-commands';
import { signRPC } from './internal/integrate/cloudapi/pop-signer';

let server: Server | undefined;
const clients: Client[] = [];
afterEach(async()=>{for(const c of clients.splice(0))await c.close();if(server){server.closeAllConnections();await new Promise<void>(r=>server!.close(()=>r()));server=undefined;}});
async function setup(reply:(p:URLSearchParams,res:ServerResponse)=>unknown,admin=true){
  const requests:URLSearchParams[]=[],logs:unknown[]=[];
  server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const p=new URLSearchParams(body);requests.push(p);const value=reply(p,res);if(value!==undefined)res.end(JSON.stringify(value));});
  await new Promise<void>(r=>server!.listen(0,'127.0.0.1',r));
  const endpoint=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client=new Client(admin?{accessKeyID:'fixture-ak',accessKeySecret:'fixture-sk'}:{loginToken:'fixture-login',sessionId:'s',endUserId:'u'},
    {salesEndpoint:endpoint,logger:{info(...v){logs.push(v);},warn(...v){logs.push(v);},error(...v){logs.push(v);},debug(...v){logs.push(v);}}});
  clients.push(client);return {client,runtime:await client.buildRuntimeManager({}),requests,logs};
}
const request=()=>({regionId:'cn-hangzhou',desktopIds:['a','b'],type:'RunPowerShellScript',commandContent:'write-output private-script',pollIntervalMs:10});
const row=(id:string,status:string,exit?:number,output='')=>({DesktopId:id,InvocationStatus:status,...(exit!==undefined?{ExitCode:exit}:{}),Output:output});
const page=(rows:unknown[],extra={})=>({RequestId:'query-r',Invocations:[{InvokeId:'invoke',InvokeDesktops:rows}],...extra});
function observer(){
  const events:RuntimeCommandEvent[]=[];
  let complete!:(v:RuntimeCommandEvent)=>void,error!:(v:unknown)=>void;
  const completed=new Promise<RuntimeCommandEvent>(r=>complete=r),errored=new Promise<unknown>(r=>error=r);
  const watch:RuntimeCommandListener={onEvent(e){events.push(e);if(e.kind==='completed')complete(e);},onError:error};
  return {events,completed,errored,watch};
}
describe('Runtime command events',()=>{
  it('submits once, signs 0930 and emits accepted, output snapshots, per-desktop exit codes and completion',async()=>{
    let reads=0;
    const {runtime,requests,logs}=await setup(p=>p.get('Action')==='RunCommand'?{InvokeId:'invoke',RequestId:'submit-r'}:
      page(++reads===1?[row('a','Running',undefined,'part'),row('b','Pending')]:[row('a','Success',0,'whole'),row('b','Failed',7,'failure')]));
    const o=observer(),sub=await runtime.runCommand({timeout:2000},request(),o.watch);
    expect(sub.receipt).toMatchObject({invokeId:'invoke',desktopIds:['a','b'],requestId:'submit-r'});
    expect(await o.completed).toMatchObject({kind:'completed',allSucceeded:false,results:[{desktopId:'a',exitCode:'0',output:'whole',success:true},{desktopId:'b',exitCode:'7',success:false}]});
    expect(o.events.map(e=>e.kind)).toEqual(['accepted','desktop','desktop','desktop','desktop','completed']);
    expect(requests.filter(p=>p.get('Action')==='RunCommand')).toHaveLength(1);
    for(const p of requests){expect(p.get('Version')).toBe('2020-09-30');expect(p.has('LoginToken')).toBe(false);const values=Object.fromEntries(p);delete values.Signature;expect(p.get('Signature')).toBe(await signRPC('POST',values,'fixture-sk'));}
    expect(requests[0].get('CommandContent')).toBe(request().commandContent);expect(requests[1].get('IncludeOutput')).toBe('true');expect(requests[1].get('ContentEncoding')).toBe('PlainText');
    expect(requests[1].get('DesktopIds.1')).toBe('a');expect(JSON.stringify(logs)).not.toMatch(/private-script|fixture-sk|whole|failure/);
    sub.unsubscribe();
  });
  it('keeps user mode reserved without a command or query request',async()=>{
    const {runtime,requests}=await setup(()=>({}),false),o=observer();
    await expect(runtime.runCommand({},request(),o.watch)).rejects.toMatchObject({code:'UNSUPPORTED',outcome:'not_started'});
    await expect(runtime.subscribeCommand({}, {...request(),invokeId:'invoke'},o.watch)).rejects.toMatchObject({code:'UNSUPPORTED'});expect(requests).toHaveLength(0);
  });
  it('resumes observation without execution and ignores regressions after a verified desktop terminal',async()=>{
    let reads=0;const {runtime,requests}=await setup(()=>page(++reads===1?[row('a','Success',0,'final'),row('b','Running')]:[row('a','Pending'),row('b','Success',0)]));
    const o=observer();await runtime.subscribeCommand({timeout:2000},{regionId:'cn-hangzhou',desktopIds:['a','b'],invokeId:'invoke',pollIntervalMs:10},o.watch);
    expect(await o.completed).toMatchObject({allSucceeded:true});expect(o.events.filter(e=>e.kind==='desktop'&&e.result.desktopId==='a')).toHaveLength(1);
    expect(requests.every(p=>p.get('Action')==='DescribeInvocations')).toBe(true);
  });
  it('does not publish partial pages before validating scope and duplicate targets across pagination',async()=>{
    let reads=0;const {runtime}=await setup(()=>page([row('a','Success',0)],++reads===1?{NextToken:'cursor'}:{}));
    const o=observer();await runtime.subscribeCommand({timeout:1000},{regionId:'cn-hangzhou',desktopIds:['a','b'],invokeId:'invoke'},o.watch);
    expect(await o.errored).toMatchObject({code:'PROTOCOL_ERROR',outcome:'unknown'});expect(o.events).toHaveLength(0);
  });
  it('does not equate an aggregate/partial result with completion of missing desktops',async()=>{
    const {runtime}=await setup(()=>page([row('a','Success',0)],{InvocationStatus:'Success'})),o=observer();
    await runtime.subscribeCommand({timeout:40},{regionId:'cn-hangzhou',desktopIds:['a','b'],invokeId:'invoke',pollIntervalMs:10},o.watch);
    expect(await o.errored).toMatchObject({code:'TIMEOUT',outcome:'unknown'});expect(o.events.some(e=>e.kind==='completed')).toBe(false);
  });
  it('rejects invalid scopes and script encodings before network, and never retries an unknown write',async()=>{
    const {runtime,requests}=await setup((_p,res)=>{res.statusCode=504;return {Code:'Timeout',Message:'private-script fixture-sk'};}),o=observer();
    for(const r of [{...request(),desktopIds:[]},{...request(),desktopIds:['a','a']},{...request(),commandContent:'x'.repeat(12289)},{...request(),contentEncoding:'Base64' as const,commandContent:'bad*'},{...request(),timeoutSeconds:0}])
      await expect(runtime.runCommand({},r,o.watch)).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
    expect(requests).toHaveLength(0);await expect(runtime.runCommand({},request(),o.watch)).rejects.toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown'});expect(requests).toHaveLength(1);
  });
  it('preserves a known receipt when close occurs in the accepted callback and starts no queries',async()=>{
    const {client,runtime,requests}=await setup(()=>({InvokeId:'invoke',RequestId:'r'})),o=observer();
    const onEvent=o.watch.onEvent;o.watch.onEvent=e=>{onEvent(e);if(e.kind==='accepted')void client.close();};
    const sub=await runtime.runCommand({},request(),o.watch);expect(sub.receipt.invokeId).toBe('invoke');
    expect(await o.errored).toMatchObject({code:'CLIENT_CLOSED',outcome:'unknown'});expect(requests).toHaveLength(1);
  });
  it('does not mistake a query rejection for a confirmed remote command failure',async()=>{
    const {runtime}=await setup((p,res)=>{if(p.get('Action')==='RunCommand')return {InvokeId:'invoke',RequestId:'r'};res.statusCode=403;return {Code:'Denied',Message:'fixture-sk private-script'};}),o=observer();
    const sub=await runtime.runCommand({},request(),o.watch);expect(sub.receipt.invokeId).toBe('invoke');
    const error=await o.errored;expect(error).toMatchObject({outcome:'unknown'});expect(String(error)).not.toContain('fixture-sk');expect(o.events.map(e=>e.kind)).toEqual(['accepted']);
  });
  it('unsubscribes and aborts a slow query without invoking remote stop or delivering late events',async()=>{
    let reached!:()=>void;const received=new Promise<void>(r=>reached=r);
    const {runtime,requests}=await setup(p=>{if(p.get('Action')==='RunCommand')return {InvokeId:'invoke',RequestId:'r'};reached();return undefined;}),o=observer();
    const sub=await runtime.runCommand({timeout:1000},request(),o.watch);await received;sub.unsubscribe();await new Promise(r=>setTimeout(r,20));
    expect(o.events.map(e=>e.kind)).toEqual(['accepted']);expect(requests.map(p=>p.get('Action'))).toEqual(['RunCommand','DescribeInvocations']);
  });
  it('reserves observation capacity before mutation and releases it on unsubscribe',async()=>{
    const {runtime,requests}=await setup(()=>({Invocations:[]})),o=observer();
    const subscriptions=[];
    for(let i=0;i<32;i++)subscriptions.push(await runtime.subscribeCommand({}, {regionId:'cn-hangzhou',desktopIds:['a'],invokeId:String(i)},o.watch));
    await expect(runtime.runCommand({},request(),o.watch)).rejects.toMatchObject({code:'CONFLICT'});
    expect(requests.some(p=>p.get('Action')==='RunCommand')).toBe(false);for(const sub of subscriptions)sub.unsubscribe();
  });
});
it('preserves int64 exit codes, flags truncated output and rejects foreign/malformed results',()=>{
  const value=page([{...row('a','Failed'),ExitCode:'9223372036854775807',Output:'x'.repeat(16385),Dropped:2}]);
  expect(commandRows(value,'invoke',['a'])[0]).toMatchObject({exitCode:'9223372036854775807',outputTruncated:true,dropped:2,terminal:true});
  const unicode=commandRows(page([{...row('a','Failed'),Output:'a'.repeat(16383)+'中'}]),'invoke',['a'])[0];
  expect(new TextEncoder().encode(unicode.output).length).toBe(16383);expect(unicode.output).not.toContain('\ufffd');expect(unicode.outputTruncated).toBe(true);
  for(const rows of [[row('foreign','Success',0)],[row('a','Success')],[{...row('a','Failed'),ExitCode:9007199254740992}]])expect(()=>commandRows(page(rows),'invoke',['a'])).toThrow();
});

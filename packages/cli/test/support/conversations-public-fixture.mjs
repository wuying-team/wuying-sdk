// Controlled POP/AG Message/Relay wire only. CLI, withSession and compiled public SDK stay real.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {main} from '../../src/main.mjs';
const require=createRequire(new URL('../../../js-sdk/package.json',import.meta.url));
const {tsImport}=await import(pathToFileURL(require.resolve('tsx/esm/api')).href);
const support=await tsImport('../../../js-sdk/src/internal/integrate/agentim/message/testing/fake-agmsg-server.ts',import.meta.url);
const FakeAgmsgServer=support.FakeAgmsgServer??support.default?.FakeAgmsgServer;
const cid='22222222-2222-4222-8222-222222222222',gid='agv_'+'a'.repeat(64),runtime='runtime-fixture';
const mode=process.argv[2]||'history',rpcCalls=[],popCalls=[];
const wire=(type,key,payload,id)=>({ID:id,Source:'store',DataType:type,EntityKey:key,RootConversationID:cid,Payload:JSON.stringify({op:'upsert',...payload})});
const rows=[wire('conversation',cid,{conversation_id:cid,conversation_role:'group',name:'Fixture',deleted_at:'0'},'1'),wire('conversation_member','member',{conversation_id:cid,root_conversation_id:cid,member_id:'member',agent_identity_id:'agent-one',identity_name:'Fixture',role:'participant',status:'active',removed_at:'0'},'2'),...['one','two'].map((id,i)=>wire('conversation_message',id,{conversation_id:cid,id,member_id:'member',turn_id:'turn',source_conversation_id:cid,message_sequence:String(i+1),revision:'1',created_at:'1',deleted_at:'0',execution_status:'completed',summary_output_json:{text:'history '+id}},String(i+3)))];
const group={groupId:gid,conversationId:cid,controllerUserId:'machine-a',conversationIdIm:'agc_'+cid,status:'ready',membershipGeneration:1,memberRevision:1,joinedAfterSeq:'0',persistedSeq:'4',localState:'ok',groupName:'Fixture'};
const server=new FakeAgmsgServer({groups:[group],presenceOwners:{'machine-a':'human'},presenceStates:{'machine-a':'online'},history:{[gid]:rows.map((row,i)=>({seq:String(i+1),senderUserId:'machine-a',messageId:'im-'+i,clientMessageId:'cm-'+i,data:{type:'gateway.outbox.agmessage.v1',machineId:'machine-a',rootConversationId:cid,row}}))}});
if(mode==='history-malformed')server.history[gid][0].seq='2';
const originalCall=server.handleCall.bind(server),originalRelay=server.handleRelayFrame.bind(server);
server.handleCall=(connection,frame)=>{if(frame.operation==='resolve_virtual_group_v1'){server.callFrames.push(frame);connection.send({t:'call_result',frameId:frame.frameId,operation:frame.operation,result:group});return;}return originalCall(connection,frame);};
server.handleRelayFrame=(connection,frame)=>{
 if(frame.type!=='request')return originalRelay(connection,frame);
 originalRelay(connection,frame);
 const envelope=frame.data,call=envelope?.payload;
 let data;
 if(envelope?.op==='open')data={body:{gatewayCascade:{instanceId:'fixture-instance'}}};
 else if(call?.jsonrpc==='2.0'){
  rpcCalls.push(call.method);let result;
  if(call.method==='gateway.listAgents')result={agents:[]};
  else if(call.method==='gateway.updateSession')result={conversation:{id:cid}};
  else if(call.method==='gateway.getSession')result={conversation:{id:cid,name:'Fixture'}};
  else throw Error('UNEXPECTED_RPC '+call.method);
  data=mode==='archive-unknown'&&call.method==='gateway.updateSession'?{jsonrpc:'2.0',id:call.id,error:{code:-32005,message:'PRIVATE_UPSTREAM_ERROR'}}:{jsonrpc:'2.0',id:call.id,result};
 }else throw Error('UNEXPECTED_RELAY_DATA');
 connection.send({version:1,type:'response',requestId:frame.requestId,deliveryId:'d-'+frame.requestId,groupId:'rlg_test',senderUserId:'machine-a',status:'completed',persisted:false,acceptedAt:Date.now(),data});
};
const oldWS=globalThis.WebSocket;
globalThis.WebSocket=class{constructor(url){assert.equal(new URL(url).hostname,'im.fixture');return server.factory(url);}};
const http=createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;const u=new URL(req.url,'http://127.0.0.1'),params=new URLSearchParams(raw);for(const[k,v]of u.searchParams)params.set(k,v);const action=params.get('Action');popCalls.push(action);let value;
 if(action==='ConsumerUserGetExtToken')value={TokenInfo:{Token:'token-for-human',ImUserId:'human',ImApiEndpoint:'https://im.fixture',ImWssEndpoint:'wss://im.fixture',ExpireSeconds:600}};
 else if(action==='ListAgentInstances')value={Data:[{RuntimeId:runtime,AliUid:'1756887337386251',AgentImId:'machine-a',RuntimeResourceInfo:{ResourceName:'Fixture'}}],TotalCount:1};
 else if(action==='GetRuntimeData'){const type=params.get('DataType');value={Data:{RuntimeId:runtime,DataType:type,SchemaVersion:1,DataVersion:'1',Payload:JSON.stringify({schemaVersion:'1',dataType:type,...(type==='agent.list'?{agents:[]}:{models:[]})})}};}
 else {res.writeHead(400);res.end(JSON.stringify({Code:'UNEXPECTED_ACTION'}));return;}
 res.setHeader('content-type','application/json');res.end(JSON.stringify({...value,RequestId:'fixture-pop-request'}));
});
await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
const dir=await mkdtemp(join(tmpdir(),'cli-real-sdk-history-')),endpoint='http://127.0.0.1:'+http.address().port;
let output='',stderr='';
try{
 const args=['--data-dir',dir,'--timeout','6000','conversations',mode.startsWith('archive')?'archive':'history','--runtime',runtime,'--conversation',cid,...(['history','history-malformed'].includes(mode)?['--all','--limit','1']:mode==='history-cursor'?['--cursor','unowned-cursor']:[])];
 const status=await main(args,{env:{WUYING_LOGIN_TOKEN:'synthetic-imported-login',WUYING_SESSION_ID:'synthetic-imported-session',WUYING_END_USER_ID:'fixture-user',WUYING_CLIENT_ID:'fixture-cli',WUYING_SALES_ENDPOINT:endpoint,WUYING_APP_STREAM_ENDPOINT:endpoint},stdout:{write:s=>{output+=s;}},stderr:{write:s=>{stderr+=s;}}});
 process.stdout.write(JSON.stringify({status,result:JSON.parse(output),rpcCalls,popCalls,historyGets:server.historyGets.length,agCalls:server.callFrames.map(v=>v.operation),leaked:output.includes('PRIVATE_UPSTREAM_ERROR')})+'\n');
}finally{for(const connection of server.connections)connection.close();globalThis.WebSocket=oldWS;await new Promise(resolve=>http.close(resolve));await rm(dir,{recursive:true,force:true});}

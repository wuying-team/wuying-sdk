import test from 'node:test';
import assert from 'node:assert/strict';
import {mutateMember} from './workflow.mjs';
const ref={runtimeId:'r',conversationId:'c'}, member={memberId:'m',writeVersion:'1'};
const input={name:'Alias',agentId:'a',members:[member],agents:[{agentId:'a',runtimeId:'r',enabled:true,availability:'available'}]};
test('member mutations use public APIs and the captured version without changing snapshots',async()=>{
 const calls=[];
 const api=Object.fromEntries(['addMember','updateMember','removeMember'].map(method=>[method,async(_ctx,req)=>calls.push([method,req])]));
 for(const kind of ['add','edit','remove'])await mutateMember(api,{}, {kind,ref,member},input);
 assert.deepEqual(calls,[['addMember',{...ref,agentId:'a',displayName:'Alias'}],['updateMember',{...ref,memberId:'m',expectedVersion:'1',displayName:'Alias'}],['removeMember',{...ref,memberId:'m',expectedVersion:'1'}]]);
 assert.equal(input.members.length,1);
});
test('stale, missing and cross-runtime members cannot cause a write',async()=>{
 const api=new Proxy({}, {get:()=>()=>assert.fail('unexpected write')});
 for(const members of [[],[{...member,writeVersion:'2'}]])await assert.rejects(mutateMember(api,{}, {kind:'edit',ref,member},{...input,members}),{code:'CONFLICT'});
 await assert.rejects(mutateMember(api,{}, {kind:'add',ref,member},{...input,agents:[{...input.agents[0],runtimeId:'other'}]}),{code:'INVALID_ARGUMENT'});
 const controller=new AbortController();controller.abort();
 await mutateMember(api,{signal:controller.signal},{kind:'remove',ref,member},input);
});

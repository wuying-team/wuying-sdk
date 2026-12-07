import test from 'node:test';
import assert from 'node:assert/strict';
import {queryCredits,creditErrorSummary} from './catalog.mjs';
test('credit diagnostics preserve safe correlation without exposing server text',()=>{
 const result=creditErrorSummary({code:'SERVER_ERROR',requestId:'request-1234',message:'private credential'});
 assert.match(result,/SERVER_ERROR/);assert.match(result,/request-1234/);
 assert.doesNotMatch(result,/Gateway|private credential/);
 assert.doesNotMatch(creditErrorSummary({code:'bad value',requestId:'secret?token=abc'}),/secret|token=abc/);
});
test('billing usage uses IDs returned by package API, never desktop Agent IDs',async()=>{
 const calls=[];
 const manager={describeCreditPackageAgents:async(_ctx,req)=>{calls.push(req);return [{agentId:'billing'},{agentId:'billing'}];},describeCreditUsageInfo:async(_ctx,req)=>{calls.push(req);return {usageInfoList:[]};}};
 await queryCredits({buildCreditManager:async()=>manager},{},{mode:'agent',agentType:'explicit',agentIds:['resource']});
 assert.deepEqual(calls,[{agentType:'explicit',agentIds:['resource'],fillAgent:true},{usageType:'Agent',agentIds:['billing']}]);
});
test('empty packages do not issue unscoped usage queries; partial failure retains packages',async()=>{
 let packages=[];
 const manager={describeCreditPackageAgents:async()=>packages,describeCreditUsageInfo:async()=>{throw Error('unavailable');}};
 const client={buildCreditManager:async()=>manager};
 const req={mode:'agent',agentType:'explicit',agentIds:['r']};
 assert.deepEqual(await queryCredits(client,{},req),{packages:[],usage:undefined});
 packages=[{agentId:'billing'}];
 const result=await queryCredits(client,{},req);assert.equal(result.packages,packages);assert.ok(result.usageError);
});
test('account mode needs no runtime, type, or billing ID',async()=>{
 const client={buildCreditManager:async()=>({describeCreditUsageInfo:async(_ctx,req)=>{assert.deepEqual(req,{usageType:'User'});return {usageInfoList:[]};}})};
 assert.deepEqual(await queryCredits(client,{},{mode:'user'}),{packages:[],usage:{usageInfoList:[]}});
});

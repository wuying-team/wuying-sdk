import {expect,it} from 'vitest';
import {ConversationManager} from './conversation-manager';
import type {Service} from '../internal/service/business/service';
import type {SendRequest} from '../model/business';
for(const method of ['sendMessage','sendMessageStream','sendMessageAndWait'] as const)for(const variant of ['empty','missing-conversation','missing-runtime','conflicting-route'])it(`${method} rejects ${variant} before initializing any service or transport`,async()=>{
 let accesses=0;const service=new Proxy({} as Service,{get(){accesses++;throw new Error('Invalid request initialized service');}}),manager=new ConversationManager(service),request:any={runtimeId:'authorized-runtime',conversationId:'owned-conversation',text:'test'};
 if(variant==='empty')request.text=' ';if(variant==='missing-conversation')delete request.conversationId;if(variant==='missing-runtime')delete request.runtimeId;if(variant==='conflicting-route'){request.targetMemberId='member';request.mentions=[{memberId:'member'}];}
 let result:any,error:unknown;try{result=manager[method]({},request as SendRequest);if(result&&typeof result[Symbol.asyncIterator]==='function'){const consume=async()=>{for await(const _ of result){}};const outcomes=await Promise.allSettled([result.accepted,result.result,consume()]);for(const outcome of outcomes){expect(outcome.status).toBe('rejected');if(outcome.status==='rejected')expect(outcome.reason).toMatchObject({code:'INVALID_ARGUMENT',outcome:'not_started'});}return;}await result;}catch(value){error=value;}expect(error).toMatchObject({code:'INVALID_ARGUMENT',outcome:'not_started'});expect(accesses).toBe(0);
});

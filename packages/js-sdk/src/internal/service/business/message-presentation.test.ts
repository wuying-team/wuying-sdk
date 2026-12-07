import { expect, it } from 'vitest';
import type { Message } from '../../../model/business';
import { messagePresentation } from './message-presentation';

const message: Message={runtimeId:'r',conversationId:'c',messageId:'m',turnId:'t',position:'1',createdAt:'1',revision:'1',state:'completed',sender:{actor:{kind:'agent',runtimeId:'r',agentId:'a'}},blocks:[{kind:'text',text:'summary'}]};
const item=(data:unknown,extra={})=>({id:'reason',conversationId:'owner',turnId:'t',visibility:'customer_visible',kind:'reasoning',status:'completed',position:1,data,...extra});
const project=(items:unknown[])=>messagePresentation({message,detail:{messageId:'m',conversationId:'owner',turnId:'t',items},authoritative:true});

it.each([
  [{content:[{type:'text',text:'first '},{type:'text',text:'second'}]},'first second'],
  [{content:['first ',{text:'second'},null,42,{image:'not text'},['nested']]},'first second'],
  [{content:'legacy string'},'legacy string'],
  [{text:'explicit',content:[{text:'do not duplicate'}]},'explicit'],
  [{text:'',content:[{text:'do not revive'}]},''],
] as const)('preserves APP reasoning text for %j', (data,text)=>{
  const value=project([item(data)]);
  expect(value.process.items[0].payload).toEqual({kind:'reasoning',text});
  expect(value.answer.blocks).toEqual(message.blocks);expect(message.blocks[0]).toEqual({kind:'text',text:'summary'});
});
it('does not expose internal, foreign or redacted reasoning content',()=>{
  expect(project([item({content:[{text:'internal'}]},{visibility:'internal'}),item({content:['foreign']},{turnId:'other'})]).process.items).toEqual([]);
  const value=project([item({contentRedacted:true,content:['withdrawn']})]);
  expect(value.process.items).toEqual([]);expect(value.answer.blocks).toEqual([]);
  expect(JSON.stringify(value)).not.toContain('withdrawn');
});

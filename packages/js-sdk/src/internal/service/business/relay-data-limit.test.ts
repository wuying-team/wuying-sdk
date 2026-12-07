import {describe,it,expect} from 'vitest';
import {Client} from '../../../client';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';

describe('public relay size configuration',()=>{
 it.each([0,-1,1.5,NaN,Infinity,10*1024*1024+1])('rejects %s at the public root',relayMaxDataBytes=>{
  expect(()=>new Client({authCode:'local-only'},{relayMaxDataBytes})).toThrow();
 });
 it('passes a smaller limit to production integration',async()=>{
  const integration=new ProductionIntegration({authCode:'local-only'},{clientId:'test',relayMaxDataBytes:1024});
  expect((integration as unknown as {relayMaxDataBytes:number}).relayMaxDataBytes).toBe(1024);
  const root=new Client({authCode:'local-only'},{relayMaxDataBytes:1024});await root.close();
 });
});

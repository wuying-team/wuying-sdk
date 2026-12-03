// 验证真实公共根入口也校验并复制冷启动策略，避免只改内部客户端而对外配置无效。
import {describe,it,expect} from 'vitest';
import {Client} from './test-client';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {Client as RootClient} from '../../../client';

describe('business entry cold-start options',()=>{
 it.each([-1,101,1.5,Number.NaN])('rejects invalid priority count %s',readyGroupLimit=>{
  expect(()=>Client.create({authCode:'test'},{clientId:'c',initialSync:{readyGroupLimit}})).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
 });
 it('retains a copied forwarding configuration without changing credentials',()=>{
  const initialSync={readyGroupLimit:3,waitForAllGroups:true};
  const integration=new ProductionIntegration({authCode:'test'},{clientId:'c',initialSync});
  initialSync.readyGroupLimit=9;
  expect((integration as unknown as {messageInitialSync:unknown}).messageInitialSync).toEqual({readyGroupLimit:3,waitForAllGroups:true});
 });
  it('exposes a copied cold-start policy through the actual root business entry',async()=>{
   const initialSync={readyGroupLimit:4,waitForAllGroups:true};
   const client=new RootClient({authCode:'unit-test'},{initialSync});initialSync.readyGroupLimit=8;
   expect((client as unknown as {messageInitialSync:unknown}).messageInitialSync).toEqual({readyGroupLimit:4,waitForAllGroups:true});
   await client.close();
  });
});

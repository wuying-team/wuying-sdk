import { afterEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Client, BusinessError } from './index';
import { AnonymousClient } from './internal/integrate/cloudapi/anonymous-client';
import { AuthCodeCredential } from './internal/auth/auth-code';
let client: Client | undefined;
it('exposes cloud files on the new AgentManager without connecting IM',async()=>{
 const actions:string[]=[];
 vi.spyOn(AnonymousClient.prototype,'doAnonymousRPC').mockImplementation(async(_ctx,action)=>{
  actions.push(action);if(action==='DescribeWyDrives')return {WyDrives:[]};throw Error('Unexpected '+action);
 });
 client=Client.create({loginToken:'test-token',sessionId:'test-session',endUserId:'test-user'});
 const manager=await client.buildAgentManager({});
 expect(await manager.describeWyDrives({})).toMatchObject({items:[],nextCursor:null});
 expect(actions).toEqual(['DescribeWyDrives']);
 await client.close();await expect(manager.describeWyDrives({})).rejects.toMatchObject({code:'CLIENT_CLOSED'});
});
afterEach(async()=>{await client?.close();client=undefined;vi.restoreAllMocks();vi.unstubAllGlobals();});
it('shares root credential and IM exchange across new managers',async()=>{
 vi.stubGlobal('indexedDB',new IDBFactory());
 const actions:string[]=[];
 vi.spyOn(AnonymousClient.prototype,'doAnonymousRPC').mockImplementation(async(_ctx,action)=>{
  actions.push(action);
  if(action==='GetStsToken')return {StsTokenModel:{SessionId:'s',EndUserId:'u',LoginToken:'initial'}};
  if(action==='RefreshLoginToken')return {LoginToken:'login'};
  if(action==='ConsumerUserGetExtToken')return {TokenInfo:{Token:'im',ImUserId:'u',ImApiEndpoint:'https://im.example.test',ImWssEndpoint:'wss://ws.example.test',ExpireSeconds:600}};
  if(action==='ListAgentInstances')return {Data:[],TotalCount:0};
  throw new Error('Unexpected '+action);
 });
 client=Client.create({authCode:'once'}, {clientId:'sdk-client',logger:{info(){},warn(){},error(){},debug(){}}});
 const agent=await client.buildAgentManager({});
 const runtimes=await client.buildRuntimeManager({});
 const conversations=await client.buildConversationManager({});
 expect(await client.buildConversationManager({})).toBe(conversations);
 expect(await runtimes.listRuntimes({})).toEqual({items:[],nextCursor:null});
 await client.getIMCredentials();
 expect(actions.filter(x=>x==='GetStsToken')).toHaveLength(1);
 expect(actions.filter(x=>x==='RefreshLoginToken')).toHaveLength(1);
 expect(actions.filter(x=>x==='ConsumerUserGetExtToken')).toHaveLength(1);
 const credential=client.getAuthCodeCredential();expect(credential).toBeInstanceOf(AuthCodeCredential);
 expect(credential.getLoginToken()).toBe('login');
 await client.close();
 await expect(runtimes.listRuntimes({})).rejects.toBeInstanceOf(BusinessError);
 await expect(client.buildConversationManager({})).rejects.toMatchObject({code:'CLIENT_CLOSED'});
});
it('logout fences retained managers and permits a new account Client',async()=>{
 client=Client.create({loginToken:'t',sessionId:'s',endUserId:'u'});
 const manager=await client.buildRuntimeManager({});
 await client.logout();
 await expect(manager.listRuntimes({})).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 const next=Client.create({loginToken:'other',sessionId:'s2',endUserId:'u2'});
 await client.close();client=next;
});

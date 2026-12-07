import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { Client } from './client';
import { signRPC } from './internal/integrate/cloudapi/pop-signer';

let server: Server | undefined;
const clients: Client[]=[];
afterEach(async()=>{for(const client of clients.splice(0))await client.close();Client.resetInstance();if(server){server.closeAllConnections();await new Promise<void>(r=>server!.close(()=>r()));server=undefined;}});
async function setup(reply:(p:URLSearchParams,res:ServerResponse)=>unknown) {
    const requests:URLSearchParams[]=[];
    server=createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;const p=new URLSearchParams(body);requests.push(p);res.setHeader('Content-Type','application/json');res.end(JSON.stringify(reply(p,res)));});
    await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));
    const endpoint=`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const config={appStreamEndpoint:endpoint,salesEndpoint:endpoint,logger:{info(){},warn(){},error(){},debug(){}}};
    const admin=Client.create({accessKeyID:'fixture-ak',accessKeySecret:'fixture-sk'},config);clients.push(admin);
    return {admin,requests,config};
}
const request={regionId:'cn-shanghai',officeSiteId:'office',bundleId:'bundle',endUserIds:['alice'],autoPay:false,autoRenew:false};
describe('unified AK/SK Client',()=>{
    it('wakes a long-interval waiter immediately from another verified status event',async()=>{
        let seen!:()=>void;const firstRead=new Promise<void>(r=>seen=r);let n=0;
        const {admin}=await setup(()=>{if(++n===1)seen();return {Desktops:[{DesktopId:'ecd-a',DesktopStatus:n===1?'Creating':'Running'}]};});
        const first=admin.wait({timeout:1000},{regionId:'cn-shanghai',desktopIds:['ecd-a'],pollIntervalMs:60000});
        await firstRead;
        const second=admin.wait({timeout:1000},{regionId:'cn-shanghai',desktopIds:['ecd-a']});
        expect((await Promise.all([first,second])).every(r=>r.ready)).toBe(true);expect(n).toBe(2);
    });
    it('applies one verified response atomically with failure precedence',async()=>{
        let n=0;
        const {admin}=await setup(()=>({Desktops:++n===1?[{DesktopId:'a',DesktopStatus:'Running'},{DesktopId:'b',DesktopStatus:'Creating'}]:[{DesktopId:'b',DesktopStatus:'Running'},{DesktopId:'a',DesktopStatus:'Error'}]}));
        await expect(admin.wait({timeout:1000},{regionId:'cn-shanghai',desktopIds:['a','b'],pollIntervalMs:10})).rejects.toMatchObject({code:'BUSINESS_REJECTED'});
    });
    it('retains order-only responses and treats intermediary failures as unknown without retry',async()=>{
        let count=0;
        const {admin}=await setup((_p,res)=>{if(++count===1)return {OrderId:'order',RequestId:'r'};res.statusCode=504;return {Code:'GatewayTimeout',Message:'fixture-sk'};});
        expect(await admin.create({},request)).toMatchObject({desktopIds:[],orderId:'order'});
        await expect(admin.create({},request)).rejects.toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown'});expect(count).toBe(2);
    });
    it('creates once, waits through verified resource events, issues authCode and initializes an independent user Client',async()=>{
        let reads=0;
        const {admin,requests,config}=await setup(p=>{
            switch(p.get('Action')) {
                case 'CreateDesktops':return {DesktopId:['ecd-a'],RequestId:'create-r'};
                case 'DescribeDesktops':return {Desktops:[{DesktopId:'ecd-a',DesktopStatus:++reads===1?'Creating':'Running'}]};
                case 'GetAuthCode':return {AuthModel:{AuthCode:'one-use'},RequestId:'auth-r'};
                case 'GetStsToken':return {StsTokenModel:{SessionId:'s',EndUserId:'alice',LoginToken:'login'}};
                case 'RefreshLoginToken':return {LoginToken:'renewed'};
                case 'ConsumerUserGetExtToken':return {TokenInfo:{Token:'im',ImUserId:'alice',ImApiEndpoint:'im.invalid',ImWssEndpoint:'im.invalid',ExpireSeconds:60}};
                default:throw new Error('Unexpected request');
            }
        });
        const created=await admin.create({timeout:2000},request,{wait:true,pollIntervalMs:10});
        expect(created).toMatchObject({desktopIds:['ecd-a'],requestId:'create-r',ready:true});
        expect(reads).toBe(2);
        const auth=await admin.getAuthCode({}, {endUserId:'alice'});
        const user=Client.create({authCode:auth.authCode},config);clients.push(user);
        expect(await user.getIMCredentials({timeout:2000})).toMatchObject({imUserId:'alice'});
        expect(requests.filter(r=>r.get('Action')==='CreateDesktops')).toHaveLength(1);
        for(const p of requests.filter(p=>['CreateDesktops','DescribeDesktops','GetAuthCode'].includes(p.get('Action')!))) {
            expect(p.get('AccessKeyId')).toBe('fixture-ak');
            const values=Object.fromEntries(p);delete values.Signature;
            expect(p.get('Signature')).toBe(await signRPC('POST',values,'fixture-sk'));
            expect(p.has('LoginToken')).toBe(false);
        }
        expect(requests[0].get('EndUserId.1')).toBe('alice');expect(requests[0].get('AutoPay')).toBe('false');
        expect(requests.find(p=>p.get('Action')==='GetAuthCode')!.get('TokenType')).toBe('LoginToken');
        await admin.close();expect(await user.getIMCredentials()).toMatchObject({imUserId:'alice'});
    });
    it('rejects mixed modes, missing keys and invalid options before creation',async()=>{
        expect(()=>Client.create({accessKeyID:'a',accessKeySecret:'s',authCode:'user'})).toThrow();
        expect(()=>Client.create({accessKeyID:'a'})).toThrow();
        const {admin,requests}=await setup(()=>({}));
        await expect(admin.buildConversationManager({})).rejects.toMatchObject({code:'UNSUPPORTED'});
        const runtime = await admin.buildRuntimeManager({});
        await expect(runtime.listRuntimes({})).rejects.toMatchObject({code:'UNSUPPORTED'});
        await expect(admin.create({},request,{wait:true,pollIntervalMs:0})).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
        expect(requests).toHaveLength(0);
    });
    it('does not treat absent, unrelated, or failed resources as ready and releases waits on timeout and close',async()=>{
        let status='Creating';
        const {admin}=await setup(()=>({Desktops:status==='missing'?[]:[{DesktopId:'ecd-a',DesktopStatus:status}]}));
        await expect(admin.wait({timeout:40},{regionId:'cn-shanghai',desktopIds:['ecd-a'],pollIntervalMs:10})).rejects.toMatchObject({code:'TIMEOUT'});
        status='Error';await expect(admin.wait({}, {regionId:'cn-shanghai',desktopIds:['ecd-a']})).rejects.toMatchObject({code:'BUSINESS_REJECTED'});
        status='missing';const task=admin.wait({timeout:2000},{regionId:'cn-shanghai',desktopIds:['ecd-a'],pollIntervalMs:10});
        setTimeout(()=>void admin.close(),20);await expect(task).rejects.toMatchObject({code:'CLIENT_CLOSED'});
    });
    it('hides error bodies, performs no write retries, and honours cancellation before network I/O',async()=>{
        const {admin,requests}=await setup(()=>({Code:'Denied',Message:'fixture-sk one-use'}));
        await expect(admin.create({},request)).rejects.toMatchObject({code:'BUSINESS_REJECTED',outcome:'confirmed'});
        expect(requests).toHaveLength(1);
        const c=new AbortController();c.abort();await expect(admin.getAuthCode({signal:c.signal},{endUserId:'alice'})).rejects.toMatchObject({code:'CANCELLED'});
        expect(requests).toHaveLength(1);
    });
});

import { afterEach, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { Client } from './client';
import { signRPC } from './internal/integrate/cloudapi/pop-signer';

let server: Server | undefined;
const clients: Client[] = [];
afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    if (server) { server.closeAllConnections(); await new Promise<void>(r => server!.close(() => r())); server = undefined; }
});
async function setup() {
    const requests: URLSearchParams[] = [];
    server = createServer(async (req, res) => {
        let body = ''; for await (const chunk of req) body += chunk;
        const params = new URLSearchParams(body); requests.push(params);
        res.setHeader('Content-Type','application/json');
        res.end(JSON.stringify(params.get('Action') === 'DescribeDesktops'
            ? {Desktops:[{DesktopId:'ecd-a',DesktopStatus:requests.length === 1 ? 'Creating' : 'Running'}]}
            : {RequestId:'request'}));
    });
    await new Promise<void>(r => server!.listen(0,'127.0.0.1',r));
    return {requests, config:{salesEndpoint:`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`}};
}
const target = {regionId:'cn-hangzhou',desktopIds:['ecd-a']};
it('resolves a new atomic STS snapshot for each wait request and signs SecurityToken', async () => {
    const {requests,config} = await setup(); let count = 0;
    const admin = Client.create({credentialProvider:async () => {
        const n = ++count; return {accessKeyID:`ak-${n}`,accessKeySecret:`sk-${n}`,securityToken:`sts-${n}`};
    }},config); clients.push(admin);
    expect(await admin.wait({timeout:2000},{...target,pollIntervalMs:10})).toMatchObject({ready:true});
    expect(count).toBe(2); expect(requests).toHaveLength(2);
    for (const [i,p] of requests.entries()) {
        const n = i+1, params = Object.fromEntries(p); delete params.Signature;
        expect(p.get('AccessKeyId')).toBe(`ak-${n}`); expect(p.get('SecurityToken')).toBe(`sts-${n}`);
        expect(p.get('Signature')).toBe(await signRPC('POST',params,`sk-${n}`));
        expect(p.has('LoginToken')).toBe(false);
    }
    await expect(admin.buildConversationManager({})).rejects.toMatchObject({code:'UNSUPPORTED'});
});
it('keeps static STS and credential-provider Clients independent from the user singleton', async () => {
    const {requests,config}=await setup();
    const a=Client.create({accessKeyID:'ak',accessKeySecret:'sk',securityToken:'sts'},config);clients.push(a);
    const b=Client.create({credentialProvider:async()=>({accessKeyID:'other',accessKeySecret:'secret'})},config);clients.push(b);
    expect(a).not.toBe(b);await a.start({},target);await b.start({},target);
    expect(requests.map(p=>p.get('SecurityToken'))).toEqual(['sts',null]);
    for (const value of [{securityToken:'sts'}, {credentialProvider:'invalid'},
        {credentialProvider:async()=>({}),authCode:'user'},
        {credentialProvider:async()=>({}),accessKeyID:'ak',accessKeySecret:'sk'}]) expect(()=>Client.create(value as never)).toThrow();
});
it('redacts failed or malformed providers without dispatching or retrying writes', async () => {
    const {requests,config}=await setup();let calls=0;
    for (const provider of [async()=>{calls++;throw new Error('secret-body');},async()=>{calls++;return {accessKeyID:'ak',accessKeySecret:''};}]) {
        const admin=Client.create({credentialProvider:provider},config);clients.push(admin);
        await expect(admin.start({},target)).rejects.toMatchObject({code:'UNAUTHENTICATED',outcome:'confirmed'});
    }
    expect(calls).toBe(2);expect(requests).toHaveLength(0);
});
it('bounds credential acquisition and rejects late mutations on timeout, abort and close', async () => {
    const {requests,config}=await setup();
    for (const mode of ['timeout','abort','close']) {
        let ready!:()=>void, complete!:(v:{accessKeyID:string;accessKeySecret:string})=>void;
        const entered=new Promise<void>(r=>ready=r);
        const admin=Client.create({credentialProvider:()=>{ready();return new Promise(r=>complete=r);}},config);clients.push(admin);
        const controller=new AbortController();
        const operation=admin.start({timeout:mode==='timeout'?20:2000,signal:controller.signal},target);
        const rejected=expect(operation).rejects.toMatchObject({code:mode==='timeout'?'TIMEOUT':mode==='abort'?'CANCELLED':'CLIENT_CLOSED'});
        await entered;if(mode==='abort')controller.abort();if(mode==='close')await admin.close();
        await rejected;complete({accessKeyID:'late',accessKeySecret:'secret'});
        await new Promise(r=>setTimeout(r,10));
    }
    expect(requests).toHaveLength(0);
});

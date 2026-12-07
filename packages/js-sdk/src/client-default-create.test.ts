import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from './client';

const clients: Client[]=[];
afterEach(async()=>{for(const c of clients.splice(0))await c.close();Client.resetInstance();vi.restoreAllMocks();});
const bundle=(id:string, extra:Record<string,unknown>={})=>({BundleId:id,BundleType:'SYSTEM',OsType:'Windows',ProtocolType:'ASP',Platform:'Windows Server 2025',ImageStatus:'Available',StockState:'Sufficient',Language:'zh-CN',DesktopTypeAttribute:{CpuCount:4,MemorySize:8192,GpuCount:0},...extra});
function setup(catalog:(p:URLSearchParams)=>Record<string,unknown>) {
 const requests:URLSearchParams[]=[];
 vi.spyOn(globalThis,'fetch').mockImplementation(async(_url, options)=>{
  const p=new URLSearchParams(String(options?.body));requests.push(p);
  return new Response(JSON.stringify(p.get('Action')==='DescribeBundles'?catalog(p):{DesktopId:['desktop'],RequestId:'created'}),{status:200});
 });
 const admin=Client.create({accessKeyID:'fixture-ak',accessKeySecret:'fixture-sk'});clients.push(admin);return {admin,requests};
}
describe('default desktop creation',()=>{
 it('accepts no arguments and resolves the default network and exact system template',async()=>{
  const {admin,requests}=setup(()=>({Bundles:[bundle('win2025')]}));
  expect(await admin.create()).toMatchObject({desktopIds:['desktop']});
  expect(requests.map(p=>p.get('Action'))).toEqual(['DescribeBundles','CreateDesktops']);
  expect(Object.fromEntries(requests[1])).toMatchObject({RegionId:'cn-shanghai',OfficeSiteId:'default',BundleId:'win2025',Amount:'1',PolicyGroupId:'system-all-enabled-policy'});
 });
 it('paginates, prefers Chinese deterministically, and preserves caller input',async()=>{
  const {admin,requests}=setup(p=>p.has('NextToken')?{Bundles:[bundle('z'),bundle('a')]}:{Bundles:[bundle('english',{Language:'en-US'})],NextToken:'page2'});
  const input={endUserIds:['alice'],autoPay:false};await admin.create({},input);
  expect(input).toEqual({endUserIds:['alice'],autoPay:false});
  expect(requests.at(-1)?.get('BundleId')).toBe('a');expect(requests.at(-1)?.get('EndUserId.1')).toBe('alice');expect(requests.at(-1)?.get('AutoPay')).toBe('false');
 });
 it('does not query templates when the caller supplies one',async()=>{
  const {admin,requests}=setup(()=>{throw Error('Unexpected catalog call');});
  await admin.create({}, {regionId:'cn-hangzhou',bundleId:'custom',officeSiteId:'office',amount:2});
  expect(requests).toHaveLength(1);expect(requests[0].get('OfficeSiteId')).toBe('office');
 });
 it('does not substitute another OS, wrong size, or unavailable stock',async()=>{
  const {admin,requests}=setup(()=>({Bundles:[bundle('old',{Platform:'Windows Server 2022',ImageName:'Windows Server 2025'}),bundle('wrong',{DesktopTypeAttribute:{CpuCount:8,MemorySize:16384}}),bundle('sold-out',{StockState:'Insufficient'})]}));
  await expect(admin.create()).rejects.toMatchObject({code:'UNSUPPORTED'});
  expect(requests.every(p=>p.get('Action')==='DescribeBundles')).toBe(true);
 });
 it('rejects looping cursors before resource creation',async()=>{
  const {admin,requests}=setup(()=>({Bundles:[],NextToken:'repeat'}));
  await expect(admin.create()).rejects.toMatchObject({code:'PROTOCOL_ERROR'});expect(requests).toHaveLength(2);
 });
 it('rejects empty explicit fields and cancelled contexts before I/O',async()=>{
  const {admin,requests}=setup(()=>({Bundles:[]}));
  await expect(admin.create({}, {bundleId:''})).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
  const abort=new AbortController();abort.abort();
  await expect(admin.create({signal:abort.signal})).rejects.toMatchObject({code:'CANCELLED'});expect(requests).toHaveLength(0);
 });
});

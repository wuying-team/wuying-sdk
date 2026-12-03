import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {RuntimeDirectory} from './runtime-directory';
const all:ProductionIntegration[]=[];
beforeEach(()=>{vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout','setInterval','clearInterval','performance']});vi.setSystemTime(1793690000000);});
afterEach(async()=>{for(const integration of all.splice(0))await integration.close();vi.useRealTimers();});
const machine=(id:string,target='ag-'+id)=>({runtimeId:id,target,name:'same name'});
function setup(machines:ReturnType<typeof machine>[],query:(ids:string[],options?:any)=>Promise<any>){
 const integration=new ProductionIntegration({} as any,{readinessMode:'scoped'} as any),value=integration as any;all.push(integration);
 value.principal={tenantId:'tenant',userId:'human'};integration.directory.initialize({principal:value.principal,machines});
 value.messages={relayGetPresence:query,close:async()=>{}};value.ensureRelay=async()=>{};value.startPresence(new AbortController().signal);
 const states=()=>Object.fromEntries(integration.directory.snapshot().data.map(row=>[row.runtimeId,row.state]));
 return {integration,value,states};
}
const response=(ids:string[],state='online')=>({checkedAtMs:1,states:ids.map(userId=>({userId,state}))});
it('isolates only FORBIDDEN targets while preserving the valid online result and exact AG IDs',async()=>{
 const calls:string[][]=[];
 const f=setup([machine('ecd-valid','agi-valid'),machine('ecd-stale','agi-stale')],async ids=>{calls.push(ids);if(ids.includes('agi-stale'))throw Object.assign(Error('not authorized'),{code:'FORBIDDEN'});return response(ids);});
 await vi.advanceTimersByTimeAsync(0);expect(calls).toEqual([['agi-valid','agi-stale'],['agi-valid'],['agi-stale']]);expect(f.states()).toEqual({'ecd-valid':'online','ecd-stale':'unknown'});
});
it.each(['STORAGE_UNAVAILABLE','CONNECTION_LOST','TIMEOUT','PROTOCOL_ERROR'])('does not split or amplify %s failures',async code=>{
 const query=vi.fn(async()=>{throw Object.assign(Error('failed'),{code});});const f=setup([machine('one'),machine('two')],query);
 await vi.advanceTimersByTimeAsync(0);expect(query).toHaveBeenCalledTimes(1);expect(f.states()).toEqual({one:'unknown',two:'unknown'});
});
it('bounds all-unauthorized rounds to 32 actual calls and 2 actual I/O slots',async()=>{
 let active=0,max=0;
 const query=vi.fn(async()=>{active++;max=Math.max(max,active);try{await Promise.resolve();throw Object.assign(Error('denied'),{code:'FORBIDDEN'});}finally{active--;}});
 const f=setup(Array.from({length:1000},(_,i)=>machine('r'+i)),query);
 await vi.advanceTimersByTimeAsync(0);expect(query).toHaveBeenCalledTimes(32);expect(max).toBeLessThanOrEqual(2);expect(Object.values(f.states()).every(state=>state==='unknown')).toBe(true);
 for(const [ids]of query.mock.calls as any[])expect(ids.length).toBeLessThanOrEqual(100);
});
it('retains real I/O permits across the 4s observation deadline and later 5s ticks',async()=>{
 const held:Array<()=>void>=[];let active=0,max=0;
 const query=vi.fn(async(ids:string[])=>{active++;max=Math.max(max,active);await new Promise<void>(resolve=>held.push(resolve));active--;return response(ids);});
 const f=setup(Array.from({length:201},(_,i)=>machine('r'+i)),query);
 f.value.messages.close=async()=>{for(const release of held.splice(0))release();};
 await vi.advanceTimersByTimeAsync(0);expect(query).toHaveBeenCalledTimes(2);
 await vi.advanceTimersByTimeAsync(16000);expect(query).toHaveBeenCalledTimes(2);expect(active).toBe(2);expect(max).toBe(2);expect(f.states().r0).toBe('unknown');
 for(const release of held.splice(0))release();await vi.advanceTimersByTimeAsync(0);expect(f.value.presenceRunning).toBe(false);
 await vi.advanceTimersByTimeAsync(4000);expect(query).toHaveBeenCalledTimes(4);expect(max).toBe(2);
});
it('publishes an early successful batch immediately while a different batch remains held',async()=>{
 let release!:(value:any)=>void;
 const f=setup(Array.from({length:101},(_,i)=>machine('r'+i)),async ids=>ids.includes('ag-r100')?new Promise(resolve=>{release=resolve;}):response(ids));
 f.value.messages.close=async()=>{release?.(response(['ag-r100']));};
 await vi.advanceTimersByTimeAsync(0);expect(f.states().r0).toBe('online');expect(f.states().r100).toBe('unknown');
 await vi.advanceTimersByTimeAsync(4001);expect(f.states().r0).toBe('online');expect(f.states().r100).toBe('unknown');
 release(response(['ag-r100']));await vi.advanceTimersByTimeAsync(0);expect(f.states().r100).toBe('unknown');
});
it('uses local monotonic age and ignores server wall clock skew',async()=>{
 const f=setup([machine('r')],async ids=>{await new Promise(resolve=>setTimeout(resolve,100));return {checkedAtMs:Date.now()-3600000,states:ids.map(userId=>({userId,state:'online'}))};});
 await vi.advanceTimersByTimeAsync(100);expect(f.states().r).toBe('online');
 // Stop polling but retain a single presence fact; changing wall clock cannot extend or prematurely expire its monotonic lease.
 clearInterval(f.value.presenceTimer);vi.setSystemTime(Date.now()-3600000);await vi.advanceTimersByTimeAsync(11899);expect(f.states().r).toBe('online');
 await vi.advanceTimersByTimeAsync(2);expect(f.states().r).toBe('unknown');
});
it('discards an old directory generation even when the Runtime ID remains identical',async()=>{
 let release!:(value:any)=>void;
 const f=setup([machine('same-runtime','agi-old')],async()=>new Promise(resolve=>{release=resolve;}));
 await vi.advanceTimersByTimeAsync(0);const before=f.integration.directory.snapshot().projection.generation;
 f.integration.directory.initialize({principal:{tenantId:'tenant',userId:'another-human'},machines:[machine('same-runtime','agi-new')]});
 expect(f.integration.directory.snapshot().projection.generation).not.toBe(before);release(response(['agi-old']));await vi.advanceTimersByTimeAsync(0);expect(f.states()['same-runtime']).toBe('unknown');
});
it('keeps same-name, missing, duplicate AG and invalid identifiers separate without poisoning valid queries',async()=>{
 const query=vi.fn(async ids=>response(ids));const f=setup([machine('one','agi-one'),machine('two','agi-two'),machine('alias-a','shared'),machine('alias-b','shared'),machine('missing',''),machine('invalid','x'.repeat(129))],query);
 await vi.advanceTimersByTimeAsync(0);expect(query.mock.calls[0][0]).toEqual(['agi-one','agi-two']);expect(f.states()).toEqual({one:'online',two:'online','alias-a':'unknown','alias-b':'unknown',missing:'unknown',invalid:'unknown'});
});
it('applies monotonic directory expiry independently of wall clock jumps and clears old timers on reinitialization',async()=>{
 const directory=new RuntimeDirectory();directory.initialize({principal:{tenantId:'t',userId:'u'},machines:[machine('r')]});
 let emit!:(facts:any[])=>void;await directory.connectPresence({start:async(_signal,receive)=>{emit=receive;return ()=>{};}});
 emit([{runtimeId:'r',state:'online',revision:'1',expiresAt:Date.now()+1000}]);vi.setSystemTime(Date.now()+3600000);expect(directory.snapshot().data[0].state).toBe('online');
 vi.setSystemTime(Date.now()-7200000);await vi.advanceTimersByTimeAsync(1001);expect(directory.snapshot().data[0].state).toBe('unknown');
 directory.initialize({principal:{tenantId:'t',userId:'u'},machines:[machine('r')]});expect(vi.getTimerCount()).toBe(0);directory.close();
});

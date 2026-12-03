import {describe,it,expect,vi} from 'vitest';
import {DirectoryRequests} from './directory-requests';
const held=()=>{let resolve!:(value:string)=>void,reject!:(error:unknown)=>void;const promise=new Promise<string>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
describe('shared directory socket admission',()=>{
 it('runs a single physical request and gives foreground reads priority over waiting background reads',async()=>{
  const lane=new DirectoryRequests(),first=held(),calls:string[]=[];
  const a=lane.run(1,true,()=>{calls.push('active');return first.promise;});
  const background=lane.run(1,true,async()=>{calls.push('background');return 'background';});
  const foreground=lane.run(1,false,async()=>{calls.push('foreground');return 'foreground';});
  await Promise.resolve();expect(calls).toEqual(['active']);first.resolve('active');await a;
  expect(await foreground).toBe('foreground');expect(await background).toBe('background');expect(calls).toEqual(['active','foreground','background']);lane.close();
 });
 it('bounds queued metadata and closes queued work without starting another physical request',async()=>{
  const lane=new DirectoryRequests(),active=held(),read=vi.fn(async()=>'must not run');
  const started=lane.run(1,false,()=>active.promise);const pending=Array.from({length:64},()=>lane.run(1,false,read).catch(error=>error));
  await expect(lane.run(1,false,read)).rejects.toMatchObject({code:'OVERLOADED'});lane.close();
  expect((await Promise.all(pending)).every(error=>(error as {code?:string}).code==='INTERNAL')).toBe(true);expect(read).not.toHaveBeenCalled();active.resolve('settled');await started;
 });
 it('does not replay a failed read and advances queued work only after its SDK exchange settles',async()=>{
  const lane=new DirectoryRequests(),active=held(),read=vi.fn(async()=>'new generation');
  const started=lane.run(1,false,()=>active.promise);const failed=expect(started).rejects.toMatchObject({code:'TIMEOUT'});
  active.reject(Object.assign(Error('read timed out'),{code:'TIMEOUT'}));await failed;
  expect(read).not.toHaveBeenCalled();expect(await lane.run(2,false,read)).toBe('new generation');expect(read).toHaveBeenCalledTimes(1);lane.close();
 });
 it('keeps background discovery progressing under a foreground burst',async()=>{
  const lane=new DirectoryRequests(),first=held(),calls:string[]=[];
  const started=lane.run(1,false,()=>first.promise);
  const background=lane.run(1,true,async()=>{calls.push('background');return 'background';});
  const burst=Array.from({length:12},(_,i)=>lane.run(1,false,async()=>{calls.push('foreground-'+i);return String(i);}));
  first.resolve('first');await Promise.all([started,background,...burst]);expect(calls.indexOf('background')).toBeLessThanOrEqual(8);lane.close();
 });
});

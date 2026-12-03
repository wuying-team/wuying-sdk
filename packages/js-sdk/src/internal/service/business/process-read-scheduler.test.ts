import {expect,it} from 'vitest';
import {ProcessReadScheduler} from './process-read-scheduler';
it('holds four real unresolved calls and coalesces identical reads',async()=>{
 const s=new ProcessReadScheduler(),release:(()=>void)[]=[],started:string[]=[];
 const read=(key:string)=>s.run(key,()=>{started.push(key);return new Promise<void>(r=>release.push(r));});
 const calls=Array.from({length:7},(_,i)=>read(String(i)));expect(read('0')).toBe(calls[0]);
 await Promise.resolve();expect(started).toHaveLength(4);
 release.shift()!();await calls[0];await new Promise(r=>setTimeout(r,0));expect(started).toHaveLength(5);
 while(release.length){release.shift()!();await new Promise(r=>setTimeout(r,0));}
 await Promise.all(calls);expect(started).toHaveLength(7);
});
it('rejects queue overflow without dispatching it',async()=>{
 const s=new ProcessReadScheduler();for(let i=0;i<132;i++)void s.run(String(i),()=>new Promise(()=>{}));
 await expect(s.run('overflow',async()=>undefined)).rejects.toMatchObject({code:'SYNC_NOT_READY'});
});
it('prioritizes a sealed first read over older active recovery without releasing unresolved permits',async()=>{
 const s=new ProcessReadScheduler(),release:(()=>void)[]=[],started:string[]=[];
 const call=(key:string,priority=0)=>s.run(key,()=>{started.push(key);return new Promise<void>(r=>release.push(r));},priority);
 const calls=[...Array.from({length:4},(_,i)=>call('running'+i)),call('active'),call('sealed',2)];await Promise.resolve();expect(started).toHaveLength(4);release.shift()!();await calls[0];await new Promise(r=>setTimeout(r,0));expect(started.at(-1)).toBe('sealed');
 while(release.length){release.shift()!();await new Promise(r=>setTimeout(r,0));}await Promise.all(calls);
});
it('promotes the same already queued anchor when it becomes a sealed first read',async()=>{
 const s=new ProcessReadScheduler(),release:(()=>void)[]=[],started:string[]=[];const call=(key:string,priority=0)=>s.run(key,()=>{started.push(key);return new Promise<void>(r=>release.push(r));},priority);
 const calls=[...Array.from({length:4},(_,i)=>call('inflight'+i)),call('old-active'),call('becoming-sealed')];expect(call('becoming-sealed',2)).toBe(calls[5]);await Promise.resolve();release.shift()!();await calls[0];await new Promise(r=>setTimeout(r,0));expect(started.at(-1)).toBe('becoming-sealed');
 while(release.length){release.shift()!();await new Promise(r=>setTimeout(r,0));}await Promise.all(calls);
});

import {describe,it,expect,vi} from 'vitest';
import {ListPagination} from './list-pagination';
import {RuntimeManager} from '../../../manager/runtime-manager';
import {WorkspaceManager} from '../../../manager/workspace-manager';
import type {Service} from './service';

describe('public collection pagination',()=>{
 it('walks all Runtime pages exactly once, including the final partial page',async()=>{
  const values=Array.from({length:123},(_,i)=>({runtimeId:`r-${i}`}));
  const service={runtimes:vi.fn(async()=>({data:values}))};
  const manager=new RuntimeManager(undefined,()=>{},()=>service as never);
  const seen:string[]=[];let cursor:string|undefined;
  do {const p=await manager.listRuntimes({}, {limit:50,cursor});seen.push(...p.items.map(v=>v.runtimeId));cursor=p.nextCursor??undefined;} while(cursor);
  expect(seen).toEqual(values.map(v=>v.runtimeId));expect(service.runtimes).toHaveBeenCalledTimes(3);
 });
 it('rejects another owner/filter, changed data, malformed cursor and invalid limits',()=>{
  const a=new ListPagination(),b=new ListPagination(),values=[1,2,3];
  const first=a.page(values,{limit:1},{method:'list',runtimeId:'r'});const cursor=first.nextCursor!;
  expect(()=>b.page(values,{cursor},{method:'list',runtimeId:'r'})).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
  expect(()=>a.page(values,{cursor},{method:'list',runtimeId:'other'})).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
  expect(()=>a.page([1,3],{cursor},{method:'list',runtimeId:'r'})).toThrowError(expect.objectContaining({code:'CURSOR_EXPIRED'}));
  for(const options of [{limit:0},{limit:101},{limit:1.5},{cursor:'bad'},{cursor:'x'.repeat(16385)}])expect(()=>a.page(values,options,{})).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
  expect(a.page([],{},{})).toEqual({items:[],nextCursor:null});
 });
 it('continues across CLI instances with the same authenticated principal',()=>{
  const values=[1,2]; const first=new ListPagination(()=> 'tenant/user').page(values,{limit:1},'runtimes');
  expect(new ListPagination(()=> 'tenant/user').page(values,{limit:1,cursor:first.nextCursor!},'runtimes')).toEqual({items:[2],nextCursor:null});
  expect(()=>new ListPagination(()=> 'tenant/other').page(values,{cursor:first.nextCursor!},'runtimes')).toThrow();
 });
 it('adapts page numbers without fetching the complete upstream list',async()=>{
  const pager=new ListPagination(),fetch=vi.fn(async(page:number,size:number)=>({items:[page],totalCount:3}));
  let cursor:string|undefined,items:number[]=[];
  do{const p=await pager.numbered({limit:1,cursor},'files',fetch);items.push(...p.items);cursor=p.nextCursor??undefined;}while(cursor);
  expect(items).toEqual([1,2,3]);expect(fetch.mock.calls).toEqual([[1,1],[2,1],[3,1]]);
  const first=await pager.numbered({limit:1},'files',fetch);
  await expect(pager.numbered({limit:2,cursor:first.nextCursor!},'files',fetch)).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
  await expect(pager.numbered({limit:1,cursor:first.nextCursor!},'files',async()=>({items:[2],totalCount:4}))).rejects.toMatchObject({code:'CURSOR_EXPIRED'});
  await expect(pager.numbered({limit:2},'files',async()=>({items:[1],totalCount:3}))).rejects.toMatchObject({code:'UNSUPPORTED'});
 });
 it('never presents a truncated workspace as a complete paginated listing',async()=>{
  const service={remoteRead:vi.fn(async()=>({data:{entries:[],truncated:true},projection:{coverage:'partial'}}))} as unknown as Service;
  await expect(new WorkspaceManager(service).listWorkspaces({}, {runtimeId:'r'})).rejects.toMatchObject({code:'UNSUPPORTED'});
 });
});

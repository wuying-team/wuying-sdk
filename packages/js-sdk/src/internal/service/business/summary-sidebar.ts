import {sha256Hex} from '../../integrate/agentim/message/canonical';
import type * as M from '../../../model/business';
import type {Scope} from './ports';
import {BusinessError,canonical,record,text,int64} from './common';
import {decimal,conversationPresentation} from './native-projection';
import {page} from './service';
import {selectGroups,selectSidebarRows} from './sidebar';

type Query=M.ConversationGroupQuery|M.SidebarRowsQuery;
type RPC=(method:string,params:Record<string,unknown>)=>Promise<unknown>;
/** 只解析已授权目录中的来源候选；摘要本身不授予群访问或执行权限。 */
export type SummaryRuntimeResolver=(source:Record<string,unknown>)=>string|undefined;
const no={supported:false,reasonCode:'SUMMARY_REQUIRES_ACTIVATION'};
/** Whitelist metadata only. A summary never grants execution or mutation authority. */
export function summaryConversation(value:unknown,runtimeId:string,resolveRuntime?:SummaryRuntimeResolver):M.Conversation {
  const c=record(value),id=text(c.id,'conversationId');
  const ownerRuntime=resolveRuntime?.(c),unavailable=!!resolveRuntime&&!ownerRuntime;
  const capabilities=unavailable?{supported:false,reasonCode:'SUMMARY_SOURCE_RUNTIME_UNAVAILABLE'}:no;
  if(!['primary','group'].includes(String(c.conversationRole))||typeof c.name!=='string')throw new BusinessError('PROTOCOL_ERROR','Invalid sidebar summary');
  const numeric=(n:unknown)=>decimal(n??0);
  const product=typeof c.agentProductId==='string'&&c.agentProductId?c.agentProductId:undefined;
  const positive=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value<=0||typeof value==='string'&&/^-\d+$/.test(value)?0n:BigInt(decimal(value??0));
  const raw=positive(c.lastActivityAt)||positive(c.createdAt),activity=raw>0n&&raw<1000000000000n?raw*1000n:raw;
  return {runtimeId:ownerRuntime??runtimeId,conversationId:id,name:c.name,mode:c.conversationRole==='group'?'group':'single',agentId:typeof c.agentId==='string'?c.agentId:undefined,
    revision:numeric(c.updatedAt),lastActivityAt:activity.toString(),pinned:c.pinned===1,archived:c.archived===1,
    executionState:!unavailable&&['running','idle','error','unknown'].includes(String(c.executionState))?c.executionState as M.Conversation['executionState']:'unknown',availability:unavailable?'unavailable':'unknown',
    presentation:{kind:'standard',visibleInSidebar:true,...(product?{productId:product}:{}),
      ...(typeof c.environmentId==='string'&&c.environmentId?{environmentId:c.environmentId}:{}),...(typeof c.environmentName==='string'&&c.environmentName?{environmentName:c.environmentName}:{}),pinOrder:numeric(c.pinnedOrder),pinnedAt:numeric(c.pinnedAt)},
    capabilities:{send:capabilities,configure:capabilities,members:capabilities}};
}
const scopeIdentity=(scope:Scope)=>sha256Hex(new TextEncoder().encode(canonical(scope)));
const identity=(scope:Scope,req:Query)=>canonical([scopeIdentity(scope),{...req,cursor:undefined}]);
function cursorRead(scope:Scope,req:Query):string|undefined {
  if(!req.cursor)return;
  try{if(req.cursor.length>150000)throw Error();const c=JSON.parse(decodeURIComponent(req.cursor));if(c.v!==1||c.query!==identity(scope,req)||typeof c.next!=='string'||!c.next||c.next.length>32768)throw Error();return c.next;}catch{throw new BusinessError('CURSOR_EXPIRED','Summary cursor scope changed');}
}
const cursorWrite=(scope:Scope,req:Query,next:unknown)=>{
  if(next===undefined||next==='')return null;
  if(typeof next!=='string'||next.length>32768)throw new BusinessError('PROTOCOL_ERROR','Invalid summary cursor');
  return encodeURIComponent(JSON.stringify({v:1,query:identity(scope,req),next}));
};
const groupKey=(runtimeId:string,key:string)=>canonical(['gateway-sidebar-v1',runtimeId,key]);
function rawGroup(runtimeId:string,key:string){try{const k=JSON.parse(key);if(k.length!==3||k[0]!=='gateway-sidebar-v1'||k[1]!==runtimeId||typeof k[2]!=='string'||!k[2]||k[2].length>16384)throw Error();return k[2] as string;}catch{throw new BusinessError('INVALID_ARGUMENT','Sidebar group is outside this Runtime');}}
/** Existing server index: all filters and aggregation precede pagination, no body reads. */
export async function summarySidebar(scope:Scope,kind:'sidebarGroups'|'sidebarRows',req:Query,rpc:RPC,resolveRuntime?:SummaryRuntimeResolver):Promise<M.Page<M.SidebarGroup|M.Conversation>> {
  if(kind==='sidebarGroups')selectGroups(req as M.ConversationGroupQuery);else selectSidebarRows(req as M.SidebarRowsQuery);
  if(req.runtimeId!==scope.runtimeId)throw new BusinessError('INVALID_ARGUMENT','Cold sidebar requires an explicit Runtime');
  const max=kind==='sidebarGroups'?50:100,n=req.limit??(kind==='sidebarGroups'?10:5);
  if(!Number.isSafeInteger(n)||n<1||n>max)throw new BusinessError('INVALID_ARGUMENT','Invalid summary page size');
  if(req.archive&&req.archive!=='active'||req.pin&&req.pin!=='unpinned'&&req.pin!=='pinned')throw new BusinessError('UNSUPPORTED','Unsupported cold sidebar filter');
  if(req.pin==='pinned'){
    if(kind!=='sidebarRows'||(req as M.SidebarRowsQuery).group)throw new BusinessError('UNSUPPORTED','Pinned groups are unsupported');
    return pinned(scope,req as M.SidebarRowsQuery,rpc,resolveRuntime);
  }
  const raw=cursorRead(scope,req),params:Record<string,unknown>={dataScope:'local_root',limit:n,...(raw?{cursor:raw}:{}),...(req.titleQuery?{titleQuery:req.titleQuery}:{})};
  if(kind==='sidebarGroups'){
    const q=req as M.ConversationGroupQuery;
    params.dimension=q.dimension;if(q.groupSearch)params.search=q.groupSearch;if(q.specialLabelMatches)params.labelMatches=q.specialLabelMatches;
  }else{
    const q=req as M.SidebarRowsQuery;
    if(q.order==='pinned')throw new BusinessError('UNSUPPORTED','Pinned ordering requires pinned filter');
    if(q.group){params.dimension=q.group.dimension;params.groupKey=rawGroup(scope.runtimeId,q.group.groupKey);}
  }
  const result=record(await rpc(kind==='sidebarGroups'?'gateway.listSidebarGroups':'gateway.listSidebarConversations',params));
  const values=result[kind==='sidebarGroups'?'groups':'conversations'];
  if(!Array.isArray(values)||values.length>n)throw new BusinessError('PROTOCOL_ERROR','Invalid sidebar index page');
  if(raw&&result.nextCursor===raw)throw new BusinessError('PROTOCOL_ERROR','Summary cursor did not advance');
  const stale=(result.readProjection as {stale?:boolean}|undefined)?.stale===true;
  const items=kind==='sidebarRows'?values.map(v=>summaryConversation(stale?{...record(v),executionState:'unknown'}:v,scope.runtimeId,resolveRuntime)):values.map((value):M.SidebarGroup=>{
    const g=record(value);if(!['computer','agent','group','unknown'].includes(String(g.kind))||typeof g.name!=='string')throw new BusinessError('PROTOCOL_ERROR','Invalid sidebar group');
    const count=Number(decimal(g.count));if(!Number.isSafeInteger(count))throw new BusinessError('PROTOCOL_ERROR','Invalid group count');
    return {groupKey:groupKey(scope.runtimeId,text(g.key,'groupKey')),runtimeId:scope.runtimeId,kind:g.kind as M.SidebarGroup['kind'],displayName:g.name,count,countAccuracy:'exact',lastActivityAt:decimal(g.lastActivityAt),...(typeof g.agentProductId==='string'&&g.agentProductId?{productId:g.agentProductId}:{}),
      ...(g.kind==='computer'&&typeof g.environmentId==='string'&&g.environmentId&&g.environmentId.length<=512?{environmentId:g.environmentId}:{}),
      ...(g.kind==='computer'&&typeof g.environmentType==='string'&&g.environmentType&&g.environmentType.length<=128?{environmentType:g.environmentType}:{})};
  });
  return {items,nextCursor:cursorWrite(scope,req,result.nextCursor)};
}
async function pinned(scope:Scope,req:M.SidebarRowsQuery,rpc:RPC,resolveRuntime?:SummaryRuntimeResolver):Promise<M.Page<M.Conversation>>{
  const rows:M.Conversation[]=[],seen=new Set<string>();let at:number|undefined,id:string|undefined,complete=false;
  for(let i=0;i<10;i++){
    const r=record(await rpc('gateway.listSessions',{pinned:true,archived:false,conversationKind:'standard',dataScope:'local_root',limit:100,...(id?{cursorLastActivityAt:at,cursorConversationId:id}:{})}));
    if(!Array.isArray(r.conversations)||r.conversations.length>100)throw new BusinessError('PROTOCOL_ERROR','Invalid pinned summary page');
    for(const c of r.conversations){const row=summaryConversation((r.readProjection as {stale?:boolean}|undefined)?.stale===true?{...record(c),executionState:'unknown'}:c,scope.runtimeId,resolveRuntime);if(!row.pinned||row.archived||seen.has(row.conversationId))throw new BusinessError('PROTOCOL_ERROR','Pinned page did not advance');seen.add(row.conversationId);const source=record(c);if(conversationPresentation({id:source.id,conversation_kind:source.conversationKind,conversation_role:source.conversationRole,parent_conversation_id:source.parentConversationId,origin_type:source.originType,extra:source.extra},[]).visibleInSidebar)rows.push(row);}
    if(r.conversations.length<100||Number.isSafeInteger(r.total)&&r.total===r.conversations.length){complete=true;break;}
    const last=record(r.conversations.at(-1));at=Number(decimal(last.lastActivityAt));id=text(last.id,'conversationId');
    if(!Number.isSafeInteger(at))throw new BusinessError('PROTOCOL_ERROR','Unsafe summary keyset');
  }
  if(!complete)throw new BusinessError('UNSUPPORTED','Pinned summary sort exceeds 1000-row budget');
  const filtered=rows.filter(r=>!req.titleQuery||r.name.toLowerCase().includes(req.titleQuery.trim().toLowerCase()));
  return page(filtered,req,{...req,cursor:undefined,limit:undefined},scopeIdentity(scope),r=>[...(req.order==='pinned'?[r.presentation!.pinOrder!.padStart(20,'0')]:[]),(18446744073709551615n-BigInt(int64(r.lastActivityAt))).toString().padStart(20,'0'),r.conversationId]);
}

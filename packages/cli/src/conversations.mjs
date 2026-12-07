import {CliError} from './errors.mjs';
/** Thin public Manager commands. SDK owns history binding, mutation identity and persistence. */
export async function archiveConversation({client,context},options){
  const manager=await client.buildConversationManager(context);
  return manager.archiveConversation(context,{runtimeId:options.runtime,conversationId:options.conversation});
}
export function validateHistoryOptions(options){if(options.all&&options.cursor)throw new CliError('INVALID_ARGUMENT','--all starts a new history read; omit --cursor.');}

export async function conversationHistory({client,context},options){
  validateHistoryOptions(options);
  const manager=await client.buildConversationManager(context);
  const query={runtimeId:options.runtime,conversationId:options.conversation};
  const binding=await manager.resolveConversationRead(context,query);
  const request={...query,groupId:binding.groupId,limit:options.limit,...(options.cursor?{cursor:options.cursor}:{})};
  const history=await manager.listConversationHistory(context,request);
  // Keep the complete independent history projection, membership generation and opaque cursor.
  // A read locator never authorizes mutation or selects a new execution Runtime.
  if(!options.all)return {...history,binding};
  const items=[...history.items],ids=new Set(items.map(v=>v.messageId)),cursors=new Set();let next=history.nextCursor,pages=1;
  const check=()=>{if(items.length>1024||Buffer.byteLength(JSON.stringify({...history,items,binding}))>4*1024*1024)throw new CliError('LOCAL_OUTPUT_LIMIT','History exceeds the bounded --all result budget; no partial success is emitted.',{outcome:'unknown'});};
  check();
  while(next!==null){
    if(typeof next!=='string'||!next||cursors.has(next)||pages>=128)throw new CliError('PROTOCOL_ERROR','History continuation did not finish within its bounded read.',{outcome:'unknown'});
    cursors.add(next);const value=await manager.listConversationHistory(context,{...request,cursor:next});pages++;
    if(JSON.stringify(value.projection)!==JSON.stringify(history.projection))throw new CliError('CURSOR_EXPIRED','History projection changed during the original read.',{outcome:'unknown'});
    for(const item of value.items){if(ids.has(item.messageId))throw new CliError('PROTOCOL_ERROR','Duplicate history message across display pages.',{outcome:'unknown'});ids.add(item.messageId);items.push(item);}
    next=value.nextCursor;check();
  }
  return {...history,items,nextCursor:null,binding,historyRead:{all:true,pages,cursorScope:'original Client lifetime'}};
}

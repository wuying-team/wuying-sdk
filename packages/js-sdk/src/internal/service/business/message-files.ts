import type * as M from '../../../model/business';
import { BusinessError, record, text, int64 } from './common';
/** An authorized resource projection. Paths and unrecognized wire fields never escape. */
export function messageFiles(value: unknown, req: M.MessageFilesQuery): M.MessageFilesResult {
 const v=record(value);
 const fail=()=>{throw new BusinessError('PROTOCOL_ERROR','Invalid message files response');};
 if(v.schemaVersion!==1||v.conversationId!==req.conversationId||!Array.isArray(v.messages)||v.messages.length!==req.messages.length) return fail();
 const seen=new Set<string>();
 const messages=v.messages.map((raw:unknown):M.MessageFilesPage=>{
  const p=record(raw),messageId=text(p.messageId,'messageId');
  if(seen.has(messageId)||!req.messages.some(m=>m.messageId===messageId)||!Array.isArray(p.files)||p.files.length>5||p.coverage!=='complete')return fail();seen.add(messageId);
  const refs=new Set<string>();
  const files=p.files.map((raw:unknown):M.MessageCloudFile=>{
   const f=record(raw), refId=text(f.refId,'refId');
   if(refs.has(refId)||!['attachment','artifact'].includes(String(f.sourceKind))||!['ready','unknown','unavailable','pending'].includes(String(f.state))||typeof f.name!=='string'||f.name.length>1024)return fail();refs.add(refId);
   const size=f.size===undefined?undefined:int64(f.size);
   if(size!==undefined&&BigInt(size)<0)return fail();
   const common={refId,sourceKind:f.sourceKind as 'attachment'|'artifact',name:f.name,...(size!==undefined?{size}:{}),...(f.sourceKind==='attachment'?{attachmentId:text(f.attachmentId,'attachmentId')}:{})};
   if(f.state==='ready')return {...common,state:'ready',groupId:text(f.groupId,'groupId'),driveId:text(f.driveId,'driveId'),fileId:text(f.fileId,'fileId'),...(f.regionId?{regionId:text(f.regionId,'regionId')}:{})};
   return {...common,state:f.state as 'unknown'|'unavailable'|'pending',reason:typeof f.reason==='string'?f.reason:'SOURCE_UNAVAILABLE'};
  });
  return {messageId,files,resourceRevision:text(p.resourceRevision,'resourceRevision'),coverage:'complete',...(p.nextCursor?{nextCursor:text(p.nextCursor,'nextCursor')}:{})};
 });
 return {...req,schemaVersion:1,messages};
}

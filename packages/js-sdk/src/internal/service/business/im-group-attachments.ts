import type * as M from '../../../model/business';
import { BusinessError, record, text } from './common';
export interface IMGroupFileRequest extends M.ConversationRef {operationId:string;regionId:string;driveId:string;fileId:string;storageEnvironment?:'online'|'pre'}
export type IMGroupAttachmentResult = M.ConversationRef & {schemaVersion:1;operationId:string} & (
 {state:'not_found'} | {state:'ready';attachmentId:string;name:string;mime:string;size:M.Int64;kind?:'image'|'text'|'file'|'folder'}
);

export function imGroupRequest(req: IMGroupFileRequest) {
  if (req.storageEnvironment !== undefined && req.storageEnvironment !== 'online' && req.storageEnvironment !== 'pre') throw new BusinessError('INVALID_ARGUMENT', 'Invalid storage environment');
  for (const key of ['operationId', 'regionId', 'driveId', 'fileId'] as const) {
    text(req[key], key);
    if (req[key].length > 256 || req[key].trim() !== req[key]) throw new BusinessError('INVALID_ARGUMENT', 'Invalid imGroup coordinate');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.operationId)) throw new BusinessError('INVALID_ARGUMENT', 'operationId must be a UUID');
}
export function attachmentTarget(value: unknown, req: M.ConversationRef): M.ConversationAttachmentTarget {
  const v = record(value);
  if (v.schemaVersion !== 1 || v.conversationId !== req.conversationId || v.state !== 'ready' || v.productType !== 'AIStorage' || v.driveType !== 'imGroup' || (v.storageEnvironment !== undefined && v.storageEnvironment !== 'online' && v.storageEnvironment !== 'pre')) throw new BusinessError('PROTOCOL_ERROR', 'Invalid imGroup target');
  return { ...req, schemaVersion: 1, state: 'ready', productType: 'AIStorage', driveType: 'imGroup', imGroupId: text(v.imGroupId,'imGroupId'), ...(v.storageEnvironment === undefined ? {} : {storageEnvironment: v.storageEnvironment as 'online'|'pre'}), storageConversationId: text(v.storageConversationId,'storageConversationId'), groupPlatform: text(v.groupPlatform,'groupPlatform') };
}
export function imGroupResult(value: unknown, req: IMGroupFileRequest): IMGroupAttachmentResult {
  const v = record(value);
  if (v.schemaVersion !== 1 || v.conversationId !== req.conversationId || v.operationId !== req.operationId) throw new BusinessError('PROTOCOL_ERROR', 'imGroup receipt identity mismatch');
  const base = {runtimeId:req.runtimeId,conversationId:req.conversationId,operationId:req.operationId,schemaVersion:1 as const};
  if (v.state === 'not_found') return {...base,state:'not_found'};
  if (v.state !== 'ready' || !Number.isSafeInteger(v.sizeBytes) || Number(v.sizeBytes) <= 0 || Number(v.sizeBytes) > 10485760) throw new BusinessError('PROTOCOL_ERROR', 'Invalid imGroup receipt');
  if(v.kind!==undefined&&(typeof v.kind!=='string'||!['image','text','file','folder'].includes(v.kind)))throw new BusinessError('PROTOCOL_ERROR','Invalid imGroup attachment kind');
  return {...base,state:'ready',...(v.kind===undefined?{}:{kind:v.kind as 'image'|'text'|'file'|'folder'}),attachmentId:text(v.attachmentId,'attachmentId'),name:text(v.fileName,'fileName'),mime:text(v.mimeType,'mimeType'),size:String(v.sizeBytes)};
}

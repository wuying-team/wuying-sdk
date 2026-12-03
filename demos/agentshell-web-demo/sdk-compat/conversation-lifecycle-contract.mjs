const normalize = String.raw`
function lifecycleReceipt(req:CommandRequest,value:unknown):Record<string,unknown> {
 const r=object(value), source=String(req.params.conversationId), base={runtimeId:req.scope.runtimeId,conversationId:source};
 const id=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(v)?v:undefined;
 if(req.kind==='conversation.delete'){
  if(r.conversationId!==source||r.deleted!==true)throw new BusinessError('PROTOCOL_ERROR','Deletion is not confirmed','unknown');
  return {...base,deleted:true};
 }
 if(req.kind==='conversation.context'){
  if(r.conversation_id!==source||r.schema_version!==1||r.source_mode!==req.params.sourceMode||r.target_mode!==req.params.targetMode)throw new BusinessError('PROTOCOL_ERROR','Context owner mismatch','unknown');
  const data=Object.fromEntries(['schema_version','policy','handoff_id','summary_id','conversation_id','source_mode','target_mode','snapshot','compressed_summary','recent_items','task_facts','artifact_refs','truncation','content_hash','recovery_attachments','recovery','trigger','session_metadata','invocation_context'].filter(k=>r[k]!==undefined).map(k=>[k,r[k]]));
  const encoded=JSON.stringify(data);if(new TextEncoder().encode(encoded).length>1048576)throw new BusinessError('UNSUPPORTED','Context display budget exceeded','unknown');
  return {...base,data:JSON.parse(encoded)};
 }
 const c=object(r.conversation??{}), candidates=[c.id,r.conversationId,r.id].filter(v=>v!==undefined);
 if(!candidates.length||candidates.some(v=>!id(v)||v!==candidates[0]))throw new BusinessError('PROTOCOL_ERROR','Derived Conversation identity mismatch','unknown');
 const target=candidates[0] as string;
 if(req.kind==='conversation.fork'&&target!==req.params.targetConversationId||target===source)throw new BusinessError('PROTOCOL_ERROR','Derived Conversation target mismatch','unknown');
 if(req.kind==='conversation.promote'&&c.conversationRole!==undefined&&c.conversationRole!=='group')throw new BusinessError('PROTOCOL_ERROR','Promoted owner is not a group','unknown');
 return {...base,targetConversationId:target,...(typeof r.created==='boolean'?{created:r.created}:{}),...(typeof r.idempotent==='boolean'?{idempotent:r.idempotent}:{})};
}
`;
const manager = String.raw`
  deleteConversation(ctx:M.Context,req:M.ConversationRef,options?:M.MutationOptions){ref(req);return this.service.command(ctx,req,'conversation.delete',['conversationId'],['conversationId'],d=>{const r=record(d);if(r.deleted!==true)throw new BusinessError('PROTOCOL_ERROR','Deletion receipt is unavailable','unknown');return {...reference(r),deleted:true as const};},options);}
  forkConversation(ctx:M.Context,req:M.ConversationRef & {turnId:string;targetConversationId:string},options?:M.MutationOptions){ref(req,['turnId','targetConversationId'],['turnId','targetConversationId']);text(req.turnId,'turnId');if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.targetConversationId)||req.targetConversationId===req.conversationId)throw new BusinessError('INVALID_ARGUMENT','Invalid fork target');return this.service.command(ctx,req,'conversation.fork',['conversationId','turnId','targetConversationId'],['conversationId','turnId','targetConversationId'],d=>{const r=record(d);if(r.targetConversationId!==req.targetConversationId)throw new BusinessError('PROTOCOL_ERROR','Fork target mismatch','unknown');return {...reference(r),targetConversationId:req.targetConversationId,...(typeof r.created==='boolean'?{created:r.created}:{}),...(typeof r.idempotent==='boolean'?{idempotent:r.idempotent}:{})};},options);}
  promoteConversationToGroup(ctx:M.Context,req:M.ConversationRef,options?:M.MutationOptions){ref(req);return this.service.command(ctx,req,'conversation.promote',['conversationId'],['conversationId'],d=>{const r=record(d);return {...reference(r),targetConversationId:text(r.targetConversationId,'targetConversationId'),...(typeof r.created==='boolean'?{created:r.created}:{}),...(typeof r.idempotent==='boolean'?{idempotent:r.idempotent}:{})};},options);}
  buildConversationContext(ctx:M.Context,req:M.ConversationRef & {sourceMode:'text'|'voice';targetMode:'text'|'voice';trigger?:'session_switch'},options?:M.MutationOptions){ref(req,['sourceMode','targetMode','trigger'],['sourceMode','targetMode']);if(!['text','voice'].includes(req.sourceMode)||!['text','voice'].includes(req.targetMode)||req.trigger!==undefined&&req.trigger!=='session_switch')throw new BusinessError('INVALID_ARGUMENT','Invalid context mode');return this.service.command(ctx,req,'conversation.context',['conversationId','sourceMode','targetMode','trigger'],['conversationId','sourceMode','targetMode'],d=>{const r=record(d);return {...reference(r),data:record(r.data) as Record<string,M.ConversationHistoryJson>};},options);}
`;
export const transforms=[
 {file:'src/index.ts',changes:[{before:"export { ConversationManager } from './manager/conversation-manager';",after:"export { ConversationManager } from './manager/conversation-manager';\nexport type {ConversationDerivation} from './model/business';"}]},
 {file:'src/model/business.ts',changes:[{before:'export interface ConversationManager {',after:`export interface ConversationDerivation extends ConversationRef {readonly targetConversationId:string;readonly created?:boolean;readonly idempotent?:boolean}
export interface ConversationManager {
 deleteConversation(ctx:Context,req:ConversationRef,options?:MutationOptions):Promise<ConversationRef & {deleted:true}>;
 forkConversation(ctx:Context,req:ConversationRef & {turnId:string;targetConversationId:string},options?:MutationOptions):Promise<ConversationDerivation>;
 promoteConversationToGroup(ctx:Context,req:ConversationRef,options?:MutationOptions):Promise<ConversationDerivation>;
 buildConversationContext(ctx:Context,req:ConversationRef & {sourceMode:'text'|'voice';targetMode:'text'|'voice';trigger?:'session_switch'},options?:MutationOptions):Promise<ConversationRef & {data:Record<string,ConversationHistoryJson>}>;`}]},
 {file:'src/internal/service/business/ports.ts',changes:[{before:"export type CommandKind = ",after:"export type CommandKind = 'conversation.delete' | 'conversation.fork' | 'conversation.promote' | 'conversation.context' | "}]},
 {file:'src/internal/service/business/service.ts',changes:[
 {before:"    if(kind==='conversation.create'&&this.integration.groupSync?.created){\n      const receipt=value&&typeof value==='object'?value as Record<string,unknown>:undefined;",after:"    if(['conversation.create','conversation.fork','conversation.promote'].includes(kind)&&this.integration.groupSync?.created){\n      const committed=value&&typeof value==='object'?value as Record<string,unknown>:undefined;\n      const receipt=kind==='conversation.create'?committed:committed&&committed.conversationId===params.conversationId&&typeof committed.targetConversationId==='string'?{runtimeId:committed.runtimeId,conversationId:committed.targetConversationId}:undefined;"},
 {before:"(params.conversationId===undefined||receipt.conversationId===params.conversationId)&&remaining>0",after:"(kind!=='conversation.create'||params.conversationId===undefined||receipt.conversationId===params.conversationId)&&remaining>0"},
 ]},
 {file:'src/manager/conversation-manager.ts',changes:[{before:'  archiveConversation(ctx:',after:manager+'\n  archiveConversation(ctx:'}]},
 {file:'src/internal/integrate/gateway/production-integration.ts',changes:[
 {before:'export class ProductionIntegration',after:normalize+'\nexport class ProductionIntegration'},
 {before:'    const r = object(result), ref =',after:"    if(['conversation.delete','conversation.fork','conversation.promote','conversation.context'].includes(req.kind))return {state:'succeeded',result:lifecycleReceipt(req,result)};\n    const r = object(result), ref ="},
 {before:"      case 'turn.steer':",after:`      case 'conversation.delete': method='gateway.deleteSession';params={conversationId:p.conversationId};break;
      case 'conversation.fork': method='gateway.forkSession';params={conversationId:p.conversationId,turnId:p.turnId,targetConversationId:p.targetConversationId};break;
      case 'conversation.promote': method='gateway.promoteConversationToGroup';params={conversationId:p.conversationId};break;
      case 'conversation.context': method='gateway.buildConversationContext';params={conversationId:p.conversationId,sourceMode:p.sourceMode,targetMode:p.targetMode,...(p.trigger===undefined?{}:{trigger:p.trigger})};break;
      case 'turn.steer':`},
 {before:'    try{this.admit(req.scope,admissionId,needsCatalog,needsModels);}catch(error){return attachmentEffects?',after:`    if(['conversation.delete','conversation.fork','conversation.promote','conversation.context'].includes(req.kind)){
      const advertised=object(await this.rpc(t,'initialize',{protocol:'agui'}));this.target(req.scope);
      if(!Array.isArray(advertised.methods)||advertised.methods.some((m:unknown)=>typeof m!=='string'))return {state:'failed',code:'PROTOCOL_ERROR',failureEffect:'none'};
      if(!advertised.methods.includes(method))return {state:'failed',code:'UNSUPPORTED',failureEffect:'none'};
    }
    try{this.admit(req.scope,admissionId,needsCatalog,needsModels);}catch(error){return attachmentEffects?`},
 {before:'params: { conversationId: p.conversationId, clientMessageId:',after:'params: { conversationId: p.conversationId, ...(req.kind===\'conversation.fork\'?{targetConversationId:p.targetConversationId,turnId:p.turnId}:{}), ...(req.kind===\'conversation.context\'?{sourceMode:p.sourceMode,targetMode:p.targetMode}:{}), clientMessageId:'},
 {before:"['member.add','member.update','member.remove','conversation.rename','conversation.pin','conversation.create','message.send','turn.steer'].includes(recovery.kind)",after:"['conversation.delete','conversation.fork','conversation.promote','conversation.context','member.add','member.update','member.remove','conversation.rename','conversation.pin','conversation.create','message.send','turn.steer'].includes(recovery.kind)"},
 ]},
 {file:'src/internal/storage/business-database.ts',changes:[{before:'correlation?: { memberId?',after:'correlation?: { targetConversationId?:string;sourceMode?:string;targetMode?:string; memberId?'}]},
 {file:'src/internal/service/business/operations.ts',changes:[
 {before:"...(kind==='turn.steer'?{turnId:String(params.turnId)}:{}),",after:"...(kind==='conversation.fork'?{turnId:String(params.turnId),targetConversationId:String(params.targetConversationId)}:{}),...(kind==='conversation.context'?{sourceMode:String(params.sourceMode),targetMode:String(params.targetMode)}:{}),...(kind==='turn.steer'?{turnId:String(params.turnId)}:{}),"},
 {before:"    if(rec.kind==='conversation.create')return {...r};",after:"    if(['conversation.delete','conversation.fork','conversation.promote','conversation.context'].includes(rec.kind))return {...r};\n    if(rec.kind==='conversation.create')return {...r};"},
 ]},
];

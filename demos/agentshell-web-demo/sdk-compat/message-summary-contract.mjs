/** Read-only committed file summaries; no text-to-path inference or artifact writes. */
const decoder = String.raw`
function committedMessageSummary(value:unknown,source:unknown):M.CommittedMessageSummary|undefined {
  let r:unknown=value;
  try {if(typeof r==='string')r=JSON.parse(r);} catch {return;}
  if(!r||typeof r!=='object'||Array.isArray(r))return;
  const summary=r as Record<string,unknown>;
  if(summary.contentRedacted===true)return {artifacts:[],contentRedacted:true};
  if(!Array.isArray(summary.artifacts)||summary.artifacts.length>20)return;
  const clean=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);
  const sourceId=clean(source,256)?source:undefined;
  const artifacts:M.MessageSummaryArtifact[]=[];
  let bytes=0;
  for(const value of summary.artifacts){
    if(!value||typeof value!=='object'||Array.isArray(value))return;
    const a=value as Record<string,unknown>;
    if(!clean(a.path,8192))return;
    const owner=a.source_conversation_id===undefined?sourceId:a.source_conversation_id;
    if(!clean(owner,256))return;
    if(sourceId&&owner!==sourceId)return;
    if(a.preview_path!==undefined&&!clean(a.preview_path,8192)||a.summary!==undefined&&(typeof a.summary!=='string'||a.summary.length>4096)||a.artifact_id!==undefined&&!clean(a.artifact_id,256))return;
    const item:M.MessageSummaryArtifact={path:a.path,sourceConversationId:owner,
      ...(a.preview_path===undefined?{}:{previewPath:a.preview_path as string}),
      ...(a.summary===undefined?{}:{summary:a.summary as string}),
      ...(a.artifact_id===undefined?{}:{artifactId:a.artifact_id as string})};
    bytes+=new TextEncoder().encode(JSON.stringify(item)).length;if(bytes>262144)return;
    artifacts.push(item);
  }
  return {artifacts,...(sourceId?{sourceConversationId:sourceId}:{})};
}
`;
export const transforms = [
  {file:'src/model/business.ts',changes:[
    {before:'export interface Message extends ConversationRef {',after:`export interface MessageSummaryArtifact {
  readonly path:string; readonly sourceConversationId:string; readonly previewPath?:string; readonly summary?:string; readonly artifactId?:string;
}
export interface CommittedMessageSummary {
  readonly artifacts:readonly MessageSummaryArtifact[]; readonly sourceConversationId?:string; readonly contentRedacted?:true;
}
export interface Message extends ConversationRef {
  /** Existing Store summary only. Omission means unavailable, never inferred from prose. */
  readonly committedSummary?:CommittedMessageSummary;`},
  ]},
  {file:'src/index.ts',changes:[
    {before:"export { Client } from './client';",after:"export { Client } from './client';\nexport type { MessageSummaryArtifact, CommittedMessageSummary } from './model/business';"},
  ]},
  {file:'src/internal/service/business/native-projection.ts',changes:[
    {before:'export class NativeProjection implements ProjectionRecipe {',after:decoder+'\nexport class NativeProjection implements ProjectionRecipe {'},
    {before:'        const inputBlocks = userInputBlocks(p, wire);',after:`        const committedSummary=wire.Source==='store'&&p.member_id!=='__user__'&&p.member_id!=='__system__'?committedMessageSummary(p.summary_output_json,p.source_conversation_id):undefined;
        const inputBlocks = userInputBlocks(p, wire);`},
    {before:'view.messages.push({ ...(inputBlocks === undefined ? {} : {inputBlocks}), runtimeId,',after:'view.messages.push({ ...(committedSummary===undefined?{}:{committedSummary}), ...(inputBlocks === undefined ? {} : {inputBlocks}), runtimeId,'},
    {before:"      view.presentations.push(messagePresentation({message,detail:{conversationId:m.source_conversation_id,messageId:message.messageId,turnId:m.turn_id,items},authoritative:false,redacted:(()=>{try{return JSON.parse(m.summary_output_json).contentRedacted===true;}catch{return false;}})()}));",after:`      const presentation=messagePresentation({message,detail:{conversationId:m.source_conversation_id,messageId:message.messageId,turnId:m.turn_id,items},authoritative:false,redacted:(()=>{try{return JSON.parse(m.summary_output_json).contentRedacted===true;}catch{return false;}})()});
      if(presentation.process.coverage.reasonCode==='CONTENT_REDACTED')Object.assign(message,{blocks:[],committedSummary:{artifacts:[],contentRedacted:true}});
      view.presentations.push(presentation);`},
  ]},
  {file:'src/internal/service/business/message-presentation.ts',changes:[
    {before:"const redacted = input.redacted === true || items.some",after:"const redacted = input.redacted === true || message.committedSummary?.contentRedacted === true || items.some"},
    {before:'message: redacted ? { ...message, blocks: [] } : message',after:'message: redacted ? { ...message, blocks: [], committedSummary: {artifacts:[],contentRedacted:true} } : message'},
  ]},
];

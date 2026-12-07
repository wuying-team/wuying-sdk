export const transforms=[
 {file:'src/model/business.ts',changes:[
 {before:'export interface Message extends ConversationRef {',after:'export interface Message extends ConversationRef {\n  /** Exact completed Store user-item messageId for consumed control input; never admission proof. */\n  readonly controlInputMessageId?:string;'},
 {before:'turnId: string; text: string; clientCommandId: string }): Promise<{ state:',after:'turnId: string; text: string; clientCommandId: string; clientMessageId?:string }): Promise<{ state:'},
 ]},
 {file:'src/manager/conversation-manager.ts',changes:[
 {before:"steerTurn(ctx:M.Context, req:M.ConversationRef & {turnId:string;text:string;clientCommandId:string}) { text(req.text,'text');return this.service.command(ctx,req,'turn.steer',['conversationId','turnId','text','clientCommandId'],['conversationId','turnId','text','clientCommandId'],d=>{const r=record(d);return {state:'accepted' as const,turnId:text(r.turnId,'turnId'),messageId:text(r.messageId,'messageId')};},{mutationId:req.clientCommandId}); }",after:"steerTurn(ctx:M.Context, req:M.ConversationRef & {turnId:string;text:string;clientCommandId:string;clientMessageId?:string}) { text(req.text,'text');if(req.clientMessageId!==undefined&&(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(req.clientMessageId)))throw new BusinessError('INVALID_ARGUMENT','Invalid steer message identity');return this.service.command(ctx,req,'turn.steer',['conversationId','turnId','text','clientCommandId','clientMessageId'],['conversationId','turnId','text','clientCommandId'],d=>{const r=record(d);if(r.turnId!==req.turnId||req.clientMessageId!==undefined&&r.messageId!==req.clientMessageId)throw new BusinessError('PROTOCOL_ERROR','Steer receipt identity mismatch','unknown');return {state:'accepted' as const,turnId:text(r.turnId,'turnId'),messageId:text(r.messageId,'messageId')};},{mutationId:req.clientCommandId}); }"},
 ]},
 {file:'src/internal/integrate/gateway/production-integration.ts',changes:[
 {before:'prompt:p.text,messageId:req.key};break;',after:'prompt:p.text,messageId:p.clientMessageId??req.key};break;'},
 {before:'if(req.kind===\'turn.steer\') { if(typeof r.turnId!==\'string\'||typeof r.messageId!==\'string\')',after:"if(req.kind==='turn.steer') { if(r.accepted!==true||r.turnId!==req.params.turnId||req.params.clientMessageId!==undefined&&r.messageId!==req.params.clientMessageId||typeof r.turnId!=='string'||typeof r.messageId!=='string')"},
 {before:'clientMessageId: p.clientMessageId, memberId:',after:'clientMessageId: p.clientMessageId, ...(req.kind===\'turn.steer\'?{turnId:p.turnId}:{}), memberId:'},
 ]},
 {file:'src/internal/service/business/operations.ts',changes:[
 {before:"...(kind==='turn.steer'?{turnId:String(params.turnId)}:{})",after:"...(kind==='turn.steer'?{turnId:String(params.turnId),...(params.clientMessageId===undefined?{}:{clientMessageId:String(params.clientMessageId)})}:{})"},
 {before:"r.turnId!==rec.correlation?.turnId||typeof r.messageId!=='string'",after:"r.turnId!==rec.correlation?.turnId||rec.correlation?.clientMessageId!==undefined&&r.messageId!==rec.correlation.clientMessageId||typeof r.messageId!=='string'"},
 ]},
 {file:'src/internal/service/business/native-projection.ts',changes:[
 {before:'        const inputBlocks = userInputBlocks(p, wire);',after:`        const inputBlocks = userInputBlocks(p, wire);
        let controlInputMessageId:string|undefined;
        if(inputBlocks!==undefined&&p.start_item_id===p.end_item_id){
          const source=(itemsByTurn.get(identity(p.source_conversation_id,p.turn_id))??[]).find(x=>x.wire.Source==='store'&&x.p.msg_id===p.start_item_id&&String(x.p.root_conversation_id||x.wire.RootConversationID||x.p.conversation_id)===p.conversation_id&&x.p.kind==='user_message'&&x.p.status==='completed');
          if(source){try{const data=typeof source.p.data_json==='string'?JSON.parse(source.p.data_json):source.p.data_json;const id=data?.messageId;if(typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(id))controlInputMessageId=id;}catch{}}
        }`},
 {before:'view.messages.push({ ...(committedSummary===undefined?',after:'view.messages.push({ ...(controlInputMessageId?{controlInputMessageId}:{}), ...(committedSummary===undefined?'},
 ]},
];

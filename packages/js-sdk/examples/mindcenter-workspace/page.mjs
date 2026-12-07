import { Client } from '../../dist-browser/index.mjs';
const $ = id => document.getElementById(id);
let client, agentsAPI, conversationsAPI, runtimeId, selected, agents = [], conversations = [], messages = [], members = [], config;
let messageNodes = new Map();
let generation = 0, viewGeneration = 0, busy = false, sending = false, uncertain = false, stream, sessionAbort, runtimeSubscriptions = [], conversationSubscriptions = [], conversationCursor, messageCursor, directorySubscription;
const logs = [];
let conversationProjection;
// Opt-in, current-conversation diagnostics. Payload previews are bounded so
// inspecting a busy stream does not itself make the Demo noticeably slower.
const debugStream = new URL(location.href).searchParams.get('debugStream') === '1';
let traceReports = 0;
const traceLast = new Map(), traceSkipped = new Map(), traceSignature = new Map();
function preview(value) {
 let raw;
 try { raw = typeof value === 'string' ? value : JSON.stringify(value); } catch { raw = '[unserializable]'; }
 if (raw.length <= 2400) return raw;
 return raw.slice(0, 1200) + ` … [${raw.length - 2400} chars omitted] … ` + raw.slice(-1200);
}
function traceStream(stage, data) {
 if (!debugStream || traceReports >= 240) return;
 const now = Date.now();
 const record = stage === 'im.delivery' ? data : stage === 'im.history' ? data?.record : undefined;
 const envelope = record?.data;
 const rows = Array.isArray(envelope?.rows) ? envelope.rows : envelope?.row ? [envelope.row] : [];
 const outbox = rows.slice(-3).map(row => ({ id: row.ID, source: row.Source, dataType: row.DataType, entityKey: row.EntityKey, payload: preview(row.Payload) }));
 const snapshot = stage === 'sdk.messages.snapshot' ? { count: data?.items?.length, messages: (data?.items || []).slice(-3).map(m => ({ messageId: m.messageId, state: m.state, blocks: (m.blocks || []).map(b => ({ kind: b.kind, text: b.kind === 'text' ? preview(b.text) : undefined })) })) } : undefined;
 const rendered = stage === 'ui.messages.rendered' ? { count: data?.messageCount, messages: (data?.rendered || []).slice(-3).map(m => ({ messageId: m.messageId, text: preview(m.text) })) } : undefined;
 const detail = record ? { groupId: data?.groupId, seq: record.seq, messageId: record.messageId, envelopeType: envelope?.type, outboxRows: rows.length, outbox: outbox.length ? outbox : preview(envelope) }
  : snapshot || rendered || { value: preview(data) };
 const signature = JSON.stringify(detail);
 if (traceSignature.get(stage) === signature) return;
 const highVolume = stage === 'im.delivery' || stage === 'im.history' || stage === 'sdk.messages.snapshot' || stage === 'ui.messages.rendered';
 if (highVolume && now - (traceLast.get(stage) || 0) < 1000) { traceSkipped.set(stage, (traceSkipped.get(stage) || 0) + 1); return; }
 const skipped = traceSkipped.get(stage) || 0;
 traceSkipped.set(stage, 0);traceLast.set(stage, now);traceSignature.set(stage, signature);traceReports++;
 console.log('[mindcenter.stream]', JSON.stringify({ at: new Date(now).toISOString(), stage, conversationId: selected?.conversationId, skippedSinceLast: skipped, ...detail }));
}
if (debugStream) {
 const firstTextSeen = new Set();
 const NativeWebSocket = window.WebSocket;
 window.WebSocket = class extends NativeWebSocket {
  constructor(url, protocols) {
   super(...(protocols === undefined ? [url] : [url, protocols]));
   if (!String(url).includes('/agmsg/v1/ws')) return;
   this.addEventListener('message', event => {
    if (!selected || typeof event.data !== 'string') return;
    let frame;
    try { frame = JSON.parse(event.data); } catch { traceStream('im.frame.invalid_json', { bytes: event.data.length }); return; }
    if (frame.t === 'delivery') {
     if (frame.data?.rootConversationId === selected.conversationId) {
      traceStream('im.delivery', frame);
      const rows = frame.data.rows || (frame.data.row ? [frame.data.row] : []);
      for (const row of rows) {
       if (row.Source !== 'hub' || row.DataType !== 'hub_frame') continue;
       let p; try { p = JSON.parse(row.Payload); } catch { continue; }
       const key = JSON.stringify([selected.conversationId,p.run_id,p.message_id]);
       if (p.visibility === 'public' && p.frame_type === 'TEXT_MESSAGE_CONTENT' && !firstTextSeen.has(key) && firstTextSeen.size < 100) {
        firstTextSeen.add(key);
        traceStream('im.hub.first_text', {runId:p.run_id,messageId:p.message_id,sequence:p.sequence,seq:frame.seq});
       }
      }
     }
     else if (!frame.data?.rootConversationId) traceStream('im.delivery.unscoped', { groupId: frame.groupId, seq: frame.seq, deliveryClass: frame.deliveryClass, type: frame.data?.type });
    } else if (frame.t === 'history_page') {
     for (const record of frame.records || []) {
      if (record.data?.rootConversationId === selected.conversationId) traceStream('im.history', { groupId: frame.groupId, record });
     }
    } else if (frame.t === 'error') {
     traceStream('im.error', { code: frame.code, message: frame.message, groupId: frame.groupId, frameId: frame.frameId });
    }
   });
  }
 };
 console.info('[mindcenter.stream] 当前会话明细已开启：每阶段最多每秒一条、总计240条，内容预览最多2400字符；关闭 debugStream 参数即可停止。');
}
const errorText = { CONFLICT: '操作与当前业务版本冲突，请刷新后重试。', UNAUTHENTICATED: '登录态无效或已过期，请重新登录后连接。', SYNC_NOT_READY: '所选设备暂时无法连接或同步未就绪。设备仍保留在列表中，可稍后重试或切换。', RUNTIME_OFFLINE: '当前没有已连接中继的本地 Gateway，请确认 AG 已启动。', UNSUPPORTED: '当前 Gateway 接口尚不支持这项操作。', FORBIDDEN: '当前账号没有访问权限，请重新连接。', OUTCOME_UNKNOWN: '结果暂未确认，请等待同步更新后核对，避免重复提交。', CANCELLED: '本次等待已结束。', TIMEOUT: '等待超时，请检查连接后重试查询。', PROTOCOL_ERROR: '收到的数据不符合接口约定，请查看诊断记录。', BUSINESS_REJECTED: 'Gateway 未接受本次操作，请检查 Agent 状态或输入。', STORAGE_UNAVAILABLE: '本地存储不可用，请检查浏览器存储权限。' };
function show(message = '') { $('notice').textContent = message; $('notice').hidden = !message; }
function log(kind, code = '') { logs.push(`${new Date().toLocaleTimeString()} ${kind}${code ? ' · ' + code : ''}`); if (logs.length > 80) logs.shift(); $('events').textContent = logs.join('\n'); }
function error(e) { const code = Object.hasOwn(errorText, e?.code) ? e.code : 'REQUEST_FAILED'; traceStream('sdk.error',{code,message:e?.message}); log('请求未完成', code); if (e?.outcome === 'unknown') uncertain = true; if(code==='FORBIDDEN'){void disconnect();}if(runtimeId&&!selected&&['SYNC_NOT_READY','UNSUPPORTED','PROTOCOL_ERROR'].includes(code)){state('AG 连接未完成','error');$('sync').textContent='连接未完成，可重试或切换设备';$('agents').replaceChildren(element('p','Agent 目录尚未加载','empty small'));} const text = errorText[code] || '请求未完成，请检查连接。'; show(text); return text; }
function state(label, mode = '') { $('status').textContent = label; $('status').dataset.state = mode; }
function projection(p) { $('sync').textContent = `${({ ready:'已连接',stale:'连接待恢复',initializing:'同步中',resyncing:'恢复中',unavailable:'不可用' })[p.phase]} · ${p.coverage === 'complete' ? '完整历史' : '部分历史'}`; state(({ready:'AG 已连接',stale:'消息同步待恢复',initializing:'消息同步中',resyncing:'消息恢复中',unavailable:'消息同步不可用'})[p.phase],p.phase==='ready'?'ready':p.phase==='stale'||p.phase==='unavailable'?'error':''); }
function controls() {
 const connected = !!client && !!runtimeId, active = connected && !!selected;
 $('disconnect').hidden = !client; $('login-open').hidden = !!client; $('refresh').disabled = !client || busy;
 $('runtime').disabled = !client || busy; $('archive-filter').disabled = !client || busy;
 $('create-open').disabled = !connected || busy || uncertain || !agents.some(a => a.capabilities.group.supported);
 $('create-submit').disabled = busy; $('rename').disabled = !active || busy || uncertain; $('archive').disabled = true; $('archive').title='归档操作尚未接入当前中继合同'; $('archive').textContent = selected?.archived ? '恢复' : '归档';
 $('prompt').disabled = !active || !selected.capabilities.send.supported || uncertain;
 $('send').disabled = $('prompt').disabled || busy || sending || !$('prompt').value.trim();
 $('stop').hidden = !stream || !sending; $('stop').disabled = busy;
 $('member-agent').disabled = !active || !selected.capabilities.members.supported; $('member-add').disabled = $('member-agent').disabled || busy;
 $('model').disabled = !active || !selected.capabilities.configure.supported || !config?.writeVersion; $('permission').disabled = $('model').disabled; $('config-save').disabled = $('model').disabled || busy;
 $('send-hint').textContent = uncertain ? '结果待确认，请核对同步数据后重新连接' : sending ? 'Agent 正在处理…' : active ? 'Enter 发送 · Shift+Enter 换行' : '选择或创建会话后开始';
 $('settings-empty').hidden = active;
}
async function run(work) { if (busy) return; const g = generation; busy = true; controls(); try { await work(); } catch(e) { if (g === generation) error(e); } finally { if (g === generation) { busy = false; controls(); } } }
function element(tag, text, className) { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el; }
function showConversationId(conversation) { const label=$('conversation-id'); label.textContent=conversation ? `AG 会话 ID：${conversation.conversationId}` : ''; label.hidden=!conversation; }
function clearSubs(list) { for (const sub of list.splice(0)) sub.unsubscribe(); }
async function subscribe(make, list, g, v) { const subscription = await make(); if (g !== generation || (v !== undefined && v !== viewGeneration)) subscription.unsubscribe(); else list.push(subscription); }
function observer(g, v, render, capture) { return { onSnapshot: snapshot => { if (g === generation && (v === undefined || v === viewGeneration)) { projection(snapshot.projection); capture?.(snapshot.projection); render(snapshot.data); controls(); } }, onError: e => { if (g === generation && (v === undefined || v === viewGeneration)) error(e); } }; }
function option(select, value, name) { const o = element('option', name); o.value = value; select.append(o); }
function renderRuntimes(rows){const counts=new Map();for(const r of rows)counts.set(r.name,(counts.get(r.name)||0)+1);const current=$('runtime').value;$('runtime').replaceChildren();option($('runtime'),'','请选择运行环境');for(const r of rows)option($('runtime'),r.runtimeId,`${r.name}${counts.get(r.name)>1?' ('+r.runtimeId+')':''} · ${{online:'在线',offline:'离线',unknown:'状态未知'}[r.state]}`);if(rows.some(r=>r.runtimeId===current))$('runtime').value=current;}
function agentOptions(id, blank = false, groupOnly = false) { const previous=$(id).value; $(id).replaceChildren(); if(blank) option($(id), '', '选择 Agent'); for(const a of agents.filter(a=>groupOnly?a.capabilities.group.supported:a.enabled && a.availability==='available')) option($(id), a.agentId, a.name); if([...$(id).options].some(o=>o.value===previous))$(id).value=previous; }
function renderAgents(data) { agents=data; $('agents').replaceChildren(); $('agent-count').textContent=String(data.length); for(const a of data){const row=element('button',undefined,'row');row.append(element('strong',a.name),element('small',a.availability==='available'?(a.capabilities.group.supported?'可建群':'可用 · 暂不能建群'):'不可用'));row.disabled=!a.capabilities.group.supported;row.onclick=()=>openCreate(a.agentId);$('agents').append(row)}if(!data.length)$('agents').append(element('p','当前没有 Agent','empty small'));agentOptions('new-agent',false,true);agentOptions('member-agent',true); }
const conversationIdentity=c=>JSON.stringify([c.runtimeId,c.conversationId]);
const conversationQuery=()=>({...($('conversation-source').value==='current'&&runtimeId?{runtimeId}:{}),archive:$('archive-filter').value,search:$('conversation-search').value,limit:50});
function renderConversations(page, more=false) { conversations=more?[...new Map([...conversations,...page.items].map(c=>[conversationIdentity(c),c])).values()]:page.items;conversationCursor=page.nextCursor;$('conversations-more').hidden=!conversationCursor;$('conversations').replaceChildren();for(const c of conversations){const b=element('button',undefined,'row'+(selected&&conversationIdentity(c)===conversationIdentity(selected)?' active':''));b.append(element('strong',c.name||'未命名会话'),element('small',`${c.mode==='group'?'群聊':'单 Agent'} · ${c.runtimeId}`));b.onclick=()=>run(()=>selectConversation(c));$('conversations').append(b)}if(!conversations.length)$('conversations').append(element('p','尚未收到该设备的会话同步数据','empty small'));const current=conversations.find(c=>selected&&conversationIdentity(c)===conversationIdentity(selected));if(!current&&selected&&!more&&!conversationCursor){const old=selected;void conversationsAPI.getConversation({}, {runtimeId:old.runtimeId,conversationId:old.conversationId}).then(s=>{if(selected===old&&!s.data){clearConversation();controls()}}).catch(()=>{})}if(current){selected=current;$('conversation-title').textContent=current.name||'未命名会话';showConversationId(current)} }
function messageNode(m) {
 const human = m.sender.actor.kind === 'user' || m.sender.memberId === '__user__';
 const wrapper = element('article', undefined, 'message' + (human ? ' user' : ''));
 const label = element('div', undefined, 'message-label');
 label.append(element('span', m.sender.displayName || (human ? '用户' : 'Agent')));
 const detail = element('button', '详情');
 detail.onclick = () => run(async () => {
  const ref = { runtimeId, conversationId: selected.conversationId, messageId: m.messageId };
  const g = generation, v = viewGeneration;
  const data = await conversationsAPI.getMessageDetail({}, ref);
  if (g !== generation || v !== viewGeneration) return;
  $('message-detail').textContent = JSON.stringify(data.data, null, 2);
  $('detail-dialog').showModal();
 });
 label.append(detail);
 wrapper.append(label);
 const bubble = element('div', undefined, 'bubble');
 for (const block of m.blocks) {
  if (block.kind === 'text') bubble.append(element('div', block.text));
  else bubble.append(element('div', block.kind === 'tool' ? `工具：${block.name} · ${block.status}` : block.kind === 'attachment' ? `附件：${block.name}` : '其他内容（可查看详情）', 'block-label'));
 }
 if (!m.blocks.length) bubble.append(element('span', m.state === 'streaming' ? '正在生成…' : '暂无文本内容'));
 wrapper.append(bubble);
 return wrapper;
}
function drawMessages(page, older = false) {
 const container = $('messages');
 const nearEnd = container.scrollHeight - container.scrollTop - container.clientHeight < 100;
 messages = older ? [...new Map([...page.items, ...messages].map(m => [m.messageId, m])).values()] : page.items;
 messageCursor = page.nextCursor;
 $('messages-more').hidden = !messageCursor;
 if (!messages.length) {
  messageNodes.clear();
  if (container.childElementCount !== 1 || !container.firstElementChild.classList.contains('empty')) container.replaceChildren(element('p', '还没有收到消息，发送一条开始对话。', 'empty'));
  return;
 }
 const next = new Map();
 for (let index = 0; index < messages.length; index++) {
  const m = messages[index];
  const signature = JSON.stringify([m.sender, m.state, m.blocks]);
  const previous = messageNodes.get(m.messageId);
  const node = previous?.signature === signature ? previous.node : messageNode(m);
  next.set(m.messageId, { signature, node });
  if (container.children[index] !== node) container.insertBefore(node, container.children[index] || null);
 }
 while (container.children.length > messages.length) container.lastElementChild.remove();
 messageNodes = next;
 if (nearEnd || !older) container.scrollTop = container.scrollHeight;
}
function clearConversation(){viewGeneration++;sessionAbort?.abort();sessionAbort=new AbortController();clearSubs(conversationSubscriptions);selected=undefined;stream=undefined;sending=false;messages=[];messageNodes.clear();members=[];config=undefined;$('messages').replaceChildren(element('p','选择会话或新建一个会话','empty'));$('members').replaceChildren();$('model').replaceChildren();option($('model'),'','使用默认模型');$('prompt').value='';$('conversation-title').textContent='选择会话';$('conversation-meta').textContent='';showConversationId();$('config-status').textContent='';$('interactions').replaceChildren(element('p','交互审批尚未接入当前中继','empty small'));$('messages-more').hidden=true;controls()}
async function selectRuntime(id){clearSubs(runtimeSubscriptions);clearConversation();runtimeId=id;conversationProjection=undefined;$('storage-diagnostics').textContent='请重新生成诊断';renderAgents([]);$('sync').textContent=id?'正在连接所选设备':'请选择设备';state(id?'正在连接 AG':'目录已加载');conversations=[];renderConversations({items:[],nextCursor:null});const g=generation,v=viewGeneration;try{await subscribe(()=>conversationsAPI.subscribeConversations({}, conversationQuery(),observer(g,undefined,data=>{if(runtimeId===id)renderConversations(data)},p=>{if(runtimeId===id)conversationProjection=p})),runtimeSubscriptions,g);if(!id){controls();return}const ref={runtimeId:id};await subscribe(()=>agentsAPI.subscribeAgents({},ref,observer(g,undefined,data=>{if(runtimeId===id)renderAgents(data)})),runtimeSubscriptions,g);if(g!==generation||v!==viewGeneration)return;show('已连接所选 AG；消息同步状态见左侧栏，设备在线状态仍由 IM 状态接口提供。');controls()}catch(e){if(g===generation&&v===viewGeneration){state('AG 连接未完成','error');$('sync').textContent='连接未完成，可重试或切换设备';$('agents').replaceChildren(element('p','Agent 目录尚未加载','empty small'));}throw e}}
async function selectConversation(c){if(runtimeId!==c.runtimeId){$('runtime').value=c.runtimeId;await selectRuntime(c.runtimeId)}clearConversation();selected=c;const g=generation,v=viewGeneration,ref={runtimeId,conversationId:c.conversationId};$('conversation-title').textContent=c.name||'未命名会话';$('conversation-meta').textContent=c.mode==='group'?'群聊 · 实时订阅':'单 Agent 会话';showConversationId(c);await subscribe(()=>conversationsAPI.subscribeMessages({signal:sessionAbort.signal},{...ref,limit:50},observer(g,v,data=>{traceStream('sdk.messages.snapshot',data);drawMessages(data);traceStream('ui.messages.rendered',{messageCount:messages.length,rendered:[...$('messages').querySelectorAll('article.message')].map((node,index)=>({messageId:messages[index]?.messageId,text:node.querySelector('.bubble')?.textContent||''}))})})),conversationSubscriptions,g,v);await subscribe(()=>conversationsAPI.subscribeMembers({signal:sessionAbort.signal},ref,observer(g,v,renderMembers)),conversationSubscriptions,g,v);const agentId=c.agentId||members.find(m=>m.role==='coordinator'&&m.actor.kind==='agent')?.actor.agentId;if(agentId){try{const snapshot=await agentsAPI.listAgentModels({}, {runtimeId,agentId});if(g===generation&&v===viewGeneration)renderModels(snapshot.data)}catch(e){if(g===generation&&v===viewGeneration)log('模型目录未就绪',e.code)}}try{const snapshot=await conversationsAPI.getConversationConfig({},ref);if(g===generation&&v===viewGeneration){config=snapshot.data;$('config-status').textContent=config.application;$('permission').value=config.desired.permissionPreset||'';$('model').value=config.desired.modelId||''}}catch(e){if(g===generation&&v===viewGeneration)log('会话配置未就绪',e.code)}if(c.capabilities.configure.supported){await subscribe(()=>conversationsAPI.subscribeConversationConfig({signal:sessionAbort.signal},ref,observer(g,v,d=>{config=d;$('config-status').textContent=d.application;$('permission').value=d.desired.permissionPreset||'';$('model').value=d.desired.modelId||''})),conversationSubscriptions,g,v)}renderConversations({items:conversations,nextCursor:conversationCursor});controls()}
function renderModels(models){const previous=$('model').value;$('model').replaceChildren();option($('model'),'','使用默认模型');for(const m of models)option($('model'),m.modelId,`${m.name}${m.available?'':'（不可用）'}`);if([...$('model').options].some(o=>o.value===previous))$('model').value=previous}
function renderMembers(data){members=data;$('members').replaceChildren();for(const m of data){const row=element('div',undefined,'member');row.append(element('span',m.displayName),element('small',m.role==='coordinator'?'协调 Agent':'成员'));if(m.writeVersion&&selected?.capabilities.members.supported){const remove=element('button','移除');remove.onclick=()=>run(()=>conversationsAPI.removeMember({}, {runtimeId,conversationId:selected.conversationId,memberId:m.memberId,expectedVersion:m.writeVersion}));row.append(remove)}$('members').append(row)}if(!data.length)$('members').append(element('p','成员数据等待同步','empty small'))}
function openCreate(agentId){if(busy||uncertain||!client)return;agentOptions('new-agent',false,true);if(agentId)$('new-agent').value=agentId;$('new-name').value='';$('create-dialog').showModal()}
async function disconnect(){conversationProjection=undefined;$('storage-diagnostics').textContent='已退出连接，诊断已清除';generation++;directorySubscription?.unsubscribe();directorySubscription=undefined;busy=false;clearSubs(runtimeSubscriptions);clearConversation();const old=client;client=undefined;runtimeId=undefined;agents=[];conversations=[];uncertain=false;$('message-detail').textContent='';for(const id of ['create-dialog','detail-dialog'])$(id).close();$('runtime').replaceChildren();option($('runtime'),'','连接后选择');renderAgents([]);renderConversations({items:[],nextCursor:null});state('未连接');$('sync').textContent='等待连接';controls();await old?.close()}
$('login-open').onclick=()=>$('login-dialog').showModal();
for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>$(button.dataset.close).close();
$('login-mode').onchange=()=>{const mode=$('login-mode').value;$('desktop-info').hidden=mode!=='desktop';$('login-fields').hidden=mode!=='login';$('code-fields').hidden=mode!=='code'};
$('login-form').onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;$('connect').disabled=true;$('login-error').textContent='';let options;const g=++generation;try{const mode=$('login-mode').value;if(mode==='desktop'){const r=await fetch('./api/local-login',{method:'POST',headers:{'X-Demo-Request':'local-login'}});if(!r.ok)throw{code:'UNAUTHENTICATED'};options=await r.json()}else options=mode==='code'?{authCode:$('auth-code').value}:{loginToken:$('login-token').value,sessionId:$('session-id').value,endUserId:$('user-id').value};client=Client.create(options,{clientId:$('client-id').value});options=undefined;for(const id of ['auth-code','login-token','session-id','user-id'])$(id).value='';[agentsAPI,conversationsAPI]=await Promise.all([client.buildAgentManager({}),client.buildConversationManager({})]);state('正在连接');const runtimeAPI=await client.buildRuntimeManager({});const result=await runtimeAPI.listRuntimes({timeout:60000});if(g!==generation)return;renderRuntimes(result);const subscription=await runtimeAPI.subscribeRuntimes({}, {onSnapshot:s=>{if(g===generation)renderRuntimes(s.data)},onError:e=>{if(g===generation)error(e)}});if(g!==generation){subscription.unsubscribe();return}directorySubscription=subscription;state('目录已加载','ready');$('login-dialog').close();show(result.length?'设备目录已加载，请选择运行环境。在线状态接口待接入，当前统一显示状态未知。':'当前账号的设备目录为空。');log('设备目录已加载');await selectRuntime('')}catch(e){if(g===generation){$('login-error').textContent=error(e);state('连接未完成','error');await client?.close();client=undefined}}finally{if(g===generation){busy=false;$('connect').disabled=false;controls()}}};
$('disconnect').onclick=()=>disconnect();$('refresh').onclick=()=>run(()=>selectRuntime(runtimeId));$('runtime').onchange=()=>run(()=>selectRuntime($('runtime').value));$('archive-filter').onchange=()=>run(()=>selectRuntime(runtimeId));$('create-open').onclick=()=>openCreate();
$('create-form').onsubmit=e=>{e.preventDefault();run(async()=>{const g=generation,agentId=$('new-agent').value,mode=$('new-mode').value;const request={runtimeId,name:$('new-name').value,...(mode==='group'?{mode,coordinatorAgentId:agentId,members:[{agentId}]}:{mode,agentId})};const ref=await conversationsAPI.createConversation({},request);if(g!==generation)return;$('create-dialog').close();show('会话已创建，等待同步显示。');const snapshot=await conversationsAPI.getConversation({},ref);if(g===generation&&snapshot.data)await selectConversation(snapshot.data);log('会话已创建')})};
$('rename').onclick=()=>{const name=prompt('会话名称',selected?.name);if(name?.trim())run(()=>conversationsAPI.renameConversation({}, {runtimeId,conversationId:selected.conversationId,name:name.trim()}))};
$('archive').onclick=()=>run(()=>conversationsAPI[selected.archived?'unarchiveConversation':'archiveConversation']({}, {runtimeId,conversationId:selected.conversationId}));
$('conversations-more').onclick=()=>run(async()=>{const g=generation,v=viewGeneration;const r=await conversationsAPI.listConversations({}, {...conversationQuery(),cursor:conversationCursor});if(g===generation&&v===viewGeneration)renderConversations(r.data,true)});
$('messages-more').onclick=()=>run(async()=>{const g=generation,v=viewGeneration;const r=await conversationsAPI.listMessages({}, {runtimeId,conversationId:selected.conversationId,limit:50,cursor:messageCursor});if(g===generation&&v===viewGeneration)drawMessages(r.data,true)});
$('prompt').oninput=controls;$('prompt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!$('send').disabled)$('composer').requestSubmit()}};
$('composer').onsubmit=async e=>{e.preventDefault();if($('send').disabled)return;const g=generation,v=viewGeneration;const text=$('prompt').value;stream=conversationsAPI.sendMessageStream({signal:sessionAbort.signal,timeout:600000},{runtimeId,conversationId:selected.conversationId,text});const current=stream;sending=true;controls();void current.result.catch(()=>{});try{const pump=(async()=>{for await(const chunk of current){traceStream('sdk.stream.chunk',chunk);if(g!==generation||v!==viewGeneration)return;if(chunk.kind==='turn')log('执行状态',chunk.turn.state)}})();void pump.catch(()=>{});const accepted=await current.accepted;traceStream('sdk.stream.accepted',accepted);if(g===generation&&v===viewGeneration){$('prompt').value='';log('消息已受理')}const [result]=await Promise.all([current.result,pump]);traceStream('sdk.stream.result',result);if(g===generation&&v===viewGeneration)log('回复完成')}catch(e){traceStream('sdk.stream.error',{code:e?.code,message:e?.message});if(g===generation&&v===viewGeneration)error(e)}finally{if(g===generation&&v===viewGeneration){sending=false;stream=undefined;controls()}}};
$('stop').onclick=()=>run(async()=>{await stream?.cancel({});show('已提交停止请求，等待执行状态确认。')});
$('member-form').onsubmit=e=>{e.preventDefault();run(()=>conversationsAPI.addMember({}, {runtimeId,conversationId:selected.conversationId,agentId:$('member-agent').value}))};
$('config-form').onsubmit=e=>{e.preventDefault();run(()=>conversationsAPI.updateConversationConfig({}, {runtimeId,conversationId:selected.conversationId,expectedVersion:config.writeVersion,config:{...($('model').value?{modelId:$('model').value}:{}),...($('permission').value?{permissionPreset:$('permission').value}:{})}}))};
window.addEventListener('pagehide',()=>{void disconnect()});controls();

// Demo-only inspection: no SDK private objects, transport requests or persistent writes.
async function readConversationStorage(factory = indexedDB) {
 const name = 'wuying-mindcenter-v2';
 if (!factory.databases) throw Error('当前浏览器不支持安全检查已有数据库');
 return new Promise((resolve, reject) => {
  let db, tx, finished = false;
  const end = (error, value) => { if(finished)return;finished=true;clearTimeout(timer);if(error&&tx){try{tx.abort()}catch{}}db?.close();error?reject(error):resolve(value); };
  const timer = setTimeout(()=>end(Error('本地诊断读取超时')),5000);
  void factory.databases().then(databases=>{
  if(finished)return;
  if(!databases.some(db=>db.name===name)){end(null,{absent:true});return}
  const opening = factory.open(name);
  opening.onupgradeneeded = () => opening.transaction.abort(); // Never create/migrate a database.
  opening.onerror = () => end(Error('无法打开已有数据库'));
  opening.onblocked = () => end(Error('数据库连接被阻塞'));
  opening.onsuccess = () => {
   db=opening.result;if(finished){db.close();return}db.onversionchange=()=>db.close();
   if(!db.objectStoreNames.contains('conversations')||!db.objectStoreNames.contains('meta')){end(Error('当前库尚无 conversations/meta 表，请检查 SDK 版本'));return}
   tx=db.transaction(['conversations','meta'],'readonly');const rows=[], metas=[];
   let truncated=false;
   const scan=(store,output,limit,map)=>{
    const request=tx.objectStore(store).openCursor();
    request.onsuccess=()=>{if(finished)return;const c=request.result;if(!c)return;if(output.length>=limit){truncated=true;return}output.push(map(c.value));c.continue()};
   };
   scan('conversations',rows,5000,r=>({id:r.conversation_id,role:r.conversation_role,archived:r.archived,deleted:r.deleted_at,op:r.op,
    partition:r._sync?.partition,sourcePartition:r._sync?.sourcePartition,syncDeleted:r._sync?.deleted,root:r.root_conversation_id,source:r.source_conversation_id,
    presentation:r.presentation_conversation_id,wireRoot:r._sync?.wire?.RootConversationID}));
   scan('meta',metas,1000,m=>({id:m.id,generation:m.generation,commit:m.commit,streams:m.streams,snapshot:!!m.snapshot}));
   tx.oncomplete=()=>end(null,{rows,metas,truncated});
   tx.onabort=()=>end(Error('诊断只读事务失败'));
   tx.onerror=()=>{};
  };
  }).catch(()=>end(Error('无法枚举已有数据库')));
 });
}
function conversationStorageReport(storage, context) {
 if(storage.absent)return {说明:'当前浏览器尚无业务数据库'};
 const {rows,metas,truncated}=storage;
 const safeParse=s=>{try{return JSON.parse(s)}catch{return []}};
 const groups=new Map();
 for(const r of rows){const list=groups.get(r.partition)||[];list.push(r);groups.set(r.partition,list)}
 const generations=safeParse(context.projection?.generation);
 const accountSources=Array.isArray(generations)&&generations.every(v=>Array.isArray(v))?generations:[];
 const candidates=metas.filter(m=>safeParse(m.id)[2]===context.runtimeId && (m.generation===context.projection?.generation||accountSources.some(v=>v[0]===safeParse(m.id)[2]&&v[1]===safeParse(m.id)[3]&&v[2]===m.generation)));
 const active=candidates.length===1?candidates[0]:undefined;
 const matched=metas.filter(m=>accountSources.some(v=>v[0]===safeParse(m.id)[2]&&v[1]===safeParse(m.id)[3]&&v[2]===m.generation));
 const activeAccount=active?JSON.stringify(safeParse(active.id).slice(0,2)):matched.length?JSON.stringify(safeParse(matched[0].id).slice(0,2)):undefined;
 const current=activeAccount?groups.get(activeAccount)||[]:[];
 const deleted=new Set(current.filter(r=>r.op==='delete'||String(r.deleted??0)!=='0').map(r=>r.id));
 const visible=new Set(context.ids);
 const details=current.map(r=>{
  const reasons=[];
  if(r.syncDeleted||r.op==='delete')reasons.push('删除标记');
  if([r.id,r.root,r.source,r.presentation,r.wireRoot].some(id=>deleted.has(id)))reasons.push('会话或关联根会话已删除');
  if(!['primary','group'].includes(r.role))reasons.push('非顶层会话（角色不为 primary/group）');
  if(context.archive!=='all'&&(r.archived===1)!==(context.archive==='archived'))reasons.push('归档筛选不匹配');
  return {会话ID:r.id,角色:r.role??'缺失',归档:r.archived,页面已展示:visible.has(r.id),规则判断:reasons.length?reasons:['候选可见；未显示时检查 SDK 投影、分页和订阅'],};
 });
 const partitions=[...groups].map(([key,list],i)=>({分区编号:i+1,当前用户:key===activeAccount,记录数:list.length,
  顶层数:list.filter(r=>['primary','group'].includes(r.role)).length,其他角色数:list.filter(r=>!['primary','group'].includes(r.role)).length}));
 const streams=active?Object.entries(active.streams||{}):[];
 return {采集时间:new Date().toISOString(),说明:'本地只读诊断；其他分区仅统计。规则判断不是 SDK 完整投影结果。',
  扫描截断:!!truncated,扫描上限:{会话:5000,分区元数据:1000},当前Runtime:context.runtimeId??null,
  当前分区:active?{编号:partitions.find(p=>p.当前用户)?.分区编号,generation:active.generation,commit:active.commit,快照进行中:active.snapshot}:null,
  分区定位:activeAccount?'业务数据按用户存储；Runtime 与来源仅用于查询及检查点':'未取得会话订阅或无法定位当前用户；不猜测当前分区',
  最近会话订阅:context.projection??null,页面连接状态:context.status,页面同步状态:context.sync,
  页面筛选:context.archive,页面会话数:context.ids.length,存在下一页:context.hasMore,
  用户分区数:groups.size,用户分区统计:partitions,当前用户记录:details,
  检查点总数:streams.length,检查点:streams.filter(([key])=>/^agmsg:[^:]+:(store|hub|agent)$/.test(key)).slice(0,100).map(([流,游标])=>({流,游标})),
  检查点说明:'仅列出前 100 个 agmsg 群/source 检查点；Store 与 Hub 分开；不显示 chunk 等内部记录。'};
}
$('storage-inspect').onclick=async()=>{
 const button=$('storage-inspect'), output=$('storage-diagnostics'),g=generation,r=runtimeId;
 button.disabled=true;output.textContent='正在读取本地只读快照…';
 const context={runtimeId,projection:conversationProjection?{...conversationProjection}:undefined,ids:conversations.map(c=>c.conversationId),archive:$('archive-filter').value,hasMore:!!conversationCursor,status:$('status').textContent,sync:$('sync').textContent};
 try{const storage=await readConversationStorage();if(g!==generation||r!==runtimeId){output.textContent='连接或设备已切换，请重新生成诊断';return}output.textContent=JSON.stringify(conversationStorageReport(storage,context),null,2)}
 catch{output.textContent='诊断读取失败：数据库不存在、版本不支持、读取超时或被其他标签页阻塞。未修改数据。'}
 finally{button.disabled=false}
};

$('conversation-source').onchange=()=>run(()=>selectRuntime(runtimeId));
$('conversation-search').onchange=()=>run(()=>selectRuntime(runtimeId));

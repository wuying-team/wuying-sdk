import {createDemoClient} from './sdk-backend.mjs';
import { ConfigSave } from './config-save.mjs';
import { mountCloudFiles } from './cloud-files.mjs';
import { filterSkills, skillState, queryCredits, creditErrorSummary } from './catalog.mjs';
import { createSkillController, skillActionAvailability } from './skills.mjs';
import { mountAttachments, openAttachment } from './attachments.mjs';
import { mountInteractions } from './interactions.mjs';
import { mutateMember, manualLoginOptions } from './workflow.mjs';
import { StreamPrinter } from './typewriter.mjs';
import { availableAgents, coordinators, createRequest, errorSummary, ViewScope, mergePage, waitForConversation, agentChoices, agentState, messageState, messageSections, changeArchive } from './workflow.mjs';

const $ = id => document.getElementById(id);
const element = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
let client, agentAPI, conversationAPI, resourceAPI, runtimeId, selected, configuration, stream, attachmentDraft;
let account = new ViewScope(), device = new ViewScope(), conversation = new ViewScope();
let agents = [], conversations = [], messages = [], activities = [], conversationCursor, messageCursor;
let messageEpoch = 0;
let messageRenderQueued = false;
const collapsedExecutions = new Set();
const printer = new StreamPrinter();
const printedNodes = new Map();
const attachmentAccessState = new Map();
let activityHydrated = false, messageHydrated = false, printFrameId = 0;
let busy = false, sending = false, uncertain = false, creationConfirmed = false, events = [];
let showAllAgents = false;
let skills = [], skillKind = 'market', skillsRequest = 0;
let skillsPhase = 'idle', conversationPhase = 'idle';
let configLoading = false, configRequest = 0, editTarget;
let members = [], memberTarget, configDirty = false, configChanged = false;
let configSave = new ConfigSave(), configTimer, configEpoch = 0, configNotes = '';
const skillScope = () => ({ agentProvider: $('skill-provider').value.trim(), agentPlatform: $('skill-platform').value.trim() });
const skillTarget = () => $('skill-target-id').value.trim();
const skillController = createSkillController({
  getSession: () => client && runtimeId && skillTarget() ? { client, runtimeId: skillTarget(), signal: device.signal, ...skillScope() } : undefined,
  onChange: state => {
    skills = state.rows; skillKind = state.kind; skillsPhase = state.phase;
    $('skills-operation').textContent = state.result?.message || state.error || '';
    $('skills-operation').dataset.state = state.result?.status || state.phase;
    if (state.phase === 'ready') {
      const categories = [...new Map(skills.filter(s => s.categoryId).map(s => [s.categoryId, { categoryId: s.categoryId, categoryName: s.categoryName || s.categoryId }])).values()];
      options('skill-category', categories, 'categoryId', s => s.categoryName, '全部分类');
    }
    renderSkills(); controls();
  },
});
const interactionPanel = mountInteractions($('interactions'), { onError: error => log(errorSummary(error)), onChange: controls });
function renderConfig() {
  const desired = configuration?.desired;
  if (desired && !configDirty && !configSave.pending) {
    const model = desired.modelId || '';
    if (model && ![...$('model').options].some(o => o.value === model)) {
      const option = element('option', `${model}（当前配置）`); option.value = model; option.disabled = true; $('model').append(option);
    }
    $('model').value = model; $('permission').value = desired.permissionPreset || '';
  }
  const permission = { ask: '每次询问', 'approve-for-me': '帮我审批', 'full-access': '完全访问' };
  $('config-status').textContent = [configSave.status, desired ? `已同步模型：${desired.modelId || '默认'}；审批模式：${permission[desired.permissionPreset] || '默认'}。` : '', configNotes].filter(Boolean).join('\n');
  controls();
}
function receiveConfig(value) {
  const pending = !!configSave.pending;
  if (!pending && configDirty && configuration?.writeVersion !== value.writeVersion) {
    configChanged = true; configSave.status = '同步配置已变化。已保留草稿，请重新读取后编辑。';
  }
  configuration = value;
  if (configSave.snapshot(value)) { clearTimeout(configTimer); configDirty = false; configChanged = false; }
  renderConfig();
}
let conversationList = new ViewScope();
let activeConversationQuery, lastNoticeCode;
let creditsRequest = 0, creditsLoading = false;
const conversationQuery = () => ({ runtimeId, archive: $('archive-filter').value, search: $('conversation-search').value.trim(), limit: 50 });
const ctx = scope => ({ signal: scope.signal, timeout: 30000 });
function log(text) { events.push(`${new Date().toLocaleTimeString()} ${text}`); events = events.slice(-80); $('events').textContent = events.join('\n'); }
function report(error, target) {
  lastNoticeCode = error?.code;
  const text = errorSummary(error);
  if (error?.outcome === 'unknown') uncertain = true;
  $('notice').textContent = text;
  if (target) $(target).textContent = text;
  log(text); controls();
}
function controls() {
  $('credits-refresh').disabled = !client || creditsLoading;
  $('credits-refresh').textContent = creditsLoading ? '查询中…' : '查询积分';
  const connected = !!client && !!runtimeId;
  $('login-open').hidden = !!client; $('disconnect').hidden = !client;
  $('runtime').disabled = !client || busy; $('refresh').disabled = !connected || busy;
  $('archive-filter').disabled = !connected || busy;
  for (const id of ['conversation-refresh', 'conversation-search-submit']) $(id).disabled = !connected || busy;
  $('skills-refresh').disabled = !connected || !skillTarget() || ['loading', 'mutating'].includes(skillsPhase);
  $('skills-refresh').textContent = skillsPhase === 'loading' ? '加载中…' : skillsPhase === 'error' ? '重试' : skillsPhase === 'ready' ? '刷新' : '加载技能';
  $('skill-search').disabled = skillsPhase !== 'ready'; $('skill-category').disabled = skillsPhase !== 'ready';
  $('skills').setAttribute('aria-busy', String(skillsPhase === 'loading'));
  for (const id of ['skill-kind', 'skill-target-id', 'skill-provider', 'skill-platform']) $(id).disabled = skillsPhase === 'mutating';
  for (const id of ['conversation-detail', 'messages-refresh', 'messages-bottom', 'config-open']) $(id).disabled = !selected || busy;
  $('create-open').disabled = !connected || busy || uncertain || !availableAgents(agents).length;
  $('create-submit').disabled = busy || uncertain || creationConfirmed || !$('new-agent').value;
  for (const button of document.querySelectorAll('[data-agent-create]')) button.disabled = busy || uncertain || !availableAgents(agents).some(a => a.agentId === button.dataset.agentCreate);
  $('new-mode').disabled = busy; $('new-agent').disabled = busy;
  $('rename').disabled = !selected || busy || uncertain;
  $('archive').disabled = !selected || busy || uncertain || sending;
  $('archive').textContent = selected?.archived ? '取消归档' : '归档会话';
  $('prompt').disabled = !selected?.capabilities.send.supported || uncertain;
  $('send').disabled = $('prompt').disabled || busy || sending || attachmentDraft?.pending || (!$('prompt').value.trim() && !attachmentDraft?.readyIds.length);
  for (const id of ['image-pick', 'file-pick']) $(id).disabled = !resourceAPI || $('prompt').disabled || busy || sending || attachmentDraft?.pending;
  $('stop').hidden = !stream || !sending;
  const writable = !!selected?.capabilities.configure.supported && !!configuration && !configSave.pending && !configLoading && !configChanged && !busy && !uncertain;
  $('model').disabled = !selected || configLoading || busy || !!configSave.pending;
  $('permission').disabled = !selected || configLoading || busy || !!configSave.pending;
  $('config-save').disabled = !writable;
  $('config-refresh').disabled = !selected || configLoading || busy;
  $('edit-save').disabled = busy || uncertain;
  $('member-save').disabled = busy || uncertain || !selected?.capabilities.members.supported;
  for (const button of document.querySelectorAll('[data-member-action], [data-turn-stop]')) button.disabled = busy || uncertain;
  $('send-state').textContent = uncertain ? '结果待确认，停止后续写操作' : sending ? '等待 Agent 回复…' : '';
}
async function action(work, target) {
  if (busy) return;
  const scope = account; busy = true; controls();
  try { await work(); } catch (error) { if (!scope.signal.aborted) report(error, target); }
  finally { if (!scope.signal.aborted) { busy = false; controls(); } }
}
function options(id, rows, valueKey, label, blank) {
  const previous = $(id).value; $(id).replaceChildren();
  if (blank) { const o = element('option', blank); o.value = ''; $(id).append(o); }
  for (const row of rows) { const o = element('option', label(row)); o.value = row[valueKey]; $(id).append(o); }
  if ([...$(id).options].some(o => o.value === previous)) $(id).value = previous;
}
function project(snapshot) {
  const p = snapshot.projection;
  const phase = {initializing:'初始化中',ready:'已就绪',stale:'数据可能过期',resyncing:'重新同步中',unavailable:'不可用'}[p.phase] || '未知';
  $('sync').textContent = `数据同步：${phase} · ${p.coverage === 'complete' ? '完整范围' : '部分范围'}`;
  if (p.phase === 'ready' && lastNoticeCode === 'SYNC_NOT_READY') { $('notice').textContent = ''; lastNoticeCode = undefined; }
}
function renderRuntimes(runtimes) {
  const previousCreditRuntime = $('credits-runtime').value;
  options('credits-runtime', runtimes, 'runtimeId', r => `${r.name} · ${r.runtimeId}`, '请选择 Runtime');
  if (previousCreditRuntime && !runtimes.some(r => r.runtimeId === previousCreditRuntime)) {
    $('credits-runtime').value = ''; creditsRequest++; creditsLoading = false;
    $('credits-results').replaceChildren(); $('credits-status').textContent = '所选 Runtime 已不在授权目录中，请重新选择。';
  }
  options('runtime', runtimes, 'runtimeId', r => `${r.name} · ${r.runtimeId} · ${r.state}`, '请选择运行环境');
  if (runtimeId && !runtimes.some(r => r.runtimeId === runtimeId)) {
    device.close(); conversationList.close(); clearConversation(); runtimeId = undefined; conversationPhase = 'idle'; activeConversationQuery = undefined; resetSkills(); agents = []; conversations = [];
    renderAgents(); renderConversations(); $('notice').textContent = '所选设备已不在授权目录中，请重新选择。';
  }
  controls();
}
function renderAgents() {
  const visible = agentChoices(agents, runtimeId, { all: showAllAgents, query: $('agent-search').value });
  $('agent-filter').textContent = showAllAgents ? '仅显示可用' : '显示全部';
  $('agent-filter').setAttribute('aria-pressed', String(showAllAgents));
  const products = agents.filter(a => a.category !== 'primary');
  $('agent-count').textContent = `显示 ${visible.length} 项，共 ${products.length} 项`; $('agents').replaceChildren();
  for (const agent of visible) {
    const card = element('div', '', 'card');
    card.append(element('strong', agent.name), element('small', `${agentState(agent)}${agent.capabilities.group.supported ? ' · 群聊协调者' : ''}`));
    const actions = element('div', '', 'agent-actions'), detail = element('button', '详情'), create = element('button', '单 Agent 会话');
    detail.onclick = () => showDetail(agent);
    create.dataset.agentCreate = agent.agentId;
    create.disabled = busy || uncertain || !availableAgents([agent]).length;
    create.onclick = () => openCreate(agent.agentId);
    actions.append(detail, create); card.append(actions);
    $('agents').append(card);
  }
  if (!visible.length) $('agents').append(element('p', !agents.length ? '尚无已同步的 Agent。' : '没有符合条件的 Agent；可切换到全部目录查看状态。'));
  creationOptions();
}
function creationOptions() {
  const group = $('new-mode').value === 'group';
  $('new-agent-label').textContent = group ? '群聊协调 Agent' : '执行 Agent';
  options('new-agent', group ? coordinators(agents) : availableAgents(agents), 'agentId', a => a.name);
  const checked = new Set([...$('member-options').querySelectorAll('input:checked')].map(n => n.value));
  $('group-members').hidden = !group; $('member-options').replaceChildren();
  for (const a of availableAgents(agents)) {
    const label = element('label', ''), input = document.createElement('input'); input.type = 'checkbox'; input.value = a.agentId; input.checked = checked.has(a.agentId);
    label.append(input, document.createTextNode(a.name)); $('member-options').append(label);
  }
  controls();
}
function openCreate(agentId) {
  if (busy || uncertain || !runtimeId) return;
  creationConfirmed = false;
  $('new-mode').value = 'single'; $('new-name').value = ''; $('create-error').textContent = ''; $('create-state').textContent = '';
  $('member-options').replaceChildren(); creationOptions();
  if (agentId) $('new-agent').value = agentId;
  controls(); $('create-dialog').showModal();
}
function renderConversations() {
  $('conversations').replaceChildren(); $('conversations-more').hidden = !conversationCursor;
  for (const c of conversations) {
    const card = element('button', '', `card${c.conversationId === selected?.conversationId ? ' active' : ''}`);
    card.dataset.conversationId = c.conversationId;
    const state = {idle:'空闲',running:'运行中',error:'执行异常',unknown:'状态未知'}[c.executionState] || '状态未知';
    card.append(element('strong', c.name || '未命名会话'), element('small', `${c.mode === 'single' ? '单 Agent' : '群聊'} · ${state}`));
    card.onclick = () => action(() => selectConversation(c)); $('conversations').append(card);
  }
  const updated = conversations.find(c => c.conversationId === selected?.conversationId);
  if (updated) { selected = updated; $('conversation-title').textContent = updated.name; }
  const query = activeConversationQuery?.search;
  $('conversation-status').textContent = conversationPhase === 'loading' ? '正在加载会话…' : conversationPhase === 'error' ? '查询失败，可点击刷新重试' : conversationPhase === 'idle' ? '选择运行环境后加载' : `已加载 ${conversations.length} 条${query ? ` · 搜索「${query}」` : ''}${conversationCursor ? ' · 可加载更多' : ''}`;
  if (!conversations.length) $('conversations').append(element('p', conversationPhase === 'loading' ? '正在同步，请稍候' : conversationPhase === 'error' ? '暂时无法获取会话' : query ? '没有匹配的会话，试试其他名称。' : '暂无已同步会话', 'empty-state'));
  controls();
}
function showDetail(value) { $('detail').textContent = JSON.stringify(value, null, 2); $('detail-dialog').showModal(); }
const activityTextKey = a => `activity:${a.activityId}:text`;
const activityResultKey = a => `activity:${a.activityId}:result`;
const messageTextKey = (m, index) => `message:${m.messageId}:${index}`;
const messageToolKey = (m, toolCallId) => `tool:${m.messageId}:${toolCallId}`;
const nearBottom = node => node.scrollHeight - node.scrollTop - node.clientHeight < 80;
function queuePrintFrame() {
  if (!printFrameId && printer.hasPending()) printFrameId = requestAnimationFrame(printFrame);
}
function printFrame() {
  printFrameId = 0;
  const container = $('messages');
  const follow = nearBottom(container);
  for (const [key, value] of printer.advance()) {
    for (const node of printedNodes.get(key) || []) {
      if (!node.isConnected) continue;
      const innerFollow = node.tagName === 'PRE' && nearBottom(node);
      node.textContent = value;
      node.classList.toggle('printing', printer.pending(key));
      if (innerFollow) node.scrollTop = node.scrollHeight;
    }
  }
  if (follow) container.scrollTop = container.scrollHeight;
  queuePrintFrame();
}
function bindPrinted(node, key) {
  node.textContent = printer.display(key);
  node.classList.toggle('printing', printer.pending(key));
  if (!printedNodes.has(key)) printedNodes.set(key, new Set());
  printedNodes.get(key).add(node);
  queuePrintFrame();
  return node;
}
function syncPrinter() {
  const entries = [];
  for (const a of activities) {
    if (a.text) entries.push({ key: activityTextKey(a), text: a.text, animateNew: activityHydrated && a.state === 'running', complete: a.state !== 'running' });
    if (a.result) entries.push({ key: activityResultKey(a), text: a.result, animateNew: activityHydrated && a.state === 'running', complete: a.state !== 'running' });
  }
  for (const m of messages) m.blocks.forEach((block, index) => {
    if (block.kind === 'text') entries.push({ key: messageTextKey(m, index), text: block.text, animateNew: messageHydrated && m.sender.actor.kind !== 'user' && ['pending', 'streaming'].includes(m.state), complete: !['pending', 'streaming'].includes(m.state) });
    if (block.kind === 'tool' && block.summary) entries.push({ key: messageToolKey(m, block.toolCallId), text: block.summary, animateNew: messageHydrated && block.status === 'running', complete: block.status !== 'running' });
  });
  printer.reconcile(entries, { instant: window.matchMedia('(prefers-reduced-motion: reduce)').matches });
  queuePrintFrame();
}
function executionView(turnId, expanded) {
  const rows = activities.filter(a => a.turnId === turnId);
  if (!rows.length) return;
  const panel = element('details', '', 'execution-view');
  panel.dataset.key = 'execution:' + turnId;
  const running = rows.some(a => a.state === 'running');
  panel.open = !collapsedExecutions.has(turnId) && (running || expanded.has(panel.dataset.key) || turnId === activities.at(-1)?.turnId);
  const summary = element('summary', `执行过程 · ${running ? '进行中' : '已结束'} · ${rows.reduce((n,a) => n + a.frameCount, 0)} 个片段`);
  summary.dataset.focusKey = panel.dataset.key;
  summary.addEventListener('click', () => { if (panel.open) collapsedExecutions.add(turnId); else collapsedExecutions.delete(turnId); });
  panel.append(summary);
  const populate = () => {
    if (!panel.open || panel.children.length > 1) return;
    for (const a of rows) {
      const card = element('section', '', `execution-part execution-${a.kind}`);
      const label = { reasoning: '思考', text: '正文流', tool: '工具', status: '状态', error: '错误' }[a.kind];
      card.append(element('strong', `${label}${a.kind === 'tool' || a.kind === 'status' ? ' · ' + a.name : ''} · ${a.state === 'running' ? '进行中' : a.state === 'failed' ? '失败' : '完成'}`));
      if (a.text) card.append(bindPrinted(element('pre', ''), activityTextKey(a)));
      else if (a.state === 'running') card.append(element('small', '等待后续片段…'));
      if (a.result) { card.append(element('small', '工具结果'), bindPrinted(element('pre', ''), activityResultKey(a))); }
      panel.append(card);
    }
  };
  panel.addEventListener('toggle', populate);
  populate();
  return panel;
}
function scheduleMessagesRender() {
  if (messageRenderQueued) return;
  messageRenderQueued = true;
  requestAnimationFrame(() => { messageRenderQueued = false; renderMessages(); });
}
function renderMessages() {
  const container = $('messages');
  const follow = !container.children.length || nearBottom(container);
  const top = container.scrollTop;
  const expanded = new Set([...container.querySelectorAll('details[open]')].map(d => d.dataset.key));
  const focusedKey = container.contains(document.activeElement) ? document.activeElement.dataset.focusKey : undefined;
  printedNodes.clear(); container.replaceChildren(); const renderedTurns = new Set(); $('messages-more').hidden = !messageCursor;
  for (const m of messages) {
    const item = element('article', '', `message ${m.sender.actor.kind === 'user' ? 'user' : ''}`);
    const actor = m.sender.actor;
    const name = actor.kind === 'user' ? '我' : m.sender.displayName || (actor.kind === 'agent' ? agents.find(a => a.agentId === actor.agentId)?.name || 'Agent' : '系统');
    const heading = element('div', '', 'message-heading');
    heading.append(element('strong', name), element('small', messageState(m.state)));
    if (m.turnId && !messages.slice(0, messages.indexOf(m)).some(previous => previous.turnId === m.turnId)) {
      const turn = element('button', '查看执行状态');
      turn.dataset.focusKey = JSON.stringify([m.messageId, 'turn']);
      turn.onclick = () => action(async () => {
        const scope = conversation, ref = { runtimeId, conversationId: selected.conversationId, turnId: m.turnId };
        const result = await conversationAPI.getTurn(ctx(scope), ref);
        if (!scope.signal.aborted) showDetail(result.data || { state: '尚未同步' });
      });
      heading.append(turn);
      if (['pending', 'streaming'].includes(m.state)) {
        const stop = element('button', '停止此轮'); stop.dataset.turnStop = m.turnId;
        stop.dataset.focusKey = JSON.stringify([m.messageId, 'stop']);
        stop.disabled = busy || uncertain;
        stop.onclick = () => action(async () => {
          const scope = conversation;
          const ref = { runtimeId, conversationId: selected.conversationId, turnId: m.turnId };
          const current = await conversationAPI.getTurn(ctx(scope), ref);
          if (scope.signal.aborted) return;
          if (current.data?.state !== 'active') { log('该轮次已结束或尚未同步，请刷新消息。'); return; }
          await conversationAPI.cancelTurn(ctx(scope), ref);
          if (!scope.signal.aborted) log('停止请求已提交，等待同步确认。');
        }); heading.append(stop);
      }
    }
    const detail = element('button', '消息详情'); detail.dataset.focusKey = JSON.stringify([m.messageId, 'detail']); detail.onclick = () => action(async () => {
      const scope = conversation, ref = { runtimeId, conversationId: selected.conversationId, messageId: m.messageId };
      const result = await conversationAPI.getMessageDetail(ctx(scope), ref); if (!scope.signal.aborted) showDetail(result.data);
    }); heading.append(detail); item.append(heading);
    const bubble = element('div', '', 'bubble');
    for (const section of messageSections(m.blocks)) {
      if (section.kind === 'tools') {
        const group = element('details', '', 'tool-activity');
        group.dataset.key = JSON.stringify([m.messageId, ...section.blocks.map(b => b.toolCallId)]);
        group.open = expanded.has(group.dataset.key);
        const running = section.blocks.filter(b => b.status === 'running').length;
        const failed = section.blocks.filter(b => b.status === 'failed').length;
        const summary = element('summary', `调用 ${section.blocks.length} 个工具${running ? ` · ${running} 个运行中` : ''}${failed ? ` · ${failed} 个失败` : ''}`);
        summary.dataset.focusKey = group.dataset.key; group.append(summary);
        for (const block of section.blocks) {
          const row = element('div', '', 'tool-row');
          row.append(element('strong', block.name), element('small', messageState(block.status)));
          if (block.summary) row.append(bindPrinted(element('pre', ''), messageToolKey(m, block.toolCallId)));
          group.append(row);
        }
        bubble.append(group);
      } else {
        const block = section.block;
        if (block.kind === 'attachment') {
          const row = element('div', '', 'attachment-chip'); row.append(element('strong', block.name));
          const key = JSON.stringify([m.messageId, 'attachment', m.blocks.indexOf(block)]);
          const state = attachmentAccessState.get(key) || { busy: false, error: '' };
          attachmentAccessState.set(key, state);
          const access = element('button', block.mime?.startsWith('image/') ? '预览 / 下载' : '下载');
          access.dataset.focusKey = key;
          access.disabled = state.busy;
          access.onclick = async () => {
            if (state.busy) return;
            const scope = conversation, ref = { runtimeId, conversationId: selected.conversationId };
            state.busy = true; state.error = ''; access.disabled = true;
            try { await openAttachment(resourceAPI, ctx(scope), ref, block, block.mime?.startsWith('image/') ? 'preview' : 'download'); }
            catch (error) { if (!scope.signal.aborted) { state.error = errorSummary(error); log(state.error); } }
            finally { if (!scope.signal.aborted) { state.busy = false; scheduleMessagesRender(); } }
          };
          row.append(access);
          if (state.error) row.append(element('small', state.error, 'inline-error'));
          bubble.append(row);
        } else {
          const node = element('div', block.kind === 'text' ? '' : block.kind === 'interaction' ? '工具交互请求，请在待处理交互面板中操作。' : 'SDK 尚未支持的内容类型（查看消息详情）', 'message-block');
          bubble.append(block.kind === 'text' ? bindPrinted(node, messageTextKey(m, m.blocks.indexOf(block))) : node);
        }
      }
    }
    if (m.turnId && m.sender.displayName !== '用户' && m.sender.actor.kind !== 'user' && !renderedTurns.has(m.turnId)) {
      const activity = executionView(m.turnId, expanded);
      if (activity) { item.append(activity); renderedTurns.add(m.turnId); }
    }
    if (!m.blocks.length && ['pending','streaming'].includes(m.state)) bubble.append(element('small', '正在执行，实时内容见上方执行过程。'));
    item.append(bubble); container.append(item);
  }
  for (const turnId of new Set(activities.map(a => a.turnId))) if (!renderedTurns.has(turnId)) {
    const activity = executionView(turnId, expanded); if (activity) container.append(activity);
  }
  if (focusedKey) [...container.querySelectorAll('[data-focus-key]')].find(n => n.dataset.focusKey === focusedKey)?.focus({ preventScroll: true });
  container.scrollTop = follow ? container.scrollHeight : top;
}
function clearConversation() {
  messageEpoch++;
  attachmentDraft?.close(); attachmentDraft = undefined; $('attachments').replaceChildren(); $('attachments').hidden = true; interactionPanel.close();
  collapsedExecutions.clear();
  if (printFrameId) cancelAnimationFrame(printFrameId);
  printFrameId = 0; printer.reset(); printedNodes.clear(); attachmentAccessState.clear(); activityHydrated = false; messageHydrated = false;
  clearTimeout(configTimer); configSave = new ConfigSave(); configNotes = ''; configEpoch++;
  members = []; memberTarget = undefined; configDirty = false; configChanged = false; $('member-dialog').close();
  configRequest++; configLoading = false; editTarget = undefined;
  for (const id of ['edit-dialog', 'config-dialog']) $(id).close();
  conversation.close(); conversation = new ViewScope(); selected = undefined; configuration = undefined; stream = undefined; sending = false;
  messages = []; activities = []; messageCursor = undefined; $('messages').replaceChildren(); $('members').textContent = '未选择会话';
  $('conversation-title').textContent = '选择或创建会话'; $('conversation-meta').textContent = ''; $('prompt').value = '';
  $('model').replaceChildren(); $('permission').value = ''; $('config-status').textContent = '配置尚未加载'; controls();
}
function resetSkills() {
  skillController.reset();
  skillsRequest++; skillsPhase = 'idle'; skills = []; $('skills').replaceChildren(element('p', '选择范围后加载技能', 'empty-state'));
  $('skill-search').value = ''; options('skill-category', [], 'categoryId', c => c.categoryName, '全部分类');
  $('skills-status').dataset.state = 'idle';
  $('skills-status').textContent = runtimeId ? '填写云技能服务确认的目标桌面 ID 后查询；不能直接以 IM Runtime ID 代替。' : '请先连接并选择运行环境。';
  controls();
}
function renderSkills() {
  const rows = filterSkills(skills, $('skill-search').value, $('skill-category').value);
  $('skills').replaceChildren();
  for (const s of rows) {
    const card = element('article', '', 'card');
    card.append(element('strong', s.displayName || s.skillName || s.skillId), element('small', `${s.categoryName || '未分类'} · ${skillState(s, skillKind)}`), element('p', s.description || s.skillSummary || '无描述'));
    const detail = element('button', '技能详情'); detail.onclick = () => showDetail(s); card.append(detail); $('skills').append(card);
    const availability = skillActionAvailability(s, skillKind, skillScope());
    for (const [kind, label] of skillKind === 'market' ? [['install', '安装']] : [['toggle', s.userEnabled === false ? '启用' : '停用'], ['uninstall', '卸载']]) {
      const button = element('button', label); button.disabled = skillsPhase !== 'ready' || !availability[kind] || skillController.blocked(s);
      button.title = availability.reason || ''; button.onclick = async () => {
        if (kind === 'uninstall' && !window.confirm(`从云技能目标 ${skillTarget()} 卸载「${s.displayName || s.skillName}」？`)) return;
        try { await skillController.mutate(kind, s, { enabled: s.userEnabled === false }); }
        catch (error) { $('skills-operation').textContent = errorSummary(error); }
      }; card.append(button);
    }
    if (skillController.blocked(s)) card.append(element('small', '上次操作结果待确认，请刷新核对。'));
  }
  if (!rows.length) $('skills').append(element('p', skills.length ? '没有匹配的技能，试试其他关键词或分类。' : '服务已返回，本次没有技能数据。', 'empty-state'));
  $('skills-status').textContent = skillsPhase === 'loading' ? '正在查询技能目录…' : skillsPhase === 'mutating' ? '正在等待技能任务结果…' : skillsPhase === 'ready' ? `显示 ${rows.length} / ${skills.length} 项 · 目标：${skillTarget()}` : skillsPhase === 'error' ? '技能查询失败，请重试。' : '填写云技能目标桌面 ID 后加载；不以 IM Runtime ID 猜测。';
}
async function loadConversations() {
  conversationList.close(); conversationList = new ViewScope();
  const scope = conversationList;
  conversationPhase = runtimeId ? 'loading' : 'idle';
  activeConversationQuery = conversationQuery();
  conversations = []; conversationCursor = undefined; renderConversations();
  if (!runtimeId) return;
  try {
    await scope.subscribe(o => conversationAPI.subscribeConversations(ctx(scope), activeConversationQuery, o), s => {
      conversationPhase = 'ready'; project(s); conversations = s.data.items; conversationCursor = s.data.nextCursor; renderConversations();
    }, e => { conversationPhase = 'error'; renderConversations(); report(e); });
  } catch (e) { if (!scope.signal.aborted) { conversationPhase = 'error'; renderConversations(); throw e; } }
}
async function selectRuntime(id) {
  device.close(); device = new ViewScope(); clearConversation(); runtimeId = id;
  $('skill-target-id').value = '';
  showAllAgents = false;
  conversationList.close(); resetSkills(); $('conversation-search').value = '';
  agents = []; conversations = []; conversationCursor = undefined; renderAgents(); renderConversations();
  if (!id) return;
  const scope = device, ref = { runtimeId: id }; $('status').textContent = '连接 Gateway…';
  const onError = e => report(e);
  await Promise.all([
    scope.subscribe(o => agentAPI.subscribeAgents(ctx(scope), ref, o), s => { project(s); agents = s.data.filter(a => a.runtimeId === id); renderAgents(); }, onError),
    loadConversations(),
  ]);
  if (!scope.signal.aborted) { $('status').textContent = '设备目录已连接'; log('设备订阅建立（不代表消息发送已验收）'); }
}
async function selectConversation(c) {
  if (selected?.runtimeId === c.runtimeId && selected?.conversationId === c.conversationId && !conversation.signal.aborted) {
    await refreshMessages(); return;
  }
  clearConversation(); selected = c; const scope = conversation;
  const ref = { runtimeId: c.runtimeId, conversationId: c.conversationId };
  attachmentDraft = mountAttachments($('attachments'), { manager: resourceAPI, context: { signal: scope.signal, timeout: 120000 }, ref, changed: controls, errorText: errorSummary });
  void interactionPanel.update({ api: conversationAPI, ref, signal: scope.signal });
  $('conversation-title').textContent = c.name; $('conversation-meta').textContent = `${c.mode} · ${c.conversationId}`; controls();
  await Promise.all([
    scope.subscribe(o => conversationAPI.subscribeExecutionActivity(ctx(scope), ref, o), s => { activities = s.data; syncPrinter(); activityHydrated = true; scheduleMessagesRender(); }, report),
    scope.subscribe(o => conversationAPI.subscribeMessages(ctx(scope), { ...ref, limit: 50 }, o), s => { messageEpoch++; project(s); messages = s.data.items; messageCursor = s.data.nextCursor; syncPrinter(); messageHydrated = true; scheduleMessagesRender(); }, report),
    scope.subscribe(o => conversationAPI.subscribeMembers(ctx(scope), ref, o), s => { members = s.data; renderMembers(); }, report),
  ]);
  if (scope.signal.aborted) return;
  await scope.subscribe(o => conversationAPI.subscribeConversationConfig(ctx(scope), ref, o), s => {
    configEpoch++; receiveConfig(s.data);
  }, e => { if (e.code !== 'SYNC_NOT_READY') report(e); }).catch(e => { if (!scope.signal.aborted && e.code !== 'SYNC_NOT_READY') report(e); });
  void loadConversationConfig();
  if (!scope.signal.aborted) { renderConversations(); controls(); }
}
async function refreshMessages() {
  if (!selected) return;
  const scope = conversation, epoch = messageEpoch, ref = { runtimeId: selected.runtimeId, conversationId: selected.conversationId };
  const snapshot = await conversationAPI.listMessages(ctx(scope), { ...ref, limit: 50 });
  if (scope.signal.aborted) return;
  // A read refresh must not discard upload/question drafts or receipts for uncertain writes.
  if (epoch === messageEpoch) {
    messageEpoch++; project(snapshot); messages = mergePage(messages, snapshot.data.items, 'messageId');
    messageCursor = snapshot.data.nextCursor; syncPrinter(); renderMessages();
  }
  await interactionPanel.refresh();
}
function renderMembers() {
  $('members').replaceChildren();
  for (const member of members) {
    const row = element('div', '', 'card');
    row.append(element('strong', member.displayName), element('small', `${member.role === 'coordinator' ? '协调者' : '参与成员'} · ${member.status}`));
    if (selected?.capabilities.members.supported && member.writeVersion) {
      for (const [kind, label] of [['edit', '修改名称'], ['remove', '移除成员']]) {
        const button = element('button', label); button.dataset.memberAction = kind;
        button.onclick = () => openMember(kind, member); row.append(button);
      }
    }
    $('members').append(row);
  }
  if (selected?.capabilities.members.supported) {
    const add = element('button', '添加成员'); add.dataset.memberAction = 'add';
    add.onclick = () => openMember('add'); $('members').append(add);
  }
  if (!members.length) $('members').append(element('p', '暂无已同步成员。'));
  controls();
}
function openMember(kind, member) {
  if (!selected?.capabilities.members.supported || busy || uncertain) return;
  memberTarget = { kind, member, scope: conversation, ref: { runtimeId, conversationId: selected.conversationId } };
  $('member-title').textContent = {add:'添加成员',edit:'修改成员名称',remove:'移除成员'}[kind];
  options('member-agent', availableAgents(agents), 'agentId', agent => agent.name, '请选择 Agent');
  $('member-agent').disabled = kind !== 'add';
  $('member-name').value = member?.displayName || ''; $('member-name').disabled = kind === 'remove';
  $('member-description').textContent = kind === 'remove' ? '确认从当前群聊移除此成员？不会卸载或删除桌面中的 Agent。' : '提交后以成员订阅返回的数据为准。';
  $('member-error').textContent = ''; $('member-dialog').showModal(); controls();
}
async function loadConversationConfig() {
  if (!selected || configLoading) return;
  const c = selected, scope = conversation, request = ++configRequest;
  const epoch = configEpoch;
  const ref = { runtimeId: c.runtimeId, conversationId: c.conversationId };
  configLoading = true;
  if (!configSave.pending) { configDirty = false; configChanged = false; configSave.status = ''; }
  controls();
  $('config-status').textContent = '正在查询模型列表与会话配置…';
  const draftModel = $('model').value;
  const [configResult, modelsResult] = await Promise.allSettled([
    conversationAPI.getConversationConfig(ctx(scope), ref),
    (async () => {
      const agentId = c.agentId || (await conversationAPI.listMembers(ctx(scope), ref)).data.find(m => m.role === 'coordinator' && m.status !== 'removed' && m.actor.kind === 'agent')?.actor.agentId;
      if (!agentId) throw {code:'SYNC_NOT_READY'};
      return agentAPI.listAgentModels(ctx(scope), {runtimeId:c.runtimeId,agentId});
    })(),
  ]);
  if (scope.signal.aborted || request !== configRequest) return;
  const notes = [];
  if (modelsResult.status === 'fulfilled') {
    options('model', modelsResult.value.data, 'modelId', m => `${m.name}${m.available ? '' : '（不可用）'}`, '不修改模型');
    for (const option of $('model').options) if (option.value) option.disabled = !modelsResult.value.data.find(m => m.modelId === option.value)?.available;
    if (!modelsResult.value.data.length) notes.push('服务暂未返回可选模型。');
  } else notes.push(`模型查询失败：${errorSummary(modelsResult.reason)}`);
  if (configResult.status === 'fulfilled') {
    // A subscription received while the read was pending is more recent.
    if (epoch === configEpoch) receiveConfig(configResult.value.data);
    if (!c.capabilities.configure.supported) notes.push('当前会话不支持配置写入。');
  } else notes.push(`配置读取失败：${errorSummary(configResult.reason)}`);
  if (configSave.pending) $('model').value = draftModel;
  configNotes = notes.join('\n'); configLoading = false; renderConfig();
}
async function disconnect() {
  for (const panel of cloudPanels) panel.reset();
  options('credits-runtime', [], 'runtimeId', r => r.name, '连接后选择 Runtime'); $('credits-type').value = '';
  creditsRequest++; creditsLoading = false; $('credits-results').replaceChildren(); $('credits-status').textContent = '连接账号后可查询。';
  conversationList.close(); resetSkills();
  account.close(); device.close(); conversation.close(); account = new ViewScope();
  const old = client; client = undefined; runtimeId = undefined; busy = false; uncertain = false;
  conversationPhase = 'idle'; activeConversationQuery = undefined; resetSkills();
  clearConversation(); showAllAgents = false; agents = []; conversations = []; conversationCursor = undefined; renderAgents(); renderConversations();
  options('runtime', [], 'runtimeId', r => r.name, '连接后选择');
  for (const id of ['create-dialog', 'detail-dialog', 'business-dialog']) $(id).close();
  $('sdk-active').textContent = ''; $('status').textContent = '未连接'; $('sync').textContent = '等待连接'; controls(); await old?.close();
}
$('login-form').onsubmit = e => { e.preventDefault(); void action(async () => {
  const scope = account; $('login-error').textContent = ''; let options;
  const mode = $('login-mode').value;
  if (mode === 'desktop') {
    const response = await fetch('./api/local-login', { method: 'POST', headers: { 'X-Demo-Request': 'local-login' }, signal: scope.signal });
    if (!response.ok) throw { code: 'UNAUTHENTICATED' }; options = await response.json();
  } else options = manualLoginOptions(mode, {
    authCode: $('auth-code').value, loginToken: $('login-token').value, sessionId: $('session-id').value,
    endUserId: $('user-id').value, loginRegionId: $('login-region').value,
  });
  const backend = $('sdk-backend').value;
  const current = await createDemoClient(backend, options, { clientId: $('client-id').value });
  options = undefined;
  if(scope.signal.aborted){await current.close();return}
  client = current; $('sdk-active').textContent = backend === 'go' ? 'Go SDK' : 'Node SDK';
  for (const id of ['auth-code', 'login-token', 'session-id', 'user-id', 'login-region']) $(id).value = '';
  try {
    [agentAPI, conversationAPI, resourceAPI] = await Promise.all([current.buildAgentManager(ctx(scope)), current.buildConversationManager(ctx(scope)), current.buildAttachmentManager(ctx(scope))]);
    if (scope.signal.aborted) return;
    const runtimeAPI = await current.buildRuntimeManager(ctx(scope));
    const runtimes = await runtimeAPI.listRuntimes(ctx(scope));
    if (scope.signal.aborted) return;
    renderRuntimes(runtimes);
    await scope.subscribe(o => runtimeAPI.subscribeRuntimes(ctx(scope), o), snapshot => renderRuntimes(snapshot.data), report);
    if (!scope.signal.aborted) { $('status').textContent = '请选择设备'; $('login-dialog').close(); log('SDK 已连接'); }
  } catch (error) { if (!scope.signal.aborted) { client = undefined; $('sdk-active').textContent = ''; await current.close(); } throw error; }
}, 'login-error'); };
$('login-open').onclick = () => $('login-dialog').showModal();
$('config-content').append($('config-form').closest('section'));
$('config-open').onclick = () => { $('config-dialog').showModal(); if (!configuration) void loadConversationConfig(); };
$('config-refresh').onclick = () => { void loadConversationConfig(); };
$('credits-mode').onchange = () => {
  creditsRequest++; creditsLoading = false;
  $('credits-scope').hidden = $('credits-mode').value !== 'agent';
  $('credits-results').replaceChildren(); $('credits-status').textContent = '范围已切换，请重新查询。'; controls();
};
$('credits-runtime').onchange = $('credits-type').oninput = () => {
  creditsRequest++; creditsLoading = false;
  $('credits-results').replaceChildren(); $('credits-status').textContent = '查询条件已变化，请重新查询。'; controls();
};
$('credits-form').onsubmit = async event => {
  event.preventDefault(); if (!client || creditsLoading) return;
  const scope = account, request = ++creditsRequest;
  const mode = $('credits-mode').value;
  const agentType = $('credits-type').value.trim();
  const creditRuntime = $('credits-runtime').value;
  const agentIds = creditRuntime ? [creditRuntime] : [];
  if (mode === 'agent' && !creditRuntime) { $('credits-status').textContent = '请选择要查询的 Runtime。'; return; }
  if (mode === 'agent' && !agentType) { $('credits-status').textContent = 'AI 云电脑的计费 AgentType 枚举尚待确认，请填写服务端确认的类型；不会默认使用 OpenClaw。'; return; }
  creditsLoading = true; controls(); $('credits-results').replaceChildren(); $('credits-status').textContent = '正在查询积分服务…';
  try {
    const result = await queryCredits(client, ctx(scope), {mode,agentType,agentIds});
    if (scope.signal.aborted || request !== creditsRequest) return;
    const number = value => value === undefined || value === null || value === '' || !Number.isFinite(Number(value)) ? '—' : Number(value).toLocaleString('zh-CN', {maximumFractionDigits:5});
    const card = (title, fields) => {
      const node = element('article', '', 'card'); node.append(element('strong', title));
      for (const [label, value] of fields) node.append(element('p', `${label}：${value}`));
      $('credits-results').append(node);
    };
    for (const p of result.packages) card(`套餐 · ${p.agentId}`, [['总积分',number(p.totalCredit)],['已用积分',number(p.usedCredit)],['到期时间',p.expiredTime || '—']]);
    for (const item of result.usage?.usageInfoList || []) {
      const u = item.usageInfo;
      const fields = [['累计使用',number(u.totalUsedCredit)],['今日使用',number(u.dayUsedCredit)],['本周使用',number(u.weekUsedCredit)],['周期额度',number(u.periodTotalCredit)],['周期已用',number(u.periodUsedCredit)]];
      fields.push(...(mode === 'user' ? [['剩余额度',number(u.remainCredit)],['当前套餐剩余',number(u.currentRemainCredit)],['当前套餐总额',number(u.currentTotalCredit)],['当前套餐已用',number(u.currentUsedCredit)]] : [['总额度',number(u.totalCredit)],['告警阈值',number(u.warnPercent)]]));
      card(`用量 · ${item.usageInfoKey || '未命名范围'}`, fields);
      if (u.creditTrendList?.length) card('用量趋势', u.creditTrendList.map(point => [point.timePoint || '未知时间', number(point.usedCredit)]));
    }
    $('credits-status').textContent = result.usageError ? `套餐已查询，用量查询失败：${errorSummary(result.usageError)}` : mode === 'agent' && !result.packages.length ? '未返回套餐绑定，不代表积分消耗为零。' : !result.usage?.usageInfoList.length ? '未返回用量数据，不代表积分消耗为零。' : '查询完成。各计费范围独立展示，不重复累加；周期积分已由 SDK 换算。';
  } catch (error) { if (!scope.signal.aborted && request === creditsRequest) $('credits-status').textContent = creditErrorSummary(error); }
  finally { if (!scope.signal.aborted && request === creditsRequest) { creditsLoading = false; controls(); } }
};
$('model').onchange = $('permission').onchange = () => { configDirty = true; configSave.status = '有未保存的修改。'; renderConfig(); };
$('member-form').onsubmit = event => {
  event.preventDefault(); if (!memberTarget || $('member-save').disabled) return;
  const target = memberTarget, name = $('member-name').value.trim(), agentId = $('member-agent').value;
  void action(async () => {
    if (target.scope.signal.aborted) return;
    await mutateMember(conversationAPI, ctx(target.scope), target, {name,agentId,members,agents});
    if (!target.scope.signal.aborted) { $('member-dialog').close(); log('成员操作已确认，等待同步更新。'); }
  }, 'member-error');
};
// Independent business tools are always discoverable, not conversation settings.
const businessPanels = {
  skills: $('skills').closest('details'),
  credits: [...$('inspector').querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent === '积分消耗记录'),
  knowledge: [...$('inspector').querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent === '知识库'),
  files: element('section'),
};
const cloudPanels = ['files', 'knowledge'].map(kind => {
  const host = element('section'); businessPanels[kind].replaceChildren(host);
  if (businessPanels[kind].tagName === 'DETAILS') { const summary = element('summary', '知识库'); summary.hidden = true; businessPanels[kind].prepend(summary); }
  return mountCloudFiles(host, kind, () => client && agentAPI ? {api: agentAPI, signal: account.signal} : undefined);
});
for (const panel of Object.values(businessPanels)) {
  panel.hidden = true;
  if (panel.tagName === 'DETAILS') { panel.open = true; const summary = panel.querySelector('summary'); if (summary) summary.hidden = true; }
  $('business-content').append(panel);
}
for (const button of document.querySelectorAll('[data-business]')) button.onclick = () => {
  if (button.dataset.business === 'credits' && !$('credits-runtime').value && runtimeId) $('credits-runtime').value = runtimeId;
  for (const [name, panel] of Object.entries(businessPanels)) panel.hidden = name !== button.dataset.business;
  $('business-title').textContent = button.textContent;
  $('business-dialog').showModal();
  for (const item of document.querySelectorAll('[data-business]')) item.setAttribute('aria-expanded', String(item === button));
  if (button.dataset.business === 'skills' && runtimeId && skillTarget() && skillsPhase === 'idle') void loadSkills();
};
for (const button of document.querySelectorAll('[data-business]')) { button.setAttribute('aria-label', button.textContent); button.setAttribute('aria-haspopup', 'dialog'); }
$('business-dialog').addEventListener('close', () => { for (const item of document.querySelectorAll('[data-business]')) item.setAttribute('aria-expanded', 'false'); });
$('login-mode').onchange = () => {
  $('code-fields').hidden = $('login-mode').value !== 'code'; $('login-fields').hidden = $('login-mode').value !== 'login';
  $('login-region-fields').hidden = $('login-mode').value === 'desktop';
};
for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => $(button.dataset.close).close();
$('disconnect').onclick = () => { void disconnect().catch(report); };
$('runtime').onchange = () => action(() => selectRuntime($('runtime').value));
$('refresh').onclick = () => action(() => selectRuntime(runtimeId));
$('archive-filter').onchange = () => action(loadConversations);
$('conversation-refresh').onclick = () => action(loadConversations);
$('conversation-search-form').onsubmit = e => { e.preventDefault(); void action(loadConversations); };
$('conversation-detail').onclick = () => action(async () => {
  const scope = conversation, ref = { runtimeId, conversationId: selected.conversationId };
  const result = await conversationAPI.getConversation(ctx(scope), ref);
  if (!scope.signal.aborted) showDetail(result.data);
});
$('messages-refresh').onclick = () => action(refreshMessages);
$('messages-bottom').onclick = () => { $('messages').scrollTop = $('messages').scrollHeight; };
$('skill-kind').onchange = () => { resetSkills(); if (runtimeId) void loadSkills(); };
$('skill-search').oninput = renderSkills;
$('skill-category').onchange = renderSkills;
$('skills-refresh').onclick = () => { void loadSkills(); };
for (const id of ['skill-target-id', 'skill-provider', 'skill-platform']) $(id).onchange = () => { resetSkills(); if (runtimeId && skillTarget()) void loadSkills(); };
async function loadSkills() {
  if (!client || !runtimeId || !skillTarget() || ['loading', 'mutating'].includes(skillsPhase)) return;
  await skillController.load($('skill-kind').value);
}
$('agent-search').oninput = renderAgents;
$('agent-filter').onclick = () => { showAllAgents = !showAllAgents; renderAgents(); };
$('create-open').onclick = () => openCreate();
$('settings-toggle').onclick = () => {
  const open = $('inspector').hidden;
  $('inspector').hidden = !open;
  $('workspace').classList.toggle('with-inspector', open);
  $('settings-toggle').setAttribute('aria-expanded', String(open));
};
$('new-mode').onchange = creationOptions; $('new-agent').onchange = controls;
$('create-form').onsubmit = e => { e.preventDefault(); void action(async () => {
  if (uncertain || creationConfirmed) return;
  const scope = device; $('create-error').textContent = '';
  let request;
  try { request = createRequest({ runtimeId, name: $('new-name').value, mode: $('new-mode').value, agentId: $('new-agent').value, memberIds: [...$('member-options').querySelectorAll('input:checked')].map(i => i.value) }, agents); }
  catch (e) { $('create-error').textContent = e.message; return; }
  $('create-state').textContent = '正在创建，最多等待 30 秒；请勿重复提交。';
  try {
    const ref = await conversationAPI.createConversation(ctx(scope), request);
    if (scope.signal.aborted) return;
    creationConfirmed = true;
    $('create-state').textContent = `创建已确认：${ref.conversationId}。等待会话同步。`; log(`创建已确认 ${ref.conversationId}`);
    $('create-state').textContent += ' 最多继续等待同步 60 秒；可退出连接结束等待。';
    const created = await waitForConversation(conversationAPI, ref, { signal: scope.signal });
    if (scope.signal.aborted) return;
    if (created) { $('create-dialog').close(); await selectConversation(created); }
    else $('create-state').textContent = `创建已确认：${ref.conversationId}。同步等待已结束，请刷新会话列表；不要重复创建。`;
  } catch (e) { if (!scope.signal.aborted) { $('create-state').textContent = creationConfirmed ? '会话已创建，但同步或加载失败；不要重复创建。' : '本次等待结束。'; throw e; } }
}, 'create-error'); };
function openEdit(kind) {
  if (!selected || busy || uncertain) return;
  editTarget = {kind, value:{...selected}, scope:conversation};
  const rename = kind === 'rename';
  $('edit-title').textContent = rename ? '修改会话名称' : selected.archived ? '取消归档' : '归档会话';
  $('edit-name').hidden = !rename; $('edit-label').hidden = !rename; $('edit-name').required = rename;
  $('edit-name').value = selected.name || ''; $('edit-error').textContent = '';
  $('edit-description').textContent = rename ? '修改后，列表和标题将以同步结果更新。' : `会话：${selected.name}。${selected.archived ? '恢复到进行中列表。' : '归档不是删除，可从已归档列表恢复。'}`;
  $('edit-save').textContent = rename ? '保存名称' : '确认'; controls(); $('edit-dialog').showModal();
}
$('rename').onclick = () => openEdit('rename');
$('archive').onclick = () => openEdit('archive');
$('edit-form').onsubmit = e => { e.preventDefault(); const target = editTarget;
  if (!target || busy || uncertain || target.scope.signal.aborted) return;
  const name = $('edit-name').value.trim();
  if (target.kind === 'rename' && !name) { $('edit-error').textContent = '请输入会话名称。'; return; }
  $('edit-error').textContent = '正在提交，请勿重复操作…';
  void action(async () => {
    if (target.kind === 'rename') await conversationAPI.renameConversation(ctx(target.scope), {runtimeId:target.value.runtimeId,conversationId:target.value.conversationId,name});
    else await changeArchive(conversationAPI, ctx(target.scope), target.value);
    if (target.scope.signal.aborted) return;
    $('edit-dialog').close(); log('会话修改已获回执，等待列表同步。');
    if (target.kind === 'archive') clearConversation();
    await loadConversations();
  }, 'edit-error');
};
$('conversations-more').onclick = () => action(async () => {
  const scope = conversationList; const s = await conversationAPI.listConversations(ctx(scope), { ...activeConversationQuery, cursor: conversationCursor });
  if (!scope.signal.aborted) { conversations = mergePage(conversations, s.data.items, 'conversationId'); conversationCursor = s.data.nextCursor; renderConversations(); }
});
$('messages-more').onclick = () => action(async () => {
  const scope = conversation; const s = await conversationAPI.listMessages(ctx(scope), { runtimeId, conversationId: selected.conversationId, cursor: messageCursor, limit: 50 });
  if (!scope.signal.aborted) { messageEpoch++; messages = mergePage(s.data.items, messages, 'messageId'); messageCursor = s.data.nextCursor; syncPrinter(); renderMessages(); }
});
$('prompt').oninput = controls;
for (const [button, input] of [['image-pick', 'image-input'], ['file-pick', 'file-input']]) {
  $(button).onclick = () => $(input).click();
  $(input).onchange = async event => {
    const draft = attachmentDraft, files = [...event.target.files]; event.target.value = '';
    try { await draft?.add(files); } catch (error) { if (!draft?.closed) log(errorSummary(error)); }
  };
}
$('prompt').addEventListener('paste', event => {
  const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
  if (!files.length || $('image-pick').disabled) return;
  event.preventDefault(); void attachmentDraft?.add(files).catch(error => log(errorSummary(error)));
});
$('prompt').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!$('send').disabled) $('composer').requestSubmit(); } };
$('composer').onsubmit = async e => {
  e.preventDefault(); if ($('send').disabled) return;
  const scope = conversation; sending = true; controls();
  const draft = attachmentDraft, attachmentIds = draft?.readyIds || [];
  try {
    const current = conversationAPI.sendMessageStream({ signal: scope.signal, timeout: 600000 }, { runtimeId, conversationId: selected.conversationId, text: $('prompt').value, ...(attachmentIds.length ? { attachmentIds } : {}) }); stream = current; controls();
    void current.result.catch(() => {});
    const pump = (async () => { for await (const chunk of current) { if (scope.signal.aborted) return; if (chunk.kind === 'turn') log(`Turn ${chunk.turn.state}`); } })(); void pump.catch(() => {});
    await current.accepted; if (!scope.signal.aborted) { $('prompt').value = ''; draft?.accepted(attachmentIds); log('消息已受理'); }
    await Promise.all([current.result, pump]); if (!scope.signal.aborted) log('执行结束，正文以 SDK 消息订阅为准');
  } catch (error) { if (!scope.signal.aborted) report(error); }
  finally { if (!scope.signal.aborted) { sending = false; stream = undefined; controls(); } }
};
$('stop').onclick = () => action(async () => { await stream?.cancel(ctx(conversation)); log('停止请求已提交，等待最终状态'); });
$('config-form').onsubmit = e => { e.preventDefault(); if ($('config-save').disabled) return; void action(async () => {
  const scope = conversation, ref = { runtimeId, conversationId: selected.conversationId };
  const config = {};
  if ($('model').value && $('model').value !== configuration.desired.modelId) config.modelId = $('model').value;
  if ($('permission').value && $('permission').value !== configuration.desired.permissionPreset) config.permissionPreset = $('permission').value;
  if (!Object.keys(config).length) { $('config-status').textContent = '配置没有变化。'; return; }
  // Match Shell's single-option mutation; do not imply a CAS or an atomic batch.
  if (Object.keys(config).length > 1) { $('config-status').textContent = '请每次只修改模型或审批模式中的一项，保存并核对结果后再修改另一项。'; return; }
  const optionId = config.modelId !== undefined ? 'model' : 'runtime.permissionPreset';
  const save = configSave;
  save.begin(config.modelId !== undefined ? 'modelId' : 'permissionPreset', config.modelId ?? config.permissionPreset); renderConfig();
  try {
    await conversationAPI.setConversationConfigOption(ctx(scope), { ...ref, optionId, value: config.modelId ?? config.permissionPreset });
    if (scope.signal.aborted) return;
    if (save.acknowledge()) { configDirty = false; configChanged = false; }
  } catch (error) {
    if (scope.signal.aborted) return;
    save.fail(error, errorSummary(error)); log(errorSummary(error));
  }
  if (!scope.signal.aborted) {
    if (save.pending) configTimer = setTimeout(() => { if (!scope.signal.aborted) { save.expire(); renderConfig(); } }, 15000);
    renderConfig();
  }
}, 'config-status'); };
$('clear-events').onclick = () => { events = []; $('events').textContent = ''; };
window.addEventListener('pagehide', () => { void disconnect().catch(() => {}); });
controls();

import { errorSummary } from './workflow.mjs';

const terminal = new Set(['resolved', 'expired', 'orphaned']);
const stateNames = { pending: '等待处理', resolving: '处理中', resolved: '已解决', expired: '已过期', orphaned: '请求已失效', unknown: '状态未知' };
const outcomeNames = { approved: '已批准', denied: '已拒绝', replied: '已回答', dismissed: '已跳过', expired: '已过期', cancelled: '已取消', auto_approved: '已自动批准', auto_denied: '已自动拒绝' };
const statusNames = { submitted: '已提交', resolving: '处理中', approved: '已批准', denied: '已拒绝', rejected: '已拒绝', replied: '已回答', dismissed: '已跳过', expired: '已过期', cancelled: '已取消', gone: '请求已失效', resolved: '已解决', already_resolved: '已解决' };
const scopeKey = ref => ref ? JSON.stringify([ref.runtimeId, ref.conversationId]) : '';
const sameInteraction = (a, b) => a?.interactionId === b?.interactionId && a?.turnId === b?.turnId;
const invalid = message => Object.assign(new Error(message), { code: 'INVALID_ARGUMENT', outcome: 'not_started' });
const unsupported = message => Object.assign(new Error(message), { code: 'UNSUPPORTED', outcome: 'not_started' });

/** Per-interaction drafts and acknowledgements. No transport or account state is stored here. */
export class InteractionActions {
  constructor({ now = Date.now, onChange = () => {} } = {}) { this.now = now; this.onChange = () => {}; this.reset(); this.onChange = onChange; }
  reset(ref) { this.ref = ref; this.key = scopeKey(ref); this.epoch = (this.epoch || 0) + 1; this.rows = new Map(); this.drafts = new Map(); this.operations = new Map(); this.onChange(); }
  bind(ref) { if (scopeKey(ref) !== this.key) this.reset(ref); }
  snapshot(value) {
    const rows = new Map();
    for (const row of value?.data || []) {
      if (!this.ref || row.runtimeId !== this.ref.runtimeId || row.conversationId !== this.ref.conversationId || !row.interactionId) continue;
      const prior = this.rows.get(row.interactionId);
      if (prior && !sameInteraction(prior, row)) { this.drafts.delete(row.interactionId); this.operations.delete(row.interactionId); }
      rows.set(row.interactionId, row);
      if (row.kind === 'question') {
        const old = this.drafts.get(row.interactionId) || new Map();
        const next = new Map();
        for (const question of row.questions || []) {
          const answer = old.get(question.questionId) || { optionIds: [], text: '' };
          const options = new Set((question.options || []).map(option => option.optionId));
          next.set(question.questionId, { optionIds: answer.optionIds.filter(id => options.has(id)).slice(0, question.allowMultiple ? Infinity : 1), text: question.allowText ? answer.text : '' });
        }
        this.drafts.set(row.interactionId, next);
      }
    }
    for (const id of this.drafts.keys()) if (!rows.has(id)) this.drafts.delete(id);
    // Keep receipts for requests that disappear temporarily from the synchronized projection.
    this.rows = rows; this.onChange();
  }
  edit(id, questionId, changes) {
    const row = this.rows.get(id), question = row?.kind === 'question' && row.questions.find(item => item.questionId === questionId);
    if (!question || !this.canRespond(row)) return;
    const draft = this.drafts.get(id), previous = draft.get(questionId);
    const options = new Set(question.options.map(option => option.optionId));
    draft.set(questionId, {
      optionIds: (changes.optionIds ?? previous.optionIds).filter(value => options.has(value)).slice(0, question.allowMultiple ? Infinity : 1),
      text: question.allowText ? String(changes.text ?? previous.text) : '',
    });
  }
  answer(id) {
    const row = this.rows.get(id);
    if (row?.kind !== 'question') throw invalid('不是问答请求。');
    return { answers: row.questions.map(question => {
      const draft = this.drafts.get(id)?.get(question.questionId) || { optionIds: [], text: '' };
      return { questionId: question.questionId, optionIds: [...draft.optionIds], ...(question.allowText && draft.text ? { text: draft.text } : {}) };
    }) };
  }
  isExpired(row) { return !!row?.expiresAt && Number.isFinite(Number(row.expiresAt)) && Number(row.expiresAt) <= this.now(); }
  canRespond(row) { return !!row && row.state === 'pending' && !this.isExpired(row) && !!row.writeVersion && !this.operations.get(row.interactionId)?.blocked; }
  status(row) {
    const op = this.operations.get(row.interactionId);
    const state = this.isExpired(row) && row.state === 'pending' ? 'expired' : row.state;
    if (terminal.has(state)) return outcomeNames[row.outcome] || stateNames[state];
    if (op?.phase === 'submitting') return '正在提交…';
    if (op?.phase === 'unknown') return '结果待确认，请刷新状态；不会自动重复提交。';
    if (op?.receipt) return `${statusNames[op.receipt.status] || (op.receipt.state === 'applied' ? '已确认' : '已接收')}，等待同步结果。`;
    if (!row.writeVersion && state === 'pending') return '交互信息尚未就绪，请刷新。';
    return stateNames[state] || '状态未知';
  }
  validate(row, choice) {
    if (!this.canRespond(row)) throw invalid('此请求当前不可处理，请查看同步状态。');
    if (row.kind === 'permission') {
      if (!row.options.some(option => option.optionId === choice)) throw invalid('请选择当前请求提供的审批选项。');
      return;
    }
    if (row.kind !== 'question') throw invalid('未知交互类型。');
    if (choice?.skip) { if (!row.allowSkip) throw invalid('此问题不可跳过。'); return; }
    const answer = choice || this.answer(row.interactionId);
    for (const question of row.questions) {
      const item = answer.answers?.find(value => value.questionId === question.questionId);
      if (!item || (question.required && !item.optionIds?.length && !item.text?.trim())) throw invalid('请回答所有必填问题。');
      if ((!question.allowMultiple && item.optionIds.length > 1) || item.optionIds.some(id => !question.options.some(option => option.optionId === id))) throw invalid('所选答案已变化，请重新选择。');
      if (item.text && !question.allowText) throw invalid('此问题不接受文本答案。');
      if (item.optionIds.length > 1 || (item.optionIds.length && item.text?.trim())) throw unsupported('当前远程接口每题仅支持一个选项或一段文本；请保留一个选项，或清除选项后填写文本。');
    }
  }
  async respond(api, context, id, choice) {
    const row = this.rows.get(id); this.validate(row, choice);
    const epoch = this.epoch, operation = { phase: 'submitting', blocked: true };
    this.operations.set(id, operation); this.onChange();
    const request = { ...this.ref, interactionId: id, expectedVersion: row.writeVersion };
    try {
      const receipt = row.kind === 'permission'
        ? await api.respondPermission(context, { ...request, optionId: choice })
        : await api.respondQuestion(context, { ...request, answer: choice || this.answer(id) });
      if (epoch !== this.epoch || context.signal?.aborted || !sameInteraction(row, this.rows.get(id))) return receipt;
      operation.phase = 'acknowledged'; operation.receipt = receipt;
      // Receipt acknowledgement is not a new permission request, even if the snapshot still says pending.
      this.onChange(); return receipt;
    } catch (error) {
      if (epoch === this.epoch && !context.signal?.aborted && sameInteraction(row, this.rows.get(id))) {
        operation.error = errorSummary(error);
        operation.blocked = error?.outcome !== 'confirmed' && error?.outcome !== 'not_started';
        operation.phase = operation.blocked ? 'unknown' : 'failed';
        this.onChange();
      }
      throw error;
    }
  }
}

/** update({ api: ConversationManager, ref: ConversationRef, signal, timeout? }) owns its subscription. */
export function mountInteractions(root, { onError = () => {}, onChange = () => {} } = {}) {
  const doc = root.ownerDocument;
  const el = (tag, text = '', className = '') => Object.assign(doc.createElement(tag), { textContent: text, className });
  let session, controller, subscription, generation = 0, readBusy = false, readError = '', projection, expiryTimer;
  const model = new InteractionActions({ onChange: () => { render(); onChange(model); } });
  function active(id = generation) { return id === generation && !!session && !controller?.signal.aborted && !session.signal?.aborted; }
  function context() { return { signal: controller.signal, timeout: session.timeout || 30000 }; }
  function handleSnapshot(value) { if (!active()) return; projection = value.projection; readError = ''; model.snapshot(value); }
  function report(error) { readError = errorSummary(error); render(); onError(error); }
  async function respond(id, choice) {
    if (!active()) return;
    const epoch = generation;
    try { await model.respond(session.api, context(), id, choice); }
    catch (error) { if (active(epoch)) onError(error); }
    // Do not retry a mutation after timeout. The subscription or explicit refresh reconciles its status.
  }
  async function refresh() {
    if (!active() || readBusy) return;
    const epoch = generation; readBusy = true; render();
    try {
      const snapshot = await session.api.listInteractions(context(), { ...session.ref, state: 'all' });
      if (active(epoch)) handleSnapshot(snapshot);
    } catch (error) { if (active(epoch)) report(error); }
    finally { if (epoch === generation) { readBusy = false; render(); } }
  }
  function receipt(row, card) {
    const op = model.operations.get(row.interactionId);
    if (op?.error) card.append(el('p', op.error, 'interaction-error'));
    if (!op?.receipt) return;
    const value = op.receipt, details = el('details'), summary = el('summary', '查看处理回执');
    details.append(summary, el('pre', JSON.stringify({ interactionId: value.interactionId, state: value.state, status: value.status, outcome: value.outcome, selectedOptionId: value.selectedOptionId, resolvedAt: value.resolvedAt, isAuto: value.isAuto }, null, 2)));
    card.append(details);
  }
  function questionForm(row, card) {
    const form = el('form', '', 'interaction-form');
    const writable = model.canRespond(row);
    for (const question of row.questions) {
      const field = el('fieldset'), legend = el('legend', `${question.title}${question.required ? '（必填）' : '（可选）'}`);
      field.disabled = !writable; field.append(legend);
      if (question.allowMultiple || (question.allowText && question.options.length)) field.append(el('p', '当前远程接口每题仅支持一个选项或一段文本；暂不支持同题多选或同时提交选项与文本。', 'interaction-hint'));
      const draft = model.drafts.get(row.interactionId)?.get(question.questionId);
      for (const option of question.options) {
        const label = el('label', '', 'interaction-option'), input = el('input');
        input.type = question.allowMultiple ? 'checkbox' : 'radio'; input.name = JSON.stringify([row.interactionId, question.questionId]); input.value = option.optionId; input.checked = !!draft?.optionIds.includes(option.optionId);
        input.dataset.interactionField = JSON.stringify([row.interactionId, question.questionId, option.optionId]);
        input.onchange = () => {
          const answer = model.drafts.get(row.interactionId).get(question.questionId);
          const ids = question.allowMultiple ? new Set(answer.optionIds) : new Set();
          if (input.checked) ids.add(option.optionId); else ids.delete(option.optionId);
          model.edit(row.interactionId, question.questionId, { optionIds: [...ids] });
        };
        label.append(input, doc.createTextNode(option.label)); field.append(label);
      }
      if (question.allowText) {
        const label = el('label', question.options.length ? '自定义回答（与选项二选一）' : '回答'), input = el('textarea'); input.value = draft?.text || ''; input.rows = 2;
        input.dataset.interactionField = JSON.stringify([row.interactionId, question.questionId, 'text']);
        input.oninput = () => model.edit(row.interactionId, question.questionId, { text: input.value }); label.append(input); field.append(label);
      }
      form.append(field);
    }
    const actions = el('div', '', 'resource-actions'), send = el('button', '提交回答'); send.type = 'submit'; send.disabled = !writable;
    const status = el('p'); status.setAttribute('role', 'status');
    form.onsubmit = event => {
      event.preventDefault();
      try { model.validate(row); void respond(row.interactionId); }
      catch (error) { status.textContent = error.message; }
    };
    actions.append(send);
    if (row.allowSkip) { const skip = el('button', '跳过'); skip.type = 'button'; skip.disabled = !writable; skip.onclick = () => void respond(row.interactionId, { skip: true }); actions.append(skip); }
    form.append(actions, status); card.append(form);
  }
  function render() {
    const focused = doc.activeElement;
    const focus = focused?.dataset.interactionField && root.contains?.(focused)
      ? { key: focused.dataset.interactionField, start: focused.selectionStart, end: focused.selectionEnd } : undefined;
    clearTimeout(expiryTimer); root.replaceChildren();
    const header = el('div', '', 'resource-actions'), title = el('strong', '工具审批与问题'), refreshButton = el('button', readBusy ? '刷新中…' : '刷新状态');
    refreshButton.type = 'button'; refreshButton.disabled = !session || readBusy; refreshButton.onclick = () => void refresh(); header.append(title, refreshButton); root.append(header);
    const status = el('p', !session ? '选择会话后查看审批与问题。' : readError || (projection?.phase === 'ready' ? '实时同步；提交后等待处理结果。' : '正在同步交互状态…'));
    status.setAttribute('role', 'status'); root.append(status);
    const rows = [...model.rows.values()];
    rows.sort((a, b) => Number(terminal.has(a.state)) - Number(terminal.has(b.state)));
    if (session && !rows.length && projection?.phase === 'ready' && !readError) root.append(el('p', '当前没有审批或问题。', 'empty-state'));
    let nextExpiry = Infinity;
    for (const row of rows) {
      const card = el('article', '', 'card interaction-card'); card.dataset.interactionId = row.interactionId;
      card.append(el('strong', row.title || (row.kind === 'permission' ? '工具操作审批' : 'Agent 问题')), el('small', model.status(row)));
      if (row.kind === 'permission') {
        const actions = el('div', '', 'resource-actions');
        for (const option of row.options) { const button = el('button', option.label); button.type = 'button'; button.disabled = !model.canRespond(row); button.onclick = () => void respond(row.interactionId, option.optionId); actions.append(button); }
        card.append(actions);
      } else if (row.kind === 'question') questionForm(row, card);
      receipt(row, card); root.append(card);
      const expiry = Number(row.expiresAt); if (row.state === 'pending' && expiry > Date.now()) nextExpiry = Math.min(nextExpiry, expiry);
    }
    if (nextExpiry !== Infinity) expiryTimer = setTimeout(render, Math.min(2147483647, Math.max(1, nextExpiry - Date.now())));
    if (focus) {
      const field = [...(root.querySelectorAll?.('[data-interaction-field]') || [])].find(node => node.dataset.interactionField === focus.key);
      if (field && !field.disabled && model.canRespond(model.rows.get(JSON.parse(focus.key)[0]))) {
        field.focus();
        if (typeof focus.start === 'number' && typeof field.setSelectionRange === 'function') field.setSelectionRange(focus.start, focus.end);
      }
    }
  }
  let unlinkSignal = () => {};
  function close() {
    generation++; controller?.abort(); subscription?.unsubscribe(); subscription = undefined; unlinkSignal(); unlinkSignal = () => {};
    session = undefined; readBusy = false; readError = ''; projection = undefined; clearTimeout(expiryTimer); model.reset();
  }
  async function update(next) {
    close();
    if (!next?.api || !next.ref?.runtimeId || !next.ref?.conversationId || next.signal?.aborted) return;
    session = next; controller = new AbortController(); model.bind(next.ref); const epoch = generation;
    const abort = () => { if (epoch === generation) close(); };
    next.signal?.addEventListener('abort', abort, { once: true }); unlinkSignal = () => next.signal?.removeEventListener('abort', abort);
    render();
    try {
      const sub = await next.api.subscribeInteractions(context(), { ...next.ref, state: 'all' }, {
        onSnapshot: value => { if (active(epoch)) handleSnapshot(value); }, onError: error => { if (active(epoch)) report(error); },
      });
      if (!active(epoch)) sub.unsubscribe(); else subscription = sub;
    } catch (error) { if (active(epoch)) report(error); }
  }
  render();
  return { update, onSnapshot: handleSnapshot, refresh, close, model };
}

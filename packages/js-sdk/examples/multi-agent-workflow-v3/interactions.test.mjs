import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InteractionActions, mountInteractions } from './interactions.mjs';

const ref = { runtimeId: 'runtime-1', conversationId: 'conversation-1' };
const permission = (overrides = {}) => ({ ...ref, interactionId: 'permission-1', turnId: 'turn-1', kind: 'permission', title: 'Execute command?', state: 'pending', revision: '7', writeVersion: 'version-7', deliveryState: 'delivered', options: [{ optionId: 'once', label: '仅此次允许' }, { optionId: 'deny', label: '拒绝' }], ...overrides });
const question = (overrides = {}) => ({ ...permission(), interactionId: 'question-1', kind: 'question', title: '请选择发布目标', allowSkip: true, questions: [
  { questionId: 'target', title: '目标', options: [{ optionId: 'staging', label: '测试' }, { optionId: 'production', label: '生产' }], allowText: false, allowMultiple: false, required: true },
  { questionId: 'checks', title: '检查项', options: [{ optionId: 'lint', label: 'Lint' }, { optionId: 'tests', label: 'Tests' }], allowText: true, allowMultiple: true, required: false },
], ...overrides });
const snapshot = rows => ({ data: rows, projection: { phase: 'ready', coverage: 'complete' } });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function state(rows = [permission()]) { const model = new InteractionActions(); model.bind(ref); model.snapshot(snapshot(rows)); return model; }

test('permission uses the current legal option and SDK write version; waits for synchronization without replay', async () => {
  const model = state(), response = deferred(), requests = [];
  const api = { respondPermission: async (ctx, request) => { requests.push({ ctx, request }); return response.promise; } };
  const signal = new AbortController().signal;
  const pending = model.respond(api, { signal }, 'permission-1', 'once');
  assert.equal(model.canRespond(model.rows.get('permission-1')), false);
  await assert.rejects(model.respond(api, {}, 'permission-1', 'once'), { code: 'INVALID_ARGUMENT' });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].request, { ...ref, interactionId: 'permission-1', expectedVersion: 'version-7', optionId: 'once' });
  response.resolve({ interactionId: 'permission-1', state: 'pending', status: 'resolving', selectedOptionId: 'once' });
  await pending; model.snapshot(snapshot([permission()]));
  assert.equal(model.canRespond(model.rows.get('permission-1')), false);
  assert.match(model.status(model.rows.get('permission-1')), /等待同步/);
  model.snapshot(snapshot([permission({ state: 'resolved', outcome: 'approved' })]));
  assert.equal(model.status(model.rows.get('permission-1')), '已批准');
});

test('question drafts survive synchronized updates and send one choice or text per question', async () => {
  const model = state([question()]);
  model.edit('question-1', 'target', { optionIds: ['staging'] });
  model.edit('question-1', 'checks', { text: '运行回归测试' });
  model.snapshot(snapshot([question({ revision: '8', writeVersion: 'version-8' })]));
  let request;
  await model.respond({ respondQuestion: async (_ctx, value) => { request = value; return { interactionId: value.interactionId, state: 'applied', status: 'replied' }; } }, {}, 'question-1');
  assert.deepEqual(request, { ...ref, interactionId: 'question-1', expectedVersion: 'version-8', answer: { answers: [
    { questionId: 'target', optionIds: ['staging'] },
    { questionId: 'checks', optionIds: [], text: '运行回归测试' },
  ] } });
});

test('unsupported multi-select and choice plus text are rejected before SDK invocation', async () => {
  const model = state([question()]); let calls = 0;
  const api = { respondQuestion: async () => { calls++; return { state: 'pending' }; } };
  model.edit('question-1', 'target', { optionIds: ['staging'] });
  model.edit('question-1', 'checks', { optionIds: ['lint', 'tests'] });
  await assert.rejects(model.respond(api, {}, 'question-1'), { code: 'UNSUPPORTED', outcome: 'not_started' });
  assert.equal(model.canRespond(model.rows.get('question-1')), true);
  model.edit('question-1', 'checks', { optionIds: ['tests'], text: 'verify' });
  await assert.rejects(model.respond(api, {}, 'question-1'), { code: 'UNSUPPORTED' });
  assert.equal(calls, 0);
  model.edit('question-1', 'checks', { optionIds: ['tests'], text: '  ' });
  await model.respond(api, {}, 'question-1'); assert.equal(calls, 1);
});

test('optional unanswered questions remain in their original answer positions', async () => {
  const row = question(); row.questions[0].required = false;
  const model = state([row]); model.edit('question-1', 'checks', { text: 'only answer the later question' });
  let request;
  await model.respond({ respondQuestion: async (_ctx, value) => { request = value; return { state: 'pending' }; } }, {}, 'question-1');
  assert.deepEqual(request.answer.answers, [
    { questionId: 'target', optionIds: [] },
    { questionId: 'checks', optionIds: [], text: 'only answer the later question' },
  ]);
});

test('required answers, unauthorized options and skip permissions prevent invalid requests', async () => {
  const model = state([permission(), question({ allowSkip: false })]); let calls = 0;
  const api = { respondQuestion: async () => { calls++; }, respondPermission: async () => { calls++; } };
  await assert.rejects(model.respond(api, {}, 'permission-1', 'allow-all'), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(model.respond(api, {}, 'question-1'), /必填/);
  await assert.rejects(model.respond(api, {}, 'question-1', { skip: true }), /不可跳过/);
  model.snapshot(snapshot([question()]));
  api.respondQuestion = async (_ctx, request) => { calls++; assert.deepEqual(request.answer, { skip: true }); return { state: 'pending' }; };
  await model.respond(api, {}, 'question-1', { skip: true });
  assert.equal(calls, 1);
});

test('changed questions retain valid draft values and remove invalid choices', () => {
  const model = state([question()]);
  model.edit('question-1', 'checks', { optionIds: ['lint', 'tests'], text: 'manual check' });
  const row = question(); row.questions[1].options = [{ optionId: 'tests', label: 'Tests' }];
  model.snapshot(snapshot([row]));
  assert.deepEqual(model.answer('question-1').answers[1], { questionId: 'checks', optionIds: ['tests'], text: 'manual check' });
  model.bind({ ...ref, conversationId: 'another' });
  assert.equal(model.rows.size, 0); assert.equal(model.drafts.size, 0); assert.equal(model.operations.size, 0);
});

test('unknown outcomes stay blocked across pending snapshots, while confirmed failure permits a manual retry', async () => {
  const model = state(); let calls = 0;
  const error = { code: 'OUTCOME_UNKNOWN', outcome: 'unknown' };
  await assert.rejects(model.respond({ respondPermission: async () => { calls++; throw error; } }, {}, 'permission-1', 'deny'));
  model.snapshot(snapshot([permission({ writeVersion: 'new-version' })]));
  await assert.rejects(model.respond({}, {}, 'permission-1', 'deny'), { code: 'INVALID_ARGUMENT' });
  assert.equal(calls, 1); assert.match(model.status(model.rows.get('permission-1')), /结果待确认/);
  const retry = state();
  await assert.rejects(retry.respond({ respondPermission: async () => { throw { code: 'BUSINESS_REJECTED', outcome: 'confirmed' }; } }, {}, 'permission-1', 'deny'));
  assert.equal(retry.canRespond(retry.rows.get('permission-1')), true);
});

test('expired or incomplete interactions cannot submit, and a late reply cannot mutate a new conversation', async () => {
  const model = new InteractionActions({ now: () => 1000 }); model.bind(ref);
  model.snapshot(snapshot([permission({ expiresAt: '900' }), permission({ interactionId: 'no-version', writeVersion: undefined })]));
  for (const row of model.rows.values()) assert.equal(model.canRespond(row), false);
  model.snapshot(snapshot([permission()]));
  const response = deferred(), pending = model.respond({ respondPermission: () => response.promise }, {}, 'permission-1', 'once');
  model.bind({ ...ref, conversationId: 'new-conversation' });
  response.resolve({ state: 'applied', status: 'approved' }); await pending;
  assert.equal(model.operations.size, 0); assert.equal(model.rows.size, 0);
});

// Minimal DOM fixture for the actual mount/controller lifecycle and form events.
class Node {
  constructor(tag, ownerDocument) { this.tagName = tag; this.ownerDocument = ownerDocument; this.children = []; this.dataset = {}; this.textContent = ''; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = [...children]; }
  setAttribute(name, value) { this[name] = value; }
  contains(node) { return nodes(this).includes(node); }
  querySelectorAll() { return nodes(this).filter(node => node.dataset.interactionField); }
  focus() { this.ownerDocument.activeElement = this; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  set innerHTML(_value) { throw new Error('Unsafe HTML interpolation'); }
}
const dom = () => { const document = { createElement: tag => new Node(tag, document), createTextNode: text => Object.assign(new Node('#text', document), { textContent: text }) }; return document.createElement('section'); };
const nodes = root => [root, ...root.children.flatMap(nodes)];

test('mounted controls keep approvals interactive independently and unsubscribe stale observers', async () => {
  const root = dom(), oldSubscribe = deferred(), observers = [], unsubscribed = [];
  const api = {
    subscribeInteractions: async (_ctx, _req, observer) => { observers.push(observer); return observers.length === 1 ? oldSubscribe.promise : { unsubscribe: () => unsubscribed.push('new') }; },
    listInteractions: async () => snapshot([]),
  };
  const view = mountInteractions(root);
  const first = view.update({ api, ref });
  await view.update({ api, ref: { ...ref, conversationId: 'new' } });
  observers[0].onSnapshot(snapshot([permission()]));
  assert.equal(view.model.rows.size, 0);
  oldSubscribe.resolve({ unsubscribe: () => unsubscribed.push('old') }); await first;
  assert.deepEqual(unsubscribed, ['old']);
  observers[1].onSnapshot(snapshot([permission({ conversationId: 'new', title: '<script>never execute</script>' })]));
  const buttons = nodes(root).filter(node => node.tagName === 'button' && node.textContent === '仅此次允许');
  assert.equal(buttons.length, 1); assert.equal(buttons[0].disabled, false);
  assert.ok(nodes(root).some(node => node.textContent === '<script>never execute</script>'));
  view.close(); assert.deepEqual(unsubscribed, ['old', 'new']);
});

test('mounted question form handles required answers, choices and text via DOM events', async () => {
  const root = dom(); let observer, request;
  const api = { subscribeInteractions: async (_ctx, _req, value) => { observer = value; return { unsubscribe() {} }; }, respondQuestion: async (_ctx, value) => { request = value; return { interactionId: value.interactionId, state: 'pending' }; } };
  const view = mountInteractions(root); await view.update({ api, ref }); observer.onSnapshot(snapshot([question()]));
  let form = nodes(root).find(node => node.tagName === 'form'); form.onsubmit({ preventDefault() {} });
  assert.equal(request, undefined); assert.ok(nodes(form).some(node => /必填/.test(node.textContent)));
  const radio = nodes(root).find(node => node.tagName === 'input' && node.value === 'staging'); radio.checked = true; radio.onchange();
  const check = nodes(root).find(node => node.tagName === 'input' && node.value === 'tests'); check.checked = true; check.onchange();
  const text = nodes(root).find(node => node.tagName === 'textarea'); text.value = 'verify'; text.oninput(); text.focus(); text.setSelectionRange(2, 4);
  observer.onSnapshot(snapshot([question({ writeVersion: 'later' })]));
  const retained = nodes(root).find(node => node.tagName === 'textarea');
  assert.equal(retained.value, 'verify'); assert.equal(root.ownerDocument.activeElement, retained);
  assert.equal(retained.selectionStart, 2); assert.equal(retained.selectionEnd, 4);
  form = nodes(root).find(node => node.tagName === 'form'); form.onsubmit({ preventDefault() {} });
  assert.equal(request, undefined); assert.ok(nodes(form).some(node => /每题仅支持一个/.test(node.textContent)));
  const checkbox = nodes(root).find(node => node.tagName === 'input' && node.value === 'tests'); checkbox.checked = false; checkbox.onchange();
  form.onsubmit({ preventDefault() {} }); await Promise.resolve();
  assert.equal(request.expectedVersion, 'later'); assert.deepEqual(request.answer.answers[0].optionIds, ['staging']);
  assert.deepEqual(request.answer.answers[1], { questionId: 'checks', optionIds: [], text: 'verify' });
  view.close();
});

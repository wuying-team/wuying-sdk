import { describe, expect, it, vi } from 'vitest';
import { nativeInteractions, interactionCommand, interactionResult } from './native-interactions';
import { InteractionAdapter } from './interaction-adapter';
import { NativeProjection, nativeEntityKey, nativePayload } from './native-projection';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { BusinessError } from './common';
import type { CommandRequest, ReplicaRow } from './ports';
import { testScope } from './test-fixture';

function hub(id: number, type: string, body: object, source = 'child', root = 'root', turn = 'turn', agent = 'agent'): ReplicaRow {
  const wire = { ID: id, Source: 'hub', DataType: 'hub_frame', EntityKey: String(id), RootConversationID: root,
    Payload: JSON.stringify({ frame_type: type, body: { type, ...body }, sequence: id, timestamp: id, conversation_id: source,
      presentation_conversation_id: root, run_id: turn, agent_id: agent, visibility: 'public' }) };
  return { table: 'native_outbox', key: nativeEntityKey(wire), version: String(id), data: wire };
}
function store(id: number, changes: object = {}): ReplicaRow {
  const wire = { ID: id, Source: 'store', DataType: 'permission', EntityKey: 'perm-request', RootConversationID: 'root',
    Payload: JSON.stringify({ op: 'upsert', permission_id: 'perm-request', conversation_id: 'child', root_conversation_id: 'root',
      turn_id: 'turn', agent_id: 'agent', kind: 'permission', lifecycle_status: 'pending', delivery_status: 'delivered', action: '', ...changes }) };
  return { table: 'native_outbox', key: nativeEntityKey(wire), version: String(id), data: wire };
}
function permission(id = 1, options: unknown[] = [{ id: 'approve-tool', label: 'Allow once', kind: 'allow_once' }, { id: 'reject-tool', label: 'Reject', kind: 'reject_once' }]): ReplicaRow {
  return hub(id, 'RUN_FINISHED', { outcome: { type: 'interrupt', interrupts: [{ id: 'perm-request', reason: 'confirmation', message: 'Read file',
    metadata: { id: 'perm-request', title: 'Read file', options } }] } });
}
function question(): ReplicaRow {
  return hub(1, 'RUN_FINISHED', { outcome: { type: 'interrupt', interrupts: [{ id: 'question-request', reason: 'input_required',
    metadata: { questions: [
      { questionId: 'scope', question: 'Scopes?', multiple: true, allowCustom: false, options: [{ id: 'repo', value: 'repository', label: 'Repository' }, { id: 'repo', value: 'workspace', label: 'Workspace' }] },
      { questionId: 'note', question: 'Details?', options: [], allowCustom: true },
    ] } }] } });
}
const request = (rows: ReplicaRow[], optionId = 'approve-tool', key = 'request-key'): CommandRequest => ({ key, traceId: 'trace', scope: testScope,
  kind: 'interaction.permission', params: { conversationId: 'root', interactionId: 'perm-request', expectedVersion: nativeInteractions(rows, testScope)[0].interaction.writeVersion, optionId } });

describe('native interactions', () => {
  it('projects public asked-time options and replies to the exact child Agent and Turn', () => {
    const rows = [permission(), store(2)];
    const view = new NativeProjection().decode(rows, testScope);
    expect(view.interactionProjectionReady).toBe(true);
    expect(view.interactions).toMatchObject([{ interactionId: 'perm-request', conversationId: 'root', ownerConversationId: 'child',
      turnId: 'turn', agentId: 'agent', kind: 'permission', state: 'pending', deliveryState: 'delivered',
      options: [{ optionId: 'approve-tool', kind: 'allow_once' }, { optionId: 'reject-tool', kind: 'reject_once' }] }]);
    expect(interactionCommand(rows, testScope, 'interaction.permission', request(rows).params)).toEqual({ method: 'gateway.respondPermission',
      params: { conversationId: 'child', agentId: 'agent', turnId: 'turn', permissionId: 'perm-request', reply: 'allow-once' } });
    expect(nativePayload(rows[1].data)).toMatchObject({ permission_id: 'perm-request' });
  });
  it('deduplicates STATE_SNAPSHOT/RUN_FINISHED and rejects contradictory asked-time options', () => {
    const first = permission(), interrupt = JSON.parse(String(first.data.Payload)).body.outcome.interrupts[0];
    const same = hub(3, 'STATE_SNAPSHOT', { snapshot: { pendingInterrupts: [interrupt] } });
    expect(nativeInteractions([first, same, store(2)], testScope)).toHaveLength(1);
    const conflicting = permission(4, [{ id: 'approve-tool', kind: 'allow_always' }]);
    const projected = nativeInteractions([first, conflicting, same, store(2)], testScope)[0].interaction;
    expect(projected.state).toBe('unknown'); expect(projected.writeVersion).toBeUndefined();
  });
  it('does not invent default choices, Host authority, or Agent identity', () => {
    const rows = [permission(1, [{ id: 'mystery' }, { id: 'host:allow_once', kind: 'allow_once' }])];
    const projected = nativeInteractions(rows, testScope)[0].interaction;
    expect(projected).toMatchObject({ kind: 'permission', options: [] }); expect(projected.writeVersion).toBeUndefined();
    const missingAgent = permission();
    const p = JSON.parse(String(missingAgent.data.Payload)); p.agent_id = '';
    missingAgent.data.Payload = JSON.stringify(p);
    expect(nativeInteractions([missingAgent], testScope)[0].interaction.writeVersion).toBeUndefined();
    expect(nativeInteractions([store(3)], testScope)[0].interaction).toMatchObject({ state: 'pending', options: [] });
    expect(nativeInteractions([store(3)], testScope)[0].interaction.writeVersion).toBeUndefined();
  });
  it('uses Store terminal lifecycle and delivery without reviving approvals from progress frames', () => {
    const resolving = hub(4, 'CUSTOM', { name: 'agent-gateway.interaction.resolved.v1', value: { id: 'perm-request', kind: 'permission', status: 'resolving' } });
    expect(nativeInteractions([permission(), store(3, { lifecycle_status: 'resolved', action: 'denied' }), resolving], testScope)[0].interaction)
      .toMatchObject({ state: 'resolved', outcome: 'denied' });
    expect(nativeInteractions([permission(), store(3, { lifecycle_status: 'resolving', delivery_status: 'outcome_unknown' })], testScope)[0].interaction)
      .toMatchObject({ state: 'resolving', deliveryState: 'outcome_unknown' });
    const terminal = hub(5, 'CUSTOM', { name: 'agent-gateway.interaction.resolved.v1', value: { id: 'perm-request', kind: 'permission', status: 'expired', isAuto: true } });
    expect(nativeInteractions([permission(), store(2), terminal], testScope)[0].interaction).toMatchObject({ state: 'expired', outcome: 'expired' });
  });
  it('filters private/foreign frames, permission tombstones, and deleted conversations', () => {
    const privateRow = permission(), foreign = permission();
    const p = JSON.parse(String(privateRow.data.Payload)); p.visibility = 'internal'; privateRow.data.Payload = JSON.stringify(p);
    const f = JSON.parse(String(foreign.data.Payload)); f.presentation_conversation_id = 'other'; foreign.data.Payload = JSON.stringify(f);
    expect(nativeInteractions([privateRow, foreign], testScope)).toEqual([]);
    expect(nativeInteractions([permission(), store(2, { op: 'delete' })], testScope)).toEqual([]);
    const deleted = { ...store(2), data: { ...store(2).data, DataType: 'conversation', Payload: JSON.stringify({ op: 'delete', conversation_id: 'root' }) } };
    expect(nativeInteractions([permission(), deleted], testScope)).toEqual([]);
  });
  it('rejects unoffered choices, stale versions, wrong conversations, and expired requests', () => {
    const rows = [permission(), store(2)], params = request(rows).params;
    for (const patch of [{ optionId: 'always' }, { expectedVersion: 'old' }, { conversationId: 'foreign' }]) {
      expect(() => interactionCommand(rows, testScope, 'interaction.permission', { ...params, ...patch })).toThrow(BusinessError);
    }
    const expired = permission(), p = JSON.parse(String(expired.data.Payload)); p.body.outcome.interrupts[0].metadata.expiresAtMs = 1; expired.data.Payload = JSON.stringify(p);
    const expiredRows = [expired, store(2)];
    expect(() => interactionCommand(expiredRows, testScope, 'interaction.permission', request(expiredRows).params)).toThrowError(expect.objectContaining({ code: 'CONFLICT' }));
  });
  it('disables replies after the exact Turn finishes or Agent membership is revoked', () => {
    const rows = [permission(), store(2)], params = request(rows).params;
    for (const [type, payload] of [
      ['turn', { conversation_id: 'child', turn_id: 'turn', status: 'completed' }],
      ['conversation_member', { conversation_id: 'root', member_id: 'member', agent_identity_id: 'agent', status: 'removed', removed_at: '5' }],
      ['conversation_member', { conversation_id: 'root', member_id: 'member', agent_identity_id: 'agent', status: 'suspended', removed_at: '0' }],
    ] as const) {
      const row: ReplicaRow = { ...store(3), data: { ...store(3).data, DataType: type, Payload: JSON.stringify({ op: 'upsert', ...payload }) } };
      expect(nativeInteractions([...rows, row], testScope)[0].interaction.writeVersion).toBeUndefined();
      expect(() => interactionCommand([...rows, row], testScope, 'interaction.permission', params)).toThrowError(expect.objectContaining({ code: 'CONFLICT' }));
    }
    const unrelated: ReplicaRow = { ...store(3), data: { ...store(3).data, DataType: 'turn', Payload: JSON.stringify({ op: 'upsert', conversation_id: 'child', turn_id: 'other-turn', status: 'completed' }) } };
    expect(nativeInteractions([...rows, unrelated], testScope)[0].interaction.writeVersion).toBeDefined();
    const archived: ReplicaRow = { ...store(3), data: { ...store(3).data, DataType: 'conversation', Payload: JSON.stringify({ op: 'upsert', conversation_id: 'root', archived: 1 }) } };
    expect(nativeInteractions([...rows, archived], testScope)[0].interaction.writeVersion).toBeDefined();
  });
  it('normalizes question IDs and option values in provider question order', () => {
    const rows = [question(), store(2, { permission_id: 'question-request', kind: 'question' })], native = nativeInteractions(rows, testScope)[0];
    expect(native.interaction).toMatchObject({ kind: 'question', questions: [{ questionId: 'scope', options: [{ optionId: 'repo' }, { optionId: 'repo-2' }] }, { questionId: 'note', allowText: true }] });
    const answer = { answers: [{ questionId: 'note', optionIds: [], text: 'My note' }, { questionId: 'scope', optionIds: ['repo-2'] }] };
    const params = { conversationId: 'root', interactionId: 'question-request', expectedVersion: native.interaction.writeVersion, answer };
    expect(interactionCommand(rows, testScope, 'interaction.question', params)).toEqual({ method: 'gateway.respondInteraction', params: {
      agentId: 'agent', conversationId: 'child', turnId: 'turn', questionId: 'question-request', answers: ['workspace', 'My note'], rejected: false } });
    expect(interactionCommand(rows, testScope, 'interaction.question', { ...params, answer: { skip: true } }).params).toMatchObject({ rejected: true, questionId: 'question-request' });
    for (const bad of [
      { answers: [{ questionId: 'note', optionIds: [], text: 'only one question' }] },
      { answers: [{ questionId: 'scope', optionIds: ['invented'] }, { questionId: 'note', optionIds: [], text: 'test' }] },
      { answers: [{ questionId: 'scope', optionIds: ['repo'], text: 'custom forbidden' }, { questionId: 'note', optionIds: [], text: 'test' }] },
    ]) expect(() => interactionCommand(rows, testScope, 'interaction.question', { ...params, answer: bad })).toThrowError(expect.objectContaining({ code: 'INVALID_ARGUMENT' }));
    expect(() => interactionCommand(rows, testScope, 'interaction.question', { ...params, answer: { answers: [
      { questionId: 'scope', optionIds: ['repo', 'repo-2'] }, { questionId: 'note', optionIds: [], text: 'My note' },
    ] } })).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });
  it('preserves empty optional question indices instead of shifting later answers', () => {
    const row = question(), p = JSON.parse(String(row.data.Payload));
    p.body.outcome.interrupts[0].metadata.questions.unshift({ questionId: 'optional', question: 'Optional', required: false });
    row.data.Payload = JSON.stringify(p);
    const rows = [row,store(2,{permission_id:'question-request',kind:'question'})], projected = nativeInteractions(rows, testScope)[0].interaction;
    const params = { conversationId: 'root', interactionId: 'question-request', expectedVersion: projected.writeVersion, answer: { answers: [
      { questionId: 'scope', optionIds: ['repo'] }, { questionId: 'note', optionIds: [], text: 'note' },
    ] } };
    expect(interactionCommand(rows, testScope, 'interaction.question', params).params.answers).toEqual(['', 'repository', 'note']);
    p.body.outcome.interrupts[0].metadata.questions[1].allowCustom = true;
    row.data.Payload = JSON.stringify(p);
    const current = nativeInteractions(rows, testScope)[0].interaction;
    expect(() => interactionCommand(rows, testScope, 'interaction.question', { ...params, expectedVersion: current.writeVersion, answer: { answers: [
      { questionId: 'scope', optionIds: ['repo'], text: 'mixed answer' }, { questionId: 'note', optionIds: [], text: 'note' },
    ] } })).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });
  it('does not leak answers from resolved frames and preserves actual terminal status in receipts', () => {
    const resolved = hub(3, 'CUSTOM', { name: 'agent-gateway.interaction.resolved.v1', value: { id: 'question-request', kind: 'question', resolvedType: 'question.replied', answers: ['private-secret'] } });
    const projected = nativeInteractions([question(), resolved], testScope);
    expect(projected[0].interaction.state).toBe('resolved'); expect(JSON.stringify(projected[0].interaction)).not.toContain('private-secret');
    expect(interactionResult('public-id', { interactionId: 'native-id', status: 'denied', selectedOptionId: 'deny', resolvedAt: 100, isAuto: false }))
      .toEqual({ interactionId: 'public-id', state: 'applied', status: 'denied', outcome: 'denied', selectedOptionId: 'deny', resolvedAt: '100', isAuto: false });
    expect(interactionResult('public-id', { interactionId: 'native-id', status: 'resolving' })).toMatchObject({ state: 'pending', status: 'resolving' });
    expect(interactionResult('public-id', { interactionId: 'native-id', status: 'replied', selectedOptionId: 'deny' }, 'permission')).toMatchObject({ status: 'replied', outcome: 'denied' });
  });
});

describe('interaction write fence', () => {
  it('shares a single dispatch across duplicate clicks and rejects a conflicting answer', async () => {
    const rows = [permission(), store(2)], adapter = new InteractionAdapter();
    let resolve!: (v: unknown) => void;
    const send = vi.fn(() => new Promise(r => { resolve = r; }));
    const first = adapter.execute(request(rows, 'approve-tool', 'one'), rows, send);
    const duplicate = adapter.execute(request(rows, 'approve-tool', 'two'), rows, send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await adapter.execute(request(rows, 'reject-tool', 'three'), rows, send)).toEqual({ state: 'failed', code: 'CONFLICT' });
    resolve({ interactionId: 'perm-request', status: 'approved' });
    expect(await first).toEqual(await duplicate);
    expect(adapter.lookup(testScope, 'two')).toEqual({ requestKey: 'one' });
    expect(() => adapter.lookup({ ...testScope, authGeneration: 'new' }, 'two')).toThrowError(expect.objectContaining({ code: 'FORBIDDEN' }));
  });
  it('queries the original key after uncertain delivery and never resends the answer', async () => {
    const rows = [permission(), store(2)], adapter = new InteractionAdapter(), send = vi.fn().mockRejectedValue(new Error('timeout'));
    expect(await adapter.execute(request(rows), rows, send)).toEqual({ state: 'unknown' });
    expect(await adapter.execute(request(rows, 'approve-tool', 'duplicate'), rows, send)).toEqual({ state: 'unknown' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(adapter.finish(testScope, 'duplicate', { interactionId: 'perm-request', status: 'approved' })).toMatchObject({ state: 'succeeded', result: { status: 'approved' } });
    expect(await adapter.execute(request(rows, 'approve-tool', 'after-query'), rows, send)).toMatchObject({ state: 'succeeded', result: { status: 'approved' } });
    expect(await adapter.execute({ ...request(rows, 'approve-tool', 'reconnected'), scope: { ...testScope, authGeneration: 'new' } }, rows, send)).toEqual({ state: 'failed', code: 'CONFLICT' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(() => adapter.finish(testScope, 'duplicate', { interactionId: 'other', status: 'approved' })).toThrowError(expect.objectContaining({ code: 'PROTOCOL_ERROR' }));
  });
  it.each(['confirmed', 'not_started'] as const)('releases a %s admission failure for a deliberate new attempt', async outcome => {
    const rows = [permission(), store(2)], adapter = new InteractionAdapter();
    const send = vi.fn().mockRejectedValueOnce(new BusinessError('INVALID_ARGUMENT', 'rejected', outcome))
      .mockResolvedValue({ interactionId: 'perm-request', status: 'denied' });
    expect(await adapter.execute(request(rows, 'approve-tool', 'first'), rows, send)).toEqual({ state: 'failed', code: 'INVALID_ARGUMENT', failureEffect:'none' });
    expect(await adapter.execute(request(rows, 'reject-tool', 'second'), rows, send)).toMatchObject({ state: 'succeeded', result: { status: 'denied' } });
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('retains the fence for malformed receipts and post-dispatch business errors', async () => {
    for (const error of [new BusinessError('PROTOCOL_ERROR', 'malformed'), new BusinessError('BUSINESS_REJECTED', 'internal error', 'confirmed')]) {
      const rows = [permission(), store(2)], adapter = new InteractionAdapter(), send = vi.fn().mockRejectedValue(error);
      expect(await adapter.execute(request(rows), rows, send)).toEqual({ state: 'unknown' });
      expect(await adapter.execute(request(rows, 'approve-tool', 'duplicate'), rows, send)).toEqual({ state: 'unknown' });
      expect(send).toHaveBeenCalledTimes(1);
    }
  });
  it('releases a late authoritative admission rejection without replaying the old request', async () => {
    const rows = [permission(), store(2)], adapter = new InteractionAdapter(), send = vi.fn().mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ interactionId: 'perm-request', status: 'approved' });
    expect(await adapter.execute(request(rows, 'approve-tool', 'one'), rows, send)).toEqual({ state: 'unknown' });
    expect(adapter.fail(testScope, 'one', new BusinessError('INVALID_ARGUMENT', 'rejected', 'confirmed'))).toEqual({ state: 'failed', code: 'INVALID_ARGUMENT', failureEffect:'none' });
    expect(await adapter.execute(request(rows, 'approve-tool', 'two'), rows, send)).toMatchObject({ state: 'succeeded' });
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('routes production commands through Gateway relay and consumes late receipts', async () => {
    const rows = [permission(), store(2)], integration = new ProductionIntegration({ loginToken: 'unused', sessionId: 'unused', endUserId: 'unused' }, { clientId: 'unused' });
    const instance = integration as any;
    instance.targets.set(testScope.runtimeId, { scope: testScope, target: 'gateway-device', session: 'relay-session', agents: [] });
    instance.sink = { rows: async () => rows };
    const rpc = vi.spyOn(instance, 'rpc').mockRejectedValueOnce(new Error('timeout'));
    expect(await integration.command.execute(request(rows))).toEqual({ state: 'unknown' });
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ target: 'gateway-device' }), 'gateway.respondPermission', {
      agentId: 'agent', conversationId: 'child', turnId: 'turn', permissionId: 'perm-request', reply: 'allow-once' }, 'request-key', undefined);
    instance.messages = { relayGetRequest: vi.fn().mockResolvedValue({ lookup: 'found', result: { status: 'completed', data: { jsonrpc: '2.0', id: 'request-key', result: { interactionId: 'perm-request', status: 'approved' } } } }), close: async () => {} };
    expect(await integration.command.query(testScope, 'request-key')).toMatchObject({ state: 'succeeded', result: { interactionId: 'perm-request', status: 'approved' } });
    expect(rpc).toHaveBeenCalledTimes(1);
    await integration.close();
  });
});

it('normalizes a legacy adapter identity only with exact Turn and Runtime catalog evidence', () => {
  const turnWire = { ID: 3, Source: 'store', DataType: 'turn', EntityKey: 'turn', RootConversationID: 'root',
    Payload: JSON.stringify({ op: 'upsert', conversation_id: 'child', turn_id: 'turn', agent_id: 'agent', status: 'active' }) };
  const turn: ReplicaRow = { table: 'native_outbox', key: nativeEntityKey(turnWire), version: '3', data: turnWire };
  const catalog: ReplicaRow = { table: 'agent_catalog', key: testScope.runtimeId, version: '4', data: { agents: [{ id: 'agent', type: 'genericws' }] } };
  const rows = [permission(), store(2, { agent_id: 'genericws' }), turn, catalog];
  const native = nativeInteractions(rows, testScope)[0];
  expect(native.interaction).toMatchObject({ agentId: 'agent', state: 'pending' });
  expect(native.interaction.writeVersion).toBeTruthy();
  expect(interactionCommand(rows, testScope, 'interaction.permission', request(rows).params).params.agentId).toBe('agent');
  for (const bad of [rows.slice(0, 3), [rows[0], rows[1], { ...turn, data: { ...turnWire, Payload: JSON.stringify({ conversation_id: 'another', turn_id: 'turn', agent_id: 'agent' }) } }, catalog],
    [rows[0], store(2, { agent_id: 'another-agent' }), turn, catalog], [rows[0], rows[1], turn, { ...catalog, key: 'foreign-runtime' }]]) {
    const value = nativeInteractions(bad, testScope)[0].interaction;
    expect(value.writeVersion).toBeUndefined(); expect(value.unavailableReason).toBe('IDENTITY_CONFLICT');
  }
  const questionRows = rows.map(r => r === rows[0] ? question() : r === rows[1] ? store(2, { permission_id: 'question-request', agent_id: 'genericws', kind: 'question' }) : r);
  expect(nativeInteractions(questionRows, testScope)[0].interaction.writeVersion).toBeTruthy();
});

it('does not treat a contradictory stored interaction kind as a missing permission row', () => {
  const value = nativeInteractions([permission(), store(2, { kind: 'question' })], testScope)[0].interaction;
  expect(value.writeVersion).toBeUndefined(); expect(value.unavailableReason).toBe('AMBIGUOUS_REQUEST');
});

it('waits for Store lifecycle before allowing a provisional Hub question reply',()=>{const value=nativeInteractions([question()],testScope)[0].interaction;expect(value.writeVersion).toBeUndefined();expect(value.unavailableReason).toBe('DETAIL_NOT_SYNCHRONIZED');});
it('uses the same unexpired Hub detail preview for projection and submission',async()=>{
 const p=new ProductionIntegration({loginToken:'synthetic',sessionId:'session',endUserId:'user'},{clientId:'test'}),durable=[store(2,{permission_id:'question-request',kind:'question'})],preview=question(),calls:any[]=[];
 const i=nativeInteractions([...durable,preview],testScope)[0].interaction;
 Object.assign(p,{targets:new Map([[testScope.runtimeId,{scope:testScope,target:'machine',session:'relay',agents:[]}]]),sink:{rows:async(_s:any,table:string)=>table==='native_outbox'?durable:[],previewRows:(_s:any,table:string)=>table==='native_outbox'?[preview]:[]},messages:{close:async()=>{},relayRequest:async(req:any)=>{calls.push(req);return {status:'completed',data:{jsonrpc:'2.0',id:req.requestId,result:{interactionId:'question-request',status:'replied'}}};}}});
 try{const result=await p.command.execute({key:'answer',traceId:'trace',scope:testScope,kind:'interaction.question',params:{conversationId:'root',interactionId:'question-request',expectedVersion:i.writeVersion,answer:{answers:[{questionId:'scope',optionIds:['repo']},{questionId:'note',optionIds:[],text:'note'}]}}});expect(result).toMatchObject({state:'succeeded'});expect(calls).toHaveLength(1);expect(calls[0].data.payload.method).toBe('gateway.respondInteraction');}finally{await p.close();}
});


it.each(['invalid', -1, {}, '999999999999999999999999999'])('keeps malformed explicit deadlines non-writable: %j', expiresAtMs=>{
 const frame=question(), payload=JSON.parse(String(frame.data.Payload));payload.body.outcome.interrupts[0].metadata.expiresAtMs=expiresAtMs;frame.data.Payload=JSON.stringify(payload);
 const rows=[frame,store(2,{permission_id:'question-request',kind:'question'})], i=nativeInteractions(rows,testScope)[0].interaction;
 expect(i.validity).toBe('unknown');expect(i.writeVersion).toBeUndefined();expect(i.state).toBe('pending');
 expect(()=>interactionCommand(rows,testScope,'interaction.question',{conversationId:'root',interactionId:i.interactionId,expectedVersion:'old',answer:{skip:true}})).toThrow();
});
it('distinguishes an authoritative pending question interrupt from a failed or cancelled Turn',()=>{
 const rows=[question(),store(2,{permission_id:'question-request',kind:'question'})];
 const turn=(status:string):ReplicaRow=>({...store(3),data:{...store(3).data,DataType:'turn',Payload:JSON.stringify({conversation_id:'child',turn_id:'turn',agent_id:'agent',status})}});
 expect(nativeInteractions([...rows,turn('interrupted')],testScope)[0].interaction.writeVersion).toBeDefined();
 for(const status of ['failed','cancelled','completed'])expect(nativeInteractions([...rows,turn(status)],testScope)[0].interaction.writeVersion).toBeUndefined();
 // An ordinary CUSTOM request is not proof that the interrupted execution can resume.
 const frame=hub(1,'CUSTOM',{name:'interaction.requested',value:{id:'question-request',kind:'question',questions:[{question:'Q',options:['A']}]}});
 expect(nativeInteractions([frame,rows[1],turn('interrupted')],testScope)[0].interaction.writeVersion).toBeUndefined();
});
it('recovers equivalent Provider IDs only inside a unique owner/Turn/kind and retains stable public identity',async()=>{
 const p=new ProductionIntegration({loginToken:'unused',sessionId:'unused',endUserId:'unused'},{clientId:'test'}),instance=p as any;
 const permission=store(2,{permission_id:'ques_native',kind:'question'});
 const turn={...store(3),data:{...store(3).data,DataType:'turn',Payload:JSON.stringify({conversation_id:'child',turn_id:'turn',agent_id:'agent',status:'interrupted'})}};
 let rows=[permission,turn],previews:ReplicaRow[]=[];
 instance.targets.set(testScope.runtimeId,{scope:testScope,target:'device',session:'relay',agents:[]});
 instance.sink={rows:async(_s:any,table:string)=>table==='native_outbox'?rows:[],preview:(_s:any,v:ReplicaRow[])=>previews=v};
 vi.spyOn(instance,'rpc').mockResolvedValue([{id:'native',interactionType:'question',conversationId:'child',turnId:'turn',questions:[{question:'Q',options:['A']}]}]);
 try {
  const req:CommandRequest={key:'read',traceId:'trace',scope:testScope,kind:'interaction.refresh',params:{conversationId:'root'}};
  expect(await p.command.execute(req)).toMatchObject({result:{recovered:1}});
  const i=nativeInteractions([...rows,...previews],testScope)[0].interaction;
  expect(i.interactionId).toBe('native');expect(i.canonicalInteractionId).toBe('ques_native');expect(i.writeVersion).toBeDefined();
  rows=[...rows,store(4,{permission_id:'native',kind:'question'})];
  expect(await p.command.execute(req)).toMatchObject({result:{recovered:0}});
 }finally{await p.close();}
});
it('keeps authoritative aliases when newer recovered detail switches the public reply ID',()=>{
 const canonical='ques_question-request',rows=[question(),store(2,{permission_id:canonical,kind:'question'})];
 const initial=nativeInteractions(rows,testScope)[0].interaction;
 expect(initial).toMatchObject({interactionId:'question-request',canonicalInteractionId:canonical});
 const props=JSON.parse(String(rows[0].data.Payload)).body.outcome.interrupts[0].metadata;
 const recovered:ReplicaRow={table:'interaction_details',key:'detail',version:'9',data:{rootConversationId:'root',ownerConversationId:'child',turnId:'turn',agentId:'agent',requestId:canonical,kind:'question',props}};
 const latest=nativeInteractions([...rows,recovered],testScope)[0].interaction;
 expect(latest).toMatchObject({interactionId:canonical,canonicalInteractionId:canonical});
 expect(latest.identityAliases).toEqual(expect.arrayContaining(['question-request',canonical]));expect(latest.identityAliases!.length).toBeLessThanOrEqual(3);expect(latest.writeVersion).toBeDefined();
 const ambiguous=nativeInteractions([...rows,recovered,store(3,{permission_id:'question-request',kind:'question'})],testScope)[0].interaction;
 expect(ambiguous.writeVersion).toBeUndefined();expect(ambiguous.identityAliases).toBeUndefined();
});

it('retains authoritative Store aliases after transient detail disappears, including a terminal placeholder',()=>{
 const rows=[store(2,{permission_id:'ques_native',kind:'question',lifecycle_status:'resolved',action:'replied'})];
 const item=nativeInteractions(rows,testScope)[0].interaction;expect(item.state).toBe('resolved');expect(item.writeVersion).toBeUndefined();expect(item.identityAliases).toEqual(expect.arrayContaining(['native','ques_native']));
 const ambiguous=nativeInteractions([...rows,store(3,{permission_id:'native',kind:'question'})],testScope)[0].interaction;expect(ambiguous.identityAliases).toBeUndefined();
});

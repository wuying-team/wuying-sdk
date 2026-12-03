import { executionSnapshot } from './executions';
import { afterEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Service } from './service';
import { FixtureIntegration, testScope } from './test-fixture';
import { ConversationManager } from '../../../manager/conversation-manager';
import { NativeProjection, nativeEntityKey } from './native-projection';
import { selectGroups, selectSidebarRows } from './sidebar';
import { emptyView } from './view';
import { messagePresentation, presentationPage } from './message-presentation';
import { modelCatalog } from './model-catalog';
const services: Service[] = [];
afterEach(async () => { for (const s of services.splice(0))
    await s.close(); vi.restoreAllMocks(); });
const ref = { runtimeId: 'runtime', conversationId: 'group' };
const projection = { phase: 'ready' as const, coverage: 'partial' as const, generation: 'account-authorized-generation', viewVersion: '1', statusVersion: '1' };
function row(type: string, key: string, payload: object) { const wire = { ID: 1, Source: 'store', DataType: type, EntityKey: key, RootConversationID: 'group', Payload: JSON.stringify({ op: 'upsert', ...payload }) }; return { table: 'native_outbox', key: nativeEntityKey(wire), version: '1', data: wire }; }
it('keeps instance products within the selected Runtime and preserves unknown product identity', () => {
    const v = new NativeProjection().decode([{ table: 'agent_catalog', key: 'runtime', version: '1', data: { agents: [{ id: 'local', slug: 'product', envType: 'local', enabled: true, available: true }, { id: 'foreign', slug: 'product', envType: 'cloud_desktop', envId: 'other', enabled: true, available: true }, { id: 'unknown', name: 'product', envType: 'local', enabled: true, available: true }] } }], testScope);
    expect(v.agents.map(a => a.agentId)).toEqual(['local', 'unknown']);
    expect(v.agents[0].presentation?.productId).toBe('product');
    expect(v.agents[1].presentation?.productId).toBeUndefined();
});
it('filters before grouping and paging with independent group and pin filters', () => {
    const v = emptyView();
    for (let i = 0; i < 13; i++)
        v.conversations.push({ ...ref, conversationId: 'c' + i, name: i === 12 ? 'deep match' : 'other', mode: i === 11 ? 'group' : 'single', revision: '1', executionState: 'idle', availability: 'unknown', archived: false, pinned: i === 12, lastActivityAt: String(i), presentation: { kind: 'standard', visibleInSidebar: true, productId: 'p' + i, environmentId: 'env' + i }, capabilities: { send: { supported: true }, configure: { supported: false }, members: { supported: false } } });
    const first = selectGroups({ dimension: 'computer', limit: 10 })(v, projection);
    expect(first.items).toHaveLength(10);
    expect(first.nextCursor).toBeTruthy();
    const rest = selectGroups({ dimension: 'computer', limit: 10, cursor: first.nextCursor! })(v, projection);
    expect(rest.items).toHaveLength(3);
    const deep = selectGroups({ dimension: 'agent', titleQuery: 'deep', pin: 'pinned' })(v, projection);
    expect(deep.items).toHaveLength(1);
    expect(deep.items[0]).toMatchObject({ count: 1, countAccuracy: 'partial' });
    const rows = selectSidebarRows({ group: { dimension: 'agent', groupKey: deep.items[0].groupKey }, pin: 'pinned' })(v, projection);
    expect(rows.items.map(c => c.conversationId)).toEqual(['c12']);
    expect(() => selectGroups({ dimension: 'agent', cursor: first.nextCursor! })(v, projection)).toThrow();
    expect(selectSidebarRows({ pin: 'unpinned' })(v, projection).items.every(c => !c.pinned)).toBe(true);
});
it('returns precise create/send receipts after reopening without generating a second request', async () => {
    const factory = new IDBFactory(), name = crypto.randomUUID();
    const execute = vi.fn(async (req: any) => ({ state: 'succeeded' as const, result: { runtimeId: 'runtime', conversationId: req.params.conversationId, ...(req.kind === 'message.send' ? { messageId: 'message', turnId: 'turn', clientMessageId: req.params.clientMessageId } : {}) } }));
    const integration = new FixtureIntegration({ execute, query: async () => ({ state: 'unknown' }) });
    const s = new Service(integration, factory, name);
    services.push(s);
    const m = new ConversationManager(s);
    const created = await m.createConversation({}, { runtimeId: 'runtime', mode: 'single', agentId: 'worker', name: 'name' }, { mutationId: 'create-stable' });
    expect(created.conversationId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    const send = { ...created, text: 'hello', clientCommandId: 'send-stable' };
    const accepted = await m.sendMessage({}, send);
    await s.close();
    const reopened = new Service(integration, factory, name);
    services.push(reopened);
    const again = new ConversationManager(reopened);
    expect((await again.getCommandReceipt({}, { runtimeId: 'runtime', clientCommandId: 'create-stable' })).data.result).toEqual(created);
    expect((await again.getCommandReceipt({}, { ...created, clientCommandId: 'send-stable' })).data.result).toEqual(accepted);
    expect(await again.sendMessage({}, send)).toEqual(accepted);
    expect(execute).toHaveBeenCalledTimes(2);
    await expect(again.sendMessage({}, { ...send, text: 'changed' })).rejects.toMatchObject({ code: 'CONFLICT' });
});
it('keeps a final answer separate from ordered typed process and rejects changed snapshot cursors', () => {
    const message = { ...ref, messageId: 'message', turnId: 'turn', sender: { actor: { kind: 'agent' as const, runtimeId: 'runtime', agentId: 'agent' }, memberId: 'member' }, blocks: [{ kind: 'text' as const, text: 'summary' }], state: 'completed' as const, revision: '1', createdAt: '1', position: '1' };
    const item = (id: string, kind: string, position: number, data: object) => ({ id, kind, position, conversationId: 'owner', turnId: 'turn', visibility: 'customer_visible', status: 'completed', data });
    const detail = { messageId: 'message', turnId: 'turn', conversationId: 'owner', items: [item('reason', 'reasoning', 1, { text: 'public reasoning' }), item('answer', 'assistant_message', 2, { text: 'answer' }), item('tool', 'tool_call', 3, { toolCallId: 'call', name: 'Tool', input: {}, output: 'done', time: { start: 10, end: 10 } })] };
    const value = messagePresentation({ message, detail, authoritative: true });
    expect(value.answer).toMatchObject({ state: 'final', itemIds: ['answer'], blocks: [{ kind: 'text', text: 'answer' }], coverage: { state: 'complete' } });
    expect(value.process.items.map(i => i.itemId)).toEqual(['reason', 'tool']);
    expect(value.process.items[1].timing?.durationMs).toBe('0');
    expect(value.timing).toBeUndefined();
    const query = { ...ref, messageId: 'message', limit: 1 };
    const first = presentationPage(value, query);
    expect(first.process.nextCursor).toBeTruthy();
    expect(first.answer.blocks).toEqual(value.answer.blocks);
    const changed = messagePresentation({ message: { ...message, revision: '2' }, detail, authoritative: true });
    expect(() => presentationPage(changed, { ...query, cursor: first.process.nextCursor! })).toThrowError(expect.objectContaining({ code: 'CURSOR_EXPIRED' }));
});
it('publishes per-question codec limits and does not advertise undeclared model defaults', () => {
    expect(modelCatalog({ models: [{ id: 'p/a', name: 'A', thinkingConfig: { supported: true, options: [{ value: 'medium', label: 'Medium' }] } }] }, '1')).toMatchObject({ models: [{ modelId: 'p/a', thinking: { supported: true, options: [{ value: 'medium', label: 'Medium' }] } }] });
    expect(modelCatalog({ models: [{ id: 'p/a' }] }, '1').defaultModelId).toBeUndefined();
    const v = new NativeProjection().decode([row('turn', 't', { conversation_id: 'group', turn_id: 't', agent_id: 'agent', status: 'active' }), row('permission', 'q', { conversation_id: 'group', permission_id: 'q', turn_id: 't', agent_id: 'agent', kind: 'question', lifecycle_status: 'pending' }), { table: 'interaction_details', key: 'q', version: '1', data: { rootConversationId: 'group', ownerConversationId: 'group', turnId: 't', agentId: 'agent', requestId: 'q', kind: 'question', props: { questions: [{ question: 'Choose', multiple: true, options: ['A', 'B'] }] } } }], testScope);
    const q = v.interactions[0];
    if (q.kind !== 'question')
        throw Error('Question missing');
    expect(q.questions[0]).toMatchObject({ allowMultiple: true, maxSelections: 1, allowTextWithSelection: false });
});
it('uses current root ownership for exact cancellation and never grants delegated-child cancellation', () => { const turn = { conversationId: 'group', id: 'turn', status: 'active' }; const single = executionSnapshot({ conversation: { id: 'group', conversationRole: 'primary' }, turns: [turn], groupActiveChildren: null }, ref); expect(single.complete).toBe(true); expect(single.executions[0].cancel.supported).toBe(true); expect(executionSnapshot({ conversation: { id: 'group', conversationRole: 'child_delegated' }, turns: [turn] }, ref)).toEqual({ executions: [], complete: false }); expect(executionSnapshot({ conversation: { id: 'group', conversationRole: 'primary' }, turns: [turn], readProjection: { stale: true } }, ref)).toEqual({ executions: [], complete: false }); });
it('excludes internal carriers before sidebar counts while retaining archived user rows for explicit filters', () => {
  const records = [
    ['visible', {}], ['archived', { extra: { archived: true } }],
    ['mindinsight-graph-events-test', {}], ['mindinsight-daily-summary-test', {}],
    ['sense', { extra: { senseTraceId: 'trace' } }], ['voice', { extra: { voiceTaskChild: true } }],
  ].map(([id, extra]) => row('conversation', String(id), { id, conversation_id: id, conversation_kind: 'standard', conversation_role: 'primary', agent_id: 'agent', name: id, ...extra as object }));
  const v = new NativeProjection().decode(records, testScope);
  expect(v.conversations.filter(c => c.presentation?.visibleInSidebar).map(c => c.conversationId).sort()).toEqual(['archived', 'visible']);
  expect(selectSidebarRows({ archive: 'all' })(v, projection).items).toHaveLength(2);
  expect(selectSidebarRows({ archive: 'archived' })(v, projection).items.map(c => c.conversationId)).toEqual(['archived']);
  expect(selectGroups({ dimension: 'agent' })(v, projection).items[0].count).toBe(1);
});
it('decodes canonical persisted tool parts and removes every old body on authoritative redaction', () => {
  const message = { ...ref, messageId: 'message', turnId: 'turn', sender: { actor: { kind: 'unresolved' as const } }, blocks: [{ kind: 'text' as const, text: 'withdrawn body' }], state: 'completed' as const, revision: '1', createdAt: '1', position: '1' };
  const item = { id: 'tool', kind: 'tool_call', position: 1, conversationId: 'owner', turnId: 'turn', visibility: 'customer_visible', status: '', data: { toolCallId: 'call', part: { type: 'tool', tool: 'exec_command', state: { status: 'completed', input: { cmd: 'synthetic' }, output: 'done', time: { start: 10, end: 10 } } } } };
  const detail = { messageId: 'message', turnId: 'turn', conversationId: 'owner', items: [item] };
  expect(messagePresentation({ message, detail, authoritative: true }).process.items[0]).toMatchObject({ state: 'completed', toolCallId: 'call', payload: { kind: 'tool', name: 'exec_command', input: { cmd: 'synthetic' }, output: 'done' }, timing: { durationMs: '0' } });
  const redacted = messagePresentation({ message, detail: { ...detail, items: [{ ...item, data: { contentRedacted: true } }] }, authoritative: true });
  expect(redacted.message.blocks).toEqual([]);
  expect(redacted.answer.blocks).toEqual([]);
  expect(redacted.process.items).toEqual([]);
  expect(JSON.stringify(redacted)).not.toContain('withdrawn body');
});

it('reads authoritative SessionResult Go Turn fields for active execution identity',()=>{
 const v=executionSnapshot({conversation:{id:'group',conversationRole:'primary'},turns:[{ID:'turn',ConversationID:'group',Status:'active'}]},ref);
 expect(v).toMatchObject({complete:true,executions:[{turnId:'turn',ownerConversationId:'group',cancel:{supported:true}}]});
});

it('preserves merged TOOL_CALL_RESULT envelopes without a part.type field',()=>{
 const message={...ref,messageId:'m',turnId:'t',sender:{actor:{kind:'unresolved' as const}},blocks:[],state:'completed' as const,revision:'1',createdAt:'1',position:'1'};
 const detail={messageId:'m',turnId:'t',conversationId:'owner',items:[{id:'i',kind:'tool_call',position:1,turnId:'t',conversationId:'owner',visibility:'customer_visible',data:{type:'TOOL_CALL_RESULT',toolCallName:'wait_agent',content:'result',part:{callID:'call',state:{status:'completed',input:{target:'child'},time:{start:10,end:10}}}}}]};
 expect(messagePresentation({message,detail,authoritative:true}).process.items[0]).toMatchObject({state:'completed',toolCallId:'call',payload:{kind:'tool',name:'wait_agent',input:{target:'child'},output:'result'},timing:{durationMs:'0'}});
});

it('exposes the public RUN_ERROR message from an authorized message span',()=>{
 const message={...ref,messageId:'m',turnId:'t',sender:{actor:{kind:'unresolved' as const}},blocks:[],state:'failed' as const,revision:'1',createdAt:'1',position:'1'};
 const detail={messageId:'m',turnId:'t',conversationId:'owner',items:[{id:'i',kind:'error',position:1,turnId:'t',conversationId:'owner',visibility:'customer_visible',data:{type:'RUN_ERROR',message:'Agent unavailable'}}]};
 expect(messagePresentation({message,detail,authoritative:true}).process.items[0].payload).toEqual({kind:'error',text:'Agent unavailable'});
});

it('paginates persisted pin order after visibility filtering, without changing legacy activity order', () => {
  const v = emptyView();
  const decoded = new NativeProjection().decode(['old', 'new', 'hidden'].map((id, i) => row('conversation', id, {
    id, conversation_id:id, conversation_kind:'standard', conversation_role:'primary', agent_id:'agent', name:id,
    extra: {pinned:true},
  })), testScope);
  v.conversations=decoded.conversations.map((c,i)=>({...c,pinned:true,lastActivityAt:String(i+1),presentation:{...c.presentation,kind:'standard',pinOrder:String(i),visibleInSidebar:i!==2}}));
  const q={pin:'pinned' as const,order:'pinned' as const,limit:1};
  const first=selectSidebarRows(q)(v,projection);
  expect(first.items.map(c=>c.conversationId)).toEqual(['old']);
  expect(selectSidebarRows({...q,cursor:first.nextCursor!})(v,projection).items.map(c=>c.conversationId)).toEqual(['new']);
  expect(selectSidebarRows({pin:'pinned',limit:1})(v,projection).items.map(c=>c.conversationId)).toEqual(['new']);
  expect(()=>selectSidebarRows({pin:'pinned',cursor:first.nextCursor!})(v,projection)).toThrow();
  expect(()=>selectSidebarRows({order:'invalid' as 'pinned'})).toThrow();
});

it('includes a route-owned delegated child from the authorized active-children snapshot', () => {
 const value=executionSnapshot({conversation:{id:'group',conversationRole:'group'},turns:[],groupActiveChildren:[{parentConversationId:'group',conversationRole:'child_delegated',conversationId:'child',turnId:'active',memberId:'member'}]},ref);
 expect(value).toMatchObject({complete:true,executions:[{ownerConversationId:'child',turnId:'active',memberId:'member',state:'active',cancel:{supported:true}}]});
});

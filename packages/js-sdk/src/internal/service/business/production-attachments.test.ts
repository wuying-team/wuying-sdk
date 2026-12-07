import { expect, it } from 'vitest';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { testScope } from './test-fixture';

function integration(denied = false) {
  const p = new ProductionIntegration({ loginToken: 'synthetic', sessionId: 'test-session', endUserId: 'test-user' }, { clientId: 'test' });
  const calls: any[] = [];
  const ref = { id: 'staged-file', kind: 'text', name: 'notes.txt', mime: 'text/plain', size: 3 };
  const rows = [{ table: 'native_outbox', key: 'c', version: '1', data: {
    ID: 1, Source: 'store', DataType: 'conversation', EntityKey: 'c',
    Payload: JSON.stringify({ op: 'upsert', conversation_id: 'c', conversation_role: 'primary', deleted_at: '0', last_activity_at: '1' }),
  } }];
  // Explicit authenticated transport fixture: never use the real login/IM server.
  Object.assign(p, {
    targets: new Map([[testScope.runtimeId, { scope: testScope, target: 'authorized-machine', session: 'relay-session', agents: [] }]]),
    sink: { rows: async () => rows },
    messages: {
      close: async () => {},
      relayRequest: async (request: any) => {
        calls.push(request);
        if (denied) throw Object.assign(new Error('not exposed by relay'), { code: 'REMOTE_HANDLER_NOT_FOUND' });
        const { id, method, params } = request.data.payload;
        const result = method === 'gateway.stageAttachmentRemote' ? { staged: { draftId: params.draftId, status: 'ready', attachment: ref }, transfer: { state: 'ready' } }
          : method === 'gateway.commitDraftAttachments' ? [{ ...ref, id: 'formal-file' }]
          : method === 'gateway.prepareAttachmentsForTurn' ? [{ type: 'text', text: 'read' }, { type: 'local_path', attachmentId: 'formal-file', path: '/gateway/notes.txt' }]
          : method === 'gateway.getAttachmentHostPreview' ? { attachmentId: params.attachmentId, previewUrl: 'https://storage.example/file?Expires=4102444800' }
          : { turnId: 'turn', messageId: 'agent-reply', conversationMessage: { id: 'user-message' } };
        return { status: 'completed', data: { jsonrpc: '2.0', id, result } };
      },
    },
  });
  return { p, calls, rows };
}
it('routes stage/commit/prepare/send through the same authorized IM relay and sends the formal attachment ID', async () => {
  const { p, calls } = integration();
  try {
    const stage = await p.command.execute({ key: 'upload', traceId: 't', scope: testScope, kind: 'attachment.stage', params: { conversationId: 'c', file: new Blob(['abc'], { type: 'text/plain' }), name: 'notes.txt' } });
    expect(stage).toMatchObject({ state: 'succeeded', result: { attachmentId: 'staged-file' } });
    const result = await p.command.execute({ key: 'send', traceId: 't', scope: testScope, kind: 'message.send', params: { conversationId: 'c', clientMessageId: 'send', text: 'read', attachmentIds: ['staged-file'] } });
    expect(result).toMatchObject({ state: 'succeeded', result: { messageId: 'user-message', clientMessageId: 'send' } });
    expect(calls.map(r => r.data.payload.method)).toEqual(['gateway.stageAttachmentRemote', 'gateway.commitDraftAttachments', 'gateway.prepareAttachmentsForTurn', 'gateway.sendMessage']);
    for (const r of calls) expect(r).toMatchObject({ targetUserId: 'authorized-machine', data: { protocol: 'gateway.cascade.relay.v1', sessionId: 'relay-session', op: 'rpc' } });
    expect(calls.at(-1).data.payload.params).toMatchObject({ inputParts: [{ type: 'text', text: 'read' }, { type: 'attachment', attachmentId: 'formal-file' }], content: [{ type: 'text', text: 'read' }, { type: 'local_path', attachmentId: 'formal-file' }] });
    expect(JSON.stringify(calls)).not.toContain('bytesBase64');
    const second = await p.command.execute({ key: 'other-send', traceId: 't', scope: testScope, kind: 'message.send', params: { conversationId: 'c', clientMessageId: 'other-send', text: 'read', attachmentIds: ['staged-file'] } });
    expect(second).toEqual({ state: 'failed', code: 'NOT_FOUND' });
    expect(calls).toHaveLength(4);
  } finally { await p.close(); }
});
it('reports a denied Gateway relay attachment method as UNSUPPORTED without local fallback or byte upload', async () => {
  const { p, calls } = integration(true);
  try {
    const result = await p.command.execute({ key: 'upload', traceId: 't', scope: testScope, kind: 'attachment.stage', params: { conversationId: 'c', file: new Blob(['abc'], { type: 'text/plain' }), name: 'notes.txt' } });
    expect(result).toEqual({ state: 'failed', code: 'UNSUPPORTED' });
    expect(calls).toHaveLength(1);
    expect(await p.command.query(testScope, 'upload')).toEqual(result);
  } finally { await p.close(); }
});
it('permits an authorized child attachment in its root conversation, but rejects inconsistent root ownership', async () => {
  const { p, calls, rows } = integration();
  const wire: any = { ID: 2, Source: 'store', DataType: 'attachment', EntityKey: 'formal-file', RootConversationID: 'c',
    Payload: JSON.stringify({ op: 'upsert', attachment_id: 'formal-file', conversation_id: 'child', root_conversation_id: 'c' }) };
  rows.push({ table: 'native_outbox', key: 'file', version: '2', data: wire });
  const request = { key: 'access', traceId: 't', scope: testScope, kind: 'attachment.access' as const, params: { conversationId: 'c', attachmentId: 'formal-file', purpose: 'download' } };
  try {
    expect(await p.command.execute(request)).toMatchObject({ state: 'succeeded', result: { url: expect.stringContaining('https://') } });
    wire.RootConversationID = 'foreign';
    expect(await p.command.execute({ ...request, key: 'wrong-root' })).toEqual({ state: 'failed', code: 'NOT_FOUND' });
    expect(calls).toHaveLength(1);
  } finally { await p.close(); }
});

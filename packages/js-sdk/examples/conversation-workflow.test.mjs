import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openConversation, sendAndObserve } from './conversation-workflow.mts';
const ref = { runtimeId: 'chosen-runtime', conversationId: 'conversation' };
const ctx = {};
test('forwards explicit selection without choosing the first cached Agent', async () => {
  const runtimes = [];
  const agents = { data: [], projection: { phase: 'stale' } };
  const client = {
    buildRuntimeManager: async () => ({ listRuntimes: async () => runtimes }),
    buildAgentManager: async () => ({ listAgents: async (_, req) => { assert.equal(req.runtimeId, ref.runtimeId); return agents; } }),
    buildConversationManager: async () => ({ createConversation: async (_, req) => { assert.deepEqual(req, {runtimeId:ref.runtimeId,agentId:'chosen-agent',name:'chat',mode:'single'}); return ref; } }),
  };
  const result = await openConversation(client, ctx, {runtimeId:ref.runtimeId,agentId:'chosen-agent',name:'chat'});
  assert.equal(result.runtimes, runtimes); assert.equal(result.agents, agents); assert.equal(result.conversation, ref);
});
for (const fail of [false, true]) test(`cleans up observer without retry on ${fail ? 'unknown outcome' : 'completion'}`, async () => {
  const events = []; const observer = { onSnapshot() {}, onError() {} };
  const outcome = { accepted:{...ref,turnId:'turn'}, turn:{...ref,turnId:'turn',state:'interrupted'} };
  const error = Object.assign(new Error('unknown'), {code:'OUTCOME_UNKNOWN',outcome:'unknown'});
  const client = { buildConversationManager: async () => ({
    subscribeMessages: async (_, req, obs) => { assert.deepEqual(req, ref); assert.equal(obs, observer); events.push('subscribe'); return {unsubscribe:()=>events.push('unsubscribe')}; },
    sendMessageAndWait: async () => { events.push('send'); if (fail) throw error; return outcome; },
  }) };
  const result = sendAndObserve(client, ctx, {...ref,text:'hello'}, observer);
  if (fail) await assert.rejects(result, e => e === error);
  else assert.equal(await result, outcome);
  assert.deepEqual(events, ['subscribe','send','unsubscribe']);
});

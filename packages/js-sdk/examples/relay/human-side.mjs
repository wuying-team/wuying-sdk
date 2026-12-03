/**
 * Relay link (中继链路) example — the human side.
 *
 * This example is deliberately credential-agnostic: the integrator already owns
 * a way to obtain an IM token (their login or control-plane flow) and only has to
 * hand a snapshot to the SDK through the `credentials` provider. The SDK never
 * signs tokens, never logs them and never puts them in a URL.
 *
 * Run:
 *   ./node_modules/.bin/tsx examples/relay/human-side.mjs \
 *     --url wss://relay.example.com/relay/v1/ws \
 *     --target agi-001
 *   # Supply RELAY_IM_TOKEN in the process environment; do not put it in argv.
 */

import agentIMModule from '../../src/internal/integrate/agentim/relay/index.ts';
const { RelayClient } = agentIMModule;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    out[argv[i].slice(2)] = argv[i + 1];
    i += 1;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.url || !args.target || !process.env.RELAY_IM_TOKEN) {
  console.error('usage: RELAY_IM_TOKEN=<token> tsx human-side.mjs --url <wss url> --target <userId> [--self userId] [--platform platformId]');
  process.exit(2);
}

// The integrator's own credential source. Replace this with the real login or
// control-plane lookup; the SDK calls it on every connect and reconnect, so a
// refreshed token is picked up without restarting the process.
async function loadExistingIMCredential() {
  return {
    token: process.env.RELAY_IM_TOKEN,
    ...(args.self ? { userId: args.self } : {}),
    ...(args.platform !== undefined ? { platformId: Number(args.platform) } : {}),
  };
}

const relay = new RelayClient({
  url: args.url,
  peerKind: 'human',
  credentials: async () => loadExistingIMCredential(),
  // acceptTimeoutMs: 10_000,
  // handlerConcurrency: 8,
});

// Sync handler: the return value becomes the response data. Throw to answer with
// a failure. The signal is a cooperative cancel signal, not a promise that the
// remote side stopped.
relay.onRequest(async (request, context) => {
  console.log('[human] inbound sync request', request.requestId, JSON.stringify(request.data));
  if (context.signal.aborted) throw new Error('cancelled before handling');
  return { handledBy: 'human-001', echo: request.data };
});

// Async handler: local success or failure only. It never produces a business
// response; the sender already got its admission ACK and is not waiting.
relay.onMessage(async (message) => {
  console.log('[human] inbound async message', message.requestId, JSON.stringify(message.data));
});

relay.onLateResponse((response) => {
  console.log('[human] late result for a timed-out call', response.requestId, response.status);
});

relay.onConnectionState((state) => console.log('[human] connection state:', state));
relay.onError((error) => console.error('[human] relay error:', error.code, error.message, error.acceptance, error.execution));

await relay.connect();
console.log('[human] connected');

// 1) Sync call: waits for the business result, not for the ACK.
const result = await relay.request({
  targetUserId: args.target,
  data: { action: 'getStatus' },
  timeoutMs: 30_000,
  timeoutPolicy: 'cancel',
  persist: false,
  allowHistoryPull: false,
});
console.log('[human] sync result:', result.status, JSON.stringify(result.data));

// 2) Async send: completes on the admission ACK. `accepted` does not mean the
//    peer executed anything, and a later failure never changes this receipt.
const receipt = await relay.send({
  targetUserId: args.target,
  data: { event: 'refresh' },
});
console.log('[human] async receipt:', receipt.status, 'acceptedAt=', receipt.acceptedAt);

// 3) Persisted request plus history read-back. allowHistoryPull requires persist.
const persisted = await relay.request({
  targetUserId: args.target,
  data: { action: 'getStatus' },
  persist: true,
  allowHistoryPull: true,
  timeoutPolicy: 'continue',
});
console.log('[human] persisted result:', persisted.persisted, JSON.stringify(persisted.data));

const page = await relay.getHistory({ groupId: persisted.groupId, cursor: null, limit: 20 });
console.log('[human] history page:', page.records.length, 'records, more:', Boolean(page.nextCursor));
// An empty page with a non-null cursor is not the end: continue until nextCursor
// is null.

// 4) State query for one of our own requests. A miss reports unknown_or_expired,
//    which is a successful answer, never a "never executed" claim.
const state = await relay.getRequest(receipt.requestId);
console.log('[human] request state:', state.lookup, state.acceptance, state.execution);

// 5) Explicit cancel: this sends the intent. Only a confirmed cancel means the
//    handler stopped; the returned state may be `requested`.
const cancelAck = await relay.cancel(receipt.requestId);
console.log('[human] cancel ack:', cancelAck.cancelState);

await relay.close(); // idempotent; further calls fail with CLIENT_CLOSED
console.log('[human] closed');

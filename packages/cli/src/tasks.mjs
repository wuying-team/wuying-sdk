import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CliError } from './errors.mjs';
import { hash } from './profile.mjs';

export async function readInput(stream, max = 1024 * 1024, signal) {
  const interrupted = () => stream.destroy(new CliError('CANCELLED', 'Local input was interrupted.'));
  if (signal?.aborted) throw new CliError('CANCELLED', 'Local input was interrupted.');
  signal?.addEventListener('abort', interrupted, { once: true });
  let size = 0; const chunks = [];
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk); size += bytes.length;
      if (size > max) throw new CliError('INVALID_ARGUMENT', 'Input exceeds the supported size.');
      chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { signal?.removeEventListener('abort', interrupted); }
}

export async function prepareTask(options, stdin, signal) {
  const choices = [options.text !== undefined, Boolean(options.inputFile), Boolean(options.stdin)].filter(Boolean).length;
  if (choices !== 1) throw new CliError('INVALID_ARGUMENT', 'Supply exactly one of --text, --input-file, or --stdin.');
  let text = options.text;
  if (options.inputFile) {
    if ((await stat(options.inputFile)).size > 1024 * 1024) throw new CliError('INVALID_ARGUMENT', 'Task text exceeds 1 MiB.');
    text = await readFile(options.inputFile, { encoding: 'utf8', signal });
  }
  if (options.stdin) {
    if (stdin.isTTY) throw new CliError('INVALID_ARGUMENT', '--stdin requires piped input.');
    text = await readInput(stdin, 1024 * 1024, signal);
  }
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 1024 * 1024) throw new CliError('INVALID_ARGUMENT', 'Task text must contain 1 byte to 1 MiB.');
  const files = [];
  for (const path of options.attach || []) {
    const info = await stat(path);
    if (!info.isFile() || !info.size || info.size > 10 * 1024 * 1024) throw new CliError('INVALID_ARGUMENT', 'Each attachment must be a regular file of 1 byte to 10 MiB.');
    const bytes = await readFile(path);
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new CliError('INVALID_ARGUMENT', 'Attachment changed during reading.');
    files.push({ name: basename(path), file: new Blob([bytes]), digest: hash(bytes) });
  }
  if (files.length > 16) throw new CliError('INVALID_ARGUMENT', 'At most 16 attachments are supported.');
  return { text, files };
}

function outcome(turn) {
  if (turn.state === 'completed') return { status: 'completed', outcome: 'confirmed' };
  if (turn.state === 'failed') throw new CliError('BUSINESS_REJECTED', 'The remote Agent task failed.', { outcome: 'confirmed', details: { turn } });
  if (turn.state === 'cancelled' || turn.state === 'interrupted') throw new CliError('CANCELLED', 'The remote Agent task was cancelled or interrupted.', { outcome: 'confirmed', details: { turn } });
  return undefined;
}

export function pendingInteraction(snapshot, turnId) {
  return snapshot?.data?.find(item => item.turnId === turnId && item.state === 'pending');
}

function interactionError(item, accepted) {
  return new CliError('INTERACTION_REQUIRED', 'The remote task requires an explicit permission decision or answer.', {
    outcome: 'confirmed', details: { ...accepted, interaction: item },
  });
}

async function finalResult(manager, context, ref, turn, messages) {
  // A terminal Turn can arrive before the local message projection catches up.
  // Read public, Gateway-authorized final presentation instead of declaring an
  // empty local streaming placeholder to be the remote answer.
  const presentations = [], unavailable = [];
  for (const messageId of turn.messageIds) {
    try {
      const snapshot = await manager.getMessagePresentation(context, {
        runtimeId: ref.runtimeId, conversationId: ref.conversationId, messageId,
        consistency: 'refresh', limit: 100,
      });
      if (snapshot.data.message.turnId !== turn.turnId || snapshot.data.message.messageId !== messageId) throw new CliError('PROTOCOL_ERROR', 'Final message identity mismatch.', { outcome: 'confirmed' });
      presentations.push(snapshot);
      messages.set(messageId, snapshot.data.message);
    } catch (error) {
      if (context.signal?.aborted) throw error;
      if (error.code === 'PROTOCOL_ERROR' || error.code === 'FORBIDDEN') throw error;
      unavailable.push({ messageId, code: error.code || 'RESULT_UNAVAILABLE' });
    }
  }
  const answers = presentations.filter(p => p.data.message.sender.actor.kind === 'agent').map(p => ({ messageId: p.data.message.messageId, ...p.data.answer }));
  return {
    ...ref, turn, messages: [...messages.values()], answers,
    resultCoverage: unavailable.length || !answers.length || answers.some(a => a.coverage.state !== 'complete' || !['final', 'none'].includes(a.state)) ? 'partial' : 'complete',
    presentations, ...(unavailable.length ? { unavailable } : {}),
  };
}

export async function runTask({ client, context, profile }, options, input, emit = async () => {}) {
  const commandId = options.clientCommandId || randomUUID();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(commandId)) throw new CliError('INVALID_ARGUMENT', 'Invalid --client-command-id.');
  const ref = { runtimeId: options.runtime, conversationId: options.conversation };
  const signature = hash(JSON.stringify({ ...ref, text: input.text, attachments: input.files.map(f => ({ name: f.name, hash: f.digest })) }));
  const previous = await profile.receipt(commandId);
  if (previous) {
    if (previous.signature !== signature) throw new CliError('CONFLICT', 'This command ID was already used for different task input.');
    if (!previous.accepted) throw new CliError('OUTCOME_UNKNOWN', 'A previous attempt exists without a confirmed receipt. Inspect message history before sending a new task.', { outcome: 'unknown', details: { ...ref, clientCommandId: commandId } });
    return options.wait === false
      ? { status: 'accepted', outcome: 'accepted', data: previous.accepted }
      : waitForTurn({ client, context }, previous.accepted, options.timeout, emit);
  }
  // This is only a local request/receipt journal, never a task-state database.
  const intent = { schemaVersion: 1, signature, ...ref, clientCommandId: commandId, createdAt: new Date().toISOString() };
  await profile.saveReceipt(commandId, intent);
  const conversations = await client.buildConversationManager(context);
  let stream, subscription, accepted, latestInteractions;
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.signal?.addEventListener('abort', abort, { once: true });
  if (context.signal?.aborted) controller.abort();
  const streamContext = { ...context, signal: controller.signal, timeout: options.timeout };
  let rejectInteraction;
  const interaction = new Promise((_, reject) => { rejectInteraction = reject; });
  void interaction.catch(() => {});
  const checkInteraction = () => {
    if (!accepted) return;
    const item = pendingInteraction(latestInteractions, accepted.turnId);
    if (item) rejectInteraction(interactionError(item, accepted));
  };
  const messages = new Map();
  let drain;
  try {
    subscription = await conversations.subscribeInteractions(context, { ...ref, state: 'pending' }, {
      onSnapshot: snap => { latestInteractions = snap; checkInteraction(); }, onError: rejectInteraction,
    });
    const attachmentIds = [];
    if (input.files.length) {
      const resources = await client.buildAttachmentManager(context);
      for (const file of input.files) attachmentIds.push((await resources.stageAttachment(context, { ...ref, file: file.file, name: file.name })).attachmentId);
    }
    stream = conversations.sendMessageStream(streamContext, { ...ref, text: input.text, clientCommandId: commandId, ...(attachmentIds.length ? { attachmentIds } : {}) });
    // Consume immediately, including while the accepted promise is pending.
    drain = (async () => {
      for await (const chunk of stream) {
        if (chunk.kind === 'message') {
          messages.set(chunk.message.messageId, chunk.message);
          if (messages.size > 1024 || Buffer.byteLength(JSON.stringify([...messages.values()])) > 4 * 1024 * 1024) throw new CliError('OUTPUT_LIMIT', 'Task output exceeds the CLI limit; query messages separately.', { outcome: 'unknown' });
        }
        await emit({ type: 'stream', chunk });
      }
    })();
    void drain.catch(() => {}); void stream.result.catch(() => {});
    accepted = await stream.accepted;
    await profile.saveReceipt(commandId, { ...intent, accepted });
    await emit({ type: 'accepted', data: accepted });
    checkInteraction();
    if (options.wait === false) return { status: 'accepted', outcome: 'accepted', data: accepted };
    const [turn] = await Promise.race([Promise.all([stream.result, drain]), interaction]);
    return { ...outcome(turn), data: await finalResult(conversations, context, accepted, turn, messages) };
  } catch (error) {
    error.details = { ...(error.details || {}), ...ref, clientCommandId: commandId, ...(accepted || {}) };
    throw error;
  } finally {
    subscription?.unsubscribe();
    controller.abort(); // Local waiting only. Never sends remote cancel.
    context.signal?.removeEventListener('abort', abort);
    await drain?.catch(() => {});
  }
}

export async function waitForTurn({ client, context }, ref, timeout = 120000, emit = async () => {}) {
  const conversations = await client.buildConversationManager(context);
  const subscriptions = [];
  const messages = new Map();
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.signal?.addEventListener('abort', abort, { once: true });
  if (context.signal?.aborted) controller.abort();
  let finish, fail;
  const result = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  void result.catch(() => {});
  const timer = setTimeout(() => fail(new CliError('TIMEOUT', 'Stopped waiting; the remote task may still be running.', { outcome: 'unknown', details: ref })), timeout);
  const interrupted = () => fail(new CliError('CANCELLED', 'Local waiting stopped; the remote task was not cancelled.', { outcome: 'unknown', details: ref }));
  controller.signal.addEventListener('abort', interrupted, { once: true });
  const ctx = { ...context, signal: controller.signal };
  try {
    if (controller.signal.aborted) interrupted();
    subscriptions.push(await conversations.subscribeMessages(ctx, { runtimeId: ref.runtimeId, conversationId: ref.conversationId, limit: 100 }, {
      onSnapshot: snap => { for (const m of snap.data.items) if (m.turnId === ref.turnId) messages.set(m.messageId, m); }, onError: fail,
    }));
    subscriptions.push(await conversations.subscribeInteractions(ctx, { runtimeId: ref.runtimeId, conversationId: ref.conversationId, state: 'pending' }, {
      onSnapshot: snap => { const item = pendingInteraction(snap, ref.turnId); if (item) fail(interactionError(item, ref)); }, onError: fail,
    }));
    subscriptions.push(await conversations.subscribeTurn(ctx, { runtimeId: ref.runtimeId, conversationId: ref.conversationId, turnId: ref.turnId }, {
      onSnapshot: snap => {
        if (snap.data) {
          try { if (outcome(snap.data)) finish(snap.data); } catch (error) { fail(error); }
        }
      }, onError: fail,
    }));
    const turn = await result;
    await emit({ type: 'turn', data: turn });
    return { ...outcome(turn), data: await finalResult(conversations, context, ref, turn, messages) };
  } finally {
    clearTimeout(timer); for (const sub of subscriptions) sub.unsubscribe();
    controller.signal.removeEventListener('abort', interrupted); controller.abort();
    context.signal?.removeEventListener('abort', abort);
  }
}

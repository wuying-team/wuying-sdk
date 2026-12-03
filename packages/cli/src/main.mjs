import { Command } from 'commander';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { CliError, failure, exitCode } from './errors.mjs';
import { Profile, validateCredentials } from './profile.mjs';
import { withSession, loginWithPassword } from './session.mjs';
import { storageProbe } from './storage.mjs';
import { prepareTask, readInput, runTask, waitForTurn } from './tasks.mjs';
import { installCodex } from './codex.mjs';
import { registerDesktops } from './desktops.mjs';
import { openAspDesktop } from './asp.mjs';
import { configureOAuth, createOAuthCredentialProvider, lockOAuthProfile } from './oauth.mjs';
import { archiveConversation, conversationHistory, validateHistoryOptions } from './conversations.mjs';

const envelope = value => ({ schemaVersion: 1, ...value });
const timeoutValue = value => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1000 || n > 3600000) throw new CliError('INVALID_ARGUMENT', '--timeout must be 1000..3600000 milliseconds.');
  return n;
};
const readConsistency = value => { if (!['cache','refresh'].includes(value)) throw new CliError('INVALID_ARGUMENT', '--consistency must be cache or refresh.'); return value; };
const listLimit = value => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new CliError('INVALID_ARGUMENT', '--limit must be 1..100.');
  return n;
};

/** Test injection stays in-process; the executable has no SDK override environment variable. */
export async function main(argv = process.argv.slice(2), io = {}, dependencies = {}) {
  const stdout = io.stdout || process.stdout, stderr = io.stderr || process.stderr, stdin = io.stdin || process.stdin;
  const env = io.env || process.env;
  const controller = new AbortController();
  let deadline;
  const onInterrupt = () => controller.abort();
  process.once('SIGINT', onInterrupt); process.once('SIGTERM', onInterrupt);
  const program = new Command();
  program.name('wuying').description('Use Wuying SDK to delegate tasks to Agents on authorized remote desktops.').version('0.1.0');
  program.option('--profile <name>', 'Credential and database profile', 'default')
    .option('--data-dir <directory>', 'Private CLI data directory (or WUYING_CLI_HOME)')
    .option('--output <format>', 'json, jsonl, or text', 'json')
    .option('--timeout <milliseconds>', 'Local wait deadline; never cancels a remote task', timeoutValue, 120000)
    .option('--no-input', 'Never prompt (v0.1 always uses explicit inputs)');
  program.configureOutput({ writeOut: value => stdout.write(value), writeErr: () => {} });
  program.exitOverride();
  const write = value => {
    const format = program.opts().output;
    stdout.write(JSON.stringify(envelope(value), null, format === 'text' ? 2 : undefined) + '\n');
  };
  const event = async value => { if (program.opts().output === 'jsonl') write({ status: 'event', ...value }); };
  const session = async (action, sessionOptions = {}) => {
    const options = program.opts();
    if (!['json', 'jsonl', 'text'].includes(options.output)) throw new CliError('INVALID_ARGUMENT', '--output must be json, jsonl, or text.');
    const profile = new Profile(options, env), release = await profile.lock();
    try {
      return await (dependencies.withSession || withSession)(profile, action, { signal: controller.signal, timeout: options.timeout, stderr, ...sessionOptions });
    } finally { await release(); }
  };
  const handle = (command, fn) => command.action(async (...args) => {
    const value = await fn(...args);
    if (value !== undefined) write(value.status ? value : { status: 'succeeded', data: value });
  });
  const runtime = command => command.requiredOption('--runtime <id>', 'Explicit authorized Runtime ID');
  const conversation = command => runtime(command).requiredOption('--conversation <id>', 'Product Conversation ID');
  const turn = command => conversation(command).requiredOption('--turn <id>', 'Turn ID');
  const ref = options => ({ runtimeId: options.runtime, conversationId: options.conversation });

  const auth = program.command('auth').description('Import credentials without putting secrets in shell arguments.');
  handle(auth.command('oauth').description('Sign in through Alibaba Cloud OAuth for administrator capabilities.')
    .requiredOption('--aliyun-profile <name>', 'Explicit Alibaba Cloud OAuth profile')
    .option('--reuse', 'Use an already configured OAuth profile without opening the browser'), async options => {
    if (!options.reuse && !program.opts().input) throw new CliError('INVALID_ARGUMENT', 'Use --reuse with --no-input.');
    const profile = new Profile(program.opts(), env), release = await profile.lock();
    let releaseOAuth;
    try {
      releaseOAuth = await lockOAuthProfile(options.aliyunProfile);
      if (!options.reuse) await (dependencies.configureOAuth || configureOAuth)(options.aliyunProfile, {signal:controller.signal, stdin, stdout, stderr});
      await (dependencies.createOAuthCredentialProvider || createOAuthCredentialProvider)(options.aliyunProfile)({signal:controller.signal});
      if (controller.signal.aborted) throw new CliError('CANCELLED', 'OAuth login cancelled.');
      await profile.saveCredentials({aliyunOAuthProfile:options.aliyunProfile});
    } finally { try { await releaseOAuth?.(); } finally { await release(); } }
    return {profile:profile.name, credentialMode:'oauth', stored:true, credentialsResolved:true, verifiedOnline:false, credentialStorage:'OAuth profile reference only; tokens managed by Alibaba Cloud credentials SDK'};
  });
  handle(auth.command('login').requiredOption('--stdin', 'Read organizationId, username and password JSON; save only the resulting login tuple'), async () => {
    if (stdin.isTTY) throw new CliError('INVALID_ARGUMENT', 'Pipe organization login JSON to stdin.');
    let value;
    try { value = validateCredentials(JSON.parse(await readInput(stdin, 65536, controller.signal))); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError('INVALID_ARGUMENT', 'Invalid credential JSON.'); }
    if (!value.organizationId) throw new CliError('INVALID_ARGUMENT', 'auth login requires organizationId, username and password.');
    const profile = new Profile(program.opts(), env), release = await profile.lock();
    try {
      const login = await loginWithPassword(profile, value, { signal: controller.signal, timeout: program.opts().timeout, stderr });
      await profile.saveCredentials(login);
    } finally { value.password = ''; await release(); }
    return { profile: profile.name, stored: true, verifiedOnline: true, credentialStorage: 'LoginToken tuple in private POSIX file (0600); password not stored' };
  });
  handle(auth.command('import').requiredOption('--stdin', 'Read a credential JSON object from stdin'), async () => {
    if (stdin.isTTY) throw new CliError('INVALID_ARGUMENT', 'Pipe a credential JSON object to stdin.');
    let credentials; try { credentials = validateCredentials(JSON.parse(await readInput(stdin, 65536, controller.signal))); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError('INVALID_ARGUMENT', 'Invalid credential JSON.'); }
    const profile = new Profile(program.opts(), env), release = await profile.lock();
    try { await profile.saveCredentials(credentials); } finally { await release(); }
    return { profile: profile.name, stored: true, verifiedOnline: false, credentialStorage: 'private POSIX file (0600); not encrypted' };
  });
  handle(auth.command('status'), async () => {
    const profile = new Profile(program.opts(), env), loaded = await profile.credentials();
    return { profile: profile.name, configured: true, credentialMode: loaded.value.aliyunOAuthProfile ? 'oauth' : loaded.value.accessKeyID ? 'aksk' : 'user', source: loaded.persistent ? 'private-file' : 'environment', verifiedOnline: false };
  });
  handle(auth.command('logout'), async () => {
    const profile = new Profile(program.opts(), env), release = await profile.lock();
    try { await profile.clearCredentials(); } finally { await release(); }
    return { localCredentialsRemoved: true, environmentCredentialsUnchanged: true, remoteTokenRevoked: false };
  });

  const runtimes = program.command('runtimes');
  registerDesktops(program, { auth, runtimes, handle, session, event, stdin, signal: controller.signal });
  handle(program.command('asp').description('Open an interactive ASP desktop in a local browser.').command('open')
    .requiredOption('--desktop <id>', 'Explicit authorized desktop ID')
    .requiredOption('--region <id>', 'Desktop region')
    .option('--viewer-fd <fd>', 'Send a one-use viewer handoff only to inherited pipe 3, without opening a system browser', value => {
      if (value !== '3') throw new CliError('INVALID_ARGUMENT', '--viewer-fd must be 3.');
      return 3;
    })
    .option('--embed-origin <origin>', 'Explicit local application origin allowed to embed the viewer; requires --viewer-fd 3'), async options => {
      const profile = new Profile(program.opts(), env), release = await profile.lock();
      try {
        return await openAspDesktop(profile, { resourceId: options.desktop, regionId: options.region }, {
          signal: controller.signal, timeout: program.opts().timeout, stderr,
          emit: event, openBrowser: dependencies.openBrowser, viewerFd: options.viewerFd, embedOrigin: options.embedOrigin,
        });
      } finally { await release(); }
    });

  handle(program.command('doctor').option('--offline', 'Check SDK loading and persistent storage without network requests'), async options => {
    const profile = new Profile(program.opts(), env), release = await profile.lock();
    try {
      const storage = await storageProbe(profile);
      const { Client } = await import('@wuying-team/wuying-sdk');
      const checks = { node: process.version, sdkLoaded: typeof Client.create === 'function', websocket: typeof globalThis.WebSocket === 'function', storage };
      if (options.offline) return { ...checks, onlineChecked: false };
      const result = await (dependencies.withSession || withSession)(profile, async ({ client, context }) => (await client.buildRuntimeManager(context)).listRuntimes(context), { signal: controller.signal, timeout: program.opts().timeout, stderr });
      return { ...checks, onlineChecked: true, runtimes: result };
    } finally { await release(); }
  });

  const paged = command => command.option('--limit <count>', 'Page size (1..100)', listLimit, 50).option('--cursor <cursor>', 'Opaque nextCursor');
  const pagination = options => ({limit:options.limit, ...(options.cursor ? {cursor:options.cursor} : {})});
  handle(paged(runtimes.command('list')), options => session(async ({ client, context }) => (await client.buildRuntimeManager(context)).listRuntimes(context, pagination(options))));
  handle(paged(runtime(program.command('agents').command('list'))), options => session(async ({ client, context }) => (await client.buildAgentManager(context)).listAgents(context, { runtimeId: options.runtime, ...pagination(options) })));
  handle(paged(runtime(program.command('models').command('list')).requiredOption('--agent <id>', 'Agent ID')), options => session(async ({ client, context }) => (await client.buildAgentManager(context)).listAgentModels(context, { runtimeId: options.runtime, agentId: options.agent, ...pagination(options) })));

  const conversations = program.command('conversations');
  handle(runtime(conversations.command('list')).option('--limit <count>', 'Page size', listLimit, 50).option('--cursor <cursor>', 'Opaque nextCursor'), options => session(async ({ client, context }) => (await client.buildConversationManager(context)).listConversations(context, { runtimeId: options.runtime, limit: options.limit, ...(options.cursor ? { cursor: options.cursor } : {}) })));
  handle(runtime(conversations.command('create')).requiredOption('--agent <id>', 'Agent ID').requiredOption('--name <name>', 'Conversation title').option('--mutation-id <id>', 'Stable ID for retrying the same create request'), options => session(async ({ client, context }) => {
    const mutationId = options.mutationId || randomUUID();
    try {
      const result = await (await client.buildConversationManager(context)).createConversation(context, { runtimeId: options.runtime, agentId: options.agent, mode: 'single', name: options.name }, { mutationId });
      return { ...result, mutationId };
    } catch (error) { error.details = { runtimeId: options.runtime, mutationId }; throw error; }
  }));
  handle(conversation(conversations.command('get')).option('--consistency <mode>', 'cache or refresh', readConsistency, 'cache'), options => session(async ({ client, context }) => (await client.buildConversationManager(context)).getConversation(context, {...ref(options),consistency:options.consistency})));
  handle(conversation(conversations.command('archive').description('Archive the explicit Conversation once; unknown results are never replayed.')), options => session(s => archiveConversation(s,options)));
  handle(paged(conversation(conversations.command('history').description('Read independent authorized IM history with its binding and opaque pagination.'))).option('--all','Read all display pages in the same Client (bounded to 1024 messages / 4 MiB)'), options => {validateHistoryOptions(options);return session(s => conversationHistory(s,options));});

  const messages = program.command('messages');
  handle(conversation(messages.command('list')).option('--limit <count>', 'Page size', listLimit, 50).option('--cursor <cursor>', 'Opaque nextCursor'), options => session(async ({ client, context }) => (await client.buildConversationManager(context)).listMessages(context, { ...ref(options), limit: options.limit, ...(options.cursor ? { cursor: options.cursor } : {}) })));
  handle(conversation(messages.command('get')).requiredOption('--message <id>', 'Message ID from the Turn').option('--limit <count>', 'Process-item page size', listLimit, 50).option('--cursor <cursor>', 'Opaque nextCursor'), options => session(async ({ client, context }) => (await client.buildConversationManager(context)).getMessagePresentation(context, { ...ref(options), messageId: options.message, consistency: 'refresh', limit: options.limit, ...(options.cursor ? { cursor: options.cursor } : {}) })));

  handle(conversation(program.command('run').description('Ask the remote desktop Agent to perform a task; no local shell execution.'))
    .option('--text <text>', 'Task text')
    .option('--input-file <path>', 'Read UTF-8 task text from a local file')
    .option('--stdin', 'Read task text from stdin')
    .option('--attach <path>', 'Stage a local attachment (repeatable)', (value, previous) => [...previous, value], [])
    .option('--client-command-id <id>', 'Stable ID for request recovery')
    .option('--no-wait', 'Return after durable acceptance; remote execution continues'), async options => {
      const input = await prepareTask(options, stdin, controller.signal);
      return session(s => runTask(s, { ...options, timeout: program.opts().timeout }, input, event));
    });

  const turns = program.command('turns');
  handle(turn(turns.command('status')), options => session(async ({ client, context }) => (await client.buildConversationManager(context)).getTurn(context, { ...ref(options), turnId: options.turn })));
  handle(turn(turns.command('wait')), options => session(s => waitForTurn(s, { ...ref(options), turnId: options.turn }, program.opts().timeout, event)));
  handle(turn(turns.command('cancel')), options => session(async ({ client, context }) => {
    const result = await (await client.buildConversationManager(context)).cancelTurn(context, { ...ref(options), turnId: options.turn });
    return { status: result.state === 'requested' ? 'cancel_requested' : result.state, outcome: result.state === 'requested' ? 'accepted' : 'confirmed', data: { ...ref(options), turnId: options.turn, ...result } };
  }));

  const interactions = program.command('interactions');
  handle(conversation(interactions.command('refresh')), options => session(async ({ client, context }) => {
    const manager = await client.buildConversationManager(context);
    const recovered = await manager.refreshPendingInteractions(context, ref(options));
    return { ...recovered, interactions: await interactionSnapshot(manager, context, ref(options)) };
  }));
  handle(paged(conversation(interactions.command('list'))), options => session(async ({ client, context }) => {
    const manager = await client.buildConversationManager(context);
    await manager.refreshPendingInteractions(context, ref(options));
    return manager.listInteractions(context, {...ref(options), state:'pending', ...pagination(options)});
  }));
  handle(conversation(interactions.command('respond')).requiredOption('--interaction <id>', 'Interaction ID').requiredOption('--expected-version <version>', 'Current interaction writeVersion')
    .option('--option <id>', 'Permission option ID')
    .option('--answer-file <path>', 'Question answer JSON: {answers:[...]} or {skip:true}'), options => {
      if (Boolean(options.option) === Boolean(options.answerFile)) throw new CliError('INVALID_ARGUMENT', 'Supply exactly one of --option or --answer-file.');
      return session(async ({ client, context }) => {
        const manager = await client.buildConversationManager(context);
        // Recovered details are Client-local and expire; a previous CLI process's
        // refresh cannot supply the submission adapter in this process.
        await manager.refreshPendingInteractions(context, ref(options));
        const request = { ...ref(options), interactionId: options.interaction, expectedVersion: options.expectedVersion };
        if (options.option) return manager.respondPermission(context, { ...request, optionId: options.option });
        if ((await statFile(options.answerFile)).size > 65536) throw new CliError('INVALID_ARGUMENT', 'Answer JSON exceeds 64 KiB.');
        let answer; try { answer = JSON.parse(await readFile(options.answerFile, 'utf8')); } catch { throw new CliError('INVALID_ARGUMENT', 'Invalid answer JSON.'); }
        return manager.respondQuestion(context, { ...request, answer });
      });
    });

  handle(program.command('codex').command('install').option('--scope <scope>', 'user or project', 'user').option('--project-dir <directory>', 'Project root for project scope'), options => installCodex(options));
  program.action(() => program.help());
  let code = 0;
  try {
    // Validate output even for commands that do not construct an SDK session.
    program.hook('preAction', (_root, action) => {
      if (action.parent?.name() === 'asp' && action.name() === 'open' && program.getOptionValueSource('timeout') === 'default')
        program.setOptionValueWithSource('timeout', 3600000, 'default');
      if (!['json', 'jsonl', 'text'].includes(program.opts().output)) throw new CliError('INVALID_ARGUMENT', '--output must be json, jsonl, or text.');
      deadline ||= setTimeout(() => controller.abort(new CliError('TIMEOUT', 'Local command deadline expired; inspect task status before retrying.', { outcome: 'unknown' })), program.opts().timeout);
    });
    await program.parseAsync(argv, { from: 'user' });
  } catch (error) {
    if (['commander.helpDisplayed', 'commander.version'].includes(error.code) || error.exitCode === 0) return 0;
    if (error.code?.startsWith('commander.')) error = new CliError('INVALID_ARGUMENT', 'Invalid command arguments. Run wuying --help or the subcommand --help.');
    if (controller.signal.aborted) {
      const reason = controller.signal.reason;
      error = reason instanceof CliError
        ? new CliError(reason.code, reason.message, { outcome: reason.outcome, details: error.details })
        : new CliError('CANCELLED', 'Local command interrupted; remote execution may continue.', { outcome: 'unknown', details: error.details });
    }
    code = exitCode(error); write(failure(error));
  } finally {
    clearTimeout(deadline);
    process.removeListener('SIGINT', onInterrupt); process.removeListener('SIGTERM', onInterrupt);
  }
  return code;
}

async function statFile(path) { return (await import('node:fs/promises')).stat(path); }

async function interactionSnapshot(manager, context, ref) {
  return new Promise((resolve, reject) => {
    let subscription, settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer); context.signal?.removeEventListener('abort', abort);
      subscription?.unsubscribe(); fn(value);
    };
    const abort = () => finish(reject, new CliError('CANCELLED', 'Interaction query interrupted.'));
    const timer = setTimeout(() => finish(reject, new CliError('TIMEOUT', 'Interaction snapshot is not ready.')), context.timeout || 30000);
    context.signal?.addEventListener('abort', abort, { once: true });
    if (context.signal?.aborted) { abort(); return; }
    manager.subscribeInteractions(context, { ...ref, state: 'pending' }, {
      onSnapshot: value => finish(resolve, value), onError: error => finish(reject, error),
    }).then(value => { subscription = value; if (settled) subscription.unsubscribe(); }, error => finish(reject, error));
  });
}

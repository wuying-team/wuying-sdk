import { createReadStream } from 'node:fs';
import { CliError } from './errors.mjs';
import { readInput } from './tasks.mjs';

/** The SDK owns request validation, authentication, signing, waiting and resource state. */
export function registerDesktops(program, { auth, runtimes, handle, session, event, stdin, signal }) {
  const input = command => command.option('--request-file <path>', 'SDK request JSON file (maximum 64 KiB)')
    .option('--stdin', 'Read SDK request JSON from stdin');
  const read = async options => {
    const hasFile = options.requestFile !== undefined;
    if (hasFile === Boolean(options.stdin))
      throw new CliError('INVALID_ARGUMENT', 'Supply exactly one of --request-file or --stdin.');
    if (hasFile && !options.requestFile.trim()) throw new CliError('INVALID_ARGUMENT', 'Request file path must not be empty.');
    if (options.stdin && stdin.isTTY) throw new CliError('INVALID_ARGUMENT', 'Pipe request JSON to stdin.');
    const stream = options.stdin ? stdin : createReadStream(options.requestFile);
    let text;
    try { text = await readInput(stream, 65536, signal); }
    catch (error) { if (error instanceof CliError) throw error; throw new CliError('INVALID_ARGUMENT', 'Cannot read request JSON.'); }
    finally { if (!options.stdin) stream.destroy(); }
    let value;
    try { value = JSON.parse(text); } catch { throw new CliError('INVALID_ARGUMENT', 'Invalid request JSON.'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliError('INVALID_ARGUMENT', 'Request JSON must be an object.');
    return value;
  };
  const desktops = program.command('desktops').description('Create and operate explicit desktops through the unified SDK Client.');
  for (const method of ['create', 'wait', 'start', 'stop', 'reboot', 'reset', 'delete']) {
    const command = input(desktops.command(method));
    if (method === 'create') command.option('--wait', 'Wait for resource creation to complete');
    handle(command, async options => {
      const request = method === 'create' && options.requestFile === undefined && !options.stdin ? {} : await read(options);
      return session(async ({ client, context }) => {
        const receipt = method === 'create' ? await client.create(context, request, { wait: options.wait === true })
          : await client[method](context, request);
        if (method === 'reset' && receipt.results?.some(item => !item.accepted))
          throw new CliError('DESKTOP_REJECTED', 'One or more desktops rejected reset; inspect the receipt before retrying.', { outcome: 'confirmed', details: receipt });
        return { status: method === 'wait' || method === 'create' && receipt.ready ? 'succeeded' : 'accepted',
          outcome: method === 'wait' ? 'confirmed' : 'accepted', data: receipt };
      }, { resource: true });
    });
  }
  handle(input(auth.command('code')
    .description('Obtain a one-use user authCode with AK/SK; stdout contains the credential.')), async options => {
    const request = await read(options);
    return session(async ({ client, context }) => client.getAuthCode(context, request), { resource: true });
  });
  for (const [name, method] of [['run-command','runCommand'],['subscribe-command','subscribeCommand']]) {
    handle(input(runtimes.command(name).description('Administrator command execution/results; JSONL emits each SDK event.')), async options => {
      const request = await read(options);
      return session(async ({ client, context }) => {
        const runtime = await client.buildRuntimeManager(context);
        let receipt = method === 'subscribeCommand' ? { regionId: request.regionId, desktopIds: request.desktopIds, invokeId: request.invokeId } : undefined;
        let resolve, reject, subscription;
        const terminal = new Promise((yes,no) => { resolve=yes;reject=no; });
        void terminal.catch(() => {});
        const observer = {
          onEvent(value) {
            receipt=value.receipt;
            void event({ type:'runtime-command', data:value });
            if (value.kind === 'completed') resolve(value);
          },
          onError(error) { error.details=receipt;reject(error); },
        };
        try {
          subscription = await runtime[method](context,request,observer);
          receipt=subscription.receipt;
          const result = await terminal;
          if (!result.allSucceeded) throw new CliError('RUNTIME_COMMAND_FAILED','One or more desktop commands failed; inspect per-desktop results.',{outcome:'confirmed',details:result});
          return {status:'completed',outcome:'confirmed',data:result};
        } finally { subscription?.unsubscribe(); }
      }, { resource:true });
    });
  }
}

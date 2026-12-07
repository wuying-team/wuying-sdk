import { describe, expect, it } from 'vitest';
import { emit } from './events';
import { inspectBrowserCommands, trackBrowserCommand } from './command-diagnostics';

describe('bounded credential-free command diagnostics', () => {
  it('retains only aggregate names and closed error codes, with detached inspection results', async () => {
    emit('demo:sdk-connection-changed', {}); await Promise.resolve();
    trackBrowserCommand('agent_runtime_get_conversation')?.({ code: 'a private error', message: 'secret credential', token: 'secret token' });
    trackBrowserCommand('agent_runtime_get_conversation')?.();
    const result = inspectBrowserCommands();
    expect(result).toEqual([{ command: 'agent_runtime_get_conversation', started: 2, resolved: 1, rejected: 1, lastCode: 'UNKNOWN' }]);
    result[0].command = 'changed';
    expect(inspectBrowserCommands()[0].command).toBe('agent_runtime_get_conversation');
    expect(trackBrowserCommand('log_from_frontend_batch')).toBeUndefined();
    expect(trackBrowserCommand('Bearer secret token')).toBeUndefined();
  });
  it('bounds unique commands and fences late completions across logout', async () => {
    const old = trackBrowserCommand('old_request');
    for (let n = 0; n < 520; n++) trackBrowserCommand('command_' + n)?.();
    expect(inspectBrowserCommands()).toHaveLength(512);
    emit('demo:sdk-connection-changed', {}); await Promise.resolve();
    old?.({ code: 'FORBIDDEN' });
    expect(inspectBrowserCommands()).toEqual([]);
  });
});

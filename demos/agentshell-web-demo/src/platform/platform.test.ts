import { describe, expect, it, afterEach, vi } from 'vitest';
import { clearEvents, emit, subscribe } from './events';
import { once } from './event';
import { invokeBrowserDefault } from './defaults';
import { unsupported } from './errors';
import { LazyStore } from './store';

vi.mock('../sdk/sdk-bridge', () => ({ UNHANDLED: Symbol.for('demo.test.unhandled') }));
afterEach(clearEvents);

describe('browser presentation events', () => {
  it('unsubscription fences already queued callbacks', async () => {
    const callback = vi.fn();
    const off = subscribe('change', callback);
    emit('change', { generation: 1 });
    off();
    await Promise.resolve();
    expect(callback).not.toHaveBeenCalled();
  });
  it('isolates subscriber exceptions and delivers once listeners once', async () => {
    subscribe('change', () => { throw new Error('subscriber failure'); });
    const callback = vi.fn();
    await once('change', callback);
    emit('change', { generation: 2 });
    await Promise.resolve();
    emit('change', { generation: 3 });
    await Promise.resolve();
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0][0].payload).toEqual({ generation: 2 });
  });
});

describe('browser capability and data boundaries', () => {
  it('preserves the Full product policy without inventing authentication', async () => {
    const capabilities = await invokeBrowserDefault('get_effective_shell_capabilities', {}) as { enabled: string[]; denied: unknown[] };
    expect(capabilities.enabled.length).toBe(17);
    expect(capabilities.denied).toEqual([]);
    const { UNHANDLED } = await import('../sdk/sdk-bridge');
    expect(await invokeBrowserDefault('get_auth_session', {})).toBe(UNHANDLED);
  });
  it('does not turn unimplemented business commands into successful responses', async () => {
    const { UNHANDLED } = await import('../sdk/sdk-bridge');
    expect(await invokeBrowserDefault('agent_runtime_send_message', {})).toBe(UNHANDLED);
    expect(unsupported('agent_runtime_send_message').code).toBe('UNSUPPORTED');
  });
  it('does not claim durable native draft persistence', async () => {
    const store = new LazyStore('canvas-draft-journal.json');
    await store.set('draft', { text: 'optional draft' });
    await expect(store.save()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});

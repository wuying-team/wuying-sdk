import { describe, expect, it, vi } from 'vitest';
const spies = vi.hoisted(() => ({ native: vi.fn(), release: vi.fn(async () => {}), unhandled: Symbol('unhandled') }));
vi.mock('../sdk/sdk-bridge', () => ({ UNHANDLED: spies.unhandled, invokeSDK: async () => spies.unhandled }));
vi.mock('../sdk/native-runtime', () => ({ invokeNativeRuntime: spies.native }));
vi.mock('./preview-protocol', () => ({ registerBrowserPreview: vi.fn(), releaseBrowserPreview: spies.release }));
vi.mock('./auth', () => ({ invokeBrowserAuth: async () => spies.unhandled }));
vi.mock('./defaults', () => ({ invokeBrowserDefault: async () => spies.unhandled }));
import { invoke } from './core';
describe('preview resource transport release', () => {
  it('always retires the transport binding when owner release succeeds, expires or fails', async () => {
    const handleId = 'a'.repeat(32);
    for (const result of [true, spies.unhandled, Object.assign(new Error('Owner not found'), { code: 'NOT_FOUND' }), Object.assign(new Error('Network unavailable'), { code: 'RUNTIME_OFFLINE' })]) {
      spies.release.mockClear();
      if (result instanceof Error) spies.native.mockRejectedValueOnce(result); else spies.native.mockResolvedValueOnce(result);
      await invoke('agent_gateway_remote_preview_release', { handleId }).catch(() => {});
      expect(spies.release).toHaveBeenCalledExactlyOnceWith(handleId);
    }
  });
});

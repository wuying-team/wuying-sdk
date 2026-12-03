// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
vi.mock('../sdk/sdk-bridge', () => ({ configureSDK: vi.fn(), disconnectSDK: vi.fn(), getSDKConnectionSnapshot: vi.fn(), UNHANDLED: Symbol() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@/lib/conversation-execution-guard', () => ({ invalidateConversationExecutionForAuthEpoch: vi.fn() }));
vi.mock('@/lib/conversation-command-queue-registry', () => ({ clearAllConversationQueueSnapshots: vi.fn() }));
import { invoke } from '@tauri-apps/api/core';
import { clearAllConversationQueueSnapshots } from '../../.cache/shell/src/lib/conversation-command-queue-registry';
import { AuthProvider, useAuth } from '../../.cache/shell/src/lib/auth-context';
import { BrowserAuthHost, navigateBrowserAuth } from './auth';
import { subscribe } from './events';
import { shellEventTargetsWindow } from '../../.cache/shell/src/lib/shell-window';

it('the original Shell navigation filter accepts the signed-out web handoff', async () => {
  document.documentElement.dataset.windowLabel = 'main';
  let accepted = false;
  const off = subscribe<{ path: string; targetWindowLabel: string }>('shell:navigate', event => {
    accepted = event.payload.path === '/login' && shellEventTargetsWindow(event.payload.targetWindowLabel, document.documentElement.dataset.windowLabel!);
  });
  try { navigateBrowserAuth(false); await Promise.resolve(); expect(accepted).toBe(true); }
  finally { off(); }
});

it('the unchanged AuthProvider rejects unconfirmed revocation and accepts only its confirmed retry', async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  let stored = false, allowLogout = false;
  const receipt = { clientId: 'agent-shell', credentials: { loginToken: 'fixture-token', sessionId: 'fixture-session', endUserId: 'alice', loginRegionId: '' },
    snapshot: { status: 'authenticated', isLoggedIn: true, hasLogin: true, hasSession: false, isPersonal: false,
      accountId: 'acct_fixture', aliUid: '100', wyId: 'wy-alice', endUserId: 'alice', issuer: 'https://appstream-center.cn-shanghai.aliyuncs.com',
      credentialStorage: 'file', credentialOwnership: 'application', loginType: 'enterpriseSso', loginIdentifier: 'tenant' } };
  const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  const fetcher = vi.fn<typeof fetch>(async url => {
    if (url === '/api/auth/config') return response({ mode: 'enterprisePassword', clientId: 'agent-shell', nonce: 'fixture-nonce' });
    if (url === '/api/auth/password') { stored = true; return response(receipt); }
    if (url === '/api/auth/session') return response({ authenticated: stored, ...(stored ? { result: receipt } : {}) });
    if (url === '/api/auth/logout') { if (!allowLogout) return response({}, 503); stored = false; return response({ signedOut: true }); }
    throw Error('Unexpected fixture request');
  });
  function host() {
    const sdk = { status: 'disconnected' as 'disconnected' | 'authenticated', authEpoch: 0, generation: 0, runtimeId: undefined, runtimes: [], agents: [] };
    return new BrowserAuthHost({ fetch: fetcher, snapshot: () => sdk,
      configure: vi.fn(async () => { sdk.status = 'authenticated'; sdk.authEpoch++; return []; }),
      disconnect: vi.fn(async () => { sdk.status = 'disconnected'; sdk.authEpoch++; }), publish: vi.fn(), navigate: vi.fn() });
  }
  const current = host(); vi.mocked(invoke).mockImplementation((cmd, args) => current.invoke(cmd, args as Record<string, unknown>) as any);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  let auth!: ReturnType<typeof useAuth>;
  function Consumer() { auth = useAuth(); return null; }
  try {
    await act(async () => { root.render(<AuthProvider><Consumer /></AuthProvider>); });
    await act(async () => { await auth.signInWithEnterprisePassword({ loginIdentifier: 'tenant', endUserId: 'alice', password: 'fixture-password' }); });
    expect(auth.auth.isLoggedIn).toBe(true);
    let result: boolean | undefined;
    await act(async () => { result = await auth.signOut(); });
    expect(result).toBe(false); expect(stored).toBe(true); expect(auth.auth.isLoggedIn).toBe(true);
    expect(current.session().isLoggedIn).toBe(false);
    expect(clearAllConversationQueueSnapshots).not.toHaveBeenCalled();
    // A fresh document can still restore the unrevoked cookie; the original UI
    // must have reported failure rather than confirming a completed logout.
    expect((await host().getSession()).isLoggedIn).toBe(true);
    allowLogout = true;
    await act(async () => { result = await auth.signOut(); });
    expect(result).toBe(true); expect(stored).toBe(false); expect(auth.auth.status).toBe('signedOut');
    expect(clearAllConversationQueueSnapshots).toHaveBeenCalledOnce();
    expect((await host().getSession()).isLoggedIn).toBe(false);
  } finally { await act(async () => root.unmount()); container.remove(); warn.mockRestore(); error.mockRestore(); }
});

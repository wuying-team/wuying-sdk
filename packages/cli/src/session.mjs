import { join } from 'node:path';
import { installStorage } from './storage.mjs';
import { CliError } from './errors.mjs';
import { createOAuthCredentialProvider, lockOAuthProfile } from './oauth.mjs';
import { createRuntimeConnectDiagnostics } from './runtime-connect-diagnostics.mjs';

/** Validate through the unified Client and return only its owner's login tuple for persistence. */
export async function loginWithPassword(profile, value, options) {
  const temporary = Object.create(profile);
  temporary.credentials = async () => ({ value, persistent: false });
  return withSession(temporary, async ({ client, context }) => {
    const credential = client.getAuthCodeCredential();
    await credential.waitForReady(context);
    return { clientId: value.clientId, sessionId: credential.getSessionId(),
      endUserId: credential.getEndUserId(), loginToken: credential.getLoginToken(),
      ...(value.loginRegionId ? { loginRegionId: value.loginRegionId } : {}) };
  }, { ...options, resource: true });
}

export async function withSession(profile, action, { signal, timeout = 30000, stderr = process.stderr, resource = false } = {}) {
  const loaded = await profile.credentials();
  const administrator = Boolean(loaded.value.accessKeyID || loaded.value.aliyunOAuthProfile);
  if (!administrator) await installStorage(join(profile.path, 'database'));
  const { Client } = await import('@wuying-team/wuying-sdk');
  const { clientId, aliyunOAuthProfile, ...options } = loaded.value;
  // Fixed metadata by default. Only the explicit bounded runtime-connect sideband may inspect one existing SDK message.
  const diagnostic=createRuntimeConnectDiagnostics({env:profile.env,stderr,credentials:loaded.value});
  const logger = Object.fromEntries(['info', 'debug', 'warn', 'error'].map(level => [level, message => {
    if(level==='warn')diagnostic(message);
    if (level === 'warn' || level === 'error') stderr.write(`[wuying-sdk] ${level}\n`);
  }]));
  const oauthProvider = aliyunOAuthProfile ? createOAuthCredentialProvider(aliyunOAuthProfile) : undefined;
  const releaseOAuth = aliyunOAuthProfile ? await lockOAuthProfile(aliyunOAuthProfile) : undefined;
  if (oauthProvider) options.credentialProvider = oauthProvider;
  let client;
  try { client = Client.create(options, { clientId, logger,
    ...(profile.env.WUYING_SALES_ENDPOINT ? { salesEndpoint: profile.env.WUYING_SALES_ENDPOINT } : {}),
    ...(profile.env.WUYING_APP_STREAM_ENDPOINT ? { appStreamEndpoint: profile.env.WUYING_APP_STREAM_ENDPOINT } : {}),
  }); } catch (error) { await releaseOAuth?.(); throw error; }
  if (administrator) {
    try { return await action({ client, context: { signal, timeout }, profile }); }
    finally { try { await client.close(); } finally { try { await oauthProvider?.close(); } finally { await releaseOAuth?.(); } } }
  }
  let lastSaved = JSON.stringify(loaded.value), saveTask = Promise.resolve();
  let saveError;
  const persist = () => {
    if (!loaded.persistent) return saveTask;
    const credential = client.getAuthCodeCredential();
    const value = { clientId, loginToken: credential.getLoginToken(), sessionId: credential.getSessionId(), endUserId: credential.getEndUserId(), ...(options.loginRegionId ? { loginRegionId: options.loginRegionId } : {}) };
    if (!value.loginToken) return saveTask;
    const signature = JSON.stringify(value);
    if (signature !== lastSaved) {
      lastSaved = signature;
      saveTask = saveTask.then(() => profile.saveCredentials(value)).catch(error => { saveError = error; });
    }
    return saveTask;
  };
  // Persist snapshots from the existing credential owner; never refresh independently.
  const timer = setInterval(() => { try { void persist(); } catch (error) { saveError = error; } }, 1000);
  timer.unref();
  try {
    // SDK-owned internal preflight (omitted from customer declarations), through the existing authentication owner instead of
    // exposing legacy authCode API errors through a separate CLI path.
    if (!resource) {
      await client.getIMCredentials({ signal, timeout: Math.min(timeout, 120000) });
      profile.bindCredentialOwner({ clientId, sessionId: client.getAuthCodeCredential().getSessionId(), endUserId: client.getAuthCodeCredential().getEndUserId() });
    }
    const result = await action({ client, context: { signal, timeout: resource ? timeout : Math.min(timeout, 120000) }, profile });
    if (saveError) throw new CliError('LOCAL_STORAGE', 'Credential rotation could not be persisted.');
    return result;
  } finally {
    clearInterval(timer);
    try { await persist(); } finally { await client.close(); }
    if (saveError) throw new CliError('LOCAL_STORAGE', 'Credential rotation could not be persisted.');
  }
}

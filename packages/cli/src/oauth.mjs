import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLIProfileCredentialsProvider } from '@alicloud/credentials';
import debug from 'debug';
import { CliError } from './errors.mjs';
import { Profile, readPrivate } from './profile.mjs';

// Node core diagnostics are initialized at process startup, independently of debug.
const coreDiagnosticsAtImport = Boolean(process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE);
function assertSafeDiagnostics() {
  if (coreDiagnosticsAtImport || process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE)
    throw new CliError('INVALID_ARGUMENT', 'Unset NODE_DEBUG and NODE_DEBUG_NATIVE before using administrator OAuth.');
}

// httpx otherwise logs Authorization, refresh request bodies and token responses
// when the CLI inherits DEBUG=*. Keep unrelated namespaces but exclude secrets.
debug.enable([debug.disable(), '-httpx:*'].filter(Boolean).join(','));

const nameValid = name => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name);
const unavailable = () => new CliError('UNAUTHENTICATED', 'OAuth credentials unavailable. Run wuying auth oauth --aliyun-profile <name>; check the OAuth profile and RAM application assignment.');

async function readConfiguration() {
  const path = join(homedir(), '.aliyun', 'config.json');
  // The official provider owns the contents and renewal. Do not echo its parse/errors.
  if ((await lstat(path)).size > 1024 * 1024) throw unavailable();
  return readPrivate(path);
}

/** Official SDK rewrites the whole config; serialize all Wuying OAuth consumers. */
export async function lockOAuthProfile(name) {
  if (!nameValid(name)) throw new CliError('INVALID_ARGUMENT', 'Invalid Alibaba Cloud OAuth profile name.');
  return new Profile({dataDir:join(homedir(), '.config', 'wuying-cli-oauth'), profile:'official-config'}, {}).lock();
}

/** Official credentials SDK alone owns token exchange, cache and writes to ~/.aliyun. */
export function createOAuthCredentialProvider(name, { read = readConfiguration, create = n => CLIProfileCredentialsProvider.builder().withProfileName(n).build() } = {}) {
  assertSafeDiagnostics();
  if (!nameValid(name)) throw new CliError('INVALID_ARGUMENT', 'Invalid Alibaba Cloud OAuth profile name.');
  let provider, pending, closed = false;
  const profile = async () => {
    const config = await read();
    const matches = config?.profiles?.filter(p => p.name === name);
    if (!Array.isArray(matches) || matches.length !== 1 || matches[0].mode !== 'OAuth') throw unavailable();
    return matches[0];
  };
  const resolve = async () => {
    assertSafeDiagnostics();
    if (closed) throw unavailable();
    if (!pending) pending = (async () => {
      try {
        await profile();
        provider ||= create(name);
        const value = await provider.getCredentials();
        const stored = await profile();
        // Fail closed on provider fallback, expiration, lost rotation persistence or another owner.
        if (value.providerName !== 'cli_profile/oauth' || ![value.accessKeyId,value.accessKeySecret,value.securityToken].every(v => typeof v === 'string' && !!v.trim())
          || stored.access_key_id !== value.accessKeyId || stored.access_key_secret !== value.accessKeySecret || stored.sts_token !== value.securityToken
          || !Number.isFinite(stored.sts_expiration) || stored.sts_expiration <= Date.now()/1000) throw unavailable();
        return {accessKeyID:value.accessKeyId, accessKeySecret:value.accessKeySecret, securityToken:value.securityToken};
      } catch { throw unavailable(); }
    })().finally(() => { pending = undefined; });
    return pending;
  };
  // Keep the owner lock until a non-cancellable upstream refresh finishes.
  resolve.close = async () => { closed = true; await pending?.catch(() => {}); };
  return resolve;
}

/** Interactive OAuth is delegated to the installed official CLI, never a copied client secret. */
export async function configureOAuth(name, {signal, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr} = {}) {
  assertSafeDiagnostics();
  if (!nameValid(name)) throw new CliError('INVALID_ARGUMENT', 'Invalid Alibaba Cloud OAuth profile name.');
  if (!stdin.isTTY || !stdout.isTTY) throw new CliError('INVALID_ARGUMENT', 'OAuth login needs an interactive terminal. Configure it with aliyun configure --mode OAuth --profile <name>, then use --reuse.');
  await new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new CliError('CANCELLED', 'OAuth login cancelled.')); return; }
    // Remove credential/environment overrides: the explicit named OAuth profile is authoritative.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ALIBABA_CLOUD_') && !key.startsWith('WUYING_') && !['DEBUG','NODE_DEBUG','NODE_DEBUG_NATIVE'].includes(key)));
    const child = spawn('aliyun', ['configure','--mode','OAuth','--profile',name], {shell:false, env, stdio:[stdin,stderr,stderr]});
    const abort = () => { child.kill('SIGTERM'); };
    signal?.addEventListener('abort', abort, {once:true});
    const force = setInterval(() => { if (signal?.aborted) child.kill('SIGKILL'); }, 1000);
    child.once('error', () => { clearInterval(force); signal?.removeEventListener('abort',abort); reject(new CliError('OAUTH_LOGIN_FAILED', 'Cannot start aliyun CLI. Install Alibaba Cloud CLI >= 3.3.0.')); });
    child.once('close', code => {
      clearInterval(force); signal?.removeEventListener('abort',abort);
      if (signal?.aborted) reject(new CliError('CANCELLED', 'OAuth login cancelled.'));
      else if (code !== 0) reject(new CliError('OAUTH_LOGIN_FAILED', 'Alibaba Cloud OAuth login failed; previous Wuying credentials were preserved.'));
      else resolve();
    });
  });
}

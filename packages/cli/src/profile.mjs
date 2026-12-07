import { mkdir, lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { CliError, requireText } from './errors.mjs';

export const hash = value => createHash('sha256').update(value).digest('hex');

export async function privateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || !stat.isDirectory() || (process.platform !== 'win32' && ((stat.mode & 0o077) || stat.uid !== process.getuid()))) {
    throw new CliError('LOCAL_PERMISSIONS', 'The CLI data directory must be owned by this user, private (0700), and not a symlink.');
  }
}

export async function readPrivate(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== 'win32' && ((stat.mode & 0o077) || stat.uid !== process.getuid()))) {
      throw new CliError('LOCAL_PERMISSIONS', 'A CLI data file has unsafe ownership or permissions (expected 0600).');
    }
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    if (error instanceof CliError) throw error;
    throw new CliError('LOCAL_STORAGE', 'Cannot read CLI data.');
  }
}

export async function writePrivate(path, value) {
  await privateDirectory(dirname(path));
  // Refuse unsafe existing files before atomically replacing one we own.
  await readPrivate(path);
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(value) + '\n'); await file.sync(); }
  finally { await file.close(); }
  try { await rename(temporary, path); }
  finally { await unlink(temporary).catch(() => {}); }
}

export function validateCredentials(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliError('INVALID_ARGUMENT', 'Credentials must be a JSON object.');
  const allowed = ['organizationId', 'username', 'password', 'authCode', 'loginToken', 'sessionId', 'endUserId', 'loginRegionId', 'clientId', 'accessKeyID', 'accessKeySecret', 'aliyunOAuthProfile'];
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new CliError('INVALID_ARGUMENT', 'Unknown credential field.');
  for (const [key, item] of Object.entries(value)) if (typeof item !== 'string' || !item.trim()) throw new CliError('INVALID_ARGUMENT', `Invalid credential field: ${key}.`);
  if ('aliyunOAuthProfile' in value) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value.aliyunOAuthProfile) || Object.keys(value).some(key => !['aliyunOAuthProfile','clientId'].includes(key)))
      throw new CliError('INVALID_ARGUMENT', 'OAuth profile must be an explicit name, exclusive with other credentials.');
    return { aliyunOAuthProfile:value.aliyunOAuthProfile, clientId:value.clientId || 'sdk-client' };
  }
  if (['organizationId', 'username', 'password'].some(key => key in value)) {
    for (const key of ['organizationId', 'username', 'password']) requireText(value[key], key);
    if (['authCode', 'loginToken', 'sessionId', 'endUserId', 'accessKeyID', 'accessKeySecret'].some(key => key in value))
      throw new CliError('INVALID_ARGUMENT', 'Organization login and other credential modes are mutually exclusive.');
    return { organizationId: value.organizationId, username: value.username, password: value.password,
      ...(value.loginRegionId ? { loginRegionId: value.loginRegionId } : {}), clientId: value.clientId || 'sdk-client' };
  }
  if ('accessKeyID' in value || 'accessKeySecret' in value) {
    requireText(value.accessKeyID, 'accessKeyID'); requireText(value.accessKeySecret, 'accessKeySecret');
    if (['authCode', 'loginToken', 'sessionId', 'endUserId', 'loginRegionId'].some(key => key in value))
      throw new CliError('INVALID_ARGUMENT', 'AK/SK and user credentials are mutually exclusive.');
    return { accessKeyID: value.accessKeyID, accessKeySecret: value.accessKeySecret, clientId: value.clientId || 'sdk-client' };
  }
  if (value.loginToken) {
    requireText(value.sessionId, 'sessionId'); requireText(value.endUserId, 'endUserId');
    const { loginToken, sessionId, endUserId, loginRegionId, clientId } = value;
    return { loginToken, sessionId, endUserId, ...(loginRegionId ? { loginRegionId } : {}), clientId: clientId || 'sdk-client' };
  }
  requireText(value.authCode, 'authCode');
  return { authCode: value.authCode, ...(value.loginRegionId ? { loginRegionId: value.loginRegionId } : {}), clientId: value.clientId || 'sdk-client' };
}

export class Profile {
  constructor(options = {}, env = process.env) {
    const name = options.profile || 'default';
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) throw new CliError('INVALID_ARGUMENT', 'Invalid profile name.');
    this.name = name;
    this.root = resolve(options.dataDir || env.WUYING_CLI_HOME || join(homedir(), '.config', 'wuying-cli'));
    this.path = join(this.root, 'profiles', name);
    this.env = env;
  }
  async initialize() { await privateDirectory(this.root); await privateDirectory(join(this.root, 'profiles')); await privateDirectory(this.path); }
  async lock() {
    await this.initialize();
    const path = join(this.path, 'process.lock');
    const owner = { pid: process.pid, nonce: randomUUID() };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = await open(path, 'wx', 0o600);
        await handle.writeFile(JSON.stringify(owner)); await handle.close();
        return async () => { if ((await readPrivate(path))?.nonce === owner.nonce) await unlink(path); };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const previous = await readPrivate(path);
        if (!previous || !Number.isInteger(previous.pid)) throw new CliError('PROFILE_BUSY', 'The profile lock is invalid; inspect it before retrying.');
        try { process.kill(previous.pid, 0); }
        catch (probe) {
          if (probe.code === 'ESRCH') { if ((await readPrivate(path))?.nonce === previous.nonce) await unlink(path); continue; }
        }
        throw new CliError('PROFILE_BUSY', 'Another CLI process is using this profile.');
      }
    }
    throw new CliError('PROFILE_BUSY', 'Could not acquire the profile lock.');
  }
  async credentials() {
    const env = this.env;
    if (env.WUYING_CREDENTIALS) {
      let value; try { value = JSON.parse(env.WUYING_CREDENTIALS); } catch { throw new CliError('INVALID_ARGUMENT', 'WUYING_CREDENTIALS must contain JSON.'); }
      return { value: validateCredentials(value), persistent: false };
    }
    if (['WUYING_ALIYUN_OAUTH_PROFILE', 'WUYING_ACCESS_KEY_ID', 'WUYING_ACCESS_KEY_SECRET', 'WUYING_ORGANIZATION_ID', 'WUYING_USERNAME', 'WUYING_PASSWORD'].some(key => env[key] !== undefined)) {
      const names = { accessKeyID: 'WUYING_ACCESS_KEY_ID', accessKeySecret: 'WUYING_ACCESS_KEY_SECRET',
        organizationId: 'WUYING_ORGANIZATION_ID', username: 'WUYING_USERNAME', password: 'WUYING_PASSWORD',
        authCode: 'WUYING_AUTH_CODE', loginToken: 'WUYING_LOGIN_TOKEN', sessionId: 'WUYING_SESSION_ID',
        endUserId: 'WUYING_END_USER_ID', loginRegionId: 'WUYING_LOGIN_REGION_ID', clientId: 'WUYING_CLIENT_ID', aliyunOAuthProfile:'WUYING_ALIYUN_OAUTH_PROFILE' };
      return { value: validateCredentials(Object.fromEntries(Object.entries(names)
        .filter(([, name]) => env[name] !== undefined).map(([key, name]) => [key, env[name]]))), persistent: false };
    }
    if (env.WUYING_AUTH_CODE || env.WUYING_LOGIN_TOKEN) return { value: validateCredentials({
      ...(env.WUYING_LOGIN_TOKEN ? { loginToken: env.WUYING_LOGIN_TOKEN, sessionId: env.WUYING_SESSION_ID, endUserId: env.WUYING_END_USER_ID } : { authCode: env.WUYING_AUTH_CODE }),
      ...(env.WUYING_CLIENT_ID ? { clientId: env.WUYING_CLIENT_ID } : {}),
      ...(env.WUYING_LOGIN_REGION_ID ? { loginRegionId: env.WUYING_LOGIN_REGION_ID } : {}),
    }), persistent: false };
    const saved = await readPrivate(join(this.path, 'credentials.json'));
    if (!saved) throw new CliError('UNAUTHENTICATED', 'Provide WUYING_CREDENTIALS or run wuying auth import --stdin.');
    return { value: validateCredentials(saved), persistent: true };
  }
  async saveCredentials(value) {
    if (['organizationId', 'username', 'password'].some(key => key in value))
      throw new CliError('INVALID_ARGUMENT', 'Passwords are never stored; use auth login --stdin to exchange them first.');
    if (process.platform === 'win32') throw new CliError('UNSUPPORTED', 'Persistent credentials require a POSIX private directory in v0.1; use environment credentials on Windows.');
    await writePrivate(join(this.path, 'credentials.json'), validateCredentials(value));
  }
  async clearCredentials() { await unlink(join(this.path, 'credentials.json')).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  bindCredentialOwner({ clientId, sessionId, endUserId }) {
    this.receiptOwner = hash(JSON.stringify([clientId, sessionId, endUserId]));
  }
  receiptPath(commandId) {
    if (!this.receiptOwner) throw new CliError('UNAUTHENTICATED', 'Request journal requires a credential owner.');
    return join(this.path, 'requests', this.receiptOwner, `${hash(commandId)}.json`);
  }
  receipt(commandId) { return readPrivate(this.receiptPath(commandId)); }
  saveReceipt(commandId, value) { return writePrivate(this.receiptPath(commandId), value); }
}

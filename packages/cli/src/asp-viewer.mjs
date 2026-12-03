import { Client } from '/sdk.mjs';

const capability = location.hash.slice(1);
history.replaceState(null, '', '/');
const label = document.getElementById('state'), stop = document.getElementById('stop');
let client, asp, timer, stopping = false, revision = 0;
const lifetime = new AbortController();
const watcher = new AbortController();
const quiet = { info() {}, debug() {}, warn() {}, error() {} };
function clearConnectionCache() {
  // Legacy WebSDK uses these origin-local compatibility keys during connection.
  try { for (const key of ['applicationItem', 'connectType', 'regionId']) localStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
}
clearConnectionCache();
async function post(path, value, keepalive = false) {
  if (path === '/state') value = { ...value, revision: ++revision };
  const response = await fetch(path, { method: 'POST', headers: { Authorization: 'Bearer ' + capability, 'Content-Type': 'application/json' },
    body: JSON.stringify(value), cache: 'no-store', keepalive, signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error('Local viewer unavailable');
  return response.json();
}
function snapshot() {
  const owner = client?.getAuthCodeCredential();
  return owner ? { loginToken: owner.getLoginToken(), sessionId: owner.getSessionId(), endUserId: owner.getEndUserId() } : undefined;
}
async function watchLifetime() {
  try {
    const response = await fetch('/lifetime', { method: 'POST', headers: { Authorization: 'Bearer ' + capability, 'Content-Type': 'application/json' },
      body: '{}', cache: 'no-store', signal: watcher.signal });
    if (!response.ok || !response.body) throw new Error('Local viewer unavailable');
    const reader = response.body.getReader();
    try { while (!(await reader.read()).done) { /* No desktop content travels on this connection. */ } }
    finally { reader.releaseLock(); }
  } catch { /* Closed host or local cancellation. */ }
  if (!stopping) await close('error');
}
async function close(status = 'disconnected') {
  if (stopping) return; stopping = true; clearTimeout(timer); stop.disabled = true;
  lifetime.abort();
  client?.getAuthCodeCredential().stopAutoRefresh?.();
  try { await asp?.stopAspStream(); } catch { /* Continue releasing the credential owner. */ }
  const login = snapshot();
  await client?.close();
  clearConnectionCache();
  // Report terminal only after releasing the browser owner; the host then unlocks the profile.
  try { await post('/state', { status, login }, true); } catch { /* Local host may already have exited. */ }
  watcher.abort();
  label.textContent = status === 'error' ? '连接失败，请在终端查看状态后重试。' : '桌面连接已关闭。';
}
stop.addEventListener('click', () => { void close(); });
window.addEventListener('pagehide', () => { void close(); }, { once: true });
async function report() {
  if (stopping) return;
  try {
    const status = asp.getAspStreamSession()?.status || 'connecting';
    if (status === 'error' || status === 'disconnected') { await close(status); return; }
    await post('/state', { status, login: snapshot() });
    label.textContent = status === 'connected' ? '桌面已连接' : '正在连接…';
    timer = setTimeout(report, 5000);
  } catch { await close('error'); }
}
try {
  const seed = await post('/bootstrap', {});
  if (stopping) {
    await post('/state', { status: 'disconnected', login: seed.login }, true);
  } else {
  void watchLifetime();
  const { clientId, ...credentials } = seed.login;
  client = Client.create(credentials, { ...seed.config, clientId, logger: quiet });
  asp = await client.buildAspManager({});
  await asp.startAspStream({ timeout: 30000, signal: lifetime.signal }, { ...seed.request, streamType: 'desktop', openType: 'inline',
    containerElementId: 'desktop', width: '100%', height: '100%' });
  if (stopping) { await asp.stopAspStream(); await client.close(); }
  else await report();
  }
} catch { await close('error'); }
finally { if (stopping) clearConnectionCache(); }

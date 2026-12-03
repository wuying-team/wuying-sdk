import { getSDKConnectionSnapshot } from '../sdk/sdk-bridge';
import { subscribe } from './events';

type Resource = { bytes: Uint8Array; mimeType: string; status: number; headers: Record<string, string> };
type Reader = (handle: string, path?: string, range?: { begin: number; end: number }) => Promise<Resource | undefined>;
const prefix = '/__agentshell_preview__/remote/';
const handles = new Map<string, { epoch: number; token: string }>();
const random = () => crypto.randomUUID().replaceAll('-', '');
const epoch = () => getSDKConnectionSnapshot().authEpoch;
let host = { id: random(), nonce: random() }, reader: Reader | undefined;
let poll: AbortController | undefined, installed = false;

/** Native protocol translation only. The original Shell URL builders, routes,
 * components and styles remain unchanged. */
export function rewritePreviewURL(value: string, origin = globalThis.location?.origin): string {
  if (!origin || value.length > 16384 || !/^(?:preview:\/\/localhost\/|http:\/\/preview\.localhost\/)/i.test(value)) return value;
  let url: URL;
  try { url = new URL(value); } catch { return value; }
  const match = /^\/remote\/([a-f0-9]{32})\/(.*)$/i.exec(url.pathname), binding = match && handles.get(match[1]);
  if (!match || !binding || url.username || url.password || url.port || url.hash || binding.epoch !== epoch()) return 'about:blank#unavailable-preview';
  return origin + prefix + match[1] + '/' + binding.token + '/' + match[2] + url.search;
}
function headers(identity = host): Record<string, string> {
  return { 'X-Demo-Preview': 'preview-v1', 'X-Preview-Host': identity.id, 'X-Preview-Nonce': identity.nonce };
}
function control(action: string, data: Record<string, unknown>, identity = host) {
  return fetch('/api/preview-host/' + action, { method: 'POST', headers: { ...headers(identity), 'Content-Type': 'application/json' }, cache: 'no-store', credentials: 'omit', body: JSON.stringify(data), signal: AbortSignal.timeout(5000) });
}
function startPoll() {
  if (poll || !handles.size) return;
  const controller = new AbortController(), identity = host;
  poll = controller;
  void (async () => {
    while (!controller.signal.aborted && identity === host && handles.size) {
      const response = await fetch('/api/preview-host/poll', { headers: headers(identity), cache: 'no-store', credentials: 'omit', signal: controller.signal });
      if (response.status === 204) continue;
      if (!response.ok) throw new Error('Preview transport poll failed');
      const items: unknown = await response.json();
      if (!Array.isArray(items) || items.length > 8) throw new Error('Invalid preview transport queue');
      await Promise.all(items.map(async item => {
        if (!item || typeof item.id !== 'string' || !/^[a-f0-9]{32}$/i.test(item.id) || typeof item.handle !== 'string' || typeof item.path !== 'string' || item.path.length > 8192) throw new Error('Invalid preview resource request');
        const binding = handles.get(item.handle);
        let resource: Resource | undefined;
        try { if (binding?.epoch === epoch() && identity === host) resource = await reader!(item.handle, item.path, item.range); } catch { /* Return an explicit failed transport response. */ }
        if (!binding || handles.get(item.handle) !== binding || binding.epoch !== epoch() || identity !== host) resource = undefined;
        const payload = resource ? { ok: true, mimeType: resource.mimeType, status: resource.status, headers: resource.headers } : { ok: false };
        await fetch('/api/preview-host/respond/' + item.id, { method: 'POST', headers: { ...headers(identity), 'Content-Type': 'application/octet-stream', 'X-Preview-Response': JSON.stringify(payload) },
          cache: 'no-store', credentials: 'omit', signal: controller.signal, ...(resource ? { body: resource.bytes } : {}) });
      }));
    }
  })().catch(() => { /* Failed HTTP requests remain visible to the iframe. */ }).finally(() => { if (poll === controller) poll = undefined; });
}
export async function registerBrowserPreview(value: unknown) {
  const handle = (value as { handleId?: unknown })?.handleId;
  if (!installed || typeof handle !== 'string' || !/^[a-f0-9]{32}$/i.test(handle)) throw new Error('Preview protocol is unavailable');
  if (handles.get(handle)?.epoch === epoch()) return;
  const generation = epoch(), token = random(), identity = host;
  const response = await control('register', { handle, token }, identity);
  if (!response.ok) throw new Error('Preview protocol registration failed');
  if (generation !== epoch() || identity !== host) { await control('release', { handle }, identity); throw new Error('Preview authorization changed'); }
  handles.set(handle, { epoch: generation, token }); startPoll();
}
export async function releaseBrowserPreview(handle: unknown) {
  if (typeof handle !== 'string' || !handles.has(handle)) return;
  handles.delete(handle);
  if (!handles.size) { poll?.abort(); poll = undefined; }
  await control('release', { handle }).catch(() => {});
}
function reset() {
  handles.clear(); poll?.abort(); poll = undefined;
  const old = host; host = { id: random(), nonce: random() };
  void control('reset', {}, old).catch(() => {});
}
function installDOMTransport() {
  const attribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (['src', 'href', 'data', 'poster'].includes(name.toLowerCase())) {
      const next = rewritePreviewURL(String(value));
      if (this instanceof HTMLIFrameElement && next.startsWith(location.origin + prefix)) attribute.call(this, 'sandbox', 'allow-scripts');
      return attribute.call(this, name, next);
    }
    if (name.toLowerCase() === 'sandbox' && this instanceof HTMLIFrameElement && this.src.startsWith(location.origin + prefix)) value = 'allow-scripts';
    return attribute.call(this, name, value);
  };
  for (const [constructor, property] of [[HTMLImageElement, 'src'], [HTMLIFrameElement, 'src'], [HTMLAnchorElement, 'href'], [HTMLSourceElement, 'src'], [HTMLVideoElement, 'src'], [HTMLVideoElement, 'poster'], [HTMLAudioElement, 'src'], [HTMLObjectElement, 'data'], [HTMLEmbedElement, 'src'], [HTMLLinkElement, 'href']] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(constructor.prototype, property);
    if (!descriptor?.set || !descriptor.configurable) continue;
    const setter = descriptor.set;
    Object.defineProperty(constructor.prototype, property, { ...descriptor, set(value: string) {
      const next = rewritePreviewURL(String(value));
      if (this instanceof HTMLIFrameElement && next.startsWith(location.origin + prefix)) attribute.call(this, 'sandbox', 'allow-scripts');
      setter.call(this, next);
    } });
  }
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, next = rewritePreviewURL(raw);
    return originalFetch(next === raw ? input : input instanceof Request ? new Request(next, input) : next, init);
  };
}
export async function installPreviewProtocol(read: Reader) {
  if (installed) return;
  reader = read; installed = true; installDOMTransport();
  subscribe('demo:sdk-connection-changed', reset);
  globalThis.addEventListener('pagehide', reset);
}

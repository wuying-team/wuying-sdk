import { subscribe } from './events';
import { unsupported } from './errors';

const tickets = new Map<string, { name: string; expiresAt: number }>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
function clear() {
  tickets.clear();
  for (const [url, timer] of pending) { clearTimeout(timer); URL.revokeObjectURL(url); }
  pending.clear();
}
subscribe('demo:sdk-connection-changed', clear);

/** A one-use browser download capability, never an OS path or saved-file fact. */
export function prepareBrowserDownload(defaultPath?: string): string {
  for (const [id, value] of tickets) if (value.expiresAt <= Date.now()) tickets.delete(id);
  if (tickets.size >= 16 || pending.size >= 16) throw unsupported('browser download budget exceeded');
  const name = (defaultPath || 'download').split(/[\\/]/).at(-1)!.replace(/[\x00-\x1f\x7f]/g, '_').slice(0, 240);
  if (!name || name === '.' || name === '..') throw unsupported('invalid browser download name');
  const handle = `browser-save:${crypto.randomUUID()}/${name}`;
  tickets.set(handle, { name, expiresAt: Date.now() + 300000 });
  return handle;
}
export function writeBrowserDownload(handle: string, bytes: Uint8Array): void {
  const ticket = tickets.get(handle); tickets.delete(handle);
  if (!ticket || ticket.expiresAt <= Date.now() || !(bytes instanceof Uint8Array) || bytes.byteLength > 67108864 || pending.size >= 16) throw unsupported('download requires a current browser save capability and bounded bytes');
  const url = URL.createObjectURL(new Blob([bytes]));
  try {
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = ticket.name; anchor.rel = 'noopener';
    document.body.append(anchor);
    try { anchor.click(); } finally { anchor.remove(); }
    pending.set(url, setTimeout(() => { URL.revokeObjectURL(url); pending.delete(url); }, 1000));
  } catch (error) { URL.revokeObjectURL(url); throw error; }
}

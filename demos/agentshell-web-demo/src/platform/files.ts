const files = new Map<string, File>();
const urls = new Map<string, string>();
const MAX_FILES = 64;
const MAX_BYTES = 10 * 1024 * 1024;
export function registerBrowserFile(file: File): string {
  if (!file.size || file.size > MAX_BYTES) throw new Error('Select a nonempty file no larger than 10 MiB');
  if (files.size >= MAX_FILES) throw new Error('Too many browser file handles; reconnect to clear them');
  const handle = `browser-file:${crypto.randomUUID()}`;
  files.set(handle, file);
  return handle;
}
export function getBrowserFile(handle: string): File | undefined { return files.get(handle); }
export function browserFileURL(handle: string): string | undefined {
  const file = files.get(handle);
  if (!file) return undefined;
  let url = urls.get(handle);
  if (!url) { url = URL.createObjectURL(file); urls.set(handle, url); }
  return url;
}
export function releaseBrowserFile(handle: string): void {
  const url = urls.get(handle);
  if (url) URL.revokeObjectURL(url);
  urls.delete(handle); files.delete(handle);
}
export function clearBrowserFiles(): void { for (const handle of [...files.keys()]) releaseBrowserFile(handle); }

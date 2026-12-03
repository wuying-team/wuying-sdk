import { getBrowserFile } from './files';
import { unsupported } from './errors';
import { writeBrowserDownload } from './downloads';
export async function readFile(path: string): Promise<Uint8Array> {
  const file = getBrowserFile(path);
  if (!file) throw unsupported('reading files outside the browser selection');
  return new Uint8Array(await file.arrayBuffer());
}
export async function readTextFile(path: string): Promise<string> {
  const file = getBrowserFile(path);
  if (!file) throw unsupported('reading files outside the browser selection');
  return file.text();
}
export async function writeFile(path: string, data: Uint8Array): Promise<void> { writeBrowserDownload(path, data); }
export async function writeTextFile(path: string, data: string): Promise<void> {
  if (typeof data !== 'string' || data.length > 67108864) throw unsupported('download text exceeds the browser budget');
  writeBrowserDownload(path, new TextEncoder().encode(data));
}

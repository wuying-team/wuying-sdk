import { registerBrowserFile, releaseBrowserFile } from './files';
import { unsupported } from './errors';
import { prepareBrowserDownload } from './downloads';
export interface DialogFilter { name: string; extensions: string[] }
export interface OpenDialogOptions { multiple?: boolean; directory?: boolean; filters?: DialogFilter[]; title?: string }
export async function open(options: OpenDialogOptions = {}): Promise<string | string[] | null> {
  if (options.directory) throw unsupported('local directory selection; select an authorized Runtime workspace');
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file'; input.multiple = options.multiple === true;
    input.accept = options.filters?.flatMap(filter => filter.extensions.filter(extension => extension !== '*').map(extension => `.${extension}`)).join(',') ?? '';
    input.style.display = 'none'; document.body.append(input);
    const cleanup = () => input.remove();
    input.addEventListener('change', () => {
      const handles: string[] = [];
      try {
        for (const file of input.files ?? []) handles.push(registerBrowserFile(file));
        resolve(handles.length ? options.multiple ? handles : handles[0] : null);
      } catch (error) { for (const handle of handles) releaseBrowserFile(handle); reject(error); } finally { cleanup(); }
    }, { once: true });
    input.addEventListener('cancel', () => { cleanup(); resolve(null); }, { once: true });
    input.click();
  });
}
export async function save(options?: { defaultPath?: string; title?: string; filters?: DialogFilter[] }): Promise<string | null> {
  return prepareBrowserDownload(options?.defaultPath);
}

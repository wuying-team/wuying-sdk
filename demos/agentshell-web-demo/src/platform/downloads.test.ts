import { afterEach, describe, expect, it, vi } from 'vitest';
import { save } from './dialog';
import { writeFile, writeTextFile } from './fs';
import { emit } from './events';

afterEach(async () => { emit('demo:sdk-connection-changed', {}); await Promise.resolve(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('native save and write contract over browser downloads', () => {
  it('downloads exactly the supplied artifact bytes once, with a file name and no native filesystem write', async () => {
    const anchors: any[] = [], objects: Blob[] = [], revoked: string[] = [];
    vi.stubGlobal('document', { body: { append: vi.fn() }, createElement: () => { const anchor = { click: vi.fn(), remove: vi.fn() }; anchors.push(anchor); return anchor; } });
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { objects.push(blob as Blob); return 'blob:fixture'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(url => { revoked.push(String(url)); });
    const handle = await save({ defaultPath: '/owner/workspace/report.md' });
    expect(handle).toMatch(/^browser-save:[^/]+\/report\.md$/);
    await writeTextFile(handle!, '# Test artifact\n');
    expect(await objects[0].text()).toBe('# Test artifact\n');
    expect(anchors[0]).toMatchObject({ href: 'blob:fixture', download: 'report.md' });
    expect(anchors[0].click).toHaveBeenCalledOnce();
    await expect(writeFile(handle!, new Uint8Array([1]))).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    emit('demo:sdk-connection-changed', {}); await Promise.resolve();
    expect(revoked).toContain('blob:fixture');
  });
  it('rejects arbitrary paths and capabilities from a retired account before creating any resource', async () => {
    const create = vi.spyOn(URL, 'createObjectURL');
    await expect(writeFile('/etc/arbitrary', new Uint8Array([1]))).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    const handle = await save({ defaultPath: 'report.txt' });
    emit('demo:sdk-connection-changed', {}); await Promise.resolve();
    await expect(writeTextFile(handle!, 'retired-account-data')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(create).not.toHaveBeenCalled();
  });
});

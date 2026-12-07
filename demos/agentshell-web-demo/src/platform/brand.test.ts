import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readProductBrand } from '../../.cache/shell/src/lib/product-brand';
import { prepareBrowserBrand, publishBrowserBrand } from './brand';

const configuration = new URL('../../.cache/shell/packages/product-brand/runtime-builtins/mindcenter.json', import.meta.url);
const image = new URL('../../.cache/shell/packages/product-brand/brands/mindcenter/assets/logo.png', import.meta.url);
const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('original Shell built-in brand projection', () => {
  it('uses the exact pinned mainline name and PNG accepted by the original reader', async () => {
    const config = await readFile(configuration, 'utf8'), icon = await readFile(image);
    const snapshot = await prepareBrowserBrand(config, icon);
    const original = readProductBrand(snapshot);
    expect(original.definition.brandId).toBe('mindcenter');
    expect(original.definition.names).toEqual(JSON.parse(config).display.names);
    expect(Buffer.from(snapshot.logoDataUrl.split(',')[1], 'base64')).toEqual(icon);
    expect(original.logoLightUrl).toBe(snapshot.logoDataUrl);
    expect(original.logoDarkUrl).toBe(snapshot.logoDataUrl);
    expect(snapshot.digest).toBe(hash(`mindcenter-browser-display-source-v1\0${hash(config)}${hash(icon)}`));
  });

  it('freezes the document display snapshot without native approval or private paths', async () => {
    const snapshot = await prepareBrowserBrand(await readFile(configuration, 'utf8'), await readFile(image));
    const target = {};
    publishBrowserBrand(target, snapshot);
    expect(Object.getOwnPropertyDescriptor(target, '__MINDCENTER_BRAND__')).toMatchObject({ writable: false, configurable: false });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.names)).toBe(true);
    expect(() => publishBrowserBrand(target, snapshot)).toThrow('already installed');
    expect(Object.keys(snapshot).sort()).toEqual(['brandId', 'defaultLocale', 'digest', 'logoDataUrl', 'names', 'schemaVersion']);
  });

  it('rejects a corrupt source instead of inventing a brand name or icon', async () => {
    const config = await readFile(configuration, 'utf8'), icon = await readFile(image);
    await expect(prepareBrowserBrand(config.replace('"mindcenter"', '"unexpected"'), icon)).rejects.toThrow('configuration');
    await expect(prepareBrowserBrand(config, new Uint8Array(24))).rejects.toThrow('image');
  });
});

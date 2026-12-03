import builtinConfig from '../../.cache/shell/packages/product-brand/runtime-builtins/mindcenter.json?raw';
import builtinLogoURL from '../../.cache/shell/packages/product-brand/brands/mindcenter/assets/logo.png?url';

const locales = ['zh-CN', 'en', 'ja', 'zh-TW'] as const;
type Locale = typeof locales[number];
export interface BrowserDisplayBrand {
  readonly schemaVersion: 1;
  readonly digest: string;
  readonly brandId: 'mindcenter';
  readonly defaultLocale: Locale;
  readonly names: Readonly<Record<Locale, string>>;
  readonly logoDataUrl: string;
}
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const validName = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 80 &&
  !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(value);
const sha256 = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  byte => byte.toString(16).padStart(2, '0')).join('');

/** Browser display only. The chosen built-in bytes come from the pinned Shell export.
 * The digest binds these source bytes under a browser-specific derivation domain; it is
 * deliberately not a native ApprovedBrand digest, machine deployment approval or grant. */
export async function prepareBrowserBrand(configText: string, iconInput: Uint8Array): Promise<BrowserDisplayBrand> {
  if (new TextEncoder().encode(configText).byteLength > 16 * 1024) throw new Error('Invalid built-in brand configuration');
  const config = JSON.parse(configText);
  if (config?.format !== 'mindcenter-runtime-brand' || config.schemaVersion !== 1 || config.brandId !== 'mindcenter' ||
      !locales.includes(config.display?.defaultLocale) || !locales.every(locale => validName(config.display?.names?.[locale]))) {
    throw new Error('Invalid built-in brand configuration');
  }
  // Copy before awaiting so no caller can change bytes between the digest and data URL.
  const icon = new Uint8Array(iconInput);
  if (icon.length < 24 || icon.length > 300 * 1024 || pngSignature.some((value, index) => icon[index] !== value)) {
    throw new Error('Invalid built-in brand image');
  }
  const configDigest = await sha256(new TextEncoder().encode(configText));
  const imageDigest = await sha256(icon);
  const digest = await sha256(new TextEncoder().encode(`mindcenter-browser-display-source-v1\0${configDigest}${imageDigest}`));
  let binary = '';
  for (let offset = 0; offset < icon.length; offset += 8192) binary += String.fromCharCode(...icon.subarray(offset, offset + 8192));
  const names = Object.freeze(Object.fromEntries(locales.map(locale => [locale, config.display.names[locale]]))) as Readonly<Record<Locale, string>>;
  return Object.freeze({ schemaVersion: 1, digest, brandId: 'mindcenter', defaultLocale: config.display.defaultLocale,
    names, logoDataUrl: `data:image/png;base64,${btoa(binary)}` });
}

/** The original product-brand module reads this document-start display projection once. */
export function publishBrowserBrand(target: object, brand: BrowserDisplayBrand): void {
  if (Object.hasOwn(target, '__MINDCENTER_BRAND__')) throw new Error('Browser brand is already installed');
  Object.defineProperty(target, '__MINDCENTER_BRAND__', { value: brand, writable: false, configurable: false });
}

export async function installBrowserBrand(): Promise<void> {
  const response = await fetch(builtinLogoURL, { cache: 'no-store' });
  if (!response.ok) throw new Error('Built-in brand image is unavailable');
  const brand = await prepareBrowserBrand(builtinConfig, new Uint8Array(await response.arrayBuffer()));
  publishBrowserBrand(window, brand);
  document.title = brand.names[brand.defaultLocale];
  for (const favicon of document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')) favicon.href = brand.logoDataUrl;
}

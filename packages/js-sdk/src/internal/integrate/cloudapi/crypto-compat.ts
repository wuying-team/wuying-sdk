/**
 * 浏览器兼容的 crypto 封装
 * 在 Node.js 环境中使用原生 crypto，在浏览器中使用 Web Crypto API
 */

// 检测是否在浏览器环境
declare const window: unknown;
const isBrowser = typeof window !== 'undefined';

// 浏览器端使用 Web Crypto API
function browserRandomUUID(): string {
  // UUID v4 格式: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);
  
  // Set version (4) and variant (10xx)
  array[6] = (array[6] & 0x0f) | 0x40;
  array[8] = (array[8] & 0x3f) | 0x80;
  
  const hex = Array.from(array).map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function browserRandomBytes(length: number): Uint8Array {
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  return array;
}

async function browserHmacSha1(key: string, data: string): Promise<string> {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(key);
  const messageData = encoder.encode(data);
  
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  
  const signature = await crypto.subtle.sign('HMAC', cryptoKey, messageData);
  const hashArray = Array.from(new Uint8Array(signature));
  return btoa(String.fromCharCode(...hashArray));
}

// 导出兼容函数
export function randomUUID(): string {
  if (isBrowser) {
    return browserRandomUUID();
  }
  // Node.js 环境
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const nodeCrypto = require('crypto');
  return nodeCrypto.randomUUID();
}

export function randomBytes(length: number): Uint8Array {
  if (isBrowser) {
    return browserRandomBytes(length);
  }
  // Node.js 环境
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const nodeCrypto = require('crypto');
  return nodeCrypto.randomBytes(length);
}

export async function createHmacSha1(key: string, data: string): Promise<string> {
  if (isBrowser) {
    return browserHmacSha1(key, data);
  }
  // Node.js 环境
  const nodeCrypto = await import('crypto');
  const hmac = nodeCrypto.createHmac('sha1', key);
  hmac.update(data);
  return hmac.digest('base64');
}

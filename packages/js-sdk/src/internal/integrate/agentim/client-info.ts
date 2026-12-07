import { SDK_NAME, SDK_VERSION, SDK_BUILD } from '../../sdk-info';

/** 仅属于物理连接的客户端声明；不含用户、Token、MAC/IMEI 或浏览器指纹。 */
export interface ClientInfo {
  clientId: string; sdkName: string; sdkVersion: string; sdkBuild: string;
  os?: string; arch?: string;
}
const fields = ['clientId', 'sdkName', 'sdkVersion', 'sdkBuild', 'os', 'arch'];
const required = fields.slice(0, 4);
const valid = (value: unknown): value is string => typeof value === 'string' && /^[!-~]{1,128}$/.test(value);

export function normalizeClientId(value?: string): string {
  if (value === undefined || (typeof value === 'string' && value.trim() === '') || value === 'sdk-client') return 'unknown';
  if (!valid(value)) throw new Error('clientId requires 1..128 visible ASCII bytes');
  return value;
}

export function validateClientInfo(value: unknown): asserts value is ClientInfo {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('clientInfo must be an object');
  const object = value as Record<string, unknown>;
  for (const name of Object.keys(object)) if (!fields.includes(name) || !valid(object[name])) throw new Error('invalid clientInfo fields');
  for (const name of required) if (!valid(object[name])) throw new Error('missing clientInfo fields');
}

export function createClientInfo(clientId?: string): ClientInfo {
  // 只收集粗粒度运行环境，不将设备信息用于生成实例标识，不触发权限申请。
  let os = 'unknown', arch = 'unknown';
  if (typeof window === 'undefined' && typeof process !== 'undefined') {
    os = process.platform || 'unknown'; arch = process.arch || 'unknown';
  } else if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent;
    os = /Android/i.test(ua) ? 'android' : /iPhone|iPad|iPod/i.test(ua) ? 'ios'
      : /Windows/i.test(ua) ? 'windows' : /Mac/i.test(ua) ? 'macos' : /Linux/i.test(ua) ? 'linux' : 'unknown';
  }
  const info: ClientInfo = { clientId: normalizeClientId(clientId), sdkName: SDK_NAME, sdkVersion: SDK_VERSION, sdkBuild: SDK_BUILD, os, arch };
  validateClientInfo(info);
  return info;
}

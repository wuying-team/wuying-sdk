/**
 * 阿里云 POP RPC 签名算法
 * 对应 Go 版本: internal/integrate/cloudapi/pop_signer.go
 */

import { randomUUID, createHmacSha1 } from './crypto-compat';

/**
 * 生成 UUID v4
 */
export async function uuidv4(): Promise<string> {
  return randomUUID();
}

/**
 * 获取当前 UTC 时间戳（POP API 格式）
 */
export function currentTimestamp(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * 百分比编码（符合阿里云 POP API 规范）
 * Standard URL encoding with: + -> %20, * -> %2A, %7E -> ~
 */
export function percentEncode(s: string): string {
  let encoded = encodeURIComponent(s);
  encoded = encoded.replace(/\+/g, '%20');
  encoded = encoded.replace(/\*/g, '%2A');
  encoded = encoded.replace(/%7E/g, '~');
  return encoded;
}

/**
 * 构建规范查询字符串用于签名
 * 参数按字母顺序排序，每个 key=value 对进行百分比编码
 */
export function buildCanonicalQueryString(params: Record<string, string>): string {
  const keys = Object.keys(params).sort();
  const pairs = keys.map(k => `${percentEncode(k)}=${percentEncode(params[k])}`);
  return pairs.join('&');
}

/**
 * 计算阿里云 POP RPC V1 签名
 * 使用 HMAC-SHA1 算法，返回 Base64 编码的签名
 */
export async function signRPC(
  method: string,
  params: Record<string, string>,
  accessKeySecret: string
): Promise<string> {
  const canonicalQS = buildCanonicalQueryString(params);

  const stringToSign =
    method.toUpperCase() +
    '&' +
    percentEncode('/') +
    '&' +
    percentEncode(canonicalQS);

  // HMAC-SHA1 with key = accessKeySecret + "&"
  return createHmacSha1(accessKeySecret + '&', stringToSign);
}

/**
 * 构建 POP RPC 公共参数
 */
export async function popCommonParams(
  accessKeyID: string,
  action: string,
  version: string
): Promise<Record<string, string>> {
  return {
    Action: action,
    Version: version,
    Format: 'JSON',
    AccessKeyId: accessKeyID,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: await uuidv4(),
    Timestamp: currentTimestamp(),
  };
}

/**
 * 将参数编码为 URL 查询字符串（适用于 POST body）
 * 键按字母顺序排序，值进行 URL 编码
 */
export function encodeParams(params: Record<string, string>): string {
  const keys = Object.keys(params).sort();
  const pairs = keys.map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`);
  return pairs.join('&');
}

/**
 * 构建完整的 RPC 请求 URL（包含签名）
 */
export async function buildRPCURL(
  endpoint: string,
  method: string,
  params: Record<string, string>,
  accessKeySecret: string
): Promise<string> {
  const signature = await signRPC(method, params, accessKeySecret);
  params['Signature'] = signature;

  const keys = Object.keys(params).sort();
  const pairs = keys.map(
    k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`
  );

  return endpoint + '/?' + pairs.join('&');
}

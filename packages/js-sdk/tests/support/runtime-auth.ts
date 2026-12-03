import { getAuthCode } from '../../src/internal/integrate/cloudapi/auth-api';
import { CloudClient } from '../../src/internal/integrate/cloudapi/client';

type Environment = Readonly<Record<string, string | undefined>>;
export type RuntimeTestAuth = { kind: 'authCode'; authCode: string } | {
  kind: 'accessKey';
  accessKeyID: string;
  accessKeySecret: string;
  endUserId: string;
};
function required(env: Environment, name: string): string {
  const value = env[name];
  if (!value?.trim()) throw new Error('Missing environment variable: ' + name);
  return value;
}
/** 只读指定变量，不回退到其他账号，也不输出凭据。 */
export function readRuntimeTestAuth(env: Environment): RuntimeTestAuth {
  if (env.WUYING_AUTH_CODE?.trim()) return { kind: 'authCode', authCode: env.WUYING_AUTH_CODE };
  return {
    kind: 'accessKey',
    accessKeyID: required(env, 'ECD_QUANXI_AK'),
    accessKeySecret: required(env, 'ECD_QUANXI_SK'),
    endUserId: required(env, 'WUYING_END_USER_ID'),
  };
}
/** 仅测试辅助；不改变SDK公开初始化参数。既有用户换票，不自动创建用户或设置额外策略。 */
export async function acquireRuntimeTestAuthCode(auth: RuntimeTestAuth, endpoint: string): Promise<string> {
  if (auth.kind === 'authCode') return auth.authCode;
  const client = new CloudClient({
    endpoint, accessKeyID: auth.accessKeyID, accessKeySecret: auth.accessKeySecret,
    timeout: 15000, logger: { info() {}, warn() {}, error() {}, debug() {} },
  });
  try {
    const result = await getAuthCode(client, {}, { endUserId: auth.endUserId, autoCreateUser: false, tokenType: 'LoginToken' });
    if (typeof result.authCode !== 'string' || !result.authCode.trim()) throw new Error('Empty authCode');
    return result.authCode;
  } catch {
    // 原CloudClient错误可能含服务端正文，不让测试框架展开它或打印请求签名/凭据。
    throw new Error('GetAuthCode failed; verify the test identity, endpoint and access permissions (response omitted)');
  }
}

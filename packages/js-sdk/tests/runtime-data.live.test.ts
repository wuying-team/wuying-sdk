import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '../src/client';
import { RuntimeHttpClient, RuntimeServiceError, type ListRuntimeDataParams } from '../src/internal/integrate/cloudapi/runtime-http-client';
import { mergeToInternal } from '../src/config/config';
import { acquireRuntimeTestAuthCode, readRuntimeTestAuth } from './support/runtime-auth';

// POP发布配置：业务参数在Query，登录凭据在表单；独立开关，不调用List。
describe.skipIf(process.env.WUYING_RUNTIME_POP_LIVE !== '1')('GetRuntimeData POP live', () => {
  it('queries agent.list using the existing SDK login flow', async () => {
    const runtimeId = process.env.WUYING_RUNTIME_ID;
    if (!runtimeId) throw new Error('Missing WUYING_RUNTIME_ID');
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    const clientId = process.env.WUYING_CLIENT_ID || 'sdk-client';
    const endpoint = mergeToInternal({ clientId, logger }).appStreamEndpoint();
    let client: Client | undefined;
    try {
      const authCode = await acquireRuntimeTestAuthCode(readRuntimeTestAuth(process.env), endpoint);
      client = Client.create({ authCode, loginRegionId: process.env.WUYING_LOGIN_REGION_ID }, { clientId, logger });
      const credential = client.getAuthCodeCredential();
      await credential.waitForReady({ timeout: 30000 });
      const http = new RuntimeHttpClient(credential, { getUrl: endpoint, protocol: 'pop', encoding: 'form' });
      const { payload, ...metadata } = await http.getRuntimeData({ timeout: 30000 }, { runtimeId, dataType: 'agent.list' });
      // 尚无真实元素合同，不猜测agents/items字段，不输出完整Payload。
      console.log(JSON.stringify({
        ...metadata,
        payloadKind: Array.isArray(payload) ? 'array' : typeof payload,
      }));
    } catch (error) {
      if (error instanceof RuntimeServiceError) console.log(JSON.stringify({ httpStatus: error.statusCode, code: error.serviceCode, requestId: error.requestId }));
      throw new Error('GetRuntimeData live check failed; see sanitized diagnostics (credentials omitted)');
    } finally { await client?.close(); }
  }, 90000);
});

// 默认跳过。显式启用后可用ECD_QUANXI_AK/SK为既有用户换票，不记录凭据或完整Payload。
describe.skipIf(process.env.WUYING_RUNTIME_LIVE !== '1')('Runtime service live HTTP with authCode', () => {
  let client: Client | undefined;
  let http: RuntimeHttpClient;
  let runtimeId: string;
  let listParams: ListRuntimeDataParams;
  const required = (name: string) => {
    const value = process.env[name];
    if (!value?.trim()) throw new Error('Missing environment variable: ' + name);
    return value;
  };
  beforeAll(async () => {
    // 先读取必要配置，再启动会消耗authCode的初始化流程。
    const auth = readRuntimeTestAuth(process.env);
    const clientId = required('WUYING_CLIENT_ID');
    const getUrl = required('WUYING_RUNTIME_GET_URL');
    const listUrl = required('WUYING_RUNTIME_LIST_URL');
    runtimeId = required('WUYING_RUNTIME_ID');
    const encoding = required('WUYING_RUNTIME_ENCODING');
    if (encoding !== 'json' && encoding !== 'form') throw new Error('WUYING_RUNTIME_ENCODING must be json or form');
    try { listParams = JSON.parse(process.env.WUYING_RUNTIME_LIST_PARAMS ?? '{}'); }
    catch { throw new Error('WUYING_RUNTIME_LIST_PARAMS must be valid JSON'); }
    if (!listParams || typeof listParams !== 'object' || Array.isArray(listParams)) throw new Error('List parameters must be an object');
    // Client沿用既有GetStsToken/RefreshLoginToken服务地址。
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    const authCode = await acquireRuntimeTestAuthCode(auth, mergeToInternal({ clientId, logger }).appStreamEndpoint());
    client = Client.create({ authCode, loginRegionId: process.env.WUYING_LOGIN_REGION_ID }, { clientId, logger });
    http = new RuntimeHttpClient(client.getAuthCodeCredential(), { getUrl, listUrl, encoding });
    try { await client.getAuthCodeCredential().waitForReady({ timeout: 30000 }); }
    catch { throw new Error('SDK authCode initialization failed (response omitted)'); }
  }, 50000);
  afterAll(async () => { await client?.close(); });
  it('ListRuntimeData returns a response (DTO validation pending the actual contract)', async () => {
    const result = await http.listRuntimeData({ timeout: 30000 }, listParams);
    expect(result).toBeTypeOf('object');
  }, 35000);
  it('GetRuntimeData returns the requested Runtime and schema', async () => {
    const result = await http.getRuntimeData({ timeout: 30000 }, { runtimeId, dataType: 'agent.list' });
    expect(result.runtimeId).toBe(runtimeId);
    expect(result.schemaVersion).toBe('1');
    expect(result.dataVersion).toMatch(/^\d+$/);
  }, 35000);
});

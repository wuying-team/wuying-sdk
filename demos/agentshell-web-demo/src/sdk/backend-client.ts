import { Client, type ClientOptions } from '@aliyun/wuying-sdk';

/** Startup selection only. Never falls back after native admission or failure. */
export async function createBackendClient(options: ClientOptions, clientId: string): Promise<Client> {
  const response = await fetch('/api/demo/backend', { cache: 'no-store', headers: { 'X-Demo-Request': 'backend-v1' } });
  if (!response.ok) throw Object.assign(new Error('BACKEND_UNAVAILABLE'), { code: 'STORAGE_UNAVAILABLE', outcome: 'not_started' });
  const value = await response.json();
  if (value.backend === 'node') return Client.create(options, {
    clientId, readinessMode: 'scoped', initialSync: { readyGroupLimit: 1, waitForAllGroups: false },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  });
  if (!['go', 'java'].includes(value.backend)) throw Object.assign(new Error('INVALID_BACKEND'), { code: 'PROTOCOL_ERROR', outcome: 'not_started' });
  const { NativeSDKClient } = await import('./native-sdk-client.mjs');
  const { attachNativeContracts } = await import('./native-contract-facade');
  const client = await NativeSDKClient.connect(options, { clientId, streamingEnabled: true });
  try { return await attachNativeContracts(client) as unknown as Client; }
  catch (error) { await (client as Client).close(); throw error; }
}

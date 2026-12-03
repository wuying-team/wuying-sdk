import type { ClientOptions } from '@aliyun/wuying-sdk';
export class NativeSDKClient {
  static connect(options: ClientOptions, config: { clientId: string; streamingEnabled: boolean }, transport?: { url?: URL; socketFactory?: (url: string) => WebSocket }): Promise<unknown>;
}

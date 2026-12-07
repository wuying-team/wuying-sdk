import { describe, expect, it } from 'vitest';
import vectors from './testdata/stream-vectors.json';
import { decodeFrame } from './protocol';

describe('shared stream metadata vectors', () => {
  for (const c of vectors.cases) it(c.name, () => {
    const raw = '{"t":"delivery","groupId":"agv_test","senderUserId":"sender","messageId":"m","clientMessageId":"c","deliveryClass":"transient","seq":null,"data":{"type":"opaque"},"stream":' + c.meta + '}';
    const decode = () => decodeFrame(raw, { direction: 'im_to_sdk' });
    if (c.valid) expect(decode).not.toThrow();
    else expect(decode).toThrow();
  });
});

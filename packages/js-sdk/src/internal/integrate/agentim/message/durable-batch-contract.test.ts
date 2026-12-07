import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canonicalize } from './canonical';
import type { JSONValue } from './types';
import { normalizeDurableBatchOptions } from './durable-batch';

// 只验证合同摘要；不改变人的发送方式，也不启用机器批量发送。
const file = JSON.parse(readFileSync(new URL('./testdata/durable-batch-v1.json', import.meta.url), 'utf8')) as {
  version: number;
  vectors: Array<{ name: string; payload: JSONValue; hash: string }>;
};
describe('durable batch canonical contract', () => {
  it('机器缺省开启、false关闭，人端缺省保持关闭', () => {
    expect(normalizeDurableBatchOptions(undefined, 'machine')?.maxItems).toBe(32);
    expect(normalizeDurableBatchOptions(false, 'machine')).toBeNull();
    expect(normalizeDurableBatchOptions(undefined, 'human')).toBeNull();
    expect(normalizeDurableBatchOptions(false, 'human')).toBeNull();
    expect(()=>normalizeDurableBatchOptions(true, 'human')).toThrow();
    expect(normalizeDurableBatchOptions({maxItems:7}, 'machine')?.maxItems).toBe(7);
  });
  it('contains the frozen v1 vectors', () => {
    expect(file.version).toBe(1);
    expect(file.vectors.length).toBeGreaterThanOrEqual(2);
  });
  for (const vector of file.vectors) {
    it(vector.name, () => {
      const hash = `sha256:${createHash('sha256').update(canonicalize(vector.payload)).digest('hex')}`;
      expect(hash).toBe(vector.hash);
    });
  }
});

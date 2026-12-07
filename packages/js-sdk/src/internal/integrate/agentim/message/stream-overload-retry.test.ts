import { afterEach, describe, expect, it } from 'vitest';
import type { AgMessageError } from './errors';
import { FakeAgmsgServer, captureError } from './testing/fake-agmsg-server';
import { GROUP_A, group, makeHarness, type Harness } from './testing/test-harness';

const clients: Harness['client'][] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

describe('stream overload retry', () => {
  it.each(['start', 'delta', 'end'] as const)('recovers an overloaded %s without breaking or skipping the stream', async phase => {
    const server = new FakeAgmsgServer({ groups: [group('a')] });
    const built = makeHarness(server, undefined, { streaming: true });
    clients.push(built.client);
    built.client.onDelivery(() => undefined);
    await built.client.connect();
    const streamId = `overload-${phase}`;
    if (phase !== 'start') {
      await built.client.publishStream({ groupId: GROUP_A, streamId, phase: 'start', data: { type: 'seed' } });
    }
    server.options.publishErrorCode = 'OVERLOADED';
    server.options.publishErrorRetryable = true;
    // 不传clientMessageId，验证SDK生成的身份也能从错误中取回。
    const input = { groupId: GROUP_A, streamId, phase, data: { type: 'packet', phase } };
    const failure = await captureError(built.client.publishStream(input)) as AgMessageError;
    expect(failure.code).toBe('OVERLOADED');
    expect(failure.retryable).toBe(true);
    expect(failure.retry?.clientMessageId).toBe(failure.clientMessageId);
    expect(failure.retry?.dataHash).toMatch(/^sha256:/);
    const id = failure.retry!.clientMessageId;
    const frozen = await built.store.loadOutbound(id);
    const pending = await built.store.loadStreamSend(GROUP_A, streamId);
    expect(pending?.status).toBe('open');
    expect(pending?.unresolvedClientMessageId).toBe(id);
    expect(frozen?.accepted).toBe(false);

    // 未决包得到受理前，后续end不能越过它，也不能额外写一帧。
    const countBefore = server.publishes.length;
    await expect(built.client.publishStream({ groupId: GROUP_A, streamId, phase: 'end', data: { type: 'cannot-overtake' } }))
      .rejects.toMatchObject({ code: 'PERSISTENCE_UNKNOWN' });
    expect(server.publishes.length).toBe(countBefore);

    server.options.publishErrorCode = undefined;
    const receipt = await built.client.publishStream({ ...input, clientMessageId: id });
    expect(receipt.state).toBe('accepted');
    const attempts = server.publishes.filter(frame => frame.clientMessageId === id);
    expect(attempts).toHaveLength(2);
    expect(attempts[0].stream).toEqual(attempts[1].stream);
    expect(attempts[0].data).toEqual(attempts[1].data);
    expect((await built.store.loadStreamSend(GROUP_A, streamId))?.unresolvedClientMessageId).toBeNull();
    // 已受理原包再次调用只读本地确认，不重复上送。
    const countAccepted = server.publishes.length;
    expect((await built.client.publishStream({ ...input, clientMessageId: id })).state).toBe('accepted');
    expect(server.publishes.length).toBe(countAccepted);

    if (phase !== 'end') {
      const next = await built.client.publishStream({ groupId: GROUP_A, streamId, phase: 'delta', data: { type: 'next' } });
      expect(next.state).toBe('accepted');
      const nextFrame = server.publishes.at(-1)!;
      expect((nextFrame.stream as { seq: string }).seq).toBe(String(BigInt(frozen!.stream!.seq) + 1n));
      expect((await built.client.publishStream({ groupId: GROUP_A, streamId, phase: 'end', data: { type: 'done' } })).state).toBe('accepted');
    }
    expect((await built.store.loadStreamSend(GROUP_A, streamId))?.status).toBe('closed');
  });
});

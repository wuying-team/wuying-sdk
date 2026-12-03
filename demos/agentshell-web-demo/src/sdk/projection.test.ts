import { describe, expect, it } from 'vitest';
import type { Message } from '@aliyun/wuying-sdk';
import { messageItem, projectionIsFresh, turnStatus } from './projection';

const message: Message = {
  runtimeId: 'runtime-a', conversationId: 'conversation-a', messageId: 'message-a', turnId: 'turn-a',
  sender: { actor: { kind: 'agent', runtimeId: 'runtime-a', agentId: 'agent-a' } },
  blocks: [{ kind: 'text', text: 'Reply' }], state: 'completed', position: '3', createdAt: '1700000000000', revision: '2',
};

describe('SDK display projection', () => {
  it('retains owner IDs and a complete replacement body for message upserts', () => {
    const first = messageItem(message)!;
    const replacement = messageItem({ ...message, blocks: [{ kind: 'text', text: 'Replaced' }], revision: '3' })!;
    expect(first.id).toBe('message-a');
    expect(first.turn_id).toBe('turn-a');
    expect(replacement.content).toEqual([{ type: 'text', text: 'Replaced' }]);
    expect(replacement.status).toBe('complete');
    expect(replacement).not.toHaveProperty('group_message');
  });
  it('does not invent a Turn identity or a terminal outcome for unknown data', () => {
    expect(messageItem({ ...message, turnId: undefined })).toBeUndefined();
    expect(turnStatus('unknown')).toBeUndefined();
    expect(turnStatus('active')).toBeUndefined();
    expect(turnStatus('failed')).toBe('error');
  });
  it('does not turn SDK versions into native Runtime metadata', () => {
    expect(messageItem({ ...message, revision: '9223372036854775807' })).not.toHaveProperty('group_message');
  });
  it('treats stale, partial projections as stale while retaining ready partial history', () => {
    const projection = { phase: 'stale', coverage: 'partial', generation: 'g', viewVersion: '1', statusVersion: '1' } as const;
    expect(projectionIsFresh(projection)).toBe(false);
    expect(projectionIsFresh({ ...projection, phase: 'ready' })).toBe(true);
  });
});

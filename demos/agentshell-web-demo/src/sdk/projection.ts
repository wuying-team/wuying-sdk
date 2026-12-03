import type { Message, Projection, Turn } from '@aliyun/wuying-sdk';

export function milliseconds(value: string | number | undefined): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function turnStatus(state: Turn['state']): 'completed' | 'error' | 'cancelled' | 'interrupted' | undefined {
  if (state === 'failed') return 'error';
  if (state === 'completed' || state === 'cancelled' || state === 'interrupted') return state;
  return undefined;
}

export function messageText(message: Message): string {
  return message.blocks.filter((block): block is Extract<Message['blocks'][number], { kind: 'text' }> => block.kind === 'text')
    .map(block => block.text).join('');
}

export function messageItem(message: Message): Record<string, unknown> | undefined {
  // No invented Turn ID: messages without an owner remain unavailable to the Turn-based UI.
  if (!message.turnId) return undefined;
  const content = message.blocks.flatMap(block => {
    if (block.kind === 'text') return [{ type: 'text', text: block.text }];
    if (block.kind === 'attachment') return [{ type: 'text', text: `[${block.name}]` }];
    return [];
  });
  const user = message.sender.actor.kind === 'user';
  if (!user && message.sender.actor.kind !== 'agent') return undefined;
  const status = message.state === 'failed' ? 'error' : message.state === 'cancelled' ? 'cancelled'
    : ['completed', 'folded', 'interrupted'].includes(message.state) ? 'complete' : 'streaming';
  const item: Record<string, unknown> = {
    kind: user ? 'user_message' : 'assistant_message', id: message.messageId,
    turn_id: message.turnId, content, timestamp: milliseconds(message.createdAt),
    ...(user ? {} : { status, _messageId: message.messageId }),
  };
  // This Web route supplies its own SDK read orchestration. Native group_message
  // metadata would trigger the desktop Runtime TurnDetail loader and is omitted.
  return item;
}

export function projectionIsFresh(projection: Projection): boolean {
  return projection.phase === 'ready';
}

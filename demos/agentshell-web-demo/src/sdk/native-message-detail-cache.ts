import type { QueryClient } from '@tanstack/react-query';
import { queryClient } from '../../.cache/shell/src/lib/queryClient';

/** Clear only the original renderer's exact message cache after owner redaction.
 * Query.reset cancels started reads and resets mounted observers before refetch;
 * it changes neither an owner revision nor the scope of the redacted message. */
export function clearRedactedMessageDetail(conversationId: string, messageId: string, client: QueryClient = queryClient): void {
  const matches = client.getQueryCache().findAll({predicate: query => {
    const key = query.queryKey;
    if (key[0] !== 'conversation-message-detail' || key[2] !== conversationId || key[3] !== messageId) return false;
    const data = query.state.data as {record?: {chatItems?: unknown[]}} | undefined;
    return query.state.fetchStatus === 'fetching' || Array.isArray(data?.record?.chatItems) && data.record.chatItems.length > 0;
  }});
  for (const query of matches) {
    // Use the exact captured key: the predicate above becomes false as soon as
    // reset clears it, but an active observer must still refetch the safe body.
    void client.resetQueries({queryKey: query.queryKey, exact: true}).catch(() => {});
  }
}

import type { Message } from '@aliyun/wuying-sdk';
import { conversationMessageSummaryArtifacts } from '../../.cache/shell/src/lib/conversation-message-summary-artifacts';

const integer = (value: string) => /^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;

/** Display DTO only; SDK/Gateway retain the source summary, revision and file owner. */
export function nativeMessageSummary(message: Message) {
  const summary = message.committedSummary;
  const revision = integer(message.revision), sequence = integer(message.position);
  const executionStatus = message.state === 'streaming' ? 'running' : message.state;
  if (!summary || !message.turnId || !message.sender.memberId || message.sender.memberId === '__user__'
    || revision === undefined || revision < 1 || sequence === undefined
    || !['pending', 'running', 'folded', 'completed', 'failed', 'interrupted'].includes(executionStatus)) return;
  return { id: message.messageId, conversationId: message.conversationId, turnId: message.turnId,
    ...(summary.sourceConversationId ? { sourceConversationId: summary.sourceConversationId } : {}),
    memberId: message.sender.memberId, revision, messageSequence: sequence, executionStatus,
    ...(integer(message.createdAt) === undefined ? {} : { createdAt: integer(message.createdAt) }),
    summaryOutput: { ...(summary.contentRedacted ? { contentRedacted: true } : {}), artifacts: summary.artifacts.map(file => ({
      path: file.path, source_conversation_id: file.sourceConversationId,
      ...(file.previewPath === undefined ? {} : { preview_path: file.previewPath }),
      ...(file.summary === undefined ? {} : { summary: file.summary }),
      ...(file.artifactId === undefined ? {} : { artifact_id: file.artifactId }),
    })) } };
}

/** Reuse the same original summary reader when the original UI expands a bubble. */
export function nativeMessageSummaryArtifacts(message: Message) {
  const metadata = nativeMessageSummary(message);
  if (!metadata || message.committedSummary?.contentRedacted || !['folded', 'completed', 'failed', 'interrupted'].includes(metadata.executionStatus)) return [];
  return conversationMessageSummaryArtifacts(metadata, message.messageId, message.turnId!);
}

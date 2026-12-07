import type { AgentSummary, ConversationHistoryTurn } from '@aliyun/wuying-sdk';

/** A read-only display projection. Source identities and execution IDs never change
 * in SDK storage; a matching name or the currently selected desktop is not proof. */
export function projectTurnIdentities(
  turns: readonly ConversationHistoryTurn[], runtimeId: string,
  desktop: { desktopId: string }, agents: readonly AgentSummary[],
) {
  const sources: { turnId: string; runtimeId: string; environmentType: string; environmentId: string }[] = [];
  const directory = new Map<string, AgentSummary | undefined>();
  for (const agent of agents) {
    if (agent.runtimeId !== runtimeId) continue;
    directory.set(agent.agentId, directory.has(agent.agentId) ? undefined : agent);
  }
  const projected = turns.map(turn => {
    if (turn.environmentType !== 'local' || !turn.environmentId || !turn.agentId) return turn;
    const match = directory.get(turn.agentId);
    // Duplicate directory entries are ambiguous even if their names agree.
    if (match?.sourceEnvironment?.type !== 'local'
      || match.sourceEnvironment.id !== turn.environmentId) return turn;
    sources.push({ turnId: turn.id, runtimeId, environmentType: turn.environmentType, environmentId: turn.environmentId });
    return { ...turn, environmentType: 'cloud_desktop', environmentId: desktop.desktopId };
  });
  return { turns: projected, sources };
}

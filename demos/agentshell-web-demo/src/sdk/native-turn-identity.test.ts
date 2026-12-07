import { describe, expect, it } from 'vitest';
import type { AgentSummary, ConversationHistoryTurn } from '@aliyun/wuying-sdk';
import { projectTurnIdentities } from './native-turn-identity';

const turn: ConversationHistoryTurn = {id: 'turn', conversationId: 'conversation', startedAt: 1, status: 'completed', agentId: 'same-agent', environmentType: 'local', environmentId: 'owner-host'};
const agent = {runtimeId: 'owner', agentId: 'same-agent', sourceEnvironment: {type: 'local', id: 'owner-host'}} as AgentSummary;
const project = (turns = [turn], agents = [agent]) => projectTurnIdentities(turns, 'owner', {desktopId: 'authorized-owner-desktop'}, agents);

describe('owner-proven historical executor display', () => {
  it('projects exact source scope and retains original provenance without mutating SDK facts', () => {
    const result = project();
    expect(result.turns).toEqual([{...turn, environmentType: 'cloud_desktop', environmentId: 'authorized-owner-desktop'}]);
    expect(result.sources).toEqual([{turnId: 'turn', runtimeId: 'owner', environmentType: 'local', environmentId: 'owner-host'}]);
    expect(turn.environmentType).toBe('local');
  });
  it('never borrows metadata across Runtime, Agent, source environment or ambiguous directory rows', () => {
    for (const rows of [[], [{...agent, runtimeId: 'other'}], [{...agent, agentId: 'different'}],
      [{...agent, sourceEnvironment: undefined}], [{...agent, sourceEnvironment: {type: 'local', id: 'another-host'}}],
      [{...agent, sourceEnvironment: {type: 'cloud_desktop', id: 'owner-host'}}], [agent, agent]]) {
      const result = project([turn], rows as AgentSummary[]);
      expect(result.turns[0]).toBe(turn); expect(result.sources).toEqual([]);
    }
  });
  it('keeps already remote, unknown and missing execution identities unchanged', () => {
    for (const change of [{environmentType: 'cloud_desktop', environmentId: 'historical-desktop'}, {environmentType: undefined},
      {environmentId: undefined}, {agentId: undefined}, {environmentType: 'future'}]) {
      const raw = {...turn, ...change};
      expect(project([raw]).turns[0]).toBe(raw);
    }
  });
});

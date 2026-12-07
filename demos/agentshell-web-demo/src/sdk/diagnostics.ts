import { getSDKNativeAccess, assertSDKAuthEpoch } from './sdk-bridge';
import { inspectNativeRuntimeOperations, inspectNativeRecoveryOperations } from './native-runtime';
import { inspectBrowserCommands } from '../platform/command-diagnostics';

/** Explicit, bounded metadata inspection for demo verification. Never returns auth material,
 * messages, prompts, model credentials, provider errors or mutable SDK objects. */
export async function inspectSDKAdapter(query?: { conversationId: string; expectedReply?: string; includeExecutionDiagnostics?: boolean } | { commandsOnly: true }) {
  const lease = getSDKNativeAccess();
  if (query && 'commandsOnly' in query && query.commandsOnly === true) return { commands: inspectBrowserCommands(), recovery: inspectNativeRecoveryOperations() };
  if (query && !('conversationId' in query)) throw new Error('Invalid diagnostic query');
  if (query) {
    if (typeof query.conversationId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(query.conversationId) ||
        (query.expectedReply !== undefined && (typeof query.expectedReply !== 'string' || query.expectedReply.length > 256))) {
      throw new Error('Invalid diagnostic conversation query');
    }
    const context = { ...lease.context, timeout: 10_000 };
    let runtimeId: string | undefined;
    try { runtimeId = (await lease.conversations.resolveConversationRead(context, { conversationId: query.conversationId })).runtimeId; }
    catch (error) { if (!['NOT_FOUND', 'SYNC_NOT_READY', 'UNSUPPORTED'].includes(String((error as { code?: string })?.code))) throw error; }
    assertSDKAuthEpoch(lease.authEpoch);
    if (!runtimeId) {
      const runtimes = await lease.agents.listRuntimes(context);
      assertSDKAuthEpoch(lease.authEpoch);
      if (runtimes.data.length !== 1) throw new Error('Diagnostic lookup requires an unambiguous authorized Runtime');
      runtimeId = runtimes.data[0].runtimeId;
    }
    const ref = { runtimeId, conversationId: query.conversationId };
    const summary = await lease.conversations.getConversationSummary(context, ref);
    assertSDKAuthEpoch(lease.authEpoch);
    const history = await lease.conversations.getConversationHistorySnapshot(context, {
      ...ref, includeTurnResults: false, includeArtifacts: false, includeFileSnapshots: false,
    });
    assertSDKAuthEpoch(lease.authEpoch);
    const messages = await lease.conversations.listMessages(context, { ...ref, limit: 100 });
    assertSDKAuthEpoch(lease.authEpoch);
    const assistant = messages.data.items.filter(message => message.sender.actor.kind === 'agent');
    const fresh = (value: { projection: { phase: string; coverage: string } }) =>
      value.projection.phase === 'ready' && value.projection.coverage === 'complete';
    const adapterOperations = inspectNativeRuntimeOperations().filter(operation => operation.conversationId === ref.conversationId);
    const turns = history.data.turns.slice(-20).map(turn => ({ turnId: turn.id, state: turn.status,
      agentId: turn.agentId, environmentType: turn.environmentType, environmentId: turn.environmentId,
      source: 'gateway_owner' }));
    // Group-root owner records do not own execution-child Turns. The SDK's
    // established root projection carries those exact identities and states.
    if (summary.data.mode === 'group') {
      const ids = [...new Set([
        ...messages.data.items.flatMap(message => message.turnId ? [message.turnId] : []),
        ...adapterOperations.flatMap(operation => ['streaming', 'terminal'].includes(operation.stage) && operation.turnId ? [operation.turnId] : []),
      ])].slice(-20);
      for (const turnId of ids) {
        if (turns.some(turn => turn.turnId === turnId)) continue;
        const value = await lease.conversations.getTurn(context, { ...ref, turnId });
        assertSDKAuthEpoch(lease.authEpoch);
        if (fresh(value) && value.data?.turnId === turnId && value.data.conversationId === ref.conversationId && value.data.runtimeId === ref.runtimeId) {
          turns.push({ turnId, state: value.data.state, source: 'sdk_conversation_scope',
            agentId: undefined, environmentType: undefined, environmentId: undefined });
        }
      }
    }
    let executionDiagnostics;
    if (query.includeExecutionDiagnostics === true) {
      const activity = await lease.conversations.listExecutionActivity(context, ref);
      const interactions = await lease.conversations.listInteractions(context, { ...ref, state: 'all' });
      const decisions = await lease.conversations.listInteractionDecisionEvents(context, ref);
      assertSDKAuthEpoch(lease.authEpoch);
      if (activity.data.length > 1024 || interactions.data.length > 512 || decisions.data.length > 512) throw new Error('Diagnostic execution budget exceeded');
      executionDiagnostics = {
        activityProjection: { phase: activity.projection.phase, coverage: activity.projection.coverage },
        toolActivityCount: activity.data.filter(item => item.kind === 'tool').length,
        reasoningActivityCount: activity.data.filter(item => item.kind === 'reasoning').length,
        interactionProjection: { phase: interactions.projection.phase, coverage: interactions.projection.coverage },
        pendingPermissionCount: interactions.data.filter(item => item.kind === 'permission' && item.state === 'pending').length,
        pendingQuestionCount: interactions.data.filter(item => item.kind === 'question' && item.state === 'pending').length,
        terminalInteractionCount: interactions.data.filter(item => ['resolved', 'orphaned', 'expired'].includes(item.state)).length,
        actualAutoDecisionEventCount: decisions.data.length,
        decisionProjection: { phase: decisions.projection.phase, coverage: decisions.projection.coverage },
      };
    }
    return { authEpoch: lease.authEpoch, conversationId: ref.conversationId, runtimeId: ref.runtimeId,
      adapterOperations, recovery: inspectNativeRecoveryOperations().filter(row => row.conversationId === ref.conversationId),
      summaryMetadata: { mode: summary.data.mode, agentId: summary.data.agentId, runtimeAgentId: summary.data.runtimeAgentId,
        archived: summary.data.archived, pinned: summary.data.pinned,
        conversationRole: summary.data.conversationRole, parentConversationId: summary.data.parentConversationId,
        kind: summary.data.presentation?.kind, visibleInSidebar: summary.data.presentation?.visibleInSidebar,
        environmentId: summary.data.presentation?.environmentId },
      createdConfirmed: fresh(summary) && fresh(history) && summary.data.conversationId === ref.conversationId && summary.data.runtimeId === ref.runtimeId,
      executionState: summary.data.executionState, phase: messages.projection.phase, coverage: messages.projection.coverage,
      messageCountKnown: fresh(messages), turnCount: turns.length, ownerConversationTurnCount: history.data.turns.length,
      messageCount: messages.data.items.length, assistantMessageCount: assistant.length,
      assistantNonemptyTextCount: assistant.filter(message => message.blocks.some(block => block.kind === 'text' && block.text.trim().length > 0)).length,
      canonicalUserInputCount: messages.data.items.filter(message => message.sender.memberId === '__user__' && message.inputBlocks !== undefined).length,
      canonicalAttachmentCount: messages.data.items.reduce((count, message) => count + (message.inputBlocks ?? []).filter(block => block.kind === 'attachment').length, 0),
      ...(executionDiagnostics ? { executionDiagnostics } : {}),
      ...(query.expectedReply !== undefined ? { replyMatched: fresh(messages) ? assistant.some(message => message.blocks.some(block =>
        block.kind === 'text' && block.text.includes(query.expectedReply!))) : null } : {}), turns };
  }
  const runtimes = await lease.agents.listRuntimes(lease.context);
  assertSDKAuthEpoch(lease.authEpoch);
  if (runtimes.data.length > 32) throw new Error('Diagnostic directory budget exceeded');
  const catalogs = [];
  for (const runtime of runtimes.data) {
    try {
      const value = await lease.agents.listAgents(lease.context, { runtimeId: runtime.runtimeId });
      assertSDKAuthEpoch(lease.authEpoch);
      catalogs.push({ runtimeId: runtime.runtimeId, state: runtime.state, phase: value.projection.phase,
        coverage: value.projection.coverage, agentCount: value.data.length,
        agents: value.data.slice(0, 64).map(agent => ({ agentId: agent.agentId, category: agent.category,
          probeStatus: agent.probeStatus, availability: agent.availability, enabled: agent.enabled,
          productId: agent.presentation?.productId, sourceEnvironment: agent.sourceEnvironment })) });
    } catch (error) {
      assertSDKAuthEpoch(lease.authEpoch);
      const code = String((error as { code?: string })?.code ?? 'UNAVAILABLE');
      catalogs.push({ runtimeId: runtime.runtimeId, code: /^[A-Z_]{1,48}$/.test(code) ? code : 'UNAVAILABLE' });
    }
  }
  const groups = [];
  for (const runtime of runtimes.data.slice(0, 8)) {
    const value = await lease.conversations.listConversationGroups(lease.context, { runtimeId: runtime.runtimeId, dimension: 'computer', limit: 50 });
    assertSDKAuthEpoch(lease.authEpoch);
    groups.push({ runtimeId: runtime.runtimeId, phase: value.projection.phase, coverage: value.projection.coverage,
      items: value.data.items.map(group => ({ kind: group.kind, runtimeId: group.runtimeId, environmentType: group.environmentType,
        environmentId: group.environmentId, count: group.count, countAccuracy: group.countAccuracy })) });
  }
  return { authEpoch: lease.authEpoch, runtimeCount: runtimes.data.length, catalogs, groups,
    adapterOperations: inspectNativeRuntimeOperations(), recovery: inspectNativeRecoveryOperations(), commands: inspectBrowserCommands() };
}

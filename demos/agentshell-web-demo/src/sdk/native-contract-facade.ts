import { AgentManager } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/agent-manager';
import { ConversationManager } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/conversation-manager';
import { ResourceManager } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/resource-manager';

type Context = { signal?: AbortSignal; timeout?: number };
type Data = Record<string, any>;
const failure = (code: string, outcome = 'not_started') => Object.assign(new Error(code), { code, outcome });

/** Stateless contract normalization shared with the existing SDK overlay. No Node Client,
 * Service, auth, replica, Operations, database, route or durable ID mapping is constructed. */
export async function attachNativeContracts(client: any) {
  const agents = await client.buildAgentManager(), conversations = await client.buildConversationManager(), resources = await client.buildResourceManager();
  const owners: Record<string, any> = { agent: agents, conversation: conversations, resource: resources };
  agents.callCloudAction = agents.callNativeCloud.bind(agents);
  agents.listCloudAgentInstances = agents.listNativeCloudAgentInstances.bind(agents);
  const read = async (owner: string, ctx: Context, req: Data, kind: string, params: Data, project: (data: any) => unknown) => {
    const result = await owners[owner].readNativeContract(ctx, { runtimeId: req.runtimeId, ...(req.conversationId ? { conversationId: req.conversationId } : {}), kind, params });
    if (['remotePreview', 'workspaceFiles'].includes(kind) && typeof result.data?.bytes === 'string') {
      if (result.data.bytes.length > 24 * 1024 * 1024) throw failure('UNSUPPORTED');
      const bytes = atob(result.data.bytes); result.data.bytes = Uint8Array.from(bytes, c => c.charCodeAt(0));
    }
    return { ...result, data: project(result.data) };
  };
  const shim = (owner: string): any => ({
    remoteRead: (ctx: Context, req: Data, kind: string, params: Data, project: (data: any) => unknown) => read(owner, ctx, req, kind, params, project),
    command: async (ctx: Context, req: Data, kind: string, keys: string[], _required: string[], project: (data: any) => unknown, options?: Data) => {
      const params = Object.fromEntries(keys.filter(key => req[key] !== undefined).map(key => [key, req[key]]));
      let result = await owners[owner].mutateNativeContract(ctx, { runtimeId: req.runtimeId, ...(req.conversationId ? { conversationId: req.conversationId } : {}), kind, params }, ...(options ? [options] : []));
      if (kind === 'nativeAttachmentDelete') { if (result?.ok !== true) throw failure('PROTOCOL_ERROR', 'unknown'); result = { state: 'deleted' }; }
      if (kind === 'ownerDraftCloudStage') {
        const staged = result?.staged, attachment = staged?.attachment;
        if (staged?.draftId !== req.draftId || staged.status !== 'ready' || result?.transfer?.state !== 'ready' || attachment?.name !== req.fileName || Number(attachment.size) !== req.size) throw failure('PROTOCOL_ERROR', 'unknown');
        result = { ...attachment, attachmentId: attachment.id, size: String(attachment.size), draftId: staged.draftId, kind: attachment.kind, source: staged.source, status: staged.status, previewText: staged.previewText };
      }
      if (kind.startsWith('conversation.') || kind === 'artifact.save') result = { runtimeId: req.runtimeId, conversationId: req.conversationId, ...result };
      return project(result);
    },
    query: (ctx: Context, req: Data, project: (view: any) => unknown) => read(owner, ctx, req, 'decisionEvents', {}, data => project({ interactionDecisionEvents: data })),
    observe: (ctx: Context, req: Data, project: (view: any) => unknown, observer: Data) => owners[owner].observeNativeContract(ctx, { runtimeId: req.runtimeId, conversationId: req.conversationId, kind: 'decisionEvents', params: {} }, {
      onSnapshot: (snapshot: Data) => observer.onSnapshot({ ...snapshot, data: project({ interactionDecisionEvents: snapshot.data }) }), onError: observer.onError,
    }),
  });
  const validators: Record<string, any> = { agent: new AgentManager(shim('agent')), conversation: new ConversationManager(shim('conversation')), resource: new ResourceManager(shim('resource')) };
  for (const [owner, methods] of Object.entries({
    agent: ['getAgentRoutingConfig'],
    conversation: ['getConversationHistorySnapshot', 'getPendingInteractionSnapshot', 'listInteractionDecisionEvents', 'observeInteractionDecisionEvents', 'saveConversationArtifact', 'deleteConversation', 'forkConversation', 'promoteConversationToGroup', 'buildConversationContext'],
    resource: ['getAttachmentPreview', 'uploadAttachmentBytes', 'stageDraftCloudAttachment', 'deleteAttachment', 'requestWorkspaceFiles', 'requestRemotePreview'],
  })) for (const method of methods) owners[owner][method] = validators[owner][method].bind(validators[owner]);
  const list = agents.listAgents.bind(agents);
  agents.listAgents = async (ctx: Context, req: Data) => {
    const result = await list(ctx, req), metadata = await agents.readNativeContract(ctx, { runtimeId: req.runtimeId, kind: 'catalogMetadata', params: {} });
    if (!Array.isArray(metadata.data)) throw failure('PROTOCOL_ERROR');
    const byId = new Map(metadata.data.map((entry: Data) => [entry.id, entry]));
    return { ...result, data: result.data.map((agent: Data) => {
      const entry = byId.get(agent.agentId) as Data | undefined; if (!entry) return agent;
      const text = (value: unknown) => typeof value === 'string' && !!value.trim() && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
      const routing = entry.routing;
      return { ...agent, ...(text(entry.adapterType) ? { adapterType: entry.adapterType } : {}), ...(text(entry.slug) ? { slug: entry.slug } : {}), ...(text(entry.catalogId) ? { catalogId: entry.catalogId } : {}),
        ...(routing && ['primary', 'delegate'].includes(routing.role) && ['direct', 'orchestrated'].includes(routing.mode) && text(routing.primaryAgentId) ? { routing: { role: routing.role, mode: routing.mode, primaryAgentId: routing.primaryAgentId } } : {}),
        ...(['local', 'cloud_desktop'].includes(entry.envType) && text(entry.envId) ? { sourceEnvironment: { type: entry.envType, id: entry.envId } } : {}),
        ...(entry.features && typeof entry.features === 'object' ? { features: Object.fromEntries(['thinking', 'approval', 'steer', 'fork'].filter(key => typeof entry.features[key] === 'boolean').map(key => [key, entry.features[key]])) } : {}) };
    }) };
  };
  return client;
}

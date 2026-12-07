import { Client } from '@aliyun/wuying-sdk';
import type {
  ClientOptions, ConversationQuery, ConversationRef, ExecutionActivity, Message, MessageAccepted,
  MessageStream, Observer, Page, RuntimeSummary, Subscription, Turn,
} from '@aliyun/wuying-sdk';
import { emit } from '../platform/events';
import { clearBrowserFiles } from '../platform/files';
import { createBackendClient } from './backend-client';

export const UNHANDLED = Symbol('unhandled SDK command');
type SDKClient = Pick<Client, 'buildAgentManager' | 'buildConversationManager' | 'buildResourceManager' | 'close'> &
  Partial<Pick<Client, 'buildCloudAgentManager'>>;
type AgentAPI = Awaited<ReturnType<Client['buildAgentManager']>>;
type ConversationAPI = Awaited<ReturnType<Client['buildConversationManager']>>;
type ResourceAPI = Awaited<ReturnType<Client['buildResourceManager']>>;
type AgentSummary = Awaited<ReturnType<AgentAPI['listAgents']>>['data'][number];
type ClientFactory = (options: ClientOptions, clientId: string) => SDKClient | Promise<SDKClient>;
const disconnected = () => Object.assign(new Error('Connect the demo to an authorized Runtime first'), { code: 'UNAUTHENTICATED', outcome: 'not_started' });
const unsupported = (message: string) => Object.assign(new Error(message), { code: 'UNSUPPORTED', outcome: 'not_started' });

/** One browser Client lifecycle. SDK owns authentication, durable operations, replica and routing. */
export class SDKBridge {
  private client?: SDKClient;
  private pendingClient?: SDKClient;
  private agentsAPI?: AgentAPI;
  private conversationsAPI?: ConversationAPI;
  private resourcesAPI?: ResourceAPI;
  private cloudAgentsAPI?: Awaited<ReturnType<Client['buildCloudAgentManager']>>;
  private life = new AbortController();
  private epoch = 0;
  private selection = 0;
  private selecting = false;
  private pendingSelection?: AbortController;
  private runtimeId?: string;
  private runtimes: RuntimeSummary[] = [];
  private agents: AgentSummary[] = [];
  private subscriptions = new Map<string, Subscription>();
  // A bounded UI receipt cache, never a second durable command or history store.
  private submissions = new Map<string, { fingerprint: string; promise: Promise<MessageAccepted> }>();

  constructor(private readonly factory: ClientFactory = createBackendClient) {}

  snapshot() {
    return { status: this.client ? 'authenticated' as const : 'disconnected' as const,
      authEpoch: this.epoch, generation: this.epoch, runtimeId: this.runtimeId,
      runtimes: this.runtimes.map(runtime => ({ ...runtime })), agents: this.agents.map(agent => ({ ...agent })) };
  }
  private context() { return { signal: this.life.signal, timeout: 60_000 }; }
  /** A lease into the same authenticated SDK owner. Runtime selection is deliberately
   * not required: account history and directory reads have their own SDK scopes. */
  nativeAccess() {
    if (!this.client || !this.agentsAPI || !this.conversationsAPI || !this.resourcesAPI) throw disconnected();
    return { authEpoch: this.epoch, context: this.context(), agents: this.agentsAPI,
      conversations: this.conversationsAPI, resources: this.resourcesAPI, cloudAgents: this.cloudAgentsAPI };
  }
  assertAuthEpoch(epoch: number) { this.assertCurrent(epoch); }
  private assertCurrent(epoch: number, runtimeId?: string) {
    if (epoch !== this.epoch || this.life.signal.aborted || !this.client ||
      (runtimeId !== undefined && (this.selecting || runtimeId !== this.runtimeId))) throw disconnected();
  }
  private capture(conversationId?: string) {
    if (this.selecting || !this.client || !this.runtimeId || !this.agentsAPI || !this.conversationsAPI || !this.resourcesAPI) throw disconnected();
    if (conversationId !== undefined && !conversationId) throw unsupported('A real SDK conversationId is required');
    return { epoch: this.epoch, runtimeId: this.runtimeId,
      ref: { runtimeId: this.runtimeId, ...(conversationId ? { conversationId } : {}) } as ConversationRef,
      agents: this.agentsAPI, conversations: this.conversationsAPI, resources: this.resourcesAPI, ctx: this.context() };
  }

  async configure(options: ClientOptions, clientId: string) {
    const closing = this.disconnect(), epoch = this.epoch;
    await closing;
    if (epoch !== this.epoch) throw disconnected();
    if (!clientId?.trim()) throw new Error('clientId is required');
    const client = await this.factory(options, clientId);
    if (epoch !== this.epoch || this.life.signal.aborted) { await client.close(); throw disconnected(); }
    this.pendingClient = client;
    try {
      const [agents, conversations, resources, cloudAgents] = await Promise.all([
        client.buildAgentManager(this.context()), client.buildConversationManager(this.context()), client.buildResourceManager(this.context()),
        client.buildCloudAgentManager?.(this.context()),
      ]);
      const runtimes = await agents.listRuntimes(this.context());
      if (epoch !== this.epoch || this.life.signal.aborted) throw disconnected();
      this.client = client; this.pendingClient = undefined; this.agentsAPI = agents; this.conversationsAPI = conversations; this.resourcesAPI = resources;
      this.cloudAgentsAPI = cloudAgents;
      this.runtimes = runtimes.data;
      emit('demo:sdk-connection-changed', this.snapshot());
      return runtimes.data.map(runtime => ({ ...runtime }));
    } catch (error) { if (this.pendingClient === client) this.pendingClient = undefined; await client.close(); throw error; }
  }
  async selectRuntime(runtimeId: string) {
    if (!this.client || !this.agentsAPI || !this.runtimes.some(runtime => runtime.runtimeId === runtimeId)) throw disconnected();
    const previousEpoch = this.epoch, selection = ++this.selection;
    this.pendingSelection?.abort();
    const candidate = new AbortController(); this.pendingSelection = candidate; this.selecting = true;
    let subscription: Subscription | undefined, committed = false, committedEpoch = -1;
    try {
      const ctx = { signal: candidate.signal, timeout: 60_000 };
      const result = await this.agentsAPI.listAgents(ctx, { runtimeId });
      this.assertCurrent(previousEpoch);
      if (selection !== this.selection || candidate.signal.aborted) throw disconnected();
      subscription = await this.conversationsAPI!.observeConversations(ctx, { runtimeId, archive: 'active', limit: 100 }, {
        onSnapshot: () => { if (committed && this.epoch === committedEpoch) emit('demo:sdk-conversations-changed', { runtimeId }); },
        onError: () => { if (committed && this.epoch === committedEpoch) emit('demo:sdk-read-unavailable', { runtimeId }); },
      });
      this.assertCurrent(previousEpoch);
      if (selection !== this.selection || candidate.signal.aborted) throw disconnected();
      // Commit the validated selection once. Pending selections cannot submit writes.
      this.life.abort(); this.life = candidate; committedEpoch = ++this.epoch;
      for (const prior of this.subscriptions.values()) prior.unsubscribe();
      this.subscriptions.clear(); this.submissions.clear(); clearBrowserFiles();
      this.runtimeId = runtimeId; this.agents = result.data;
      this.subscriptions.set('conversations', subscription);
      this.selecting = false; this.pendingSelection = undefined; committed = true;
      emit('demo:sdk-connection-changed', this.snapshot());
      return this.snapshot();
    } catch (error) {
      subscription?.unsubscribe(); candidate.abort();
      if (selection === this.selection) { this.selecting = false; this.pendingSelection = undefined; }
      throw error;
    }
  }
  async disconnect() {
    this.life.abort(); this.pendingSelection?.abort(); this.pendingSelection = undefined; this.selecting = false;
    this.epoch += 1; this.selection += 1; clearBrowserFiles();
    for (const subscription of this.subscriptions.values()) subscription.unsubscribe();
    this.subscriptions.clear(); this.submissions.clear();
    const clients = new Set([this.client, this.pendingClient].filter((client): client is SDKClient => !!client));
    this.client = undefined; this.pendingClient = undefined; this.agentsAPI = undefined; this.conversationsAPI = undefined; this.resourcesAPI = undefined;
    this.cloudAgentsAPI = undefined;
    this.runtimeId = undefined; this.runtimes = []; this.agents = [];
    this.life = new AbortController();
    await Promise.all([...clients].map(client => client.close()));
    emit('demo:sdk-connection-changed', this.snapshot());
  }

  /** Native contracts are handled by the browser Runtime facade. SDK public helpers below
   * retain their real IDs and never pretend to accept native caller-allocated IDs. */
  async invoke(_command: string, _args: Record<string, unknown> = {}): Promise<unknown> { return UNHANDLED; }

  async createConversation(agentId: string, name: string, mutationId?: string) {
    const state = this.capture();
    const result = await state.conversations.createConversation(state.ctx,
      { runtimeId: state.runtimeId, mode: 'single', agentId, name }, mutationId ? { mutationId } : undefined);
    this.assertCurrent(state.epoch, state.runtimeId);
    emit('demo:sdk-conversations-changed', { runtimeId: state.runtimeId });
    return result;
  }
  async listConversations(query: Omit<ConversationQuery, 'runtimeId'> = {}) {
    const state = this.capture();
    const result = await state.conversations.listConversations(state.ctx, { ...query, runtimeId: state.runtimeId });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async conversation(conversationId: string) {
    const state = this.capture(conversationId);
    const result = await state.conversations.getConversation(state.ctx, state.ref);
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async composerCapabilities(conversationId: string) {
    const state = this.capture(conversationId);
    const result = await state.conversations.getComposerCapabilities(state.ctx, state.ref);
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async messages(conversationId: string, cursor?: string) {
    const state = this.capture(conversationId);
    const result = await state.conversations.listMessages(state.ctx, { ...state.ref, limit: 100, ...(cursor ? { cursor } : {}) });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async presentation(conversationId: string, messageId: string) {
    const state = this.capture(conversationId);
    const result = await state.conversations.getMessagePresentation(state.ctx, { ...state.ref, messageId, consistency: 'refresh', limit: 100 });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async turn(conversationId: string, turnId: string) {
    const state = this.capture(conversationId);
    const result = await state.conversations.getTurn(state.ctx, { ...state.ref, turnId });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async receipt(conversationId: string | undefined, clientCommandId: string) {
    const state = this.capture(conversationId);
    const result = await state.conversations.getCommandReceipt(state.ctx, { runtimeId: state.runtimeId, ...(conversationId ? { conversationId } : {}), clientCommandId });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async send(conversationId: string, text: string, attachmentIds?: string[], submissionId?: string): Promise<MessageAccepted> {
    const state = this.capture(conversationId), clientCommandId = submissionId ?? crypto.randomUUID();
    const key = JSON.stringify([conversationId, clientCommandId]);
    const fingerprint = JSON.stringify([text, attachmentIds ?? []]);
    const previous = this.submissions.get(key);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw Object.assign(new Error('Command ID already belongs to a different message'), { code: 'CONFLICT', outcome: 'not_started' });
      return previous.promise;
    }
    if (this.submissions.size >= 256) throw unsupported('Demo receipt budget reached; query receipts or reconnect before new submissions');
    const task = Promise.resolve().then(async () => {
      this.assertCurrent(state.epoch, state.runtimeId);
      const stream = state.conversations.sendMessageStream({ ...state.ctx, timeout: 3_600_000 }, {
        ...state.ref, text, clientCommandId, ...(attachmentIds?.length ? { attachmentIds } : {}),
      });
      // Observe rejection immediately; transport failure is not an execution terminal fact.
      void stream.result.catch(() => {});
      void this.drainStream(state.ref, stream, state.epoch).catch(() => {});
      const accepted = await stream.accepted; this.assertCurrent(state.epoch, state.runtimeId); return accepted;
    });
    this.submissions.set(key, { fingerprint, promise: task });
    return task;
  }
  private async drainStream(ref: ConversationRef, stream: MessageStream, epoch: number) {
    let terminalObserved = false;
    const isTerminal = (state: string) => ['completed', 'cancelled', 'failed', 'interrupted'].includes(state);
    try {
      for await (const chunk of stream) {
        if (epoch !== this.epoch) return;
        if (chunk.kind === 'turn' && chunk.turn.runtimeId === ref.runtimeId &&
          chunk.turn.conversationId === ref.conversationId && isTerminal(chunk.turn.state)) terminalObserved = true;
        emit('demo:sdk-stream', { ...ref, chunk });
      }
      const turn = await stream.result;
      if (epoch === this.epoch && !terminalObserved) emit('demo:sdk-stream', { ...ref, chunk: { kind: 'turn', turn } });
    } catch (error) {
      // The SDK deliberately rejects result for a confirmed failed Turn. That
      // rejection cannot revoke a terminal fact already delivered to the UI.
      if (epoch !== this.epoch || terminalObserved) return;
      if (error && typeof error === 'object' && 'outcome' in error && error.outcome === 'not_started') return;
      // SDK failure cleanup can discard a queued terminal chunk. Recover once
      // from its public Turn query instead of deriving failure from an error code.
      try {
        const accepted = await stream.accepted;
        if (epoch !== this.epoch) return;
        const state = this.capture(ref.conversationId);
        if (state.runtimeId !== ref.runtimeId) return;
        const result = await state.conversations.getTurn({ ...state.ctx, timeout: 5_000 }, { ...ref, turnId: accepted.turnId });
        this.assertCurrent(epoch, ref.runtimeId);
        if (result.projection.phase === 'ready' && result.data && result.data.runtimeId === ref.runtimeId && result.data.conversationId === ref.conversationId && isTerminal(result.data.state)) {
          emit('demo:sdk-stream', { ...ref, chunk: { kind: 'turn', turn: result.data } });
          return;
        }
      } catch { /* Missing/failed recovery retains an unknown outcome. */ }
      if (epoch === this.epoch) emit('demo:sdk-execution-unavailable', ref);
      // Never synthesize a completed/failed/cancelled Turn from an uncertain connection.
    }
  }
  async cancel(conversationId: string, turnId: string) {
    const state = this.capture(conversationId);
    const result = await state.conversations.cancelTurn(state.ctx, { ...state.ref, turnId });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async stage(conversationId: string, file: File) {
    const state = this.capture(conversationId);
    const result = await state.resources.stageAttachment(state.ctx, { ...state.ref, file, name: file.name });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async discard(conversationId: string, attachmentId: string) {
    const state = this.capture(conversationId);
    const result = await state.resources.discardAttachment(state.ctx, { ...state.ref, attachmentId });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  async attachmentAccess(conversationId: string, attachmentId: string, purpose: 'preview' | 'download') {
    const state = this.capture(conversationId);
    const result = await state.resources.getAttachmentAccess(state.ctx, { ...state.ref, attachmentId, purpose });
    this.assertCurrent(state.epoch, state.runtimeId); return result;
  }
  private adopt(key: string, subscription: Subscription, epoch: number) {
    if (epoch !== this.epoch) { subscription.unsubscribe(); throw disconnected(); }
    this.subscriptions.set(key, subscription);
    return { unsubscribe: () => { this.subscriptions.get(key)?.unsubscribe(); this.subscriptions.delete(key); } };
  }
  private observer<T>(epoch: number, observer: Observer<T>): Observer<T> {
    return { onSnapshot: snapshot => { if (epoch === this.epoch) observer.onSnapshot(snapshot); },
      onError: error => { if (epoch === this.epoch) observer.onError(error); } };
  }
  async watchMessages(conversationId: string, observer: Observer<Page<Message>>) {
    const state = this.capture(conversationId);
    if (this.subscriptions.size >= 33) throw unsupported('Demo subscription budget reached');
    const subscription = await state.conversations.observeMessages(state.ctx, { ...state.ref, limit: 100 }, this.observer(state.epoch, observer));
    return this.adopt(`messages:${crypto.randomUUID()}`, subscription, state.epoch);
  }
  async watchActivity(conversationId: string, observer: Observer<ExecutionActivity[]>) {
    const state = this.capture(conversationId);
    if (this.subscriptions.size >= 33) throw unsupported('Demo subscription budget reached');
    const subscription = await state.conversations.observeExecutionActivity(state.ctx, state.ref, this.observer(state.epoch, observer));
    return this.adopt(`activity:${crypto.randomUUID()}`, subscription, state.epoch);
  }
  async watchTurn(conversationId: string, turnId: string, observer: Observer<Turn | undefined>) {
    const state = this.capture(conversationId);
    if (this.subscriptions.size >= 33) throw unsupported('Demo subscription budget reached');
    const subscription = await state.conversations.observeTurn(state.ctx, { ...state.ref, turnId }, this.observer(state.epoch, observer));
    return this.adopt(`turn:${crypto.randomUUID()}`, subscription, state.epoch);
  }
}

const bridge = new SDKBridge();
export const configureSDK = (options: ClientOptions, clientId: string) => bridge.configure(options, clientId);
export const selectSDKRuntime = (runtimeId: string) => bridge.selectRuntime(runtimeId);
export const disconnectSDK = () => bridge.disconnect();
export const getSDKConnectionSnapshot = () => bridge.snapshot();
export const getSDKNativeAccess = () => bridge.nativeAccess();
export const assertSDKAuthEpoch = (epoch: number) => bridge.assertAuthEpoch(epoch);
export const invokeSDK = (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args);
export const createSDKConversation = (agentId: string, title: string, clientCommandId?: string) => bridge.createConversation(agentId, title, clientCommandId);
export const sendSDKMessage = (conversationId: string, text: string, attachmentIds?: string[], submissionId?: string) => bridge.send(conversationId, text, attachmentIds, submissionId);
export const listSDKConversations = (query?: Omit<ConversationQuery, 'runtimeId'>) => bridge.listConversations(query);
export const getSDKConversation = (conversationId: string) => bridge.conversation(conversationId);
export const getSDKComposerCapabilities = (conversationId: string) => bridge.composerCapabilities(conversationId);
export const listSDKMessages = (conversationId: string, cursor?: string) => bridge.messages(conversationId, cursor);
export const getSDKMessagePresentation = (conversationId: string, messageId: string) => bridge.presentation(conversationId, messageId);
export const getSDKTurn = (conversationId: string, turnId: string) => bridge.turn(conversationId, turnId);
export const getSDKCommandReceipt = (conversationId: string | undefined, clientCommandId: string) => bridge.receipt(conversationId, clientCommandId);
export const observeSDKMessages = (conversationId: string, observer: Observer<Page<Message>>) => bridge.watchMessages(conversationId, observer);
export const observeSDKExecutionActivity = (conversationId: string, observer: Observer<ExecutionActivity[]>) => bridge.watchActivity(conversationId, observer);
export const observeSDKTurn = (conversationId: string, turnId: string, observer: Observer<Turn | undefined>) => bridge.watchTurn(conversationId, turnId, observer);
export const cancelSDKTurn = (conversationId: string, turnId: string) => bridge.cancel(conversationId, turnId);
export const stageSDKAttachment = (conversationId: string, file: File) => bridge.stage(conversationId, file);
export const discardSDKAttachment = (conversationId: string, attachmentId: string) => bridge.discard(conversationId, attachmentId);
export const getSDKAttachmentAccess = (conversationId: string, attachmentId: string, purpose: 'preview' | 'download') => bridge.attachmentAccess(conversationId, attachmentId, purpose);

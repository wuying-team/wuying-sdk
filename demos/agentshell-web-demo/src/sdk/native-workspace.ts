import type { Context, ConversationRef, RemotePreviewDescriptor, RemotePreviewResource, RuntimeSummary, WorkspaceFilesOperation, WorkspaceFilesRequest, WorkspaceFilesResult } from '@aliyun/wuying-sdk';
import { getSDKNativeAccess, UNHANDLED } from './sdk-bridge';
import { adapterRuntimeError } from '../platform/runtime-error';

type Lease = ReturnType<typeof getSDKNativeAccess>;
type Desktop = { runtimeId: string; desktopId: string; regionId: string };
interface Dependencies {
  lease(): Lease;
  checked<T>(lease: Lease, value: Promise<T>): Promise<T>;
  reference(lease: Lease, conversationId: string): Promise<ConversationRef>;
  selected(lease: Lease): Promise<{ runtime: RuntimeSummary; desktop: Desktop }>;
  envelope(lease: Lease): { runtimeId: string; runtimeGeneration: number };
  indexChanged(lease: Lease, conversationId: string, change: 'updated'): void;
}
type Asset = { epoch: number; ref: ConversationRef; descriptor: RemotePreviewDescriptor; environmentId: string; until: number; absoluteUntil: number };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
function fail(code: string, message: string): never { throw adapterRuntimeError(code, message, 'not_started'); }
const text = (value: unknown, label: string): string => typeof value === 'string' && value.trim() ? value : fail('INVALID_ARGUMENT', `${label} is required`);
const environment = (desktop: Desktop) => `desktop:${desktop.regionId}:${desktop.desktopId}`;

/** Browser translation for the pinned Shell file commands. The SDK owns the
 * conversation binding, authorization, resource transport and artifact writes. */
export class NativeWorkspace {
  private readonly previews = new Map<string, Asset>();
  private pendingPreviews = 0;
  constructor(private readonly deps: Dependencies) {}
  reset() { this.previews.clear(); }
  private purge(lease: Lease) {
    for (const [id, entry] of this.previews) if (entry.epoch !== lease.authEpoch || entry.until <= Date.now() || lease.context.signal?.aborted) this.previews.delete(id);
  }
  private asset(lease: Lease, handleId: string) {
    this.purge(lease);
    const value = this.previews.get(handleId);
    if (!value) return undefined;
    return value;
  }
  private async readResource(lease: Lease, asset: Asset, resourcePath: string, range?: { begin: number; end: number }, context: Context = lease.context) {
    const result = await this.deps.checked(lease, lease.resources.requestRemotePreview(context, { ...asset.ref, operation: 'read', previewSessionId: asset.descriptor.previewSessionId, resourcePath, ...(range ? { range } : {}) }));
    if (result.projection.phase !== 'ready' || result.projection.coverage !== 'complete' || result.data.operation !== 'read') fail('SYNC_NOT_READY', 'Preview resource is incomplete');
    const resource = result.data.resource;
    if (resourcePath === 'asset' && ((resource.sourceVersion ?? resource.headers['x-preview-source-version']) !== asset.descriptor.sourceVersion || resource.mimeType.split(';')[0].toLowerCase() !== asset.descriptor.mimeType.toLowerCase())) fail('CONFLICT', 'Preview source representation changed');
    return resource;
  }
  /** Serve only an existing opaque current-epoch handle. The protocol bridge
   * receives owner bytes and safe response headers, never a scene key or URL. */
  async previewResource(handleId: string, path = '', range?: { begin: number; end: number }): Promise<RemotePreviewResource | undefined> {
    const lease = this.deps.lease(), asset = this.asset(lease, handleId);
    if (!asset) return undefined;
    const budget = Math.min(45_000, lease.context.timeout ?? 45_000), deadline = Date.now() + budget;
    const controller = new AbortController(), abort = () => controller.abort();
    lease.context.signal?.addEventListener('abort', abort, { once: true });
    if (lease.context.signal?.aborted) abort();
    const timer = setTimeout(abort, budget);
    const ended = () => adapterRuntimeError(Date.now() >= deadline ? 'TIMEOUT' : 'CANCELLED', 'Preview resource request ended', 'not_started');
    const read = async (resourcePath: string, requestedRange?: { begin: number; end: number }) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) abort();
      if (controller.signal.aborted) throw ended();
      const context = { ...lease.context, timeout: remaining, signal: controller.signal };
      let stop: () => void;
      const cancelled = new Promise<never>((_resolve, reject) => { stop = () => reject(ended()); controller.signal.addEventListener('abort', stop, { once: true }); });
      try {
        // The public SDK receives the same remaining budget and cancellation.
        // The local race also retires a late transport without another chunk.
        const result = await Promise.race([this.readResource(lease, asset, resourcePath, requestedRange, context), cancelled]);
        if (controller.signal.aborted || Date.now() >= deadline) throw ended();
        return result;
      } finally { controller.signal.removeEventListener('abort', stop!); }
    };
    try {
      if (asset.descriptor.kind === 'web-session') return await read('resources/' + (path || asset.descriptor.entryPath!).replace(/^\//, ''));
      if (asset.descriptor.kind !== 'range-asset' || path && path !== 'asset') fail('INVALID_ARGUMENT', 'Invalid preview representation resource');
      if (range) return await read('asset', range);
      // One browser body has one deadline across all bounded owner chunks.
      if (asset.descriptor.size > 67_108_864) fail('UNSUPPORTED', 'Preview source exceeds the browser body budget');
      const bytes = new Uint8Array(asset.descriptor.size);
      for (let begin = 0; begin < bytes.length; begin += 1_048_576) {
        const end = Math.min(bytes.length, begin + 1_048_576), resource = await read('asset', { begin, end });
        if (resource.bytes.length !== end - begin) fail('PROTOCOL_ERROR', 'Preview source range size changed');
        bytes.set(resource.bytes, begin);
      }
      return { bytes, status: 200, mimeType: asset.descriptor.mimeType, headers: { 'content-type': asset.descriptor.mimeType, 'x-preview-source-version': asset.descriptor.sourceVersion } };
    } finally { clearTimeout(timer); controller.abort(); lease.context.signal?.removeEventListener('abort', abort); }
  }
  private async bound(lease: Lease, conversationId: string, expected: unknown) {
    const ref = await this.deps.reference(lease, conversationId);
    const selected = await this.deps.selected(lease);
    // A visible path, opaque workspaceRef or selected desktop is never accepted
    // as proof that a different conversation belongs to that desktop.
    if (selected.runtime.runtimeId !== ref.runtimeId || selected.desktop.runtimeId !== ref.runtimeId) fail('FORBIDDEN', 'Workspace owner does not match the selected desktop');
    const environmentId = environment(selected.desktop);
    if (expected !== undefined && expected !== null && expected !== environmentId) fail('CONFLICT', 'Conversation environment binding changed');
    return { ref, environmentId };
  }
  private async request(lease: Lease, conversationId: string, operation: WorkspaceFilesOperation, parameters: WorkspaceFilesRequest['parameters'], expected?: unknown): Promise<{ data: WorkspaceFilesResult; environmentId: string }> {
    const { ref, environmentId } = await this.bound(lease, conversationId, expected);
    const result = await this.deps.checked(lease, lease.resources.requestWorkspaceFiles(lease.context, { ...ref, operation, parameters }));
    if (result.projection.phase !== 'ready' || result.projection.coverage !== 'complete' || result.data.operation !== operation) fail('SYNC_NOT_READY', 'Workspace resource response is incomplete');
    return { data: result.data, environmentId };
  }
  private async start(lease: Lease, request: Record<string, unknown>) {
    const conversationId = text(request.conversationId, 'conversationId');
    if ((request.relativePath != null) === (request.attachmentId != null)) fail('INVALID_ARGUMENT', 'Exactly one preview source is required');
    const { ref, environmentId } = await this.bound(lease, conversationId, request.expectedEnvironmentId);
    this.purge(lease);
    if (this.previews.size + this.pendingPreviews >= 8) fail('CONFLICT', 'Preview session budget is full');
    this.pendingPreviews++;
    try {
      const result = await this.deps.checked(lease, lease.resources.requestRemotePreview(lease.context, { ...ref, operation: 'create',
        ...(request.attachmentId != null ? { attachmentId: text(request.attachmentId, 'attachmentId') } : { relativePath: text(request.relativePath, 'relativePath') }) }));
      if (result.projection.phase !== 'ready' || result.projection.coverage !== 'complete' || result.data.operation !== 'create') fail('SYNC_NOT_READY', 'Preview session descriptor is incomplete');
      const descriptor = result.data.descriptor, handleId = crypto.randomUUID().replaceAll('-', '');
      const absoluteUntil = Date.now() + 900_000;
      this.previews.set(handleId, { epoch: lease.authEpoch, ref, descriptor, environmentId, until: Math.min(descriptor.expiresAt, absoluteUntil), absoluteUntil });
      const { previewSessionId: _ownerId, ...publicDescriptor } = descriptor;
      return { ...publicDescriptor, ...(descriptor.kind === 'web-session' ? { entryPath: '/' } : {}), handleId, environmentId };
    } finally { this.pendingPreviews--; }
  }
  async invoke(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!['agent_gateway_workspace_file_request', 'agent_runtime_save_conversation_artifact', 'agent_gateway_remote_preview_start', 'agent_gateway_remote_preview_read_range', 'agent_gateway_remote_preview_touch', 'agent_gateway_remote_preview_release'].includes(command)) return UNHANDLED;
    const request = record(args.request);
    const lease = this.deps.lease();
    if (command === 'agent_gateway_workspace_file_request') {
      const operation = text(request.operation, 'operation') as WorkspaceFilesOperation;
      if (!['tree', 'search', 'preview', 'download'].includes(operation)) fail('INVALID_ARGUMENT', 'Invalid workspace file operation');
      if (request.parameters !== undefined && (!request.parameters || typeof request.parameters !== 'object' || Array.isArray(request.parameters))) fail('INVALID_ARGUMENT', 'Invalid workspace file parameters');
      const parameters = request.parameters === undefined ? undefined : record(request.parameters);
      if (parameters && Object.values(parameters).some(value => !['string', 'number', 'boolean', 'undefined'].includes(typeof value))) fail('INVALID_ARGUMENT', 'Invalid workspace file parameters');
      const boundedParameters = parameters && Object.fromEntries(Object.entries(parameters).filter(([, value]) => value !== undefined)) as WorkspaceFilesRequest['parameters'];
      const { data } = await this.request(lease, text(request.sessionId, 'sessionId'), operation, boundedParameters, request.expectedEnvironmentId);
      return data.operation === 'download' ? data : data.payload;
    }
    if (command === 'agent_runtime_save_conversation_artifact') {
      const artifact = record(record(args.params).artifact), conversationId = text(artifact.conversationId, 'artifact.conversationId');
      const ref = await this.deps.reference(lease, conversationId);
      const sync = await this.deps.checked(lease, lease.conversations.syncConversation(lease.context, ref));
      if (sync.state !== 'ready') fail('SYNC_NOT_READY', 'Artifact owner is not ready for a metadata mutation');
      // Preserve the owner conversation and JSON data exactly. Layout updates
      // are new owner mutations, rather than a local projection replacement.
      await this.deps.checked(lease, lease.conversations.saveConversationArtifact(lease.context, { ...ref,
        id: text(artifact.id, 'artifact.id'), kind: text(artifact.kind, 'artifact.kind'), data: artifact.data,
        ...(artifact.turnId == null ? {} : { turnId: text(artifact.turnId, 'artifact.turnId') }),
        ...(artifact.status == null ? {} : { status: text(artifact.status, 'artifact.status') }),
        ...(artifact.createdAt === undefined ? {} : { createdAt: artifact.createdAt as number }) }));
      this.deps.indexChanged(lease, conversationId, 'updated');
      return { ...this.deps.envelope(lease), conversationId };
    }
    if (command === 'agent_gateway_remote_preview_start') return this.start(lease, request);
    const handleId = text(args.handleId, 'handleId');
    if (!/^[0-9a-f]{32}$/i.test(handleId)) fail('INVALID_ARGUMENT', 'Invalid remote preview handle');
    const value = this.asset(lease, handleId);
    if (!value) return command === 'agent_gateway_remote_preview_release' ? false : UNHANDLED;
    if (command === 'agent_gateway_remote_preview_release' || command === 'agent_gateway_remote_preview_touch') {
      const operation = command === 'agent_gateway_remote_preview_release' ? 'release' : 'touch';
      let response;
      try { response = await this.deps.checked(lease, lease.resources.requestRemotePreview(lease.context, { ...value.ref, operation, previewSessionId: value.descriptor.previewSessionId })); }
      finally { if (operation === 'release') this.previews.delete(handleId); }
      if (response.projection.phase !== 'ready' || response.projection.coverage !== 'complete' || response.data.operation !== operation) fail('SYNC_NOT_READY', 'Preview lifecycle result is incomplete');
      if (response.data.operation === 'release') return true;
      if (response.data.operation !== 'touch' || !response.data.alive) return false;
      const fresh = response.data.descriptor;
      if (!fresh || fresh.previewSessionId !== value.descriptor.previewSessionId || fresh.sourceVersion !== value.descriptor.sourceVersion || fresh.kind !== value.descriptor.kind || fresh.size !== value.descriptor.size) fail('PROTOCOL_ERROR', 'Preview renewal does not match its owner session');
      value.descriptor = fresh; value.until = Math.min(fresh.expiresAt, value.absoluteUntil);
      return true;
    }
    const begin = args.begin, end = args.end;
    if (value.descriptor.kind !== 'range-asset' || typeof begin !== 'number' || typeof end !== 'number' || !Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin || end - begin > 1_048_576 || begin >= value.descriptor.size) fail('INVALID_ARGUMENT', 'Invalid remote preview range');
    return (await this.readResource(lease, value, 'asset', { begin, end: Math.min(end, value.descriptor.size) })).bytes;
  }
}

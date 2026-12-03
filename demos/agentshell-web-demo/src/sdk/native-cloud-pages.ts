import { getSDKNativeAccess, UNHANDLED } from './sdk-bridge';
import { adapterRuntimeError } from '../platform/runtime-error';
import { getBrowserAuthSession } from '../platform/auth';

type Lease = ReturnType<typeof getSDKNativeAccess>;
type ObjectValue = Record<string, unknown>;
export interface NativeCloudPagesDependencies {
  lease(): Lease;
  checked<T>(lease: Lease, value: Promise<T>): Promise<T>;
  desktopId?(lease: Lease): Promise<string | null>;
}
const invalid = (message: string): never => { throw adapterRuntimeError('INVALID_ARGUMENT', message, 'not_started'); };
const object = (value: unknown): ObjectValue => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : invalid('Cloud action request is required');

/** Renderer POP translation only. The SDK owns auth, route admission and HTTP. */
export class NativeCloudPages {
  // One actual browser Host lifetime; original UI uses the same opaque key for
  // queries to its own transfer ledger. It is no business or remote identity.
  private readonly installationId = crypto.randomUUID();
  constructor(private readonly deps: NativeCloudPagesDependencies) {}
  async invoke(command: string, args: ObjectValue = {}): Promise<unknown> {
    if (command === 'get_installation_id') return this.installationId;
    if (command === 'cds_is_physical_cloud_desktop') return false;
    if (command === 'detect_cloud_agent_instance_id') return {source: 'none', value: null, is_cloud_desktop: false};
    if (command === 'detect_desktop_id') {
      const lease = this.deps.lease(), value = this.deps.desktopId ? await this.deps.checked(lease, this.deps.desktopId(lease)) : null;
      return {source: value ? 'gateway' : 'none', value, is_cloud_desktop: false};
    }
    if (command === 'pop_list_agent_instances') {
      const lease = this.deps.lease();
      return this.deps.checked(lease, lease.agents.listCloudAgentInstances(lease.context, args.input === undefined ? {} : object(args.input)));
    }
    if (command === 'wydrive_get_drive') return this.drive(args);
    if (command !== 'pop_proxy') return UNHANDLED;
    const req = object(args.req);
    if (req.token !== undefined && req.token !== '') invalid('Caller tokens are forbidden');
    if (typeof req.action !== 'string' || !req.action || req.action.length > 128) invalid('Cloud action is required');
    if (req.region !== undefined && typeof req.region !== 'string') invalid('Invalid cloud resource region');
    const lease = this.deps.lease();
    return this.deps.checked(lease, lease.agents.callCloudAction(lease.context, {
      action: req.action as string, ...(typeof req.region === 'string' ? {region: req.region} : {}),
      ...(req.params === undefined ? {} : {params: object(req.params)}),
    }));
  }
  private async drive(args: ObjectValue) {
    if (args.forceRefresh !== undefined && typeof args.forceRefresh !== 'boolean') invalid('Invalid drive refresh request');
    const lease = this.deps.lease(), auth = getBrowserAuthSession();
    if (!auth.isLoggedIn || auth.authEpoch !== lease.authEpoch || !auth.accountId || typeof auth.isPersonal !== 'boolean') throw adapterRuntimeError('UNAUTHENTICATED', 'A verified account edition is required for personal drive discovery', 'not_started');
    const productType = auth.isPersonal ? 'CloudDesktop' : 'AIStorage';
    const response = await this.deps.checked(lease, lease.agents.callCloudAction(lease.context, {action: 'DescribeWyDrives', params: {
      ClientId: 'agent-shell', Uuid: this.installationId, ProductType: productType,
      ...(!auth.isPersonal ? {WyDriveType: 'personal', WyDriveOwnerType: 'person'} : {}),
    }}));
    const body = response.body, code = body.Code ?? body.code;
    if (code != null && typeof code !== 'string') throw adapterRuntimeError('PROTOCOL_ERROR', 'Personal drive owner returned an invalid business code', 'not_started');
    const normalizedCode = typeof code === 'string' ? code.trim() : '';
    if (!Number.isInteger(response.statusCode) || response.statusCode < 200 || response.statusCode >= 300 || normalizedCode && normalizedCode !== '200' && normalizedCode.toLowerCase() !== 'success') throw adapterRuntimeError('BUSINESS_REJECTED', 'Personal drive discovery was rejected by its owner', 'not_started');
    if (!Array.isArray(body.WyDrives)) throw adapterRuntimeError('PROTOCOL_ERROR', 'Personal drive owner omitted its directory', 'not_started');
    if (!body.WyDrives.length) return null;
    const drive = object(body.WyDrives[0]);
    if (typeof drive.WyDriveId !== 'string' || !drive.WyDriveId || typeof drive.RegionId !== 'string' || !drive.RegionId) throw adapterRuntimeError('PROTOCOL_ERROR', 'Personal drive identity is incomplete', 'not_started');
    if (drive.ProductType !== undefined && drive.ProductType !== productType) throw adapterRuntimeError('CONFLICT', 'Personal drive product does not match the verified account edition', 'not_started');
    if (auth.isPersonal && (typeof drive.Status !== 'string' || drive.Status.toLowerCase() !== 'valid')) return null;
    const optional = (value: unknown) => value == null ? null : typeof value === 'string' ? value : invalid('Invalid personal drive metadata');
    const capacity = (value: unknown): string | null => value == null ? null
      : typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) && BigInt(value) <= 9223372036854775807n ? value
      : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? String(value) : invalid('Invalid personal drive capacity');
    const boolean = (value: unknown): boolean | undefined => typeof value === 'boolean' ? value
      : value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : undefined;
    return {session: {accountId: auth.accountId, authEpoch: lease.authEpoch, isPersonal: auth.isPersonal}, productType,
      wyDriveId: drive.WyDriveId, regionId: drive.RegionId, status: optional(drive.Status), name: optional(drive.Name),
      totalSize: capacity(drive.TotalSize ?? body.TotalSize), usedSize: capacity(drive.UsedSize ?? body.UsedSize),
      selectiveKnowledge: boolean(drive.SelectiveKnowledge) ?? boolean(body.SelectiveKnowledge) ?? false};
  }
}

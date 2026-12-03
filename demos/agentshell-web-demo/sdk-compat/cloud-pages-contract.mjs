/** Closed, non-secret POP surface from Shell 78dab66 endpoint_registry.rs.
 * Credentials, transport and lifecycle remain in the existing SDK container.
 * Managed transfer/registry/graph/credential actions are deliberately absent. */
const ownerCloudMethods = String.raw`
  /** Managed control-plane directory, preserving real resource/provider fields.
   * This does not authorize or alias an IM Runtime or Gateway Agent. */
  async listCloudAgentInstances(ctx: ExecutionContext, req: {agentPlatform?: string; runtimeTypeList?: string[]; agentProviderList?: string[]; pageNumber?: number; pageSize?: number; nextToken?: string} = {}): Promise<{requestId?: string; pageNumber?: number; pageSize?: number; maxResults?: number; nextToken?: string; count: number; agentInstances: Record<string, unknown>[]}> {
    if (!req || typeof req !== 'object' || Array.isArray(req) || Object.keys(req).some(k => !['agentPlatform','runtimeTypeList','agentProviderList','pageNumber','pageSize','nextToken'].includes(k))) throw new BusinessError('INVALID_ARGUMENT', 'Invalid cloud Agent directory request');
    const params: Record<string, string> = {};
    if (req.agentPlatform !== undefined) {text(req.agentPlatform,'agentPlatform');if(req.agentPlatform.length>128)throw new BusinessError('INVALID_ARGUMENT','Agent platform exceeds the budget');params.AgentPlatform=req.agentPlatform.trim();}
    for (const [field, values] of [['RuntimeTypeList', req.runtimeTypeList], ['AgentProviderList', req.agentProviderList]] as const) {
      if (values === undefined) continue;
      if (!Array.isArray(values) || values.length > 50 || values.some(v => typeof v !== 'string' || !v.trim() || new TextEncoder().encode(v.trim()).length > 128)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid Agent directory filter');
      values.forEach((v, i) => {params[field + '.' + (i + 1)] = v.trim();});
    }
    for (const [field, value] of [['PageNumber', req.pageNumber], ['PageSize', req.pageSize]] as const) {
      if (value === undefined) continue;
      if (!Number.isSafeInteger(value) || value < 1 || field === 'PageSize' && value > 500) throw new BusinessError('INVALID_ARGUMENT', 'Invalid Agent directory pagination');
      params[field] = String(value);
    }
    if (req.nextToken !== undefined) {if(typeof req.nextToken!=='string'||req.nextToken.length>4096)throw new BusinessError('INVALID_ARGUMENT','Invalid Agent directory cursor');if(req.nextToken.trim())params.NextToken=req.nextToken.trim();}
    const result = await this.cloudPageCall(ctx, 'ListAgentInstances', '2021-09-03', params, this.container.appstreamClient());
    const body = result.body, code = body.Code ?? body.code;
    if (code != null && typeof code !== 'string') throw new BusinessError('PROTOCOL_ERROR','Invalid Agent directory business code');
    const normalizedCode = typeof code === 'string' ? code.trim() : '';
    if (result.statusCode !== 200 || normalizedCode && normalizedCode !== '200' && normalizedCode.toLowerCase() !== 'success') throw new BusinessError('BUSINESS_REJECTED','Cloud Agent directory request was rejected');
    const rows = body.Data ?? body.AgentInstanceList;
    const count = body.Count ?? body.TotalCount;
    if (!Array.isArray(rows) || rows.length > 500 || typeof count !== 'number' || !Number.isSafeInteger(count) || count < rows.length) throw new BusinessError('PROTOCOL_ERROR','Invalid cloud Agent directory response');
    const agentInstances = rows.map(value => cloudAgentDirectoryRow(value));
    const out: {requestId?: string; pageNumber?: number; pageSize?: number; maxResults?: number; nextToken?: string; count: number; agentInstances: Record<string, unknown>[]} = {count, agentInstances};
    for (const [wire, field] of [['RequestId','requestId'],['NextToken','nextToken']] as const) {if(body[wire]!=null){if(typeof body[wire]!=='string')throw new BusinessError('PROTOCOL_ERROR','Invalid directory response string');out[field]=body[wire] as string;}}
    for (const [wire, field] of [['PageNumber','pageNumber'],['PageSize','pageSize'],['MaxResults','maxResults']] as const) {if(body[wire]!=null){if(typeof body[wire]!=='number'||!Number.isSafeInteger(body[wire])||(body[wire] as number)<0)throw new BusinessError('PROTOCOL_ERROR','Invalid directory response page');out[field]=body[wire] as number;}}
    return out;
  }
  private async cloudPageCall(ctx: ExecutionContext, action: string, version: string, params: Record<string, string>, client: import('../integrate/cloudapi/anonymous-client').AnonymousClient): Promise<{statusCode: number; body: Record<string, unknown>}> {
    const auth = await this.auth(ctx), credential = this.container.credential();
    params.LoginToken = auth.loginToken; params.SessionId = auth.sessionId;
    const loginRegionId = credential.getLoginRegionId?.();
    if (loginRegionId !== undefined) params.LoginRegionId = loginRegionId;
    const result = await client.doAnonymousRPCResponse(ctx, action, version, params);
    this.checkOpen();
    if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Cloud action scope was retired');
    // The managed directory projects a fixed DTO before crossing the boundary;
    // generic renderer actions must pass the recursive secret/grant guard here.
    if (action !== 'ListAgentInstances') cloudPageResponse(result.body);
    return result;
  }
  /** Exact native renderer POP envelope; no credentials are accepted from callers. */
  async callCloudAction(ctx: ExecutionContext, req: {action: string; region?: string; params?: Record<string, unknown>}): Promise<{statusCode: number; body: Record<string, unknown>}> {
    // Native personal billing requires its real SessionToken-only track. The
    // pinned SDK credential owner does not expose that track; never substitute
    // LoginToken or login SessionId to make a personal billing request.
    if (req?.action === 'DescribeDeductionSummary' || req?.action === 'DescribePackageBills') throw new BusinessError('UNSUPPORTED', 'SESSION_TOKEN_REQUIRED');
    const route = cloudPageRoutes.get(req?.action);
    if (!route) throw new BusinessError('UNSUPPORTED', 'Cloud action is not in the reviewed renderer contract');
    const region = req.region ?? '';
    if (typeof region !== 'string' || (region && !/^[a-z][a-z0-9-]{0,62}$/.test(region))) throw new BusinessError('INVALID_ARGUMENT', 'Invalid resource region');
    if (route.regional && !region) throw new BusinessError('INVALID_ARGUMENT', 'The discovered drive resource region is required');
    const raw = req.params ?? {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length > 256) throw new BusinessError('INVALID_ARGUMENT', 'Invalid cloud action parameters');
    const params: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(raw)) {
      if (!/^[A-Za-z][A-Za-z0-9_.]{0,127}$/.test(key) || cloudReservedParam.test(key)) throw new BusinessError('INVALID_ARGUMENT', 'Caller credentials or protocol parameters are forbidden');
      if (!(typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))) throw new BusinessError('INVALID_ARGUMENT', 'Cloud action parameters must be scalar');
      params[key] = String(value);
    }
    if (new TextEncoder().encode(JSON.stringify(params)).length > 128 * 1024) throw new BusinessError('INVALID_ARGUMENT', 'Cloud action request exceeds the 128 KiB budget');
    if (Object.hasOwn(raw, 'RequireExplicitDesktop')) {
      if (req.action !== 'ListInstalledSkills' || raw.RequireExplicitDesktop !== true || typeof raw.DesktopId !== 'string' || !raw.DesktopId.trim()) throw new BusinessError('INVALID_ARGUMENT', 'Invalid explicit skill desktop scope');
      delete params.RequireExplicitDesktop;
    }
    const client = route.product === 'appstream-center' ? this.container.appstreamClient()
      : route.regional ? this.container.salesClientForRegion(region)
      : route.service === 'sales' ? this.container.salesClient() : this.container.skillMgmtClient();
    // Login SessionId is not SessionToken. The owner injects only the available track.
    return this.cloudPageCall(ctx, req.action, route.version, params, client);
  }
`;

const cloudRoutes = String.raw`
// Version is also the native template's business property. Envelope transport
// places the fixed protocol Version in the URL, exactly as native POP does.
const cloudReservedParam = /^(?:LoginToken|SessionToken|SessionId|LoginRegionId|AccessKeyId|AccessKeySecret|SecurityToken|Signature|SignatureMethod|SignatureVersion|SignatureNonce|Timestamp|Format|Action)$/i;
const cloudPageRoutes = new Map<string, {product: string; version: string; regional: boolean; service?: 'sales'}>();
for (const group of [
  {product: 'appstream-center', version: '2021-09-03', regional: false, actions: ['ListAgentTemplates', 'ListAgentTemplateCategories', 'GetAgentTemplateDetail', 'BindAgentTemplate', 'UnbindAgentTemplate', 'CreateAgentTemplate', 'DeleteAgentTemplate', 'ModifyAgentTemplateContact', 'ModifyAgentTemplateContactGroup', 'UpdateAgentTemplate', 'UpdateAgentTemplateProperties', 'GetAgentTemplatePolicy', 'QueryAgentWyUserPointsConsumptionInfo', 'QueryAgentWyUserPointsConsumptionReportData']},
  {product: 'ecd', version: '2020-10-02', regional: false, service: 'sales' as const, actions: ['AnonymousDescribeRunIdDeductions']},
  {product: 'ecd', version: '2025-07-30', regional: false, actions: ['ListInstalledSkills', 'ListAgentAuthedSkills', 'ListPersonalSkills', 'ListSkills', 'ListCategories', 'SetSkillEnabled', 'CreateRecordedSkill', 'UpdateRecordedSkill', 'EntInstallSkills', 'EntUninstallSkills', 'ParseUserSkillPackage', 'GetUserSkillParseProgress', 'SaveUserSkillGroup', 'GetUserSkillGroup', 'GetOperationTask', 'DescribeWyDrives', 'WyDriveCreateFolder', 'DescribeUserCdsDrives', 'DescribeUserPdsDrives']},
  {product: 'ecd', version: '2020-10-02', regional: false, actions: ['AnonymousListAgentKnowledgeSpaces', 'AnonymousListDistributedSpaces', 'AnonymousListKnowledgeCategories', 'AnonymousListKnowledgeFiles']},
  {product: 'ecd', version: '2020-10-02', regional: true, actions: ['DescribeWyDriveFiles', 'RenameWyDriveFile', 'MoveWyDriveFile', 'DeleteWyDriveFile', 'AnonymousGetWyDriveRecycleCapability', 'AnonymousListWyDriveRecycle', 'AnonymousWyDriveRecycleBatchRestore', 'AnonymousWyDriveRecycleBatchPurge', 'AnonymousWyDriveRecycleClear', 'DescribeWyDriveFileTasks', 'RemoveWyDriveFileTasks', 'RegisterKnowledgeFiles', 'UnregisterKnowledgeFiles', 'DescribeMindCenterCloudDiskFiles', 'GetMindCenterCloudDiskFile', 'DescribeMindCenterCloudDiskRecentFiles']},
]) for (const action of group.actions) cloudPageRoutes.set(action, group);
function cloudPageResponse(value: unknown, depth = 0): void {
  if (depth > 32) throw new BusinessError('PROTOCOL_ERROR', 'Cloud response exceeds the nesting budget');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    // Generic pages must never acquire an authentication track or signed grant.
    if (/^(?:LoginToken|SessionToken|SessionId|AccessKeyId|AccessKeySecret|SecurityToken|Authorization|OssStsToken|StsToken|SignedUrl|DownloadUrl|UploadUrl|OssUrl)$/i.test(key)) throw new BusinessError('PROTOCOL_ERROR', 'Credential-bearing response requires a managed SDK operation');
    cloudPageResponse(child, depth + 1);
  }
}
function cloudAgentDirectoryRow(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BusinessError('PROTOCOL_ERROR','Invalid cloud Agent record');
  const raw = value as Record<string, unknown>, out: Record<string, unknown> = {};
  const scalar = (wire: string, field: string, type: 'string'|'boolean' = 'string', source = raw, target = out) => {
    const value = source[wire]; if (value == null) return;
    if (typeof value !== type) throw new BusinessError('PROTOCOL_ERROR','Invalid cloud Agent field');
    target[field] = value;
  };
  for (const field of ['AgentInstanceId','AgentPlatform','AgentProvider','AgentInstanceName','AvatarUrl','Description','Version','RuntimeId','RuntimeType','RegionId','OsType','AgentInstanceStatus','AgentImId','SimplePersonaType','SimpleModelType','CreateTime','ExpireTime']) scalar(field, field[0].toLowerCase() + field.slice(1));
  if (typeof raw.AgentInstanceId !== 'string' || !raw.AgentInstanceId.trim()) throw new BusinessError('PROTOCOL_ERROR','Missing cloud Agent instance identity');
  if (raw.AliUid != null) {if(typeof raw.AliUid!=='string'&&!(typeof raw.AliUid==='number'&&Number.isSafeInteger(raw.AliUid)))throw new BusinessError('PROTOCOL_ERROR','Invalid cloud account identity');out.aliUid=String(raw.AliUid);}
  scalar('ShowExpireTime','showExpireTime','boolean');
  for (const [wire, fields] of [['RuntimeResourceInfo',['ResourceId','ResourceStatus','FotaVersion','ResourceName','LocalDeviceName']],['DisplayInfo',['AvatarUrl','BackgroundImageUrl','BackgroundLogoImageUrl','BannerImageUrl']],['TemplateInfo',['TemplateId','TemplateName']]] as const) {
    if (raw[wire] == null) continue;
    const record = raw[wire]; if(!record||typeof record!=='object'||Array.isArray(record))throw new BusinessError('PROTOCOL_ERROR','Invalid nested cloud Agent record');
    const target: Record<string,unknown> = {};
    for(const field of fields)scalar(field,field[0].toLowerCase()+field.slice(1),'string',record as Record<string,unknown>,target);
    if (wire === 'RuntimeResourceInfo' && (record as Record<string,unknown>).OtaInfo != null) {
      const ota = (record as Record<string,unknown>).OtaInfo;if(!ota||typeof ota!=='object'||Array.isArray(ota))throw new BusinessError('PROTOCOL_ERROR','Invalid cloud OTA metadata');
      const projected:Record<string,unknown>={};scalar('Update','update','boolean',ota as Record<string,unknown>,projected);scalar('Description','description','string',ota as Record<string,unknown>,projected);target.otaInfo=projected;
    }
    out[wire[0].toLowerCase()+wire.slice(1)] = target;
  }
  // Properties and RuntimeConnectionInfo may carry connection/configuration
  // credentials. They have no fixed selector schema and never cross this API.
  return out;
}
`;

const responseWrappers = String.raw`
  async doAnonymousRPC(context: ExecutionContext, action: string, version: string, businessParams: Record<string, string> = {}): Promise<Record<string, unknown>> {
    return this.performAnonymousRPC(context, action, version, businessParams, false);
  }
  /** Preserves the real HTTP/POP envelope for reviewed native renderer actions. */
  async doAnonymousRPCResponse(context: ExecutionContext, action: string, version: string, businessParams: Record<string, string> = {}): Promise<{statusCode: number; body: Record<string, unknown>}> {
    return await this.performAnonymousRPC(context, action, version, businessParams, true) as {statusCode: number; body: Record<string, unknown>};
  }
`;
const boundedResponse = String.raw`
      let responseBody: string;
      if (!envelope) responseBody = await response.text();
      else {
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Missing cloud response stream');
        const chunks: Uint8Array[] = []; let size = 0;
        try {
          for (;;) {
            const next = await reader.read(); if (next.done) break;
            size += next.value.byteLength;
            if (size > 2 * 1024 * 1024) throw new Error('Cloud response exceeds the 2 MiB budget');
            chunks.push(next.value);
          }
        } catch (error) { await reader.cancel().catch(() => {}); throw error; }
        finally { reader.releaseLock(); }
        const bytes = new Uint8Array(size); let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        responseBody = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
        const body: unknown = JSON.parse(responseBody);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Cloud response must be an object');
        return {statusCode: response.status, body: body as Record<string, unknown>};
      }
`;

export const transforms = [
  {file: 'src/internal/service/cloud-resources.ts', changes: [
    {before: '/** Independent authenticated HTTP resources.', after: cloudRoutes + '\n/** Independent authenticated HTTP resources.'},
    {before: '  private pagination(req:', after: ownerCloudMethods + '\n  private pagination(req:'},
  ]},
  {file: 'src/manager/agent-manager.ts', changes: [
    {before: '  describeWyDrives(...args:', after: "  listCloudAgentInstances(...args: Parameters<CloudResources['listCloudAgentInstances']>) { return this.resources().listCloudAgentInstances(...args); }\n  describeWyDrives(...args:"},
    {before: '  describeWyDrives(...args:', after: "  callCloudAction(...args: Parameters<CloudResources['callCloudAction']>) { return this.resources().callCloudAction(...args); }\n  describeWyDrives(...args:"},
  ]},
  {file: 'src/model/business.ts', changes: [
    {before: "  'listAgentKnowledgeSpaces' | 'listKnowledgeFiles' | 'downloadKnowledgeFiles'>", after: "  'listCloudAgentInstances' | 'callCloudAction' | 'listAgentKnowledgeSpaces' | 'listKnowledgeFiles' | 'downloadKnowledgeFiles'>"},
  ]},
  {file: 'src/internal/integrate/cloudapi/anonymous-client.ts', changes: [
    {before: '  async doAnonymousRPC(\n', after: responseWrappers + '\n  private async performAnonymousRPC(\n'},
    {before: '    businessParams: Record<string, string> = {}\n', after: '    businessParams: Record<string, string> = {},\n    envelope = false\n'},
    {before: '    const url = new URL(endpoint);', after: `    const url = new URL(endpoint);
    if (envelope) {
      url.searchParams.set('Action', action); url.searchParams.set('Version', version);
      url.searchParams.set('Format', 'JSON'); url.searchParams.set('Timestamp', timestamp);
      url.searchParams.set('SignatureNonce', signatureNonce);
    }
    const wireParams = envelope ? businessParams : params;`},
    {before: '    const sortedKeys = Object.keys(params).sort();', after: '    const sortedKeys = Object.keys(wireParams).sort();'},
    {before: "        method: 'POST',", after: "        method: 'POST',\n        ...(envelope ? { redirect: 'error' as const } : {}),"},
    {before: "      encodeURIComponent(key) + '=' + encodeURIComponent(params[key])", after: "      encodeURIComponent(key) + '=' + encodeURIComponent(wireParams[key])"},
    {before: '      const responseBody = await response.text();', after: boundedResponse},
  ]},
];

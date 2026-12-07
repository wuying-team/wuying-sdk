import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeCloudPages } from './native-cloud-pages';
import { UNHANDLED } from './sdk-bridge';
import { CloudResources } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/cloud-resources';
import { AnonymousClient } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/integrate/cloudapi/anonymous-client';
import { AuthType } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/model/credential';
import type { ServiceContainer } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/container/container';
import { listAgentKitTemplates, getAgentTemplatePolicy, createAgentTemplate } from '../../.cache/shell/src/lib/agent-kit-api';
import { invoke } from '@tauri-apps/api/core';
import { listAgentInstances } from '../../.cache/shell/src/lib/agent-instances-api';
import { getPersonalDeductionSummary, getWuyingCreditStatistics, getWuyingCreditTrend, listPersonalPackageBills, listWuyingUsage } from '../../.cache/shell/src/lib/wuying-usage-service';
import { getBrowserAuthSession } from '../platform/auth';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));
vi.mock('../platform/auth', () => ({getBrowserAuthSession: vi.fn(() => ({isLoggedIn: true, authEpoch: 1, accountId: 'owner-account', isPersonal: false}))}));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.mocked(invoke).mockReset(); });
const logger = {info() {}, warn() {}, error() {}, debug() {}};
function fixture() {
  let closed = false;
  const controller = new AbortController(), calls: {url: URL; params: URLSearchParams}[] = [];
  const ready = vi.fn(async () => {});
  const http = vi.fn(async (url: string, request: RequestInit) => {
    calls.push({url: new URL(url), params: new URLSearchParams(request.body as string)});
    return Response.json({Data: [], TotalCount: 0});
  });
  vi.stubGlobal('fetch', http);
  const app = new AnonymousClient({endpoint: 'https://appstream-center.cn-shanghai.aliyuncs.com/', version: '2021-09-03', timeout: 1000, logger});
  const ecd = new AnonymousClient({endpoint: 'https://ecd.cn-shanghai.aliyuncs.com/', version: '2025-07-30', timeout: 1000, logger});
  const sales = vi.fn(() => new AnonymousClient({endpoint: 'https://ecd.cn-shanghai.aliyuncs.com/', version: '2020-10-02', timeout: 1000, logger}));
  const regional = vi.fn((region: string) => new AnonymousClient({endpoint: `https://ecd.${region}.aliyuncs.com/`, version: '2020-10-02', timeout: 1000, logger}));
  const container = {credential: () => ({type: () => AuthType.LoginToken, waitForReady: ready,
    getLoginToken: () => 'offline-owner-login', getSessionId: () => 'offline-owner-session', getLoginRegionId: () => 'cn-shanghai'}),
    config: () => ({clientId: () => 'offline-client'}), appstreamClient: () => app, skillMgmtClient: () => ecd,
    salesClient: sales, salesClientForRegion: regional} as unknown as ServiceContainer;
  const api = new CloudResources(container, () => { if (closed) throw new Error('closed'); });
  const lease = {authEpoch: 1, context: {signal: controller.signal}, agents: api} as unknown as ReturnType<(typeof import('./sdk-bridge'))['getSDKNativeAccess']>;
  const leaseFn = vi.fn(() => lease);
  const native = new NativeCloudPages({lease: leaseFn, checked: async (_lease, value) => { const result = await value; if (closed) throw new Error('retired'); return result; }});
  vi.mocked(invoke).mockImplementation((command, args) => native.invoke(command, args as Record<string, unknown>) as any);
  return {api, native, leaseFn, ready, http, calls, app, sales, regional, controller, close: () => {closed = true; controller.abort();}};
}

describe('unchanged renderer pages through SDK-owned cloud actions', () => {
  it('routes the original enterprise usage consumers to the exact read-only product/version with unchanged parameters', async () => {
    const s = fixture();
    const request = (index: number) => ({url: new URL(s.http.mock.calls[index][0]), params: new URLSearchParams(s.http.mock.calls[index][1].body as string)});
    s.http.mockResolvedValueOnce(Response.json({Data: {PointsConsumptionList: [{StatPeriod: 'RECENT_WEEK', PointsConsumption: 7}]}}));
    expect((await getWuyingCreditStatistics()).pointsConsumptionList.find(row => row.statPeriod === 'RECENT_WEEK')?.pointsConsumption).toBe(7);
    const start = new Date(2026, 10, 1, 3, 4, 5).getTime(), end = new Date(2026, 10, 2, 6, 7, 8).getTime();
    s.http.mockResolvedValueOnce(Response.json({Result: {Count: 1, Data: [{StatDate: '2026-11-01', PointsConsumption: 4}]}}));
    expect((await getWuyingCreditTrend({startTime: start, endTime: end})).data[0].pointsConsumption).toBe(4);
    for (const [index, action] of ['QueryAgentWyUserPointsConsumptionInfo', 'QueryAgentWyUserPointsConsumptionReportData'].entries()) {
      expect(request(index).url.hostname).toBe('appstream-center.cn-shanghai.aliyuncs.com');
      expect(Object.fromEntries(request(index).url.searchParams)).toMatchObject({Action: action, Version: '2021-09-03'});
      expect(Object.fromEntries(request(index).params)).toMatchObject({AgentPlatform: 'ENTERPRISE_AGENTIC_COMPUTER', AgentProvider: 'AgenticComputer', LoginToken: 'offline-owner-login', SessionId: 'offline-owner-session', LoginRegionId: 'cn-shanghai'});
      expect(s.http.mock.calls[index][1].redirect).toBe('error');
      expect(request(index).params.has('SessionToken')).toBe(false);
    }
    expect(Object.fromEntries(request(1).params)).toMatchObject({StartDate: '2026-11-01 03:04:05', EndDate: '2026-11-02 06:07:08', StatDateType: '1d'});
    s.http.mockResolvedValueOnce(Response.json({Data: {Deductions: [{RunId: 'fixture-run', UsedTime: 3}], TotalUsedTime: 3, TotalCount: 1}}));
    expect(await listWuyingUsage({startTime: start, endTime: end, pageNumber: 2, pageSize: 10})).toMatchObject({deductions: [{runId: 'fixture-run'}], totalCount: 1, pageNumber: 2});
    expect(s.sales).toHaveBeenCalledTimes(1);
    expect(s.regional).not.toHaveBeenCalled();
    expect(request(2).url.hostname).toBe('ecd.cn-shanghai.aliyuncs.com');
    expect(Object.fromEntries(request(2).url.searchParams)).toMatchObject({Action: 'AnonymousDescribeRunIdDeductions', Version: '2020-10-02'});
    expect(Object.fromEntries(request(2).params)).toMatchObject({StartTime: String(start), EndTime: String(end), PageNum: '2', PageSize: '10', UseWyIdFromSessionToken: 'true', LoginToken: 'offline-owner-login', SessionId: 'offline-owner-session'});
    expect(request(2).params.has('SessionToken')).toBe(false);
  });
  it('retains usage owner failures and refuses personal SessionToken-only billing or a Deduction write before network', async () => {
    const s = fixture();
    s.http.mockResolvedValueOnce(Response.json({Code: 'Owner.UsageDenied', Message: 'Fixture usage owner denied', RequestId: 'usage-request'}, {status: 403}));
    await expect(getWuyingCreditStatistics()).rejects.toThrow('WUYING_USAGE_REQUEST_FAILED: Fixture usage owner denied');
    expect(s.http).toHaveBeenCalledTimes(1);
    const start = Date.UTC(2026, 10, 1), end = start + 86_400_000;
    await expect(getPersonalDeductionSummary({startTime: start, endTime: end})).rejects.toMatchObject({code: 'UNSUPPORTED', message: 'SESSION_TOKEN_REQUIRED'});
    await expect(listPersonalPackageBills({resourceType: 'PersonalAIApiKey'})).rejects.toMatchObject({code: 'UNSUPPORTED', message: 'SESSION_TOKEN_REQUIRED'});
    await expect(s.api.callCloudAction({}, {action: 'Deduction'})).rejects.toMatchObject({code: 'UNSUPPORTED'});
    expect(s.http).toHaveBeenCalledTimes(1);
  });
  it('rejects real cross-origin 307/308 redirects before fixture credentials can be forwarded, preserving the old default', async () => {
    let received = 0, status = 307;
    const sink = createServer((request, response) => { received++; request.resume(); response.setHeader('Content-Type', 'application/json'); response.end('{}'); });
    const listen = (server: ReturnType<typeof createServer>) => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const close = (server: ReturnType<typeof createServer>) => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await listen(sink);
    const destination = `http://127.0.0.1:${(sink.address() as AddressInfo).port}/`;
    const redirect = createServer((request, response) => { request.resume(); response.writeHead(status, { Location: destination }); response.end(); });
    await listen(redirect);
    try {
      const client = new AnonymousClient({ endpoint: `http://127.0.0.1:${(redirect.address() as AddressInfo).port}/`, version: 'fixture', logger, timeout: 2000 });
      for (status of [307, 308]) {
        await expect(client.doAnonymousRPCResponse({}, 'FixtureAction', 'fixture', { LoginToken: 'fixture-only', SessionId: 'fixture-only' })).rejects.toThrow();
        expect(received).toBe(0);
      }
      await client.doAnonymousRPC({}, 'ExistingSDKDefault', 'fixture', { Fixture: 'non-secret' });
      expect(received).toBe(1);
    } finally { await close(redirect); await close(sink); }
  });
  it('executes original AgentKit filters and policy with real HTTP status, exact endpoint/version, and only actual login credentials', async () => {
    const s = fixture();
    expect(await listAgentKitTemplates({agentInstanceId: 'owner-instance', keyword: ' 测试 ', categories: ['OFFICE'], bound: true, pageNumber: 2})).toMatchObject({data: [], totalCount: 0});
    expect(s.calls[0].url.hostname).toBe('appstream-center.cn-shanghai.aliyuncs.com');
    expect(Object.fromEntries(s.calls[0].url.searchParams)).toMatchObject({Action: 'ListAgentTemplates', Version: '2021-09-03'});
    expect(Object.fromEntries(s.calls[0].params)).toMatchObject({AgentInstanceId: 'owner-instance', Keyword: '测试', 'Categories.1': 'OFFICE', Bound: 'true', PageNumber: '2', LoginToken: 'offline-owner-login', SessionId: 'offline-owner-session', LoginRegionId: 'cn-shanghai'});
    expect(s.calls[0].params.has('SessionToken')).toBe(false);
    s.http.mockResolvedValueOnce(Response.json({Data: {AllowCreate: true}}));
    await getAgentTemplatePolicy();
    expect(new URL(s.http.mock.calls[1][0]).searchParams.get('Action')).toBe('GetAgentTemplatePolicy');
    expect(s.leaseFn).toHaveBeenCalledTimes(2);
    expect(s.ready).toHaveBeenCalledTimes(2);
  });
  it('retains owner error envelopes and does not retry explicit UI writes or invent a created template', async () => {
    const s = fixture();
    s.http.mockResolvedValueOnce(Response.json({Code: 'Forbidden.TemplatePolicy', Message: 'Owner denied the test fixture', RequestId: 'owner-request'}, {status: 403}));
    await expect(createAgentTemplate({runtimeId: 'owner-runtime', name: 'test-only', description: 'test-only', templateCategory: 'OFFICE', version: 'template-v1'})).rejects.toMatchObject({statusCode: 403, code: 'Forbidden.TemplatePolicy', requestId: 'owner-request'});
    expect(s.http).toHaveBeenCalledTimes(1);
    const requestUrl = new URL(s.http.mock.calls[0][0]), requestParams = new URLSearchParams(s.http.mock.calls[0][1].body as string);
    expect(requestUrl.searchParams.get('Action')).toBe('CreateAgentTemplate');
    expect(requestUrl.searchParams.get('Version')).toBe('2021-09-03');
    expect(requestParams.get('Version')).toBe('template-v1');
    s.http.mockResolvedValueOnce(Response.json({Code: 'BUSINESS_DENIED', Message: 'No grant'}, {status: 200}));
    expect(await s.native.invoke('pop_proxy', {req: {action: 'ListCategories', token: '', params: {}}})).toEqual({statusCode: 200, body: {Code: 'BUSINESS_DENIED', Message: 'No grant'}});
  });
  it('routes SDK skill/knowledge/CDS/WyDrive pages by the original registry and requires the drive region', async () => {
    const s = fixture();
    for (const action of ['ListInstalledSkills', 'ListPersonalSkills', 'DescribeUserPdsDrives']) await s.api.callCloudAction({}, {action, params: {DesktopId: 'owner-desktop'}});
    await s.api.callCloudAction({}, {action: 'AnonymousListKnowledgeFiles', params: {KnowledgeSpaceId: 'owner-space'}});
    expect(s.calls.slice(0, 3).every(c => c.url.hostname === 'ecd.cn-shanghai.aliyuncs.com' && c.url.searchParams.get('Version') === '2025-07-30')).toBe(true);
    expect(s.calls[3].url.searchParams.get('Version')).toBe('2020-10-02');
    await s.api.callCloudAction({}, {action: 'DescribeMindCenterCloudDiskFiles', region: 'cn-beijing', params: {DriveId: 'owner-drive'}});
    expect(s.calls[4].url.hostname).toBe('ecd.cn-beijing.aliyuncs.com');
    expect(s.regional).toHaveBeenCalledWith('cn-beijing');
    await expect(s.api.callCloudAction({}, {action: 'DescribeWyDriveFiles', params: {WyDriveId: 'owner-drive'}})).rejects.toMatchObject({code: 'INVALID_ARGUMENT'});
    expect(s.http).toHaveBeenCalledTimes(5);
  });
  it('enforces explicit skill scope and keeps the special native flag off the cloud wire', async () => {
    const s = fixture();
    await s.api.callCloudAction({}, {action: 'ListInstalledSkills', params: {RequireExplicitDesktop: true, DesktopId: 'owner-desktop', SubAgentProvider: 'MindAgent'}});
    expect(s.calls[0].params.has('RequireExplicitDesktop')).toBe(false);
    expect(s.calls[0].params.get('DesktopId')).toBe('owner-desktop');
    for (const params of [{RequireExplicitDesktop: true}, {RequireExplicitDesktop: false, DesktopId: 'x'}]) await expect(s.api.callCloudAction({}, {action: 'ListInstalledSkills', params})).rejects.toMatchObject({code: 'INVALID_ARGUMENT'});
    await expect(s.api.callCloudAction({}, {action: 'SetSkillEnabled', params: {RequireExplicitDesktop: true, DesktopId: 'x'}})).rejects.toMatchObject({code: 'INVALID_ARGUMENT'});
    expect(s.http).toHaveBeenCalledTimes(1);
  });
  it('rejects sensitive actions, caller credentials, arbitrary endpoints, oversized and unsupported parameter shapes before network', async () => {
    const s = fixture();
    for (const action of ['GetDownloadUrl', 'StartWyDriveFileDownloadTasks', 'AnonymousStartKnowledgeFileDownloadTasks', 'GetAgentStorageOssToken', 'GetTempTicket', 'ConsumerUserGetExtToken', 'OsListMemories', 'ListSuiteListings', 'UnreviewedAction']) await expect(s.api.callCloudAction({}, {action})).rejects.toMatchObject({code: 'UNSUPPORTED'});
    for (const params of [{LoginToken: 'caller'}, {sessiontoken: 'caller'}, {Action: 'GetTempTicket'}, {Signature: 'caller'}, {Filter: 'x'.repeat(131073)}, {SkillIds: ['x']}]) await expect(s.api.callCloudAction({}, {action: 'ListSkills', params})).rejects.toMatchObject({code: 'INVALID_ARGUMENT'});
    await expect(s.api.callCloudAction({}, {action: 'DescribeWyDriveFiles', region: 'cn-beijing.evil.test', params: {WyDriveId: 'd'}})).rejects.toMatchObject({code: 'INVALID_ARGUMENT'});
    await expect(s.native.invoke('pop_proxy', {req: {action: 'ListSkills', token: 'caller'}})).rejects.toMatchObject({code: 'INVALID_ARGUMENT', outcome: 'not_started'});
    expect(await s.native.invoke('sense_tags_list')).toBe(UNHANDLED);
    expect(s.http).not.toHaveBeenCalled();
  });
  it('refuses generic credential-bearing, malformed or oversized responses and preserves old typed SDK error behavior', async () => {
    const s = fixture();
    s.http.mockResolvedValueOnce(Response.json({Data: {SessionToken: 'fixture-secret'}}));
    await expect(s.api.callCloudAction({}, {action: 'ListSkills'})).rejects.toMatchObject({code: 'PROTOCOL_ERROR'});
    s.http.mockResolvedValueOnce(Response.json(['not-an-object']));
    await expect(s.api.callCloudAction({}, {action: 'ListSkills'})).rejects.toThrow('object');
    s.http.mockResolvedValueOnce(Response.json({Data: 'x'.repeat(2 * 1024 * 1024)}));
    await expect(s.api.callCloudAction({}, {action: 'ListSkills'})).rejects.toThrow('2 MiB');
    s.http.mockResolvedValueOnce(Response.json({Code: 'OLD_ERROR', Message: 'Existing SDK contract'}));
    await expect(s.app.doAnonymousRPC({}, 'ExistingSDKAction', '2021-09-03')).rejects.toThrow('OLD_ERROR');
    expect(s.http).toHaveBeenCalledTimes(4);
  });
  it('retires an in-flight result with its original SDK lease and sends no request after close/cancel', async () => {
    const s = fixture(); let reply!: (value: Response) => void;
    s.http.mockImplementationOnce(() => new Promise(resolve => {reply = resolve;}));
    const task = s.native.invoke('pop_proxy', {req: {action: 'ListSkills', token: ''}});
    await vi.waitFor(() => expect(s.http).toHaveBeenCalledTimes(1));
    s.close(); reply(Response.json({Skills: []}));
    await expect(task).rejects.toThrow('closed');
    expect(s.leaseFn).toHaveBeenCalledTimes(1);
    await expect(s.api.callCloudAction({}, {action: 'ListSkills'})).rejects.toThrow('closed');
    expect(s.http).toHaveBeenCalledTimes(1);
  });
  it('runs the unchanged managed Agent selector with true pagination, filters and owner fields, omitting connection material', async () => {
    const s = fixture();
    s.http.mockResolvedValueOnce(Response.json({Count: 42, PageNumber: 2, PageSize: 1, NextToken: 'owner-cursor', Data: [{
      AgentInstanceId: 'cloud-instance-id', RuntimeId: 'cloud-runtime-id', RuntimeType: 'CloudDesktop', AgentProvider: 'AgenticComputer', AgentPlatform: 'ENTERPRISE_AGENTIC_COMPUTER', AgentInstanceStatus: 'Running', Version: 'owner-v1',
      RuntimeResourceInfo: {ResourceId: 'desktop-resource-id', ResourceStatus: 'Running', ResourceName: 'Owner desktop'},
      Properties: {SessionToken: 'fixture-hidden'}, RuntimeConnectionInfo: {ConnectionProperties: 'fixture-hidden'},
    }]}));
    const result = await listAgentInstances({runtimeTypeList: ['CloudDesktop'], agentProviderList: ['AgenticComputer'], pageNumber: 2, pageSize: 1, nextToken: 'request-cursor'});
    expect(result).toMatchObject({count: 42, pageNumber: 2, pageSize: 1, nextToken: 'owner-cursor', agentInstances: [{agentInstanceId: 'cloud-instance-id', runtimeId: 'cloud-runtime-id', agentProvider: 'AgenticComputer', agentInstanceStatus: 'Running', version: 'owner-v1', runtimeResourceInfo: {resourceId: 'desktop-resource-id', resourceName: 'Owner desktop'}}]});
    expect(result.agentInstances[0]).not.toHaveProperty('properties'); expect(result.agentInstances[0]).not.toHaveProperty('runtimeConnectionInfo');
    const url = new URL(s.http.mock.calls[0][0]), params = new URLSearchParams(s.http.mock.calls[0][1].body as string);
    expect(url.searchParams.get('Action')).toBe('ListAgentInstances');
    expect(Object.fromEntries(params)).toMatchObject({'RuntimeTypeList.1': 'CloudDesktop', 'AgentProviderList.1': 'AgenticComputer', PageNumber: '2', PageSize: '1', NextToken: 'request-cursor'});
    expect(params.has('SessionToken')).toBe(false);
    await expect(s.api.callCloudAction({}, {action: 'ListAgentInstances'})).rejects.toMatchObject({code: 'UNSUPPORTED'});
    await expect(s.api.listCloudAgentInstances({}, {pageSize: 501})).rejects.toMatchObject({code: 'INVALID_ARGUMENT'});
    s.http.mockResolvedValueOnce(Response.json({Count: 0, Data: [{AgentInstanceId: 'owner'}]}));
    await expect(s.api.listCloudAgentInstances({})).rejects.toMatchObject({code: 'PROTOCOL_ERROR'});
    s.http.mockResolvedValueOnce(Response.json({Data: []}));
    await expect(s.api.listCloudAgentInstances({})).rejects.toMatchObject({code: 'PROTOCOL_ERROR'});
  });
  it('projects a real edition-bound personal drive and keeps absent, initializing and malformed owner results distinct', async () => {
    const s = fixture();
    s.http.mockResolvedValueOnce(Response.json({TotalSize: '999999999999', UsedSize: '0', SelectiveKnowledge: true, WyDrives: [{WyDriveId: 'owner-drive', RegionId: 'cn-beijing', Status: 'valid', Name: 'Owner drive', ProductType: 'AIStorage'}]}));
    expect(await s.native.invoke('wydrive_get_drive')).toEqual({session: {accountId: 'owner-account', authEpoch: 1, isPersonal: false}, productType: 'AIStorage', wyDriveId: 'owner-drive', regionId: 'cn-beijing', status: 'valid', name: 'Owner drive', totalSize: '999999999999', usedSize: '0', selectiveKnowledge: true});
    const params = new URLSearchParams(s.http.mock.calls[0][1].body as string);
    expect(Object.fromEntries(params)).toMatchObject({ClientId: 'agent-shell', ProductType: 'AIStorage', WyDriveType: 'personal', WyDriveOwnerType: 'person'});
    expect(params.get('Uuid')).toBe(await s.native.invoke('get_installation_id'));
    s.http.mockResolvedValueOnce(Response.json({WyDrives: []}));
    expect(await s.native.invoke('wydrive_get_drive')).toBeNull();
    s.http.mockResolvedValueOnce(Response.json({}));
    await expect(s.native.invoke('wydrive_get_drive')).rejects.toMatchObject({code: 'PROTOCOL_ERROR'});
    vi.mocked(getBrowserAuthSession).mockReturnValueOnce({isLoggedIn: true, authEpoch: 1, accountId: 'owner-account', isPersonal: true} as any);
    s.http.mockResolvedValueOnce(Response.json({WyDrives: [{WyDriveId: 'owner-drive', RegionId: 'cn-beijing', Status: 'INIT'}]}));
    expect(await s.native.invoke('wydrive_get_drive')).toBeNull();
    vi.mocked(getBrowserAuthSession).mockReturnValueOnce({isLoggedIn: true, authEpoch: 2, accountId: 'new-account', isPersonal: false} as any);
    await expect(s.native.invoke('wydrive_get_drive')).rejects.toMatchObject({code: 'UNAUTHENTICATED'});
    expect(s.http).toHaveBeenCalledTimes(4);
  });
  it('separates browser physical identity from the explicitly authorized Gateway desktop fallback', async () => {
    const s = fixture();
    expect(await s.native.invoke('cds_is_physical_cloud_desktop')).toBe(false);
    expect(await s.native.invoke('detect_cloud_agent_instance_id')).toEqual({source: 'none', value: null, is_cloud_desktop: false});
    expect(await s.native.invoke('detect_desktop_id')).toEqual({source: 'none', value: null, is_cloud_desktop: false});
    const native = new NativeCloudPages({lease: s.leaseFn, checked: async (_lease, task) => task, desktopId: async () => 'authorized-desktop'});
    expect(await native.invoke('detect_desktop_id')).toEqual({source: 'gateway', value: 'authorized-desktop', is_cloud_desktop: false});
    expect(s.http).not.toHaveBeenCalled();
  });
  it.each(['Success', 'success', ' sUcCeSs ', ' 200 ', ''])('accepts native managed success code %j without changing generic POP parsing', async code => {
    const s = fixture();
    s.http.mockResolvedValueOnce(Response.json({Code: code, Count: 1, Data: [{AgentInstanceId: 'owner-instance', AgentInstanceStatus: 'Running'}]}));
    expect(await s.api.listCloudAgentInstances({})).toMatchObject({count: 1, agentInstances: [{agentInstanceId: 'owner-instance', agentInstanceStatus: 'Running'}]});
    s.http.mockResolvedValueOnce(Response.json({code, WyDrives: [{WyDriveId: 'owner-drive', RegionId: 'cn-beijing', ProductType: 'AIStorage', Status: 'valid'}]}, {status: 201}));
    expect(await s.native.invoke('wydrive_get_drive')).toMatchObject({wyDriveId: 'owner-drive', status: 'valid'});
    // Generic API responses keep exact casing/spacing for the unchanged UI parser.
    s.http.mockResolvedValueOnce(Response.json({Code: code, Categories: []}));
    expect(await s.api.callCloudAction({}, {action: 'ListCategories'})).toMatchObject({body: {Code: code}});
  });
  it.each(['AccessDenied', 200, {unexpected: 'success'}])('rejects managed owner failure or malformed code %j even with valid DTOs', async code => {
    const s = fixture(), error = typeof code === 'string' ? 'BUSINESS_REJECTED' : 'PROTOCOL_ERROR';
    s.http.mockResolvedValueOnce(Response.json({Code: code, Count: 1, Data: [{AgentInstanceId: 'owner-instance'}]}));
    await expect(s.api.listCloudAgentInstances({})).rejects.toMatchObject({code: error});
    s.http.mockResolvedValueOnce(Response.json({Code: code, WyDrives: [{WyDriveId: 'owner-drive', RegionId: 'cn-beijing'}]}));
    await expect(s.native.invoke('wydrive_get_drive')).rejects.toMatchObject({code: error});
  });
  it('rejects failed managed HTTP status even when the body declares success', async () => {
    const s = fixture();
    s.http.mockResolvedValueOnce(Response.json({Code: 'Success', Count: 0, Data: []}, {status: 403}));
    await expect(s.api.listCloudAgentInstances({})).rejects.toMatchObject({code: 'BUSINESS_REJECTED'});
    s.http.mockResolvedValueOnce(Response.json({Code: 'Success', WyDrives: []}, {status: 403}));
    await expect(s.native.invoke('wydrive_get_drive')).rejects.toMatchObject({code: 'BUSINESS_REJECTED'});
  });
});

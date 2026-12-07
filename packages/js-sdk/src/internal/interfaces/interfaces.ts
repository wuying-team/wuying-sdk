import { Config, Logger } from '../../config/config';
import { Credential, ExecutionContext } from '../../model/credential';
import type { RuntimeInstance as Agent } from '../model/runtime-instance';
import { SkillInfo, SkillItem, InstalledSkill, SkillCategory, OperationTask, SkillTag, ListAgentAuthedSkillsResult, EntInstallSkillsResult, EntUninstallSkillsResult, UninstallSkillInfo } from '../../model/skill';
import { CreditPackageAgent, CreditUsageInfo, DescribeCreditUsageInfoRequest } from '../../model/credit';
import { DesktopList } from '../../model/desktop';
import type { GenerateSceneKeyResponse } from '../../model/scene';
import { DescribeUserResourceFeaturesResponse } from '../integrate/cloudapi/desktop-api';
import { AnonymousClient } from '../integrate/cloudapi/anonymous-client';
import { AgentRoutes } from '../router/agent_routes';
import { StreamRoutes } from '../router/stream_routes';
import { DesktopRoutes } from '../router/desktop_routes';
import { AspService } from '../service/asp-service';
export interface Container {
    config(): Config;
    credential(): Credential;
    appstreamClient(): AnonymousClient;
    skillMgmtClient(): AnonymousClient;
    salesClient(): AnonymousClient;
    salesClientForRegion(regionId: string): AnonymousClient;
    agentRoutes(): AgentRoutes;
    agentService(): AgentService;
    skillRouter(): SkillRouter;
    skillService(): SkillService;
    creditRouter(): CreditRouter;
    creditService(): CreditService;
    desktopRouter(): DesktopRouter;
    desktopService(): DesktopService;
    streamRoutes(): StreamRoutes;
    aspService(): AspService;
    webSdkClient(): import('../integrate/websdk/client').WebSdkClient;
    close(): Promise<void>;
}
export interface AgentService {
    getAgentList(context: ExecutionContext, pageNum: number, pageSize: number, agentPlatform?: string): Promise<{
        agents: Agent[];
        totalCount: number;
    }>;
    getAgentStatus(context: ExecutionContext, agentId: string): Promise<Agent>;
}
export interface SkillRouter {
    getSkill(ctx: ExecutionContext, skillID: string, skillChannel: string): Promise<SkillInfo>;
    listSkills(ctx: ExecutionContext, skillIDs: string[], supplierType: string, skillChannel: string, categoryId: string, filter: string, pageSize: number, pageNumber: number): Promise<SkillItem[]>;
    listInstalledSkills(ctx: ExecutionContext, desktopID: string, categoryID: string, skillName: string, subAgentProvider?: string): Promise<InstalledSkill[]>;
    listCategories(ctx: ExecutionContext): Promise<SkillCategory[]>;
    setSkillEnabled(ctx: ExecutionContext, desktopID: string, skillNames: string[], enabled: boolean, subAgentProvider?: string): Promise<string[]>;
    getOperationTask(ctx: ExecutionContext, taskID: string): Promise<OperationTask>;
    batchGetOperationTask(ctx: ExecutionContext, taskIDs: string[]): Promise<OperationTask[]>;
    listAgentAuthedSkills(ctx: ExecutionContext, identityId: string, agentPlatform: string, agentProvider: string, subAgentProvider?: string): Promise<ListAgentAuthedSkillsResult>;
    entInstallSkills(ctx: ExecutionContext, identityId: string, skillIds: string[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<EntInstallSkillsResult>;
    entUninstallSkills(ctx: ExecutionContext, identityId: string, skillInfos: UninstallSkillInfo[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<EntUninstallSkillsResult>;
}
export interface SkillService {
    getSkill(ctx: ExecutionContext, skillID: string, skillChannel: string): Promise<SkillInfo>;
    listSkills(ctx: ExecutionContext, skillIDs: string[], supplierType: string, skillChannel: string, categoryId: string, filter: string, pageSize: number, pageNumber: number): Promise<SkillItem[]>;
    listInstalledSkills(ctx: ExecutionContext, desktopID: string, categoryID: string, skillName: string, subAgentProvider?: string): Promise<InstalledSkill[]>;
    listCategories(ctx: ExecutionContext): Promise<SkillCategory[]>;
    setSkillEnabled(ctx: ExecutionContext, desktopID: string, skillNames: string[], enabled: boolean, subAgentProvider?: string): Promise<string[]>;
    setSkillEnabledAndWait(ctx: ExecutionContext, desktopID: string, skillNames: string[], enabled: boolean, subAgentProvider?: string): Promise<OperationTask[]>;
    getOperationTask(ctx: ExecutionContext, taskID: string): Promise<OperationTask>;
    batchGetOperationTask(ctx: ExecutionContext, taskIDs: string[]): Promise<OperationTask[]>;
    listAgentAuthedSkills(ctx: ExecutionContext, identityId: string, agentPlatform: string, agentProvider: string, subAgentProvider?: string): Promise<ListAgentAuthedSkillsResult>;
    entInstallSkills(ctx: ExecutionContext, identityId: string, skillIds: string[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<EntInstallSkillsResult>;
    entInstallSkillsAndWait(ctx: ExecutionContext, identityId: string, skillIds: string[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<OperationTask[]>;
    entUninstallSkills(ctx: ExecutionContext, identityId: string, skillInfos: UninstallSkillInfo[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<EntUninstallSkillsResult>;
    entUninstallSkillsAndWait(ctx: ExecutionContext, identityId: string, skillInfos: UninstallSkillInfo[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<OperationTask[]>;
    close(): void;
}
export interface CreditRouter {
    describeCreditPackageAgents(ctx: ExecutionContext, agentType: string, agentIds: string[], fillAgent: boolean): Promise<CreditPackageAgent[]>;
    describeCreditUsageInfo(ctx: ExecutionContext, req: DescribeCreditUsageInfoRequest): Promise<CreditUsageInfo>;
}
export interface CreditService {
    describeCreditPackageAgents(ctx: ExecutionContext, agentType: string, agentIds: string[], fillAgent: boolean): Promise<CreditPackageAgent[]>;
    describeCreditUsageInfo(ctx: ExecutionContext, req: DescribeCreditUsageInfoRequest): Promise<CreditUsageInfo>;
}
export interface DesktopRouter {
    generateSceneKey(ctx: ExecutionContext, desktopId: string, regionId: string, scene: string): Promise<GenerateSceneKeyResponse>;
    describeDesktops(ctx: ExecutionContext, desktopIds: string[], queryFotaUpdate: boolean, protocolType: string, maxResults: number, nextToken: string, regionId?: string): Promise<DesktopList>;
    approveFotaUpdate(ctx: ExecutionContext, desktopId: string, appVersion: string, uuid: string, targetStatus: string, regionId?: string): Promise<void>;
    generateSceneUrl(ctx: ExecutionContext, desktopId: string, regionId?: string, scene?: string, clientOS?: string, clientType?: string, uuid?: string): Promise<{
        requestId: string;
        url: string;
        expireTime: string;
    }>;
    describeUserResourceFeatures(ctx: ExecutionContext, desktopId: string, regionId?: string): Promise<DescribeUserResourceFeaturesResponse>;
}
export interface DesktopService {
    generateSceneKey(ctx: ExecutionContext, desktopId: string, regionId: string, scene: string): Promise<GenerateSceneKeyResponse>;
    describeDesktops(ctx: ExecutionContext, desktopIds: string[], queryFotaUpdate: boolean, protocolType: string, maxResults: number, nextToken: string, regionId?: string): Promise<DesktopList>;
    approveFotaUpdate(ctx: ExecutionContext, desktopId: string, appVersion: string, uuid: string, targetStatus: string, regionId?: string): Promise<void>;
    generateSceneUrl(ctx: ExecutionContext, desktopId: string, regionId?: string, scene?: string, clientOS?: string, clientType?: string, uuid?: string): Promise<{
        requestId: string;
        url: string;
        expireTime: string;
    }>;
    describeUserResourceFeatures(ctx: ExecutionContext, desktopId: string, regionId?: string): Promise<DescribeUserResourceFeaturesResponse>;
}

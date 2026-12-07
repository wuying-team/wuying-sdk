import type {AgentOnlineStatus, AgentStatus, RuntimeResourceInfo, AgentFotaUpdate} from '../../model/agent';
// Cloud transport payload, independent of the public Agent domain model.
export interface RuntimeInstance {
    onlineStatus?: AgentOnlineStatus;
    id: string;
    name: string;
    type: string;
    status: AgentStatus;
    imId: string;
    avatarUrl: string;
    description: string;
    runtimeId: string;
    runtimeType: string;
    regionId: string;
    osType: string;
    sessionId?: string;
    metadata?: Record<string, string>;
    createdAt?: Date;
    simplePersonaType?: string;
    simpleModelType?: string;
    agentPlatform?: string;
    runtimeResourceInfo?: RuntimeResourceInfo;
    fotaUpdate?: AgentFotaUpdate;
    [key: string]: unknown;
}

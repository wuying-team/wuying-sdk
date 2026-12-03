/** Cloud control-plane online state, not an IM presence subscription. */
export enum AgentOnlineStatus {
    Online = 'online',
    Offline = 'offline'
}
export enum AgentStatus {
    Ready = 'ready',
    Building = 'building',
    Error = 'error',
    Unknown = 'unknown'
}
export enum AgentPlatform {
    /** 企业版 */
    ENTERPRISE = 'ENTERPRISE',
    /** JVS 企业版 */
    ENTERPRISE_JVS = 'ENTERPRISE_JVS'
}
export interface RuntimeResourceInfo {
    /** 资源 ID（桌面 ID） */
    resourceId: string;
    /** 资源状态 */
    resourceStatus: string;
    /** 资源名称 */
    resourceName: string;
    /** 本地设备名称 */
    localDeviceName: string;
}
export interface AgentFotaUpdate {
    /**
     * 可升级的目标 FOTA 版本（来自 POP DescribeDesktops 的 NewDcdVersion）
     */
    newFotaVersion: string;
    /**
     * 当前 FOTA 版本（来自 POP DescribeDesktops 的 CurrentAppVersion）
     */
    currentFotaVersion: string;
}

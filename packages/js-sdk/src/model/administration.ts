/** ECD CreateDesktops; omitted resource fields select the default 4c8g Windows Server 2025 template. */
export interface CreateDesktopsRequest {
    regionId?: string;
    officeSiteId?: string;
    bundleId?: string;
    policyGroupId?: string;
    desktopName?: string;
    amount?: number;
    endUserIds?: string[];
    userAssignMode?: 'ALL' | 'PER_USER';
    chargeType?: 'PostPaid' | 'PrePaid';
    period?: number;
    periodUnit?: 'Month' | 'Year';
    autoPay?: boolean;
    autoRenew?: boolean;
}
/** Acceptance/order result; does not prove that desktops are ready or paid. */
export interface CreateDesktopsResponse {
    desktopIds: string[];
    orderId: string;
    requestId: string;
    /** True only after wait has verified all requested desktops as Running or Stopped. */
    ready?: boolean;
}
export interface DesktopCreateOptions { wait?: boolean; pollIntervalMs?: number; }
export interface WaitDesktopsRequest { regionId: string; desktopIds: string[]; pollIntervalMs?: number; }
export interface WaitDesktopsResponse { desktopIds: string[]; ready: true; }

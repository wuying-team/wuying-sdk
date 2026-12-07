/** Explicit desktop IDs only; no implicit all-resources or group operations. */
export interface DesktopOperationRequest {
  regionId: string;
  desktopIds: string[];
  /** User-mode idempotency token, ASCII 1..64; defaults to one UUID per call. Unsupported for administrators. */
  clientToken?: string;
  /** Administrator stop only. Omitted values retain service billing defaults. */
  stoppedMode?: 'StopCharging' | 'KeepCharging';
  /** Stop/reboot only; explicit false is transmitted. */
  osUpdate?: boolean;
  /** Reset only: required for user mode; administrator omission preserves service defaults. Reinitializes the system disk. */
  imageId?: string;
  /** Reset only; explicitly replaces the data disk when supported by the image/service. */
  operateType?: 'replace';
}
export interface DesktopOperationItem { desktopId: string; code: string; accepted: boolean; }
/** Request acceptance, never proof of the resource's terminal state. */
export interface DesktopOperationResponse { requestId: string; results?: DesktopOperationItem[]; }

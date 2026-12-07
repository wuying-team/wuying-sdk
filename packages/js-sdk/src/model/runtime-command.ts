import type { BusinessError } from '../internal/service/business/common';

export interface RunCommandRequest {
  regionId: string;
  desktopIds: string[];
  type: string;
  commandContent: string;
  contentEncoding?: 'PlainText' | 'Base64';
  /** Remote execution limit in seconds; omission preserves the service default. */
  timeoutSeconds?: number;
  endUserId?: string;
  commandRole?: string;
  pollIntervalMs?: number;
}
export interface SubscribeCommandRequest {
  regionId: string;
  desktopIds: string[];
  invokeId: string;
  pollIntervalMs?: number;
}
export interface RuntimeCommandReceipt { regionId: string; desktopIds: string[]; invokeId: string; requestId: string; }
export interface CommandDesktopResult {
  desktopId: string;
  status: string;
  terminal: boolean;
  success: boolean;
  /** Complete output snapshot, not an appendable delta. */
  output: string;
  outputTruncated: boolean;
  dropped: number;
  /** Decimal int64 string; absent when the service did not supply an exit code. */
  exitCode?: string;
  errorCode?: string;
  errorInfo?: string;
  errorInfoTruncated?: boolean;
}
export type RuntimeCommandEvent =
  | { kind: 'accepted'; receipt: RuntimeCommandReceipt }
  | { kind: 'desktop'; receipt: RuntimeCommandReceipt; result: CommandDesktopResult }
  | { kind: 'completed'; receipt: RuntimeCommandReceipt; results: CommandDesktopResult[]; allSucceeded: boolean };
export interface RuntimeCommandListener {
  onEvent(event: RuntimeCommandEvent): void;
  onError(error: BusinessError): void;
}
/** Unsubscribe releases local observation only; it never stops the remote command. */
export interface RuntimeCommandSubscription { receipt: RuntimeCommandReceipt; unsubscribe(): void; }

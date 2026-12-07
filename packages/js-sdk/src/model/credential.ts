/**
 * 凭证类型定义
 * 对应 Go 版本: model/credential.go
 */

export enum AuthType {
  AuthCode = 1,
  LoginToken = 2,
}

/** 两种入口共享用户登录态及相同的业务访问权限。 */
export function isUserLoginAuth(type: AuthType): boolean {
  return type === AuthType.AuthCode || type === AuthType.LoginToken;
}

export enum PermissionLevel {
  User = 2,
}

export interface Credential {
  type(): AuthType;
  permissionLevel(): PermissionLevel;
  signRequest(req: Request): Promise<void>;
  isExpired(): boolean;
  refresh(context: ExecutionContext): Promise<void>;
  waitForReady?(context: ExecutionContext): Promise<void>;
  getLoginToken?(): string;
  getSessionId?(): string;
  getEndUserId?(): string;
  getLoginRegionId?(): string;
}

export interface ExecutionContext {
  signal?: AbortSignal;
  traceId?: string;
  timeout?: number;
}

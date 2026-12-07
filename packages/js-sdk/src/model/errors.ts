/**
 * SDK 错误类型定义
 * 对应 Go 版本: model/errors.go
 */

export enum ErrorCode {
  NetworkError = 'NETWORK_ERROR',
  Timeout = 'TIMEOUT',
  AuthError = 'AUTH_ERROR',
  PermissionError = 'PERMISSION_ERROR',
  BusinessError = 'BUSINESS_ERROR',
  RateLimitError = 'RATE_LIMIT_ERROR',
  ServerError = 'SERVER_ERROR',
  APIError = 'API_ERROR',
  // IM related errors
  ErrCodeNotInitialized = 'NOT_INITIALIZED',
  ErrCodeInvalidParameter = 'INVALID_PARAMETER',
  ErrCodeIMNotReady = 'IM_NOT_READY',
  ErrCodePermissionDenied = 'PERMISSION_DENIED',
  ErrCodeSessionNotFound = 'SESSION_NOT_FOUND',
  ErrCodeIMInitFailed = 'IM_INIT_FAILED',
}

export class SDKError extends Error {
  public code: ErrorCode;
  public cause?: Error;

  constructor(message: string, code: ErrorCode, cause?: Error) {
    super(message);
    this.name = 'SDKError';
    this.code = code;
    this.cause = cause;
  }
}

export class NetworkError extends SDKError {
  constructor(message: string, cause?: Error) {
    super(message, ErrorCode.NetworkError, cause);
    this.name = 'NetworkError';
  }
}

export class TimeoutError extends SDKError {
  constructor(message: string, cause?: Error) {
    super(message, ErrorCode.Timeout, cause);
    this.name = 'TimeoutError';
  }
}

export class AuthError extends SDKError {
  constructor(message: string, cause?: Error) {
    super(message, ErrorCode.AuthError, cause);
    this.name = 'AuthError';
  }
}

export class PermissionError extends SDKError {
  constructor(message: string, cause?: Error) {
    super(message, ErrorCode.PermissionError, cause);
    this.name = 'PermissionError';
  }
}

export class BusinessError extends SDKError {
  public businessCode?: string;

  constructor(message: string, businessCode?: string, cause?: Error) {
    super(message, ErrorCode.BusinessError, cause);
    this.name = 'BusinessError';
    this.businessCode = businessCode;
  }
}

export class RateLimitError extends SDKError {
  constructor(message: string, cause?: Error) {
    super(message, ErrorCode.RateLimitError, cause);
    this.name = 'RateLimitError';
  }
}

export class ServerError extends SDKError {
  constructor(message: string, cause?: Error) {
    super(message, ErrorCode.ServerError, cause);
    this.name = 'ServerError';
  }
}

export class APIError extends SDKError {
  public statusCode: number;
  public rawBody: string;
  public requestId?: string;

  constructor(message: string, statusCode: number, rawBody: string, requestId?: string) {
    super(message, ErrorCode.APIError);
    this.name = 'APIError';
    this.statusCode = statusCode;
    this.rawBody = rawBody;
    this.requestId = requestId;
  }
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof NetworkError) return true;
  if (error instanceof TimeoutError) return true;
  if (error instanceof RateLimitError) return true;
  if (error instanceof ServerError) return true;
  return false;
}

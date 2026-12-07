/**
 * 错误分类器
 * 对应 Go 版本: internal/service/error_handler.go
 */

import {
  SDKError,
  NetworkError,
  TimeoutError,
  AuthError,
  PermissionError,
  BusinessError,
  RateLimitError,
  ServerError,
  APIError,
  ErrorCode,
  isRetryable as checkRetryable,
} from '../../model/errors';

export class ErrorHandler {
  static classify(error: unknown, operation: string = ''): SDKError {
    if (error == null) {
      return new SDKError('unknown error', ErrorCode.APIError);
    }

    // 检查是否为 APIError
    if (error instanceof APIError) {
      return this.classifyAPIError(error, operation);
    }

    // 检查是否为其他 SDKError 类型
    if (error instanceof SDKError) {
      return error;
    }

    // 检查网络错误
    if (error instanceof Error) {
      if (error.name === 'AbortError' || error.message.includes('timeout')) {
        return new TimeoutError(
          operation ? `${operation}: request timed out` : 'request timed out',
          error
        );
      }

      if (
        error.message.includes('fetch') ||
        error.message.includes('network') ||
        error.message.includes('ECONNREFUSED') ||
        error.message.includes('ENOTFOUND')
      ) {
        return new NetworkError(
          operation ? `${operation}: network error` : 'network error',
          error
        );
      }

      return new SDKError(
        operation ? `${operation}: ${error.message}` : error.message,
        ErrorCode.APIError,
        error
      );
    }

    return new SDKError(
      operation ? `${operation}: ${String(error)}` : String(error),
      ErrorCode.APIError
    );
  }

  private static classifyAPIError(apiError: APIError, operation: string): SDKError {
    switch (true) {
      case apiError.statusCode === 401 || apiError.statusCode === 403:
        return new AuthError(
          operation ? `${operation}: ${apiError.message}` : apiError.message
        );

      case apiError.statusCode === 429:
        return new RateLimitError(
          operation ? `${operation}: ${apiError.message}` : apiError.message
        );

      case apiError.statusCode >= 500:
        return new ServerError(
          operation ? `${operation}: ${apiError.message}` : apiError.message
        );

      default:
        return new BusinessError(
          operation ? `${operation}: ${apiError.message}` : apiError.message,
          apiError.requestId
        );
    }
  }

  static isRetryable(error: unknown): boolean {
    return checkRetryable(error);
  }
}

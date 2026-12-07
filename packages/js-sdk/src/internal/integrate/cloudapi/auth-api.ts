/**
 * 认证相关 API
 * 对应 Go 版本: internal/integrate/cloudapi/auth_api.go
 */

import { AnonymousClient } from './anonymous-client';
import { CloudClient } from './client';
import { ExecutionContext } from '../../../model/credential';
import {
  GetStsTokenResponse,
  RefreshLoginTokenResponse,
  ConsumerUserGetExtTokenResponse,
} from './types';

const AUTH_API_VERSION = '2021-02-20';
const GET_AUTH_CODE_VERSION = '2021-02-18';

export interface GetAuthCodeParams {
  endUserId?: string;
  externalUserId?: string;
  policy?: string;
  autoCreateUser?: boolean;
  tokenType?: string;
}

export interface GetAuthCodeResponse {
  authCode: string;
  requestId: string;
}

/**
 * 使用 AK/SK 调用 GetAuthCode API 获取 AuthCode
 * 对应 Go 版本: auth_api.go:16-46
 */
export async function getAuthCode(
  client: CloudClient,
  context: ExecutionContext,
  params: GetAuthCodeParams
): Promise<GetAuthCodeResponse> {
  const businessParams: Record<string, string> = {};

  if (params.endUserId) businessParams['EndUserId'] = params.endUserId;
  if (params.externalUserId) businessParams['ExternalUserId'] = params.externalUserId;
  if (params.policy) businessParams['Policy'] = params.policy;
  if (params.autoCreateUser) businessParams['AutoCreateUser'] = 'true';
  if (params.tokenType) businessParams['TokenType'] = params.tokenType;

  const response = await client.doRPC(
    context,
    'GetAuthCode',
    GET_AUTH_CODE_VERSION,
    businessParams
  );

  const authModel = response.AuthModel as Record<string, unknown> | undefined;
  if (!authModel || typeof authModel.AuthCode !== 'string' || !authModel.AuthCode.trim()) {
    throw new Error('GetAuthCode: empty AuthCode in response');
  }

  return {
    authCode: authModel.AuthCode as string,
    requestId: response.RequestId as string,
  };
}

export interface GetStsTokenParams {
  authCode: string;
  clientId?: string;
  clientOS?: string;
  clientVersion?: string;
  clientIp?: string;
  uuid?: string;
}

export interface RefreshLoginTokenParams {
  clientId: string;
  sessionId: string;
  endUserId: string;
  loginToken: string;
  officeSiteId?: string;
  loginIdentifier?: string;
  clientType?: string;
  uuid?: string;
  profileRegion?: string;
}

export interface ConsumerUserGetExtTokenParams {
  sessionId: string;
  loginToken: string;
  /** Region belonging to the login credential, not the target desktop. */
  loginRegionId?: string;
  uuid?: string;
  clientId?: string;
  clientType?: string;
  platformId?: number;
}

export async function getStsToken(
  client: AnonymousClient,
  context: ExecutionContext,
  params: GetStsTokenParams
): Promise<GetStsTokenResponse> {
  if (!params.authCode) {
    throw new Error('appstream: GetStsToken: AuthCode is required');
  }

  const businessParams: Record<string, string> = {
    AuthCode: params.authCode,
  };

  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.clientOS) businessParams['ClientOS'] = params.clientOS;
  if (params.clientVersion) businessParams['ClientVersion'] = params.clientVersion;
  if (params.clientIp) businessParams['ClientIp'] = params.clientIp;
  if (params.uuid) businessParams['Uuid'] = params.uuid;

  const response = await client.doAnonymousRPC(
    context,
    'GetStsToken',
    AUTH_API_VERSION,
    businessParams
  );

  // Go 版本中响应是嵌套在 StsTokenModel 中的
  const stsTokenModel = response.StsTokenModel as Record<string, unknown> | undefined;
  if (!stsTokenModel) {
    throw new Error('GetStsToken: empty StsTokenModel in response');
  }

  // Go 版本只返回 sessionId, endUserId, loginToken
  // expiresAt 由调用方使用配置的默认值计算
  return {
    sessionId: stsTokenModel.SessionId as string,
    endUserId: stsTokenModel.EndUserId as string,
    loginToken: stsTokenModel.LoginToken as string,
    requestId: response.RequestId as string,
  };
}

export async function refreshLoginToken(
  client: AnonymousClient,
  context: ExecutionContext,
  params: RefreshLoginTokenParams
): Promise<RefreshLoginTokenResponse> {
  if (!params.clientId) {
    throw new Error('appstream: RefreshLoginToken: ClientId is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: RefreshLoginToken: SessionId is required');
  }
  if (!params.endUserId) {
    throw new Error('appstream: RefreshLoginToken: EndUserId is required');
  }
  if (!params.loginToken) {
    throw new Error('appstream: RefreshLoginToken: LoginToken is required');
  }

  const businessParams: Record<string, string> = {
    ClientId: params.clientId,
    SessionId: params.sessionId,
    EndUserId: params.endUserId,
    LoginToken: params.loginToken,
  };

  if (params.officeSiteId) businessParams['OfficeSiteId'] = params.officeSiteId;
  if (params.loginIdentifier) businessParams['LoginIdentifier'] = params.loginIdentifier;
  if (params.clientType) businessParams['ClientType'] = params.clientType;
  if (params.uuid) businessParams['Uuid'] = params.uuid;
  if (params.profileRegion) businessParams['ProfileRegion'] = params.profileRegion;

  const response = await client.doAnonymousRPC(
    context,
    'RefreshLoginToken',
    AUTH_API_VERSION,
    businessParams
  );

  // Go 版本只返回 loginToken
  // expiresAt 由调用方使用配置的默认值计算
  return {
    loginToken: response.LoginToken as string,
    requestId: response.RequestId as string,
  };
}

export async function consumerUserGetExtToken(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ConsumerUserGetExtTokenParams
): Promise<ConsumerUserGetExtTokenResponse> {
  if (!params.sessionId) {
    throw new Error('appstream: ConsumerUserGetExtToken: SessionId is required');
  }
  if (!params.loginToken) {
    throw new Error('appstream: ConsumerUserGetExtToken: LoginToken is required');
  }

  const businessParams: Record<string, string> = {
    SessionId: params.sessionId,
    LoginToken: params.loginToken,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.uuid) businessParams['Uuid'] = params.uuid;
  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.clientType) businessParams['ClientType'] = params.clientType;
  if (params.platformId) businessParams['PlatformId'] = params.platformId.toString();

  const response = await client.doAnonymousRPC(
    context,
    'ConsumerUserGetExtToken',
    AUTH_API_VERSION,
    businessParams
  );

  // Go 版本中响应是嵌套在 TokenInfo 中的
  const tokenInfo = response.TokenInfo as Record<string, unknown> | undefined;
  if (!tokenInfo) {
    throw new Error('ConsumerUserGetExtToken: empty TokenInfo in response');
  }

  let imApiEndpoint = tokenInfo.ImApiEndpoint as string;
  let imWssEndpoint = tokenInfo.ImWssEndpoint as string;

  if (imApiEndpoint && !imApiEndpoint.startsWith('https://')) {
    imApiEndpoint = `https://${imApiEndpoint}`;
  }
  if (imWssEndpoint && !imWssEndpoint.startsWith('wss://')) {
    imWssEndpoint = `wss://${imWssEndpoint}`;
  }

  return {
    token: tokenInfo.Token as string,
    imUserId: tokenInfo.ImUserId as string,
    imApiEndpoint,
    imWssEndpoint,
    expireSeconds: tokenInfo.ExpireSeconds as number,
    requestId: response.RequestId as string,
  };
}

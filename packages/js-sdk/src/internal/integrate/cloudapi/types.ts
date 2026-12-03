import type { AgentInstanceItem } from './agent-api';

export interface PopCommonParams {
  Action: string;
  Version: string;
  AccessKeyId?: string;
  SignatureMethod: string;
  Timestamp: string;
  SignatureVersion: string;
  SignatureNonce: string;
  Format: string;
  RegionId: string;
  Signature?: string;
}

export interface GetAuthCodeRequest {
  AccessKeyId: string;
  AccessKeySecret: string;
}

export interface GetAuthCodeResponse {
  authCode: string;
  requestId: string;
}

export interface GetStsTokenRequest {
  authCode: string;
}

export interface StsTokenInfo {
  sessionId: string;
  endUserId: string;
  loginToken: string;
}

export interface GetStsTokenResponse extends StsTokenInfo {
  requestId: string;
}

export interface RefreshLoginTokenRequest {
  sessionId: string;
  loginToken: string;
}

export interface RefreshLoginTokenResponse {
  loginToken: string;
  requestId: string;
}

export interface ConsumerUserGetExtTokenRequest {
  sessionId: string;
  loginToken: string;
  clientId: string;
  platformId: number;
}

export interface TokenInfo {
  token: string;
  imUserId: string;
  imApiEndpoint: string;
  imWssEndpoint: string;
  expireSeconds: number;
}

export interface ConsumerUserGetExtTokenResponse extends TokenInfo {
  requestId: string;
}

export interface ListAgentInstancesRequest {
  sessionId: string;
  loginToken: string;
}

export interface ListAgentInstancesResponse {
  agents: AgentInstanceItem[];
  totalCount: number;
  requestId: string;
}

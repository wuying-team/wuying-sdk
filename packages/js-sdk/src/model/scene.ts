/** Scene credentials are secrets; do not log, persist or automatically replay issuance. */
export interface GenerateSceneKeyRequest {
  desktopId: string;
  /** Target resource region, not the login region. */
  regionId: string;
  /** Defaults to AgentGateway. Numeric port scenes remain subject to server policy. */
  scene?: string;
}

export interface GenerateSceneKeyResponse {
  requestId: string;
  baseUrl: string;
  key: string;
  expireTime?: string;
}

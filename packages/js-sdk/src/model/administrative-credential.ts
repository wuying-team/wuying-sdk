import type { ExecutionContext } from './credential';

/** One atomic signing snapshot. The provider owns acquisition, caching and renewal. */
export interface AdministrativeCredentials {
    accessKeyID: string;
    accessKeySecret: string;
    securityToken?: string;
}
/** Called before every administrative RPC, including status/result observation. */
export type AdministrativeCredentialProvider = (context: ExecutionContext) => Promise<AdministrativeCredentials>;

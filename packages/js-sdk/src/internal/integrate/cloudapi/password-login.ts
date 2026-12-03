import { AnonymousClient } from './anonymous-client';
import { ExecutionContext } from '../../../model/credential';
import { BusinessError } from '../../service/business/common';

export interface PasswordLogin {
  organizationId: string;
  username: string;
  password: string;
  regionId?: string;
}

/** One initial password attempt; subsequent rotation belongs to the existing credential owner. */
export function passwordBootstrap(client: AnonymousClient, clientId: string, value: PasswordLogin) {
  let pending: PasswordLogin | undefined = { ...value };
  return async (context: ExecutionContext) => {
    const seed = pending;
    pending = undefined;
    if (!seed) throw new BusinessError('UNAUTHENTICATED', 'Create a new Client to retry organization login');
    let reply: Record<string, unknown>;
    try {
      reply = await client.doAnonymousRPC(context, 'GetLoginToken', '2021-02-20', {
        ClientId: clientId, LoginIdentifier: seed.organizationId, EndUserId: seed.username,
        Password: seed.password, CurrentStage: 'ADPassword',
        ...(seed.regionId ? { RegionId: seed.regionId } : {}),
      });
    } catch {
      throw new BusinessError('UNAUTHENTICATED', 'Organization password login failed');
    } finally { seed.password = ''; }
    // UIS leaves NextStage empty only when all required verification stages have completed.
    if (reply.NextStage !== undefined && reply.NextStage !== null
        && (typeof reply.NextStage !== 'string' || reply.NextStage.trim()))
      throw new BusinessError('LOGIN_CHALLENGE_REQUIRED', 'Complete additional verification in an interactive Wuying client');
    if (![reply.SessionId, reply.EndUserId, reply.LoginToken].every(v => typeof v === 'string' && v.trim()))
      throw new BusinessError('PROTOCOL_ERROR', 'Invalid organization login response');
    return { sessionId: reply.SessionId as string, endUserId: reply.EndUserId as string, loginToken: reply.LoginToken as string };
  };
}

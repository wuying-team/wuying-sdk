import type { Credential } from '../../model/credential';
import { RuntimeHttpClient } from '../integrate/cloudapi/runtime-http-client';
import { RuntimeDataReader } from '../integrate/cloudapi/runtime-data';
import { RuntimeAgentQuery, type RuntimePayloadDecoders } from './runtime-agent-query';

/** 内部Agent查询装配入口。真实元素合同未冻结，不导出泛型作为客户API。 */
export function createRuntimeAgentQuery<Agent, Model = never>(
  credential: Credential,
  endpoint: string,
  decoders: RuntimePayloadDecoders<Agent, Model>,
) {
  const transport = new RuntimeHttpClient(credential, { getUrl: endpoint, protocol: 'pop', encoding: 'form' });
  return new RuntimeAgentQuery(new RuntimeDataReader(credential, transport), {
    ...decoders,
    modelDataType: decoders.models ? 'agent.models' : undefined,
  });
}

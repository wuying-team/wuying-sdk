import type { ExecutionContext } from '../../model/credential';
import { BusinessError } from '../../model/errors';
import { RuntimeDataReader } from '../integrate/cloudapi/runtime-data';
import { checkContext, requireFields, requireText } from './input-validation';

/** 内部开发端口：元素 DTO 未冻结，不将泛型/unknown 暴露为正式 AgentManager 合同。 */
export interface RuntimePayloadDecoders<Agent, Model> {
  agents(payload: unknown): Agent[];
  models?: (payload: unknown) => Model[];
  modelDataType?: 'agent.models';
}
export class RuntimeAgentQuery<Agent, Model = never> {
  constructor(private readonly reader: RuntimeDataReader, private readonly decoders: RuntimePayloadDecoders<Agent, Model>) {}
  async listAgents(ctx: ExecutionContext, req: { runtimeId: string }) {
    const runtimeId = this.runtimeId(ctx, req);
    const { payload, ...envelope } = await this.reader.read(ctx, runtimeId, 'agent.list');
    const agents = this.decoders.agents(payload);
    if (!Array.isArray(agents)) throw new BusinessError('Invalid Agent decoder result', 'RUNTIME_DATA_PROTOCOL_ERROR');
    return { ...envelope, agents };
  }
  async listAgentModels(ctx: ExecutionContext, req: { runtimeId: string }) {
    const runtimeId = this.runtimeId(ctx, req);
    if (!this.decoders.models || !this.decoders.modelDataType) {
      throw new BusinessError('Runtime model schema is not configured', 'RUNTIME_MODELS_NOT_CONFIGURED');
    }
    const { payload, ...envelope } = await this.reader.read(ctx, runtimeId, this.decoders.modelDataType);
    const models = this.decoders.models(payload);
    if (!Array.isArray(models)) throw new BusinessError('Invalid model decoder result', 'RUNTIME_DATA_PROTOCOL_ERROR');
    return { ...envelope, models };
  }
  private runtimeId(ctx: ExecutionContext, req: { runtimeId: string }): string {
    checkContext(ctx);
    requireFields(req, ['runtimeId'], 'request');
    requireText(req.runtimeId, 'runtimeId');
    return req.runtimeId;
  }
}

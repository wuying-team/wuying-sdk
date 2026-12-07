/** SDK测试版最小业务模型；不等同于GetRuntimeData原始Payload。 */
export interface RuntimeAgent { agentId: string; runtimeId: string; name: string }
export interface RuntimeModel { modelId: string; name: string }
export interface ListAgentsRequest { runtimeId: string }
export interface ListAgentModelsRequest { runtimeId: string }
export interface RuntimeAgentList {
  runtimeId: string;
  schemaVersion: string;
  dataVersion: string;
  requestId?: string;
  agents: RuntimeAgent[];
}
export interface RuntimeModelList extends Omit<RuntimeAgentList, 'agents'> { models: RuntimeModel[] }

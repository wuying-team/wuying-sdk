/** Preserve only actual boolean control features from the product directory. */
export const transforms = [
  {file: 'src/model/business.ts', changes: [
    {before: 'export interface AgentSummary extends AgentRef {', after: `export interface AgentSummary extends AgentRef {
  /** Read-only canonical Gateway product features; absent means unknown. */
  readonly features?: {readonly approval?:boolean;readonly thinking?:boolean;readonly steer?:boolean;readonly fork?:boolean};`},
  ]},
  {file: 'src/internal/service/business/native-projection.ts', changes: [
    {before: 'export class NativeProjection implements ProjectionRecipe {', after: `function agentControlFeatures(value:unknown):M.AgentSummary['features'] {
  if(!value||typeof value!=='object'||Array.isArray(value))return;
  const input=value as Record<string,unknown>;
  const features=Object.fromEntries(['approval','thinking','steer','fork'].flatMap(key=>typeof input[key]==='boolean'?[[key,input[key]]]:[]));
  return Object.keys(features).length?features:undefined;
}
export class NativeProjection implements ProjectionRecipe {`},
    {before: 'view.agents.push({ runtimeId, agentId,', after: 'view.agents.push({ runtimeId, agentId, ...(!fromRuntime && agentControlFeatures(a.features) ? {features:agentControlFeatures(a.features)} : {}),'},
  ]},
];

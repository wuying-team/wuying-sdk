import type { ExecutionContext } from './credential';
export const ModelOperations = { skillSetEnabled: null as ((ctx: ExecutionContext, name: string, enabled: boolean) => Promise<void>) | null };
export function registerModelOperations(ops: Partial<typeof ModelOperations>): void { Object.assign(ModelOperations, ops); }
export function isModelOperationsRegistered(): boolean { return ModelOperations.skillSetEnabled !== null; }

// Internal deterministic integration for tests only. Not reachable from any package export.
import type { CommandPort, Integration, PushSink, Scope } from './ports';
import { emptyView, type View, type ProjectionRecipe } from './view';
export const testScope: Scope = { tenantId: 'tenant', userId: 'user', runtimeId: 'runtime', installationId: 'installation', authGeneration: 'auth' };
/** Test recipe uses explicit typed projection rows. It is not a production AG schema decoder. */
export const fixtureRecipe: ProjectionRecipe = { decode(rows) {
  const view = emptyView();
  for (const r of rows) if (r.table in view) (view[r.table as keyof View] as unknown[]).push(structuredClone(r.data));
  return view;
} };
export class FixtureIntegration implements Integration {
  recipe = fixtureRecipe;
  sink?: PushSink;
  command: CommandPort;
  constructor(command?: CommandPort) { this.command = command ?? { execute: async () => ({ state: 'failed', code: 'UNSUPPORTED' }), query: async () => ({ state: 'unknown' }) }; }
  async ready() { return { principal: { tenantId: 'tenant', userId: 'user' }, scopes: [testScope] }; }
  async start(sink: PushSink) { this.sink = sink; }
  async close() {}
}

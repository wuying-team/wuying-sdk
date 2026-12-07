import type * as M from '../../../model/business';
import type { ReplicaRow, Scope } from './ports';
/** Authorized export recipe. This boundary is selected by schema, never by field-name guessing. */
export interface View {
  modelCatalogReady: boolean;
  interactionProjectionReady: boolean;
  runtimes: M.Runtime[]; agents: M.Agent[];
  models: (M.Model & M.AgentRef)[]; conversations: M.Conversation[];
  activities: M.ExecutionActivity[];
  presentations: M.MessagePresentation[]; executions: M.ActiveExecution[];
  memberCandidates: M.MemberCandidate[];
  messages: M.Message[]; items: (M.Item & M.ConversationRef)[]; turns: M.Turn[];
  members: (M.Member & M.ConversationRef)[]; interactions: M.Interaction[];
  configs: (M.EffectiveConfig & M.ConversationRef)[];
}
export interface ProjectionRecipe { decode(rows: readonly ReplicaRow[], scope: Scope): View }
export const emptyView = (): View => ({ modelCatalogReady: false, interactionProjectionReady: false, runtimes: [], agents: [], memberCandidates: [], presentations: [], executions: [], activities: [], models: [], conversations: [], messages: [], items: [], turns: [], members: [], interactions: [], configs: [] });

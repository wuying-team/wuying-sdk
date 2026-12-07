import type { Expert, ExpertDirectory } from '../../../model/business';
import { BusinessError } from '../../service/business/common';
import { object } from '../../service/business/native-projection';

type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>;
const statuses = new Set(['available', 'missing', 'ambiguous', 'disabled', 'unavailable']);
/** Directory/list is an unpaginated authorized inventory. Resolution certifies
 * every requested profile, including missing/disabled ones, within this primary.
 * Completeness describes this read only, never the message/history replica. */
export async function readExpertDirectory(rpc: Rpc, runtimeId: string, primaryAgentId: string): Promise<ExpertDirectory> {
  const all = await rpc('gateway.listDirectoryAgents', {});
  if (!Array.isArray(all) || all.some(row => !row || typeof row !== 'object' || Array.isArray(row))) fail();
  const primaries = all.filter(a => a.id === primaryAgentId);
  if (primaries.length !== 1) throw new BusinessError('CONFLICT', 'Primary directory identity is not unique');
  const primary = primaries[0];
  if (['catalogId', 'envType', 'envId', 'type'].some(key => typeof primary[key] !== 'string') || !primary.catalogId || !primary.type) fail();
  const profiles = all.filter(a => typeof a.subAgentId === 'string' && a.subAgentId && a.catalogId === primary.catalogId && a.envType === primary.envType && a.envId === primary.envId && a.type === primary.type);
  const ids = [...new Set<string>(profiles.map(a => a.subAgentId))];
  if (ids.length > 128) throw new BusinessError('UNSUPPORTED', 'Expert directory exceeds scoped query budget');
  const result = object(await rpc('gateway.listDirectoryAgents', {profileResolution: {primaryAgentId, subAgentIds: ids}}));
  if (result.schemaVersion !== 1 || result.primaryAgentId !== primaryAgentId || result.catalogId !== primary.catalogId || result.envType !== primary.envType || result.envId !== primary.envId || !Array.isArray(result.profiles)) fail();
  const seen = new Set<string>();
  const experts: Expert[] = result.profiles.map((value: unknown) => {
    const row = object(value);
    if (typeof row.subAgentId !== 'string' || !ids.includes(row.subAgentId) || seen.has(row.subAgentId) || typeof row.status !== 'string' || !statuses.has(row.status)) fail();
    seen.add(row.subAgentId);
    const matches = profiles.filter(a => a.subAgentId === row.subAgentId && a.id === row.agentId);
    // A changed inventory between the two reads is not an executable mapping.
    if (row.status === 'available' && (typeof row.agentId !== 'string' || !row.agentId || matches.length !== 1)) fail();
    const capability = row.status === 'available' ? {supported: true} : {supported: false, reasonCode: 'PROFILE_' + row.status.toUpperCase()};
    return {runtimeId, primaryAgentId, expertId: row.subAgentId, agentId: typeof row.agentId === 'string' ? row.agentId : '', name: matches[0]?.name || row.subAgentId, status: row.status as Expert['status'], capabilities: {privateChat: capability, groupMember: capability}};
  });
  return {runtimeId, primaryAgentId, experts, complete: seen.size === ids.length};
}
function fail(): never { throw new BusinessError('PROTOCOL_ERROR', 'Invalid scoped expert directory'); }

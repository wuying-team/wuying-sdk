import type { Interaction, PendingConversationInteraction } from '@aliyun/wuying-sdk';
import type { InteractionOption, JsonValue } from '../../.cache/shell/src/types/chat-protocol';

const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const text = (...values: unknown[]) => values.find((v): v is string => typeof v === 'string' && !!v.trim()) as string | undefined;
const generic = (v: string) => ['other', 'permission requested', 'agent gateway permission'].includes(v.trim().toLowerCase());
const permissionName = (value: string | undefined) => value?.split(/\r?\n/).map(v => v.trim()).find(v => v.startsWith('Tool:') && !!v.slice(5).trim())?.slice(5).trim() ?? value;
const displayKeys = ['approval', 'approvalArguments', 'approvalAccesses', 'approvalReasons', 'approvalEscalation', 'approvalReview',
  'approvalSessionScope', 'approvalCacheability', 'approvalProposedRule', 'risk', 'detail'] as const;
const decisionKinds: Record<string, [string, string]> = {
  'allow-once': ['allow_once', 'Allow once'], 'allow_once': ['allow_once', 'Allow once'],
  'allow-session': ['allow_session', 'Allow for session'], 'allow_session': ['allow_session', 'Allow for session'],
  'allow-persistent': ['allow_persistent', 'Allow persistently'], 'allow_persistent': ['allow_persistent', 'Allow persistently'],
  'allow-always': ['allow_always', 'Allow always'], 'allow_always': ['allow_always', 'Allow always'],
  'allow-global': ['allow_global', 'Allow globally'], 'allow_global': ['allow_global', 'Allow globally'],
  deny: ['reject_once', 'Deny'], reject: ['reject_once', 'Deny'], 'reject-once': ['reject_once', 'Deny'], 'reject_once': ['reject_once', 'Deny'],
  'reject-always': ['reject_always', 'Deny for this session'], 'reject_always': ['reject_always', 'Deny for this session'],
};

/** Match desktop's display projection only. Offered IDs, write versions, response
 * mapping and grants continue to belong to SDK/Gateway; no option is added here. */
export function permissionPresentation(item: Pick<Extract<Interaction, { kind: 'permission' }>, 'title' | 'options'>, detail?: PendingConversationInteraction) {
  const props = record(detail), metadata = record(detail?.metadata), context = record(detail?.context), inherited = record(context.extra);
  const request = record(detail?.approvalRequest ?? metadata.request);
  const intent = record(request.intent), evaluation = record(request.evaluation);
  const extra: Record<string, JsonValue> = {};
  for (const key of displayKeys) {
    const value = props[key] !== undefined ? props[key] : inherited[key] !== undefined ? inherited[key] : metadata[key];
    if (value !== undefined) extra[key] = value as JsonValue;
  }
  const fallback = (key: string, value: unknown) => { if (extra[key] === undefined && value !== undefined) extra[key] = value as JsonValue; };
  fallback('approvalArguments', intent.arguments); fallback('approvalAccesses', intent.accesses);
  fallback('approvalReasons', evaluation.reasons); fallback('risk', evaluation.risk);
  fallback('approvalSessionScope', record(intent.sessionScope).description);
  fallback('approvalCacheability', request.cacheability); fallback('approvalProposedRule', request.proposedRule);
  const args = record(extra.approvalArguments);
  const tool = record(Object.hasOwn(args, 'tool') ? args.tool : record(args.execution).tool), input = record(tool.rawInput);
  const accesses = Array.isArray(extra.approvalAccesses) ? extra.approvalAccesses : [];
  const accessText = (key: string) => text(...accesses.map(v => record(v)[key]));
  const command = text(detail?.command, ...(detail?.patterns ?? []), metadata.command, context.command, request.command, args.cmd, args.command, input.cmd, input.command);
  const cwd = text(detail?.cwd, context.cwd, accessText('cwd'), input.cwd);
  const filePath = text(detail?.filePath, context.filePath, accessText('path'), accessText('filePath'), input.filePath, input.file_path, input.path,
    ...(Array.isArray(tool.locations) ? tool.locations.map(v => record(v).path) : []),
    ...(Array.isArray(tool.locations) ? tool.locations.map(v => record(v).filePath) : []));
  const explicit = permissionName(text(detail?.permission, context.permission, metadata.permission));
  const provider = permissionName(text(intent.toolName, intent.tool_name));
  const permission = explicit && !generic(explicit) ? explicit : provider ?? explicit;
  const toolTitle = text(tool.title, tool.name);
  const useful = (...values: unknown[]) => values.filter((v): v is string => typeof v === 'string' && !!v.trim() && !generic(v));
  const rawTitle = text(...useful(detail?.title, detail?.message, toolTitle, permission, item.title));
  const detailName = rawTitle === toolTitle ? toolTitle : permission;
  const titleDetail = command ?? filePath;
  const title = titleDetail && (!rawTitle || generic(rawTitle) || rawTitle.toLowerCase() === detailName?.toLowerCase())
    ? detailName && !generic(detailName) ? `${detailName}: ${titleDetail}` : titleDetail
    : rawTitle ?? item.title;
  const approval = record(extra.approval) as Record<string, JsonValue>;
  extra.approval = { ...approval, scopeKind: approval.scopeKind ?? 'tool_operation', scopeDisplay: approval.scopeDisplay ?? title };
  const options: InteractionOption[] = item.options.map(option => {
    const known = decisionKinds[option.kind ?? ''] ?? decisionKinds[option.optionId];
    const owned = detail?.options?.map(record).find(raw => (raw.id ?? raw.optionId) === option.optionId);
    return { id: option.optionId, label: known?.[1] ?? option.label, kind: known?.[0] ?? option.kind ?? null,
      value: null, description: text(owned?.description) ?? null,
      isDestructive: ['reject_once', 'reject_always'].includes(known?.[0] ?? option.kind ?? '') };
  });
  return { title, description: text(detail?.description, detail?.pushContent) ?? null, command: command ?? null, cwd: cwd ?? null,
    filePath: filePath ?? null, permission: permission ?? null, extra, options, toolCallId: text(detail?.toolCallId, metadata.toolCallId, request.toolCallId) };
}

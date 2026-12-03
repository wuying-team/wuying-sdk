import type * as M from '../../../model/business';
import { BusinessError, canonical, int64, record } from './common';
import { sha256Hex } from '../../integrate/agentim/message/canonical';
import { messageBlocks } from './message-blocks';
import { page } from './service';
const integer = (v: unknown): string | undefined => { try {
    return v === undefined ? undefined : int64(String(v));
}
catch {
    return undefined;
} };
export function timing(data: Record<string, any>): M.ExecutionTiming | undefined {
    const t = data.time && typeof data.time === 'object' ? data.time : data;
    const startedAt = integer(t.start ?? t.startedAt), finishedAt = integer(t.end ?? t.finishedAt), durationMs = integer(t.durationMs);
    const elapsed = durationMs ?? (startedAt && finishedAt && BigInt(finishedAt) >= BigInt(startedAt) ? String(BigInt(finishedAt) - BigInt(startedAt)) : undefined);
    return startedAt !== undefined || finishedAt !== undefined || elapsed !== undefined ? { startedAt, finishedAt, durationMs: elapsed } : undefined;
}
/** APP ag_ui_message_text: concatenate public text parts without adding separators. */
function reasoningText(data: Record<string, any>): string | undefined {
    if (typeof data.text === 'string') return data.text;
    if (typeof data.content === 'string') return data.content;
    if (!Array.isArray(data.content)) return undefined;
    return data.content.map((part: unknown) => typeof part === 'string' ? part :
        part && typeof part === 'object' && !Array.isArray(part) && typeof (part as Record<string, unknown>).text === 'string' ? (part as {text: string}).text : '').join('');
}
/** Consumes a Gateway-authorized message span. Unknown visibility/type never becomes public prose. */
export function messagePresentation(input: Record<string, any>): M.MessagePresentation {
    const message = input.message as M.Message, detail = record(input.detail), complete = input.authoritative === true;
    if (!message?.messageId || !message.turnId || detail.messageId !== message.messageId || detail.turnId !== message.turnId || !Array.isArray(detail.items))
        throw new BusinessError('PROTOCOL_ERROR', 'Message detail anchor mismatch');
    const items = detail.items.filter((i: any) => i && i.turnId === detail.turnId && i.conversationId === detail.conversationId && i.visibility === 'customer_visible');
    items.sort((a: any, b: any) => BigInt(a.position) < BigInt(b.position) ? -1 : BigInt(a.position) > BigInt(b.position) ? 1 : String(a.id).localeCompare(String(b.id)));
    const data = (i: any): Record<string, any> => { try {
        return typeof i.data === 'string' ? record(JSON.parse(i.data)) : record(i.data ?? {});
    }
    catch {
        return {};
    } };
    const redacted = input.redacted === true || items.some((i: any) => data(i).contentRedacted === true);
    const assistants = redacted ? [] : items.filter((i: any) => i.kind === 'assistant_message' && messageBlocks(data(i)).length);
    const answer = assistants.at(-1), answerBlocks = answer ? messageBlocks(data(answer)) : message.blocks;
    const process: M.PresentationItem[] = [];
    if (!redacted)
        for (const i of items) {
            if (i === answer || i.kind === 'user_message')
                continue;
            const d = data(i), part = record(d.part ?? {}), tool = { ...d, ...part }, toolState = record(tool.state ?? {}), type = String(i.kind), state = ({ streaming: 'running', running: 'running', completed: 'completed', failed: 'failed', error: 'failed', cancelled: 'cancelled', interrupted: 'interrupted', pending: 'pending' } as const)[(i.status || toolState.status) as 'completed'] ?? 'unknown';
            let payload: M.ProcessPayload | undefined;
            if (type === 'reasoning') {
                const text = reasoningText(d);
                payload = { kind: 'reasoning', ...(text !== undefined ? { text } : {}) };
            }
            else if (type === 'tool_call')
                payload = { kind: 'tool', ...(typeof tool.tool === 'string' ? { name: tool.tool } : typeof tool.name === 'string' ? { name: tool.name } : typeof tool.toolName === 'string' ? { name: tool.toolName } : typeof tool.toolCallName === 'string' ? { name: tool.toolCallName } : {}), ...(toolState.input !== undefined ? { input: toolState.input } : tool.input !== undefined ? { input: tool.input } : {}), ...(toolState.output !== undefined ? { output: toolState.output } : tool.output !== undefined ? { output: tool.output } : tool.result !== undefined ? { output: tool.result } : tool.type === 'TOOL_CALL_RESULT' && tool.content !== undefined ? { output: tool.content } : {}), ...(toolState.error !== undefined ? { error: toolState.error } : tool.error !== undefined ? { error: tool.error } : {}) };
            else if (type === 'assistant_message' || type === 'interjection')
                payload = { kind: 'progress_text', blocks: messageBlocks(d) };
            else if (type === 'interaction_card')
                payload = { kind: 'interaction', ...(typeof d.id === 'string' ? { interactionId: d.id } : {}) };
            else if (type === 'error')
                payload = { kind: 'error', ...(typeof d.message === 'string' ? { text: d.message } : typeof d.text === 'string' ? { text: d.text } : {}) };
            else if (type === 'artifact' || type === 'file_change')
                payload = { kind: type, ...(typeof d.text === 'string' ? { text: d.text } : {}) };
            if (!payload)
                continue;
            process.push({ itemId: String(i.id), messageId: message.messageId, turnId: message.turnId, memberId: message.sender.memberId, order: int64(String(i.position)), revision: integer(i.updatedAt) ?? message.revision, state, kind: payload.kind, payload, ...(typeof d.toolCallId === 'string' ? { toolCallId: d.toolCallId } : typeof part.callID === 'string' ? { toolCallId: part.callID } : {}), ...(timing(type === 'tool_call' ? { ...tool, ...toolState } : d) ? { timing: timing(type === 'tool_call' ? { ...tool, ...toolState } : d) } : {}) });
        }
    const coverage: M.Coverage = redacted ? { state: 'partial', reasonCode: 'CONTENT_REDACTED' } : complete ? { state: 'complete' } : { state: 'partial', reasonCode: 'SOURCE_COVERAGE_NOT_PROVEN' };
    return { schemaVersion: '1', message: redacted ? { ...message, blocks: [] } : message, ...(message.timing ? { timing: message.timing } : {}), snapshotRevision: sha256Hex(new TextEncoder().encode(canonical([message.revision, detail]))), answer: { state: redacted ? 'none' : answer && message.state === 'completed' ? 'final' : answer ? 'partial' : complete && !answerBlocks.length ? 'none' : 'unknown', itemIds: answer ? [String(answer.id)] : [], blocks: redacted ? [] : answerBlocks, coverage }, process: { items: process, nextCursor: null, coverage } };
}
export function presentationPage(value: M.MessagePresentation, req: M.PresentationQuery): M.MessagePresentation {
    const p = page(value.process.items, req, { kind: 'message-presentation', runtimeId: req.runtimeId, conversationId: req.conversationId, messageId: req.messageId }, value.snapshotRevision, i => [i.order.padStart(20, '0'), i.itemId]);
    return { ...value, process: { ...value.process, items: p.items, nextCursor: p.nextCursor } };
}

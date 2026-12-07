import { scopeKey, type CommandRequest, type CommandResult, type ReplicaRow, type Scope } from './ports';
import { BusinessError, canonical } from './common';
import { interactionCommand, interactionResult } from './native-interactions';
import { sha256Hex } from '../../integrate/agentim/message/canonical';

interface Receipt {
  scope: Scope;
  key: string;
  interactionId: string;
  nativeId: string;
  answerHash: string;
  kind: 'permission' | 'question';
  task: Promise<CommandResult>;
  gate: string;
}
/** Bounded write fence: an uncertain response is queried, never resent. */
export class InteractionAdapter {
  private receipts = new Map<string, Receipt>();
  private gates = new Map<string, Receipt>();
  async execute(req: CommandRequest, rows: readonly ReplicaRow[], send: (method: string, params: Record<string, unknown>, key: string) => Promise<unknown>): Promise<CommandResult> {
    if (req.kind !== 'interaction.permission' && req.kind !== 'interaction.question') return { state: 'failed', code: 'UNSUPPORTED' };
    let command: ReturnType<typeof interactionCommand>;
    try { command = interactionCommand(rows, req.scope, req.kind, req.params); }
    catch (error) { if (error instanceof BusinessError) return { state: 'failed', code: error.code, failureEffect: 'none' }; throw error; }
    const nativeId = String(command.params.permissionId ?? command.params.questionId);
    const gate = canonical([scopeKey(req.scope), req.kind, command.params.conversationId, command.params.turnId, nativeId, req.params.expectedVersion]);
    const answerHash = sha256Hex(new TextEncoder().encode(canonical(command.params)));
    const previous = this.gates.get(gate);
    if (previous) {
      if (canonical(previous.scope) !== canonical(req.scope)) return { state: 'failed', code: 'CONFLICT' };
      if (previous.answerHash !== answerHash) return { state: 'failed', code: 'CONFLICT' };
      if (this.receipts.size >= 1000 && !this.receipts.has(req.key)) return { state: 'failed', code: 'UNSUPPORTED' };
      this.receipts.set(req.key, previous);
      return previous.task;
    }
    if (this.receipts.size >= 1000) return { state: 'failed', code: 'UNSUPPORTED' };
    const receipt: Receipt = { scope: req.scope, key: req.key, interactionId: String(req.params.interactionId), nativeId,
      answerHash, kind: req.kind === 'interaction.permission' ? 'permission' : 'question', gate, task: Promise.resolve({ state: 'unknown' }) };
    // Claim before dispatch so concurrent clicks share one request ID. Retain only
    // identity and a one-way hash; question answers are never saved here or logged.
    this.gates.set(gate, receipt); this.receipts.set(req.key, receipt);
    receipt.task = (async () => {
      try { return this.normalize(receipt, await send(command.method, command.params, req.key)); }
      catch (error) { return this.fail(req.scope, req.key, error); }
    })();
    return receipt.task;
  }
  // read_only 仅供集成层在验证当前授权后恢复旧连接回执，写入仍比较完整 scope。
  lookup(scope: Scope, key: string, recovery?: 'read_only'): { requestKey: string } | undefined {
    const receipt = this.receipts.get(key);
    if (!receipt) return;
    if (recovery === 'read_only' ? scopeKey(receipt.scope) !== scopeKey(scope) : canonical(receipt.scope) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Interaction response scope mismatch');
    return { requestKey: receipt.key };
  }
  finish(scope: Scope, key: string, value: unknown, recovery?: 'read_only'): CommandResult {
    this.lookup(scope, key, recovery);
    const receipt = this.receipts.get(key);
    if (!receipt) return { state: 'unknown' };
    const result = this.normalize(receipt, value);
    receipt.task = Promise.resolve(result);
    return result;
  }
  fail(scope: Scope, key: string, error: unknown, recovery?: 'read_only'): CommandResult {
    this.lookup(scope, key, recovery);
    const receipt = this.receipts.get(key);
    if (!receipt) return { state: 'unknown' };
    // A generic Gateway internal error can follow a downstream dispatch.
    // Only explicit admission failures prove a new attempt is safe.
    const rejected = error instanceof BusinessError && (
      error.outcome === 'confirmed' && ['INVALID_ARGUMENT', 'UNSUPPORTED', 'FORBIDDEN', 'UNAUTHENTICATED', 'NOT_FOUND', 'CONFLICT'].includes(error.code) ||
      error.outcome === 'not_started' && error.code !== 'PROTOCOL_ERROR');
    const result: CommandResult = rejected ? { state: 'failed', code: (error as BusinessError).code, failureEffect: 'none', ...((error as BusinessError).retryable ? {retryable:true} : {}) } : { state: 'unknown' };
    receipt.task = Promise.resolve(result);
    if (rejected && this.gates.get(receipt.gate) === receipt) this.gates.delete(receipt.gate);
    return result;
  }
  private normalize(receipt: Receipt, value: unknown): CommandResult {
    if (!value || typeof value !== 'object' || (value as { interactionId?: string }).interactionId !== receipt.nativeId) throw new BusinessError('PROTOCOL_ERROR', 'Interaction receipt identity mismatch');
    return { state: 'succeeded', result: interactionResult(receipt.interactionId, value, receipt.kind) };
  }
  close() { this.receipts.clear(); this.gates.clear(); }
}

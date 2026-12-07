import type { RelayClient } from '../agentim/relay/client';
import type { JSONValue } from '../agentim/relay/types';
import type { CommandPort, CommandRequest, CommandResult, Scope } from '../../service/business/ports';
import { BusinessError } from '../../service/business/common';
/** Production wire codec and authorized target resolution are injected internally once frozen. */
export interface CommandCodec {
  target(scope: Scope): Promise<string>;
  encode(request: CommandRequest): JSONValue;
  query(scope: Scope, key: string): JSONValue;
  decode(result: unknown): CommandResult;
}
export class RelayCommandAdapter implements CommandPort {
  constructor(private relay: RelayClient, private codec: CommandCodec) {}
  async execute(req: CommandRequest): Promise<CommandResult> {
    if (req.kind === 'attachment.stage') return { state: 'failed', code: 'UNSUPPORTED' }; // Upload bytes require the controlled upload adapter.
    const targetUserId = await this.codec.target(req.scope);
    const remaining = req.deadlineAt === undefined ? 30_000 : req.deadlineAt - Date.now();
    if (remaining <= 0) throw new BusinessError('TIMEOUT', 'Call deadline elapsed before relay dispatch');
    const { deadlineAt: _deadlineAt, ...wireRequest } = req;
    const reply = await this.relay.request({ targetUserId, data: this.codec.encode(wireRequest), timeoutPolicy: 'continue', timeoutMs: Math.max(1000, Math.min(120000, Math.ceil(remaining))) });
    return this.codec.decode(reply);
  }
  async query(scope: Scope, key: string): Promise<CommandResult> {
    const reply = await this.relay.request({ targetUserId: await this.codec.target(scope), data: this.codec.query(scope, key), timeoutPolicy: 'continue', timeoutMs: 30_000 });
    return this.codec.decode(reply);
  }
}

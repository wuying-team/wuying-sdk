import { RuntimeManager } from '../../../manager/runtime-manager';
import type * as M from '../../../model/business';
import { AgentManager } from '../../../manager/agent-manager';
import { ConversationManager } from '../../../manager/conversation-manager';
import { AttachmentManager } from '../../../manager/attachment-manager';
import { WorkspaceManager } from '../../../manager/workspace-manager';
import { fields, text, fail } from './common';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { Service } from './service';
/** New business entry. Production wiring is deliberately fail-closed until the IM export contract arrives. */
export class Client implements M.Client {
  private readonly agents: AgentManager;
  private readonly conversations: ConversationManager;
  private readonly resources: AttachmentManager;
  private readonly workspaces: WorkspaceManager;
  private constructor(private readonly service: Service) {
    this.agents = new AgentManager(service); this.conversations = new ConversationManager(service); this.resources = new AttachmentManager(service); this.workspaces = new WorkspaceManager(service);
  }
  static create(options: M.ClientOptions, config: M.ClientConfig): Client {
    fields(config, ['clientId', 'initialSync', 'relayMaxDataBytes'], ['clientId']);
    if (config.initialSync !== undefined) {
      // 测试业务入口与公共根入口校验同一个初始化合同。
      const sync = fields(config.initialSync, ['readyGroupLimit', 'waitForAllGroups']);
      const limit = sync.readyGroupLimit;
      if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0 || limit > 100))
        fail('INVALID_ARGUMENT', 'initialSync.readyGroupLimit must be within [0,100]');
      if (sync.waitForAllGroups !== undefined && typeof sync.waitForAllGroups !== 'boolean')
        fail('INVALID_ARGUMENT', 'initialSync.waitForAllGroups must be boolean');
    }
    fields(options, 'authCode' in options ? ['authCode', 'loginRegionId'] : ['loginToken', 'sessionId', 'endUserId', 'loginRegionId']);
    if (options.loginRegionId !== undefined && typeof options.loginRegionId !== 'string') fail('INVALID_ARGUMENT', 'loginRegionId must be a string');
    if ('authCode' in options) text(options.authCode, 'authCode');
    else { text(options.loginToken, 'loginToken'); text(options.sessionId, 'sessionId'); text(options.endUserId, 'endUserId'); }
    return new Client(new Service(new ProductionIntegration(options, config), globalThis.indexedDB));
  }
  async buildRuntimeManager(_ctx: M.Context): Promise<RuntimeManager> { this.service.life.check(); return new RuntimeManager(undefined, () => this.service.life.check(), () => this.service); }
  async buildAgentManager(_ctx: M.Context): Promise<M.AgentManager> { this.service.life.check(); return this.agents; }
  async buildConversationManager(_ctx: M.Context): Promise<M.ConversationManager> { this.service.life.check(); return this.conversations; }
  async buildAttachmentManager(_ctx: M.Context): Promise<M.AttachmentManager> { this.service.life.check(); return this.resources; }
  async buildWorkspaceManager(_ctx: M.Context): Promise<M.WorkspaceManager> { this.service.life.check(); return this.workspaces; }
  close() { return this.service.close(); }
}

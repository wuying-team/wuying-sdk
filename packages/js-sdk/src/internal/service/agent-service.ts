import { Container, AgentService as IAgentService } from '../interfaces/interfaces';
import { ExecutionContext } from '../../model/credential';
import type { RuntimeInstance as Agent } from '../model/runtime-instance';
import { Retryer } from './retry';
import { ErrorHandler } from './error-handler';
import { generateId } from '../trace/trace';
export class AgentService implements IAgentService {
    private container: Container;
    private retryer: Retryer;
    private errorHandler: ErrorHandler;
    private logger: {
        debug: (msg: string, ...args: unknown[]) => void;
    };
    constructor(container: Container) {
        this.container = container;
        this.errorHandler = new ErrorHandler();
        this.logger = {
            debug: (msg: string, ...args: unknown[]) => {
                container.config().logger().debug(`[module=service] ${msg}`, ...args);
            },
        };
        this.retryer = new Retryer({
            maxRetries: container.config().maxRetries(),
            baseDelay: container.config().retryBaseDelay(),
            maxDelay: container.config().retryMaxDelay(),
        });
    }
    async getAgentList(context: ExecutionContext, pageNum: number, pageSize: number, agentPlatform?: string): Promise<{
        agents: Agent[];
        totalCount: number;
    }> {
        try {
            return await this.retryer.do(async () => {
                const routes = this.container.agentRoutes();
                return routes.getAgentList(context, pageNum, pageSize, agentPlatform);
            });
        }
        catch (error) {
            const classified = ErrorHandler.classify(error, 'GetAgentList');
            if (classified) {
                this.logger.debug('operation failed', 'op', 'GetAgentList', 'error', classified);
                throw classified;
            }
            throw error;
        }
    }
    async getAgentStatus(context: ExecutionContext, agentId: string): Promise<Agent> {
        try {
            return await this.retryer.do(async () => {
                const routes = this.container.agentRoutes();
                return routes.getAgentStatus(context, agentId);
            });
        }
        catch (error) {
            const classified = ErrorHandler.classify(error, 'GetAgentStatus');
            if (classified) {
                this.logger.debug('operation failed', 'op', 'GetAgentStatus', 'error', classified);
                throw classified;
            }
            throw error;
        }
    }

}

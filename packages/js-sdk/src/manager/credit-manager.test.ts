import {it,expect,vi} from 'vitest';
import {CreditManager} from './credit-manager';
import type {ServiceContainer} from '../internal/container/container';
it('uses only the credit service and requires an explicit billing scope',async()=>{
 const service={describeCreditPackageAgents:vi.fn().mockResolvedValue([]),describeCreditUsageInfo:vi.fn().mockResolvedValue({usageInfoList:[]})};
 const manager=new CreditManager({creditService:()=>service} as unknown as ServiceContainer);
 await manager.describeCreditPackageAgents({}, {agentType:'explicit',agentIds:['billing-id']});
 expect(service.describeCreditPackageAgents).toHaveBeenCalledWith({},'explicit',['billing-id'],true);
 await manager.describeCreditUsageInfo({}, {usageType:'User'});
 expect(service.describeCreditUsageInfo).toHaveBeenCalledWith({}, {usageType:'User'});
 expect(()=>manager.describeCreditUsageInfo({}, {usageType:'Agent'})).toThrow();
 await expect(manager.describeCreditPackageAgents({}, {agentType:'',agentIds:['r']})).rejects.toThrow();
});

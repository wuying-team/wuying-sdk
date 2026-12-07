import {describe,it,expect,vi} from 'vitest';
import {AnonymousClient} from './anonymous-client';
import {deleteWyDriveFile} from './wydrive-api';
import {APIError} from '../../../model/errors';
describe('WyDrive delete success envelope',()=>{
  const req={loginToken:'fixture-token',sessionId:'fixture-session',regionId:'region',wyDriveId:'drive',fileId:'owned-file'};
  it('recognizes the deployed HTTP200 Code200 response without repeating deletion',async()=>{
    const rpc=vi.fn(async()=>{throw new APIError('200: successful',200,JSON.stringify({Code:'200',Success:'true',RequestId:'r'}));});
    await expect(deleteWyDriveFile({doAnonymousRPC:rpc} as unknown as AnonymousClient,{},req)).resolves.toBeUndefined();expect(rpc).toHaveBeenCalledTimes(1);
  });
  it.each([{Code:'200',Success:false},{Code:'200',Success:'false'},{Code:'200',Success:false,Data:{Success:true}}])('preserves explicit failed success flags',async body=>{
    const rpc=vi.fn(async()=>{throw new APIError('failure',200,JSON.stringify(body));});await expect(deleteWyDriveFile({doAnonymousRPC:rpc} as unknown as AnonymousClient,{},req)).rejects.toThrow('success=false');expect(rpc).toHaveBeenCalledTimes(1);
  });
  it.each([{status:403,body:{Code:'200'}},{status:200,body:{Code:'Forbidden'}}])('does not suppress another HTTP/envelope error',async({status,body})=>{
    const error=new APIError('failure',status,JSON.stringify(body)),rpc=vi.fn(async()=>{throw error;});await expect(deleteWyDriveFile({doAnonymousRPC:rpc} as unknown as AnonymousClient,{},req)).rejects.toBe(error);expect(rpc).toHaveBeenCalledTimes(1);
  });
});

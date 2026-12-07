import {expect,it} from 'vitest';
import {AgMessageClient} from './client';

it('reports only the current unrevoked membership without I/O or mutating transport state',()=>{
 const client=Object.create(AgMessageClient.prototype) as AgMessageClient;
 const epochs=new Map([['group',1]]),revoked=new Set<string>();
 Object.assign(client,{closed:false,membershipEpochs:epochs,noLongerEntitled:revoked});
 expect(client.isCurrentGroupMembership('group',1)).toBe(true);
 epochs.set('group',2);expect(client.isCurrentGroupMembership('group',1)).toBe(false);
 expect(client.isCurrentGroupMembership('group',2)).toBe(true);
 revoked.add('group');expect(client.isCurrentGroupMembership('group',2)).toBe(false);
 revoked.clear();epochs.delete('group');expect(client.isCurrentGroupMembership('group',2)).toBe(false);
 expect(client.isCurrentGroupMembership('group',0)).toBe(false);
 expect(client.isCurrentGroupMembership('group',Number.NaN)).toBe(false);
 epochs.set('group',2);Object.assign(client,{closed:true});expect(client.isCurrentGroupMembership('group',2)).toBe(false);
 expect([...epochs]).toEqual([['group',2]]);expect(revoked.size).toBe(0);
});

it('reads the persistent tombstone without repairing a missing or denied membership',async()=>{
 const client=Object.create(AgMessageClient.prototype) as AgMessageClient;
 const epochs=new Map([['group',1]]),revoked=new Set<string>();
 let state:any={visible:true,status:'ready',membershipGeneration:1,conversationId:'conversation'};
 Object.assign(client,{closed:false,membershipEpochs:epochs,noLongerEntitled:revoked,store:{loadGroupState:async()=>state}});
 expect(await client.isStoredGroupMembershipCurrent('group','conversation',1)).toBe(true);
 state={...state,visible:false,status:'closed'};expect(await client.isStoredGroupMembershipCurrent('group','conversation',1)).toBe(false);
 state=null;expect(await client.isStoredGroupMembershipCurrent('group','conversation',1)).toBe(false);
 expect([...epochs]).toEqual([['group',1]]);expect(revoked.size).toBe(0);
});

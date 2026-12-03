import {it,expect} from 'vitest';
import {FakeAgmsgServer} from './testing/fake-agmsg-server';
import {makeHarness,group,waitFor} from './testing/test-harness';
it('reports repeated cold metadata hints without activating or applying any cold body',async()=>{
 const server=new FakeAgmsgServer({groups:[group('hot',{activityAtMs:9}),group('cold',{activityAtMs:1,joinedAtMs:1})]});
 const h=makeHarness(server,undefined,{initialSync:{readyGroupLimit:1},timing:{reconcileIntervalMs:0}});
 try{
 h.client.onDelivery(()=>{});await h.client.connect();await h.client.refreshGroupDirectory();
 expect(h.client.getGroupSyncState('agv_cold')?.state).toBe('deferred');
 const hints:string[]=[];const off=h.client.onColdGroupUpdate(id=>hints.push(id));
 for(const n of [1,2])server.pushDelivery('u1',server.makeDurableDelivery({groupId:'agv_cold',seq:String(n),senderUserId:'peer',data:{type:'text',n}}));
 await waitFor(()=>hints.length===2);expect(hints).toEqual(['agv_cold','agv_cold']);expect(h.client.getGroupSyncState('agv_cold')).toMatchObject({state:'deferred',receivedSeq:'0',appliedSeq:'0',hasUpdates:true});
 expect(server.historyGets.some(r=>r.groupId==='agv_cold')).toBe(false);off();
 }finally{await h.client.close();}
});

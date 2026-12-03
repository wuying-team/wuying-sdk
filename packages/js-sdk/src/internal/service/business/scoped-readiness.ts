import type {GroupSyncState,Projection} from '../../../model/business';
/** Current authorization facts only. Never advances the durable inbox or Store. */
export function scopedProjection(base:Projection,domain:'agents'|'models'|'conversation',facts:{control:boolean;catalog:boolean;models:boolean;groups:GroupSyncState[];binding?:{groupId:string;membershipGeneration:number};messageLink?:string}):Projection {
  let ready=facts.control&&(domain==='conversation'||facts.catalog)&&(domain!=='models'||facts.models);
  if(domain==='conversation'){
    const g=facts.groups.length===1?facts.groups[0]:undefined,b=facts.binding;
    ready=ready&&!!g&&!!b&&g.groupId===b.groupId&&g.membershipGeneration===b.membershipGeneration&&g.membershipGeneration>0&&g.state==='ready'&&['syncing','ready'].includes(facts.messageLink??'')&&
      [g.targetSeq,g.receivedSeq,g.appliedSeq].every(n=>/^\d+$/.test(n))&&BigInt(g.receivedSeq)>=BigInt(g.targetSeq)&&BigInt(g.appliedSeq)>=BigInt(g.targetSeq);
  }
  return {...base,controlReady:facts.control,readinessDomain:domain,phase:ready?'ready':'initializing',coverage:ready?'complete':'partial'};
}

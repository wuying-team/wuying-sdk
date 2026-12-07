import {Readable} from 'node:stream';
import {main} from '@wuying-cli/main';
import {withSession} from '@wuying-cli/session';
import {Profile} from '@wuying-cli/profile';
import {openAspDesktop} from '@wuying-cli/asp';
process.umask(0o077);

let sequence=0,finished=false;const pending=new Map();
const lifetime=new AbortController();
process.once('SIGTERM',()=>lifetime.abort());process.once('SIGINT',()=>lifetime.abort());
process.on('message',packet=>{if(packet?.type==='saved'){const callback=pending.get(packet.id);if(callback){pending.delete(packet.id);packet.ok?callback.resolve():callback.reject(new Error('AUTH_CHANGED'));}}});
const save=value=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(new Error('LOCAL_STORAGE'));},10000);pending.set(id,{resolve:()=>{clearTimeout(timer);resolve();},reject:error=>{clearTimeout(timer);reject(error);}});process.send({type:'credential',id,value});});
const tuple=(client,clientId)=>{const c=client.getAuthCodeCredential();return {clientId,loginToken:c.getLoginToken(),sessionId:c.getSessionId(),endUserId:c.getEndUserId(),...(c.getLoginRegionId()?{loginRegionId:c.getLoginRegionId()}:{})};};
process.once('message',async packet=>{
 if(packet?.type!=='start')return;
 let value=packet.credential;
 const environment={...process.env,WUYING_CREDENTIALS:JSON.stringify(value)};
 const profile=new Profile({profile:packet.profile,dataDir:packet.dataDir},environment);
 const adapt=owner=>Object.assign(Object.create(owner),{credentials:async()=>({value,persistent:true}),saveCredentials:async next=>{await save(next);value=next;}});
 try{
  if(packet.mode==='login'){
   const release=await profile.lock();let result;
   try{
    const ephemeral=Object.assign(Object.create(profile),{credentials:async()=>({value,persistent:false})});
    result=await withSession(ephemeral,async({client})=>tuple(client,value.clientId),{signal:lifetime.signal,timeout:packet.timeout,stderr:{write(){}}});
    const expected=value.username??value.endUserId;
    if(result.endUserId!==expected)throw Object.assign(new Error('UNAUTHENTICATED'),{code:'UNAUTHENTICATED'});
   }finally{if(value)value.password='';await release();}
   process.send({type:'result',ok:true,credential:result});
  }else if(packet.mode==='asp'){
   const release=await profile.lock();const timer=setTimeout(()=>lifetime.abort(),packet.timeout);
   try{
    const result=await openAspDesktop(adapt(profile),{resourceId:packet.desktop,regionId:packet.region},{signal:lifetime.signal,timeout:packet.timeout,viewerFd:3,embedOrigin:packet.origin,emit:async event=>{process.stdout.write(JSON.stringify({schemaVersion:1,status:'event',...event})+'\n');}});
    process.stdout.write(JSON.stringify({schemaVersion:1,...result})+'\n');
   }finally{clearTimeout(timer);await release();}
  }else if(packet.mode==='run'){
   const argv=['--data-dir',packet.dataDir,'--profile',packet.profile,'--output','json','--no-input','--timeout',String(packet.timeout),...packet.argv];
   process.exitCode=await main(argv,{env:environment,stdin:Readable.from(packet.input??''),stderr:{write(){}},stdout:process.stdout},{withSession:(owner,action,options)=>withSession(adapt(owner),action,options)});
  }else throw new Error('INVALID_ARGUMENT');
 }catch(error){const code=['UNAUTHENTICATED','LOGIN_CHALLENGE_REQUIRED','PROFILE_BUSY','CANCELLED','LOCAL_STORAGE','AUTH_CHANGED','ASP_VIEWER_CLOSED','TIMEOUT'].includes(error.code)?error.code:'AUTH_FAILED';if(packet.mode==='asp')process.stdout.write(JSON.stringify({schemaVersion:1,status:'error',error:{code,outcome:'unknown'}})+'\n');else process.send({type:'result',ok:false,code});process.exitCode=1;}
 finally{if(value)value.password='';value=undefined;delete environment.WUYING_CREDENTIALS;finished=true;if(process.connected)process.disconnect();}
});
process.on('disconnect',()=>{for(const item of pending.values())item.reject(new Error('AUTH_CHANGED'));pending.clear();if(!finished){process.kill(process.pid,'SIGTERM');setTimeout(()=>process.exit(130),1500).unref();}});

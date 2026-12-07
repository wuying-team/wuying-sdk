import {agMessageError,clientClosedError} from './errors';

interface Job {generation:number;background:boolean;run:()=>Promise<unknown>;resolve:(value:unknown)=>void;reject:(error:unknown)=>void}
/** IM admits one directory query per group socket. Queue only metadata reads;
 * publish, history, stream replay and the relay link keep their own lanes. */
export class DirectoryRequests {
 private readonly queue:Job[]=[];
 private active=false;
 private closed=false;
 private foreground=0;
 run<T>(generation:number,background:boolean,run:()=>Promise<T>):Promise<T>{
  if(this.closed)return Promise.reject(clientClosedError());
  if(this.queue.length>=64)return Promise.reject(agMessageError('OVERLOADED','Directory request queue is full',{retryable:true}));
  return new Promise<T>((resolve,reject)=>{
   this.queue.push({generation,background,run,resolve:value=>resolve(value as T),reject});this.pump();
  });
 }
 close(){this.closed=true;for(const job of this.queue.splice(0))job.reject(clientClosedError());}
 private pump(){
  if(this.closed||this.active||!this.queue.length)return;
  // Foreground navigation wins, with a background turn after eight reads.
  let index=this.queue.findIndex(job=>job.background===(this.foreground>=8));if(index<0)index=0;
  const job=this.queue.splice(index,1)[0];
  this.active=true;this.foreground=job.background?0:this.foreground+1;
  // Caller cancellation does not release this permit; only the SDK exchange
  // settling can advance the queue. Failed reads are not replayed here.
  void Promise.resolve().then(job.run).then(job.resolve,job.reject).finally(()=>{this.active=false;this.pump();});
 }
}

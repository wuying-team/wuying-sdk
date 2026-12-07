import { writeSync,closeSync } from 'node:fs';
const args=process.argv.slice(2),desktop=args[args.indexOf('--desktop')+1],region=args[args.indexOf('--region')+1];
if(desktop==='unauthenticated'){
 console.log(JSON.stringify({schemaVersion:1,status:'error',error:{code:'UNAUTHENTICATED',message:'fixture-secret-not-for-snapshot'}}));process.exit(3);
}
writeSync(3,JSON.stringify({schemaVersion:1,type:'asp-viewer',sessionId:'fixture-asp-session',url:'http://127.0.0.1:12345/#'+'a'.repeat(43)})+'\n');closeSync(3);
console.log(JSON.stringify({schemaVersion:1,status:'event',type:'asp-session',data:{resourceId:desktop,regionId:region,status:'connected'}}));
const timer=setInterval(()=>{},1000);
process.on('SIGTERM',()=>{clearInterval(timer);console.log(JSON.stringify({schemaVersion:1,status:'closed'}));process.exit(0)});

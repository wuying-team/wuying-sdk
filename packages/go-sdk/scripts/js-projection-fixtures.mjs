// Read-only verification of the JS counterpart. --update intentionally regenerates
// Go-owned golden data; this script never writes the JS workspace.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const js=path.resolve(root,'../js-sdk');
const require=createRequire(path.join(js,'package.json'));
const {build}=require('esbuild');
const temp=mkdtempSync(path.join(tmpdir(),'go-js-projection-'));
const fixture=path.join(root,'internal/business/testdata/projection.json');
try {
 await build({stdin:{contents:`export {NativeProjection,nativeEntityKey} from ${JSON.stringify(path.join(js,'src/internal/service/business/native-projection.ts'))};`,resolveDir:js,loader:'ts'},bundle:true,platform:'node',format:'esm',outfile:path.join(temp,'projection.mjs'),logLevel:'silent'});
 const {NativeProjection,nativeEntityKey}=await import('file://'+path.join(temp,'projection.mjs'));
 const data=JSON.parse(readFileSync(fixture,'utf8'));
 const actual=data.cases.map(c=>{
   const scope={tenantId:'100',userId:'human',runtimeId:'runtime',installationId:'install',authGeneration:'generation'};
   const rows=c.rows.map(data=>({table:'native_outbox',key:nativeEntityKey(data),version:String(data.ID),data}));
   const v=new NativeProjection().decode(rows,scope);
   const sorted=values=>values.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
   return {name:c.name,conversations:sorted(v.conversations.map(x=>({conversationId:x.conversationId,name:x.name,mode:x.mode,revision:x.revision}))),
     messages:sorted(v.messages.map(x=>({conversationId:x.conversationId,messageId:x.messageId,turnId:x.turnId||'',state:x.state,position:x.position,revision:x.revision,blocks:x.blocks,actor:x.sender.actor,displayName:x.sender.displayName||''}))),
     turns:sorted(v.turns.map(x=>({conversationId:x.conversationId,turnId:x.turnId,state:x.state,revision:x.revision}))),
     configs:Object.fromEntries(v.configs.map(x=>[x.conversationId,{desired:x.desired,writeVersion:x.writeVersion||'',application:x.application}]))};
 });
 if(process.argv.includes('--update')) {data.cases.forEach((c,i)=>c.expected=actual[i]);writeFileSync(fixture,JSON.stringify(data,null,2)+'\n');console.log(`Updated ${actual.length} Go-owned fixtures from JS`);}
 else {if(!isDeepStrictEqual(data.cases.map(c=>c.expected),actual))throw Error('JS projection differs from reviewed fixtures; inspect the changed contract before updating');console.log(`PASS: ${actual.length} JS projection fixtures`);}
} finally {rmSync(temp,{recursive:true,force:true});}

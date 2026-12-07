// A fresh process is necessary: httpx initializes debug at module load.
import { createOAuthCredentialProvider } from '../src/oauth.mjs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {Request,doRequest}=require('@alicloud/credentials/dist/src/providers/http.js');
if (process.argv.includes('--core-debug')) {
  try {
    createOAuthCredentialProvider('fixture', {read:async()=>{throw new Error('must not read credentials');}});
    process.exitCode=1;
  } catch (error) {
    if(error.code!=='INVALID_ARGUMENT') throw error;
    process.stdout.write('core-debug-blocked\n');
  }
} else {
const server=createServer(async(req,res)=>{
  for await (const _ of req) { /* consume dummy refresh input */ }
  res.end(JSON.stringify({access_token:'fixture-access-response',refresh_token:'fixture-refresh-response'}));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
try {
  const request=Request.builder().withProtocol('http').withHost(`127.0.0.1:${server.address().port}`)
    .withPath('/fixture').withMethod('POST').withHeaders({Authorization:'Bearer fixture-access-request'})
    .withBodyForm({refresh_token:'fixture-refresh-request'}).build();
  await doRequest(request);
  process.stdout.write('http-debug-guard-ok\n');
} finally { server.closeAllConnections();await new Promise(r=>server.close(r)); }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
test('browser login form masks and clears password, shows account and logs out',{timeout:30000},async t=>{
 const js=await build({entryPoints:[new URL('./browser-entry.mjs',import.meta.url).pathname],bundle:true,format:'esm',platform:'browser',write:false});
 let configured=false,logins=0,logouts=0;
 const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(req.url==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><body style="margin:30px;font:16px system-ui;background:#f7f8fb"><div id="root"></div><script type="module" src="/app.js"></script></body></html>');return;}
  if(req.url==='/app.js'){res.setHeader('Content-Type','text/javascript');res.end(js.outputFiles[0].text);return;}
  if(req.url==='/api/wuying-cloud/auth'){
   if(req.method==='POST'){
    let raw='';for await(const part of req)raw+=part;
    const input=JSON.parse(raw);
    assert.equal(req.headers['x-wuying-auth-ui'],'1');
    if(input.action==='login'){assert.equal(input.password,'SYNTHETIC_PASSWORD');configured=true;logins++;}
    if(input.action==='logout'){configured=false;logouts++;}
   }
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({configured,status:configured?'signed-in':'signed-out',...(configured?{username:'alice',organizationId:'fixture-org'}:{}),canImport:false,busy:false}));return;
  }
  res.statusCode=404;res.end();
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
 const dir=await mkdtemp(join(tmpdir(),'dsh-login-browser-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const html=await new Promise((resolve,reject)=>{
  const executable=process.env.CHROME_BIN||(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':process.platform==='win32'?join(process.env.ProgramFiles||'C:/Program Files','Google/Chrome/Application/chrome.exe'):'google-chrome');
  const browser=spawn(executable,['--headless=new','--no-first-run','--disable-background-networking','--disable-component-update','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=127.0.0.1;localhost','--user-data-dir='+dir,'--dump-dom','--virtual-time-budget=9000','--screenshot='+join(dir,'form.png'),'http://127.0.0.1:'+server.address().port],{stdio:['ignore','pipe','pipe']});
  let text='';browser.stdout.on('data',x=>text+=x);browser.stderr.resume();const timer=setTimeout(()=>{browser.kill();reject(Error('Browser timeout'));},25000);browser.on('error',reject);browser.on('close',code=>{clearTimeout(timer);code===0?resolve(text):reject(Error('Browser failed'));});
 });
 assert.ok(html.includes('data-auth-test="passed"'),'Browser login/logout did not complete');assert.ok(!html.includes('SYNTHETIC_PASSWORD'));assert.equal(logins,1);assert.equal(logouts,1);
});

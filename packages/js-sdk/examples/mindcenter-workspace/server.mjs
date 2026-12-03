import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url)),bundle=path.resolve(here,'../../dist-browser/index.mjs');
const port=Number(process.env.PORT||3012),host='127.0.0.1',origin=`http://${host}:${port}`;
const files=new Map([['/examples/mindcenter-workspace/',[path.join(here,'index.html'),'text/html']],['/examples/mindcenter-workspace/index.html',[path.join(here,'index.html'),'text/html']],['/examples/mindcenter-workspace/page.mjs',[path.join(here,'page.mjs'),'text/javascript']],['/examples/mindcenter-workspace/style.css',[path.join(here,'style.css'),'text/css']],['/dist-browser/index.mjs',[bundle,'text/javascript']]]);
const server=http.createServer(async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' https://appstream-center.cn-shanghai.aliyuncs.com wss:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
 if(req.headers.host!==`${host}:${port}`){res.writeHead(403).end();return}
 const pathname=new URL(req.url,origin).pathname;
 if(pathname==='/'){res.writeHead(302,{Location:'/examples/mindcenter-workspace/'}).end();return}
 if(pathname==='/examples/mindcenter-workspace/api/local-login'){
  if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-demo-request']!=='local-login'||req.headers['sec-fetch-site']!=='same-origin'){res.writeHead(403).end();return}
  try{const file=path.join(os.homedir(),'Library/Application Support/com.mindcenter.shell/auth/auth.json');const {credential:c}=JSON.parse(await fs.readFile(file,'utf8'));const value={loginToken:c.login.accessToken,sessionId:c.login.sessionId,endUserId:c.principal.end_user_id};if(!Object.values(value).every(x=>typeof x==='string'&&x.trim()))throw Error();res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(value))}catch{res.writeHead(401,{'Content-Type':'application/json'}).end('{"code":"LOCAL_LOGIN_UNAVAILABLE"}')}
  return;
 }
 if(req.method!=='GET'||!files.has(pathname)){res.writeHead(404).end();return}
 try{const [file,type]=files.get(pathname);const body=await fs.readFile(file);res.writeHead(200,{'Content-Type':type+'; charset=utf-8'}).end(body)}catch{res.writeHead(404).end()}
});
server.listen(port,host,()=>console.log(`SDK workspace: ${origin}/examples/mindcenter-workspace/`));

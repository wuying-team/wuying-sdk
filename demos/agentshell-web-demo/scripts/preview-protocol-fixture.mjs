// Isolated synthetic renderer test. It never loads SDK auth or customer data.
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { createPreviewResourceService } from './preview-resource-service.mjs';
const compiled = await build({ stdin: { resolveDir: process.cwd(), contents: `
import { installPreviewProtocol, registerBrowserPreview, releaseBrowserPreview, rewritePreviewURL } from './src/platform/preview-protocol';
globalThis.probe={};globalThis.__fixtureEpoch=1;
const handle=crypto.randomUUID().replaceAll('-','');
await installPreviewProtocol(async(_id,path)=>({status:200,mimeType:path?'text/javascript':'text/html',headers:{},bytes:new TextEncoder().encode(path?
  'let opaque=false;try{parent.document.body}catch(e){opaque=true};fetch("/api/preview-host/poll").then(()=>parent.postMessage({fixture:true,opaque,apiBlocked:false},"*")).catch(()=>parent.postMessage({fixture:true,opaque,apiBlocked:true},"*"));':
  '<!doctype html><script src="./nested.js"></script>')}));
await registerBrowserPreview({handleId:handle});
const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts allow-same-origin');frame.src='preview://localhost/remote/'+handle+'/';document.body.append(frame);
addEventListener('message',async event=>{if(event.source===frame.contentWindow&&event.data?.fixture){globalThis.probe={...event.data,origin:event.origin,sandbox:frame.getAttribute('sandbox'),rewritten:frame.src.startsWith(location.origin+'/__agentshell_preview__/')};await releaseBrowserPreview(handle);globalThis.probe.retired=rewritePreviewURL('preview://localhost/remote/'+handle+'/').startsWith('about:blank');}});
` }, bundle: true, write: false, format: 'esm', target: 'es2022', plugins: [{ name: 'fixture-only-auth', setup(builder) {
  builder.onResolve({ filter: /sdk-bridge$/ }, () => ({ path: 'fixture-auth', namespace: 'fixture' }));
  builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const getSDKConnectionSnapshot=()=>({authEpoch:globalThis.__fixtureEpoch});', loader: 'js' }));
} }] });
let handler;
const server = createServer(async (request, response) => {
  if (handler && await handler(request, response)) return;
  if (request.url === '/') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<!doctype html><script type="module" src="/fixture.js"></script>'); }
  else if (request.url === '/fixture.js') { response.writeHead(200, { 'Content-Type': 'text/javascript' }); response.end(compiled.outputFiles[0].text); }
  else { response.writeHead(404); response.end(); }
});
server.listen(0, '127.0.0.1', () => { const port = server.address().port; handler = createPreviewResourceService({ port }); process.stdout.write(JSON.stringify({ port }) + '\n'); });

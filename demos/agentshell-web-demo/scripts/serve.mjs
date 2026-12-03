import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPasswordAuthService } from './password-auth-service.mjs';
import { createPreviewResourceService } from './preview-resource-service.mjs';
import { createNativeBackendServer, selectedBackend } from './native-backend-server.mjs';
import { readFileSync } from 'node:fs';

const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const port = Number(process.env.DEMO_PORT || 3016);
if (!existsSync(path.join(directory, 'index.html'))) throw new Error('Run npm run build first');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.wasm': 'application/wasm' };
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error("DEMO_PORT must be an integer within 1024..65535");
const auth = createPasswordAuthService({ port });
const previews = createPreviewResourceService({ port });
const backend = selectedBackend();
const launch = backend === 'node' ? undefined : JSON.parse(readFileSync(path.resolve(directory, `../.cache/native/${backend}/launch.json`), 'utf8'));
const native = createNativeBackendServer({ port, backend, launch });
const server = createServer(async (request, response) => {
  if (native.handle(request, response)) return;
  try { if (await previews(request, response)) return; }
  catch { response.writeHead(500, { 'Cache-Control': 'no-store' }); response.end(); return; }
  try { if (await auth(request, response)) return; }
  catch { response.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end('{"code":"AUTH_SERVICE_FAILED"}'); return; }
  if (request.url?.startsWith('/api/')) {
    response.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end('{"code":"NOT_FOUND"}'); return;
  }
  if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405); response.end(); return; }
  let name;
  try { name = decodeURIComponent(new URL(request.url, `http://127.0.0.1:${port}`).pathname); }
  catch { response.writeHead(400); response.end(); return; }
  let file = path.resolve(directory, `.${name}`);
  if (!file.startsWith(`${directory}${path.sep}`) && file !== directory) { response.writeHead(403); response.end(); return; }
  if (!existsSync(file) || !statSync(file).isFile()) {
    if (path.extname(name)) { response.writeHead(404); response.end(); return; }
    file = path.join(directory, 'index.html');
  }
  response.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
  if (request.method === 'HEAD') { response.end(); return; }
  const stream = createReadStream(file);
  stream.on('error', () => { if (!response.headersSent) response.writeHead(500); response.end(); });
  stream.pipe(response);
});
native.attach(server);
server.once('close', () => { native.close(); auth.close(); });
server.listen(port, '127.0.0.1', () => console.log(`AgentShell Web demo (${backend} SDK): http://127.0.0.1:${port}/`));

for (const signal of ["SIGTERM","SIGINT"]) process.once(signal,()=>{native.close();auth.close();server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),2500).unref();});

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

export function selectedBackend(args = process.argv.slice(2), environment = process.env) {
  const values = args.filter(v => v.startsWith('--sdk='));
  const backend = values.at(-1)?.slice(6) ?? environment.DEMO_SDK_BACKEND ?? 'node';
  if (values.length > 1 || !['node', 'go', 'java'].includes(backend)) throw new Error('Choose --sdk=node|go|java');
  return backend;
}

/** Byte transport only. Each socket owns one native process and private SDK store. */
export function createNativeBackendServer({ port, backend, launch }) {
  const { WebSocketServer, WebSocket } = backend === 'node' ? {} : createRequire(import.meta.url)('ws');
  const origin = `http://127.0.0.1:${port}`, host = `127.0.0.1:${port}`;
  const sockets = new Set(), wss = backend === 'node' ? undefined : new WebSocketServer({ noServer: true, maxPayload: 24 * 1024 * 1024, perMessageDeflate: false });
  const allowed = req => req.headers.host === host;
  const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value)); };
  const handle = (req, res) => {
    if (req.url !== '/api/demo/backend') return false;
    if (!allowed(req) || req.method !== 'GET' || req.headers['x-demo-request'] !== 'backend-v1' || req.headers.origin && req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site') json(res, 403, { code: 'FORBIDDEN' });
    else json(res, 200, { backend });
    return true;
  };
  const attach = server => server.on('upgrade', (req, socket, head) => {
    if (backend === 'node' || !launch || req.url !== '/api/native-sdk/ws' || !allowed(req) || req.headers.origin !== origin || sockets.size >= 4) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      sockets.add(ws);
      const directory = mkdtempSync(path.join(tmpdir(), `agentshell-${backend}-`)); chmodSync(directory, 0o700);
      const environment = Object.fromEntries(['PATH', 'JAVA_HOME', 'SYSTEMROOT', 'WINDIR', 'TMPDIR', 'TEMP', 'TMP'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
      environment.DEMO_DATA_DIR = directory;
      const child = spawn(launch.command, launch.args ?? [], { cwd: launch.cwd, env: environment, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      let closed = false, pending = Buffer.alloc(0);
      const admission = setTimeout(() => cleanup(), 15000); admission.unref();
      let killTimer;
      const cleanup = () => {
        if (closed) return; closed = true; clearTimeout(admission); sockets.delete(ws);
        try { ws.close(1011, 'SDK connection closed'); } catch {}
        child.stdin.destroy(); child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), 1500); killTimer.unref();
      };
      child.once('error', () => {cleanup();rmSync(directory,{recursive:true,force:true});});
      child.once('exit', () => { cleanup(); clearTimeout(killTimer); rmSync(directory, { recursive: true, force: true }); });
      child.stderr.on('data', () => {}); // Never publish native exceptions, payloads or credentials.
      child.stdout.on('data', bytes => {
        if (closed) return;
        if (pending.length + bytes.length > 24 * 1024 * 1024) { cleanup(); return; }
        pending = Buffer.concat([pending, bytes]);
        for (;;) {
          const end = pending.indexOf(10); if (end < 0) break;
          const frame = pending.subarray(0, end); pending = pending.subarray(end + 1);
          if (!frame.length || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount + frame.length > 32 * 1024 * 1024) { cleanup(); return; }
          try {
            const value = JSON.parse(frame.toString('utf8'));
            if (value.type === 'ready') clearTimeout(admission);
            ws.send(frame.toString('utf8'), { binary: false }, error => { if (error) cleanup(); });
          } catch { cleanup(); return; }
        }
      });
      ws.on('message', (bytes, binary) => {
        if (binary || closed || child.stdin.writableLength + bytes.length > 32 * 1024 * 1024) { cleanup(); return; }
        try { JSON.parse(bytes.toString('utf8')); child.stdin.write(bytes); child.stdin.write('\n'); }
        catch { cleanup(); }
      });
      ws.once('error', cleanup); ws.once('close', cleanup);
    });
  });
  const close = () => { for (const ws of sockets) ws.terminate(); wss?.close(); };
  return { handle, attach, close };
}

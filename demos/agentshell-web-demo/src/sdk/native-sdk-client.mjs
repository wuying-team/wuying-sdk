// Demo-only transport adapter. The selected native SDK owns all business operations and state.
const MAX_FRAME = 24 * 1024 * 1024;
const MAX_QUEUE = 1024 * 1024;
const encoder = new TextEncoder();
function deferred() {
  let resolve, reject;
  const promise = new Promise((r, j) => { resolve = r; reject = j; });
  void promise.catch(() => {});
  return {promise, resolve, reject};
}
function failure(value = {}) {
  const code = typeof value.code === 'string' ? value.code : 'SDK_ERROR';
  return Object.assign(new Error(code), {code: code === 'CANCELED' ? 'CANCELLED' : code,
    outcome: typeof value.outcome === 'string' ? value.outcome : 'unknown', retryable: value.retryable === true,
    ...(typeof value.traceId === 'string' ? {traceId: value.traceId} : {})});
}
const localError = (code, outcome = 'unknown') => failure({code, outcome});
function timeout(context, mode) {
  const value = context?.timeout ?? (mode === 'stream' ? 3600000 : 60000);
  if (!Number.isInteger(value) || value < 1 || value > (mode === 'stream' ? 3600000 : 600000)) throw localError('INVALID_ARGUMENT', 'not_started');
  return value;
}
function configuration(options, config) {
  const allowedOptions = ['authCode','loginToken','sessionId','endUserId','loginRegionId'];
  const allowedConfig = ['clientId','streamingEnabled'];
  if (!options || Object.keys(options).some(k => !allowedOptions.includes(k)) || Object.keys(config).some(k => !allowedConfig.includes(k))) throw localError('INVALID_ARGUMENT', 'not_started');
  return {...options, ...config};
}
export class NativeSDKClient {
  static async connect(options, config = {}, {url = new URL('/api/native-sdk/ws', globalThis.location?.origin), socketFactory = url => new WebSocket(url)} = {}) {
    const target = new URL(url);
    if (target.protocol === 'http:') target.protocol = 'ws:';
    if (target.protocol === 'https:') target.protocol = 'wss:';
    const client = new NativeSDKClient(socketFactory(target.href));
    try { await client.initialize(configuration(options, config)); return client; }
    catch (error) { await client.close(); throw error; }
  }
  constructor(socket) {
    this.socket = socket; this.pending = new Map(); this.managers = new Map(); this.closed = false;
    this.ready = deferred(); this.opened = deferred();
    socket.addEventListener('open', () => this.opened.resolve());
    socket.addEventListener('message', event => this.receive(event.data));
    socket.addEventListener('error', () => this.shutdown(localError('TRANSPORT_ERROR')));
    socket.addEventListener('close', () => this.shutdown(localError('TRANSPORT_ERROR')));
  }
  async initialize(config) {
    const timer = setTimeout(() => this.shutdown(localError('TIMEOUT')), 60000);
    try { await this.opened.promise; this.send({type:'init',id:'init',config}); await this.ready.promise; }
    finally { clearTimeout(timer); }
  }
  send(frame) {
    if (this.closed || this.socket.readyState !== 1) throw localError('CLIENT_CLOSED');
    const raw = JSON.stringify(frame);
    if (encoder.encode(raw).byteLength > MAX_FRAME || this.socket.bufferedAmount > MAX_FRAME) throw localError('RESOURCE_EXHAUSTED');
    this.socket.send(raw);
  }
  receive(raw) {
    try {
      if (typeof raw !== 'string' || encoder.encode(raw).byteLength > MAX_FRAME) throw localError('PROTOCOL_ERROR');
      const message = JSON.parse(raw);
      if (message.id === 'init') {
        if (message.event?.error) { this.ready.reject(failure(message.event.error)); return; }
        if (message.type !== 'ready' || message.protocol !== 'agentshell-native-sdk-v1' || message.manifest?.schemaVersion !== 1 || !Array.isArray(message.manifest.methods)) throw localError('PROTOCOL_ERROR');
        this.install(message.manifest.methods); this.ready.resolve(); return;
      }
      const entry = this.pending.get(message.id);
      if (!entry) return; // Late events after local cancellation are intentionally ignored.
      if (message.type === 'started') { entry.started?.(); return; }
      const event = message.event;
      if (!event || typeof event.kind !== 'string' || typeof event.terminal !== 'boolean') throw localError('PROTOCOL_ERROR');
      if (event.error) entry.fail(failure(event.error)); else entry.event(event);
      if (event.terminal) entry.dispose();
    } catch { this.shutdown(localError('PROTOCOL_ERROR')); }
  }
  install(methods) {
    const prefixes = {agent:'Agent',conversation:'Conversation',resource:'Resource',skill:'Skill',model:'Model',cloudAgent:'CloudAgent',credit:'Credit'};
    for (const [prefix, title] of Object.entries(prefixes)) {
      const manager = Object.create(null);
      for (const method of methods.filter(m => m.name?.startsWith(prefix + '.'))) {
        const name = method.name.slice(prefix.length + 1);
        if (!/^[a-z][a-zA-Z0-9]*$/.test(name) || !['call','observe','stream'].includes(method.mode)) throw localError('PROTOCOL_ERROR');
        const publicName = method.name === 'agent.getDownloadURL' ? 'getDownloadUrl' : name;
        manager[publicName] = (context = {}, ...args) => {
          const request = method.request ? args.shift() ?? {} : {};
          if (method.mode === 'observe') return this.observe(method, context, request, args.shift());
          if (method.mode === 'stream') return this.stream(method, context, request);
          if (args.length && (!method.options || args.length !== 1 || typeof args[0] !== 'object')) return Promise.reject(localError('INVALID_ARGUMENT', 'not_started'));
          return this.call(method, context, request, args);
        };
      }
      this.managers.set(prefix, manager);
      this['build' + title + 'Manager'] = async (context = {}) => {
        await this.ready.promise;
        if (this.closed) throw localError('CLIENT_CLOSED', 'not_started');
        if (context.signal?.aborted) throw localError('CANCELLED', 'not_started');
        return manager;
      };
    }
  }
  begin(method, context, request, options, handlers) {
    if (this.closed) throw localError('CLIENT_CLOSED', 'not_started');
    if (context.signal?.aborted) throw localError('CANCELLED', 'not_started');
    if (this.pending.size >= 64) throw localError('RESOURCE_EXHAUSTED', 'not_started');
    const id = crypto.randomUUID();
    const entry = { ...handlers, disposed:false, sent:false };
    entry.dispose = () => {
      if (entry.disposed) return; entry.disposed = true;
      clearTimeout(entry.timer); context.signal?.removeEventListener('abort', entry.abort); this.pending.delete(id);
    };
    entry.stop = (error, notify = true) => {
      if (entry.disposed) return;
      if (entry.sent && !this.closed) { try { this.send({type:'cancel',id}); } catch {} }
      if(notify)entry.fail(error); entry.dispose();
    };
    entry.abort = () => entry.stop(localError('CANCELLED', entry.sent ? 'unknown' : 'not_started'), !entry.observing);
    const duration = timeout(context, method.mode);
    entry.timer = setTimeout(() => entry.stop(localError('TIMEOUT')), duration);
    entry.initialized = () => clearTimeout(entry.timer);
    this.pending.set(id, entry); context.signal?.addEventListener('abort', entry.abort, {once:true});
    // File bytes use the existing binary staging ABI, encoded only for this local transport.
    void (async () => {
      let body = {...request}, data;
      if (method.data) {
        const file = body.file;
        if (!(file instanceof Blob) || !file.size || file.size > 10*1024*1024) throw localError('INVALID_ARGUMENT', 'not_started');
        delete body.file;
        body.mime = file.type || 'application/octet-stream';
        const bytes = new Uint8Array(await file.arrayBuffer());
        const pieces=[]; for(let i=0;i<bytes.length;i+=32768) pieces.push(String.fromCharCode(...bytes.subarray(i,i+32768)));
        data = btoa(pieces.join(''));
      }
      if (entry.disposed) return;
      const envelope = {request:body,...(options.length ? {options} : {})};
      const milliseconds = method.mode === 'observe' ? 0 : duration;
      this.send({type:'start',id,method:method.name,envelope,timeoutMillis:milliseconds,...(data ? {data} : {})}); entry.sent = true;
    })().catch(error => entry.stop(error));
    return entry;
  }
  call(method, context, request, options) {
    const result = deferred();
    try { this.begin(method,context,request,options,{fail:result.reject,event:e => {if(e.kind!=='result'||!e.terminal)throw localError('PROTOCOL_ERROR');result.resolve(e.data);}}); }
    catch(error){result.reject(error)}
    return result.promise;
  }
  observe(method, context, request, observer) {
    const admission = deferred(); let initialized=false, entry;
    if (typeof observer !== 'function' && (!observer || typeof observer.onSnapshot !== 'function' || typeof observer.onError !== 'function')) return Promise.reject(localError('INVALID_ARGUMENT', 'not_started'));
    const subscription = {unsubscribe:() => {entry?.stop(localError('CANCELLED'), false);}};
    const admit = () => {initialized=true;entry.observing=true;entry.initialized();admission.resolve(subscription);};
    try { entry=this.begin(method,context,request,[],{
      started: () => {if(!initialized)admit()},
      fail: error => {if(initialized){try{observer.onError?.(error)}catch{}}else{admission.reject(error);entry?.stop(error,false)}},
      event: e => {
        if(e.kind!=='snapshot')throw localError('PROTOCOL_ERROR');
        if(!initialized)admit();
        try {if(typeof observer==='function')observer(e.data);else observer.onSnapshot(e.data)}catch{subscription.unsubscribe()}
      },
    }); } catch(error){admission.reject(error)}
    return admission.promise;
  }
  stream(method, context, request) {
    const accepted=deferred(), result=deferred();let queue=[], queuedBytes=0, waiting, ended=false, error, entry;
    const finish = err => {
      if(ended)return;ended=true;error=err;
      if(err){accepted.reject(err);result.reject(err);queue=[];queuedBytes=0;waiting?.reject(err)}else waiting?.resolve({done:true});waiting=undefined;
    };
    try { entry=this.begin(method,context,request,[],{fail:finish,event:e=>{
      if(e.kind==='accepted'){accepted.resolve(e.data);return}
      if(e.kind==='completed'){result.resolve(e.data);finish();return}
      if(e.kind!=='chunk')throw localError('PROTOCOL_ERROR');
      if(waiting){waiting.resolve({value:e.data,done:false});waiting=undefined;return}
      const bytes=encoder.encode(JSON.stringify(e.data)).byteLength;
      if(queue.length>=256 || queuedBytes+bytes>MAX_QUEUE){entry.stop(localError('CALLBACK_OVERFLOW'));return}
      queue.push({value:e.data,bytes});queuedBytes+=bytes;
    }}); }catch(e){finish(e)}
    return {accepted:accepted.promise,result:result.promise,
      cancel:async(ctx={})=>{const value=await accepted.promise;return this.managers.get('conversation').cancelTurn(ctx,{runtimeId:value.runtimeId,conversationId:value.conversationId,turnId:value.turnId})},
      [Symbol.asyncIterator](){return {
        next(){if(queue.length){const item=queue.shift();queuedBytes-=item.bytes;return Promise.resolve({value:item.value,done:false})}if(ended)return error?Promise.reject(error):Promise.resolve({done:true});if(waiting)return Promise.reject(localError('INVALID_ARGUMENT'));waiting=deferred();return waiting.promise},
        async return(){entry?.stop(localError('CANCELLED'));return {done:true}},
      }},
    };
  }
  shutdown(error) {
    if(this.closed)return;this.closed=true;this.opened.reject(error);this.ready.reject(error);
    for(const entry of [...this.pending.values()]){entry.fail(error);entry.dispose()}
    try{this.socket.close()}catch{}
  }
  async close(){this.shutdown(localError('CLIENT_CLOSED'))}
}

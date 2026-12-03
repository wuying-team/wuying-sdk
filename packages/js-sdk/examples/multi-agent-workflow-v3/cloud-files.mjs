// Independent cloud resources; no message transport or simulated content.
export function safeDownloadUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('不安全的下载地址');
  return url.href;
}
export function mountCloudFiles(root, kind, getSession) {
  const el = (tag, text = '') => Object.assign(document.createElement(tag), {textContent: text});
  const button = text => Object.assign(el('button', text), {type: 'button'});
  const field = (label, node) => { const wrapper = el('label', label); wrapper.append(node); root.append(wrapper); return node; };
  const knowledge = kind === 'knowledge';
  root.replaceChildren(el('p', knowledge ? '查询关联知识库及文件。业务实例 ID / 类型需由服务端确认，不自动使用桌面内 Agent ID。' : '当前账号的文件空间。独立于会话，可浏览目录、搜索、下载和删除文件。'));
  let generation = 0, controller, loading = false, spaces = [], current, page = 1, folders = [];
  const instance = knowledge ? field('业务实例 ID', el('input')) : null;
  const type = knowledge ? field('业务 AgentType（不默认 OpenClaw）', el('input')) : null;
  const load = button(knowledge ? '查询知识库' : '加载文件空间'); root.append(load);
  const select = field(knowledge ? '知识库空间' : '文件空间', el('select'));
  const search = field('搜索文件名', Object.assign(el('input'), {type:'search', placeholder:'输入文件名称'}));
  const bar = el('div'); bar.className = 'resource-actions';
  const find = button('搜索'), up = button('返回上级'), prev = button('上一页'), next = button('下一页');
  bar.append(find, up, prev, next); root.append(bar);
  up.hidden = knowledge;
  const status = el('p'); status.setAttribute('role','status');
  const list = el('div'); list.className = 'resource-list'; root.append(status, list);
  function controls() {
    load.disabled = loading; find.disabled = loading || !current; select.disabled = loading || !spaces.length;
    up.disabled = loading || !folders.length; prev.disabled = loading || !current || page === 1;
    next.disabled = true;
  }
  function invalidate() { generation++; controller?.abort(); loading = false; list.replaceChildren(); controls(); }
  function reset() { invalidate(); spaces=[]; current=undefined; page=1; folders=[]; select.replaceChildren(); search.value=''; if(instance)instance.value=''; if(type)type.value=''; status.textContent='连接账号后查询。'; controls(); }
  async function run(work) {
    invalidate(); controller = new AbortController(); const id = generation;
    const session = getSession();
    if (!session) { status.textContent='请先连接账号。'; return; }
    const abort = () => controller?.abort();
    session.signal.addEventListener('abort', abort, {once:true});
    const context = {signal:controller.signal, timeout:30000}; loading=true; controls(); status.textContent='查询中…';
    try { await work(session.api, context, () => id === generation && !context.signal.aborted && !session.signal.aborted); }
    catch(error) { if(id===generation && !context.signal.aborted) status.textContent='请求失败，请检查登录授权、资源参数及服务支持范围。' + (typeof error?.requestId==='string' && /^[\w-]{1,80}$/.test(error.requestId) ? ` requestId=${error.requestId}` : ''); }
    finally { session.signal.removeEventListener('abort',abort); if(id===generation){loading=false; const enabledNext=next.dataset.more==='true'; controls(); next.disabled=!enabledNext || !current;} }
  }
  function downloadAction(row, api, context, valid) {
    const b = button('获取下载链接');
    b.onclick=async()=>{
      if(b.disabled)return; b.disabled=true;
      try {
        const value = knowledge
          ? (await api.downloadKnowledgeFiles(context,{knowledgeSpaceId:current.spaceId, files:[{fileId:row.fileId,fileName:row.fileName}]}))[0]
          : await api.getDownloadUrl(context,{regionId:current.regionId,wyDriveId:current.wyDriveId,fileId:row.fileId});
        if(!valid())return;
        const a=el('a','下载文件');a.href=safeDownloadUrl(value.url);a.target='_blank';a.rel='noopener noreferrer';b.replaceWith(a);
      } catch { if(valid()){status.textContent='下载链接获取失败，请重新查询后重试。';b.disabled=false;} }
    }; return b;
  }
  async function files() {
    if(!current)return;
    next.dataset.more='false';
    await run(async(api,context,valid)=>{
      const folder=folders.at(-1);
      const result=knowledge
        ? await api.listKnowledgeFiles(context,{knowledgeSpaceId:current.spaceId,fileNameFilter:search.value.trim(),pageNumber:page,pageSize:20})
        : await api.describeWyDriveFiles(context,{regionId:current.regionId,wyDriveId:current.wyDriveId,parentFolderId:folder?.fileId,fileNameFilter:search.value.trim(),pageNumber:page,pageSize:20});
      if(!valid())return;
      status.textContent=`${current.spaceName || current.name} / ${folders.map(f=>f.fileName).join('/') || '根目录'} · 第 ${page} 页 · 共 ${result.totalCount} 项`;
      next.dataset.more=String(page*20<result.totalCount);
      if(!result.files.length)list.append(el('p','没有匹配的文件。'));
      for(const row of result.files){
        const card=el('article');card.className='card';card.append(el('strong',row.fileName),el('small',`${row.fileType} · ${row.status || '状态未知'} · ${row.fileSize ?? row.size ?? 0} bytes`));
        const actions=el('div');actions.className='resource-actions';
        if(!knowledge && row.fileType==='folder') {const open=button('打开目录');open.onclick=()=>{folders.push(row);page=1;search.value='';void files();};actions.append(open);}
        else {
          actions.append(downloadAction(row,api,context,valid));
          if(!knowledge){const del=button('删除');del.onclick=async()=>{
            if(del.disabled || !confirm(`确认删除文件“${row.fileName}”？此操作可能无法恢复。`))return;
            del.disabled=true;
            try{await api.deleteWyDriveFile(context,{regionId:current.regionId,wyDriveId:current.wyDriveId,fileId:row.fileId,fileName:row.fileName,eTag:row.eTag,isSyncDisk:current.enableAutoSync});if(valid())await files();}
            catch{if(valid())status.textContent='删除失败或结果待确认，请重新查询核对，不要重复提交。';}
          };actions.append(del);}
        }
        card.append(actions);list.append(card);
      }
    });
  }
  load.onclick=()=>{current=undefined;spaces=[];select.replaceChildren();folders=[];page=1;next.dataset.more='false';void run(async(api,context,valid)=>{
    if(knowledge && (!instance.value.trim() || !type.value.trim())){status.textContent='请填写服务端确认的业务实例 ID 和 AgentType。';return;}
    const result=knowledge?await api.listAgentKnowledgeSpaces(context,{agentId:instance.value.trim(),agentType:type.value.trim()}):await api.describeWyDrives(context,{});
    if(!valid())return;spaces=knowledge?result:result.drives;
    const empty=el('option','请选择空间');empty.value='';select.append(empty);
    spaces.forEach((s,i)=>{const o=el('option',s.spaceName || s.name || s.spaceId || s.wyDriveId);o.value=String(i);select.append(o);});
    status.textContent=spaces.length ? `已加载 ${spaces.length} 个空间，请选择。` + (knowledge?'':` 已用 ${result.usedSize} / ${result.totalSize} bytes`) : '当前账号或资源未返回空间。';
  });};
  select.onchange=()=>{invalidate();current=select.value===''?undefined:spaces[Number(select.value)];page=1;folders=[];search.value='';void files();};
  find.onclick=()=>{page=1;void files();};search.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();find.click();}};
  up.onclick=()=>{folders.pop();page=1;void files();};prev.onclick=()=>{page--;void files();};next.onclick=()=>{page++;void files();};
  for(const input of [instance,type].filter(Boolean)) input.oninput=()=>{invalidate();current=undefined;spaces=[];select.replaceChildren();status.textContent='条件已修改，请重新查询。';controls();};
  reset(); return {reset};
}

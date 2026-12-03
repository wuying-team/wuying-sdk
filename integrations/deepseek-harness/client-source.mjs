import React,{useEffect,useRef,useState} from 'react';
import {registerAuthenticationUI} from './auth-ui.mjs';
export const inject=['slots','sidebarRightTabs'];
const TYPE='dsh-wuying-cloud-desktops/asp';
const messages={UNAUTHENTICATED:'请先在 DSH Host 配置无影用户登录。',TARGET_NOT_ALLOWED:'目标不在插件允许列表中。',ORIGIN_NOT_ALLOWED:'当前 GUI 来源未获准嵌入播放器。',VIEWER_BUSY:'已有播放器连接，请先刷新状态并断开。',UNSUPPORTED:'该登录方式不支持桌面流化，请使用用户登录。',ASP_START_TIMEOUT:'启动超时，请检查 CLI 登录与连接状态。',ASP_PROCESS_FAILED:'播放器进程未能继续。'};
const style={height:'100%',display:'flex',flexDirection:'column',minHeight:0,gap:'10px',padding:'12px',boxSizing:'border-box',color:'inherit',font:'inherit'};
async function api(input,signal){
  const response=await fetch('/api/wuying-asp/session',input?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),signal}:{signal});
  const value=await response.json();
  if(!response.ok)throw Object.assign(new Error(messages[value.code]||`连接不可用（${value.code||response.status}）`),{code:value.code});
  return value;
}
export function AspPanel(){
  const [desktop,setDesktop]=useState(''),[region,setRegion]=useState('cn-hangzhou'),[state,setState]=useState('idle'),[error,setError]=useState(''),[url,setUrl]=useState('');
  const active=useRef(),pending=useRef();
  useEffect(()=>()=>{
    pending.current?.abort();
    if(active.current)void api({action:'close',id:active.current}).catch(()=>{});
    active.current=undefined;
  },[]);
  const close=async()=>{
    pending.current?.abort();setUrl('');setError('');
    if(!active.current){setState('idle');return}
    const id=active.current;setState('closing');
    try{await api({action:'close',id});active.current=undefined;setState('closed')}catch(e){setError(e.message);setState('error')}
  };
  const connect=async()=>{
    if(pending.current)return;
    const controller=new AbortController();pending.current=controller;setError('');setState('starting');
    try{
      const value=await api({action:'open',desktop:desktop.trim(),region:region.trim(),origin:location.origin},controller.signal);
      active.current=value.id;
      if(controller.signal.aborted){await api({action:'close',id:value.id});return}
      setUrl(value.url);setState('viewer_ready');
    }catch(e){if(!controller.signal.aborted){setError(e.message);setState('error')}}finally{pending.current=undefined}
  };
  const refresh=async()=>{try{const value=await api();active.current=value.id;setState(value.state);if(value.code)setError(messages[value.code]||value.code)}catch(e){setError(e.message)}};
  const busy=['starting','viewer_ready','connecting','connected','closing'].includes(state);
  return React.createElement('section',{style,'data-wuying-asp-panel':true},
    React.createElement('strong',null,'云电脑流化'),
    React.createElement('p',{style:{margin:0,fontSize:'12px',opacity:.75}},'连接已授权桌面。断开只结束当前画面连接，不关机，也不取消 Agent 任务。'),
    React.createElement('label',null,'桌面 ID ',React.createElement('input',{value:desktop,onChange:e=>setDesktop(e.target.value),disabled:busy,placeholder:'ecd-…',style:{width:'100%',boxSizing:'border-box'}})),
    React.createElement('label',null,'地域 ',React.createElement('input',{value:region,onChange:e=>setRegion(e.target.value),disabled:busy,placeholder:'cn-hangzhou',style:{width:'100%',boxSizing:'border-box'}})),
    React.createElement('div',{style:{display:'flex',gap:'8px'}},
      React.createElement('button',{onClick:connect,disabled:busy||!desktop.trim()||!region.trim()},'连接桌面'),
      React.createElement('button',{onClick:close,disabled:!busy&&!active.current},'断开'),
      React.createElement('button',{onClick:refresh},'刷新状态')),
    React.createElement('div',{'aria-live':'polite',role:error?'alert':'status',style:{fontSize:'12px'}},error||({idle:'尚未连接',starting:'正在启动播放器…',viewer_ready:'播放器已打开；连接结果见画面顶部',connected:'桌面已连接',closing:'正在断开…',closed:'连接已关闭',disconnected:'已断开'}[state]||state)),
    url?React.createElement('iframe',{src:url,title:'无影云电脑流化画面',referrerPolicy:'no-referrer',sandbox:'allow-scripts allow-same-origin allow-forms allow-pointer-lock',allowFullScreen:true,style:{flex:1,minHeight:'240px',width:'100%',border:0,background:'#101827'}}):React.createElement('div',{style:{flex:1,minHeight:'120px',display:'grid',placeItems:'center',opacity:.55}},'输入桌面 ID 和地域后连接')
  );
}
export function apply(ctx){
  registerAuthenticationUI(ctx);
  ctx.effect(()=>ctx.sidebarRightTabs.register({id:TYPE,kind:'wuying-asp',title:()=> '云电脑流化',keepMounted:true,guide:[{id:TYPE,order:90,title:()=> '云电脑流化',description:()=> '在 DSH 内连接已授权的无影云电脑'}]}),'wuying ASP tab');
  ctx.effect(()=>ctx.slots.inject('sidebar.right.pane.tab',()=>ctx.slots.register({name:'sidebar.right.pane.tab',key:TYPE},AspPanel)),'wuying ASP panel');
}

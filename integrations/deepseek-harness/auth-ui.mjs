import React,{useEffect,useRef,useState} from 'react';
const h=React.createElement;
const PATH='/api/wuying-cloud/auth';
const messages={UNAUTHENTICATED:'登录态不可用，请重新登录。',LOGIN_CHALLENGE_REQUIRED:'账号需要额外验证，请先在无影客户端完成验证后重新登录。',PROFILE_BUSY:'CLI 正在执行其他操作，请稍后重试。',AUTH_BUSY:'已有登录或退出操作正在进行。',AUTH_CHANGED:'登录状态已变化，请刷新后重试。',CANCELLED:'登录已取消。',AUTH_FAILED:'登录未完成，请检查账号与网络后重试。',INVALID_ARGUMENT:'请完整填写组织 ID、用户名和密码。',ORIGIN_NOT_ALLOWED:'当前页面不能进行账号操作。'};
export async function accountApi(input,signal){
 const response=await fetch(PATH,input?{method:'POST',headers:{'Content-Type':'application/json','X-Wuying-Auth-UI':'1'},body:JSON.stringify(input),signal,cache:'no-store'}:{signal,cache:'no-store'});
 const value=await response.json();
 if(!response.ok)throw new Error(messages[value.code]||'账号操作失败，请稍后重试。');
 return value;
}
export function AuthenticationPanel(){
 const [state,setState]=useState(),[org,setOrg]=useState(''),[username,setUsername]=useState(''),[password,setPassword]=useState(''),[editing,setEditing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const pending=useRef(),mounted=useRef(false),revision=useRef(0);
 useEffect(()=>{mounted.current=true;const c=new AbortController(),version=revision.current;accountApi(undefined,c.signal).then(value=>{if(mounted.current&&version===revision.current)setState(value);}).catch(e=>{if(!c.signal.aborted&&version===revision.current)setError(e.message);});return()=>{mounted.current=false;revision.current++;c.abort();pending.current?.abort();};},[]);
 const act=async input=>{
  if(pending.current)return;const c=new AbortController(),version=++revision.current;pending.current=c;setBusy(true);setError('');setPassword('');
  try{const current=await accountApi(input,c.signal);if(mounted.current&&version===revision.current){setState(current);setEditing(false);}}catch(e){if(!c.signal.aborted&&version===revision.current)setError(e.message);}
  finally{if(input)input.password='';pending.current=undefined;if(mounted.current&&version===revision.current){setBusy(false);try{const current=await accountApi();if(mounted.current&&version===revision.current)setState(current);}catch{}}}
 };
 const submit=event=>{event.preventDefault();void act({action:'login',method:'organization',organizationId:org.trim(),username:username.trim(),password});};
 const field=(label,props)=>h('label',{style:{display:'grid',gap:6}},label,h('input',{...props,disabled:busy,required:true,maxLength:512,style:{font:'inherit',padding:9,border:'1px solid #9ba5b555',borderRadius:7,background:'transparent',color:'inherit'}}));
 return h('section',{'data-wuying-auth-panel':true,style:{display:'grid',gap:14,maxWidth:520,padding:'16px 0',font:'inherit',color:'inherit'}},
  h('strong',null,'无影账号'),
  h('div',{'aria-live':'polite',role:'status'},state?.configured?`已登录：${state.username}${state.organizationId?`（${state.organizationId}）`:''}`:'尚未登录'),
  h('p',{style:{margin:0,fontSize:13,opacity:.7}},'登录后即可在会话中使用无影工具。密码仅用于本次登录，不会写入聊天或保存；会话凭据由 DSH 管理。'),
  state?.configured&&!editing?h('div',{style:{display:'flex',gap:10}},h('button',{onClick:()=>{setOrg(state.organizationId??'');setUsername(state.username??'');setPassword('');setEditing(true);},disabled:busy},'重新登录'),h('button',{onClick:()=>act({action:'logout'}),disabled:busy},'退出登录')):h('form',{onSubmit:submit,style:{display:'grid',gap:12}},
   field('组织 ID',{name:'organizationId',value:org,onChange:e=>setOrg(e.target.value),autoComplete:'organization'}),
   field('用户名',{name:'username',value:username,onChange:e=>setUsername(e.target.value),autoComplete:'username'}),
   field('密码',{name:'password',type:'password',value:password,onChange:e=>setPassword(e.target.value),autoComplete:'current-password'}),
   h('div',{style:{display:'flex',gap:10}},h('button',{type:'submit',disabled:busy||!org.trim()||!username.trim()||!password},busy?'正在登录…':'登录'),busy?h('button',{type:'button',onClick:()=>pending.current?.abort()},'取消'):null,editing?h('button',{type:'button',disabled:busy,onClick:()=>{setPassword('');setEditing(false);}},'返回'):null)),
  !state?.configured&&state?.canImport?h('button',{onClick:()=>act({action:'login',method:'existing-cli'}),disabled:busy},'导入已有 CLI 登录态'):null,
  error?h('div',{role:'alert',style:{color:'#cc4050'}},error):null,
  h('small',{style:{opacity:.6}},'显示本地保存的登录状态，工具调用时会校验凭据。退出不会停止已经提交的远程 Agent 任务。'));
}
export function registerAuthenticationUI(ctx){
 ctx.effect(()=>ctx.slots.inject('plugins.bundle.config',()=>ctx.slots.register({name:'plugins.bundle.config',key:'dsh-wuying-cloud-desktops'},AuthenticationPanel)),'wuying account settings');
}

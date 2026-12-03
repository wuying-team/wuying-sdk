import React from 'react';
import {createRoot} from 'react-dom/client';
import {AuthenticationPanel} from './auth-ui.mjs';
createRoot(document.getElementById('root')).render(React.createElement(AuthenticationPanel));
const wait=async predicate=>{for(let n=0;n<100;n++){if(predicate())return;await new Promise(r=>setTimeout(r,40));}throw Error('Browser state timeout');};
const enter=(name,value)=>{const input=document.querySelector(`input[name="${name}"]`);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));};
const button=text=>[...document.querySelectorAll('button')].find(x=>x.textContent===text);
async function run(){
 await wait(()=>document.querySelector('input[name="password"]'));
 if(document.querySelector('input[name="password"]').type!=='password')throw Error('Password field is not masked');
 enter('organizationId','fixture-org');enter('username','alice');enter('password','SYNTHETIC_PASSWORD');
 await wait(()=>!button('登录').disabled);document.querySelector('form').requestSubmit();
 await wait(()=>button('退出登录'));
 if(!document.body.textContent.includes('alice'))throw Error('Account not displayed');
 button('重新登录').click();await wait(()=>document.querySelector('input[name="password"]'));
 if(document.querySelector('input[name="password"]').value)throw Error('Password retained');
 button('返回').click();await wait(()=>button('退出登录'));button('退出登录').click();
 await wait(()=>document.body.textContent.includes('尚未登录')&&button('登录'));
 document.body.dataset.authTest='passed';
}
run().catch(()=>{document.body.dataset.authTest='failed';});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import * as React from 'react';

test('packaged client activates its account and ASP contributions under the DSH tab contract',async()=>{
 let registration;
 vm.runInNewContext(await readFile(new URL('./client.js',import.meta.url),'utf8'),{window:{__ModuleLoader__:{load(value){registration=value;}}}});
 assert.equal(registration.id,'dsh-wuying-cloud-desktops');
 const client=registration.factory(name=>{assert.equal(name,'react');return React;});
 assert.deepEqual(Array.from(client.inject),['slots','sidebarRightTabs']);
 const tabs=[],slots=[],disposers=[];
 const ctx={effect(fn){const dispose=fn();disposers.push(dispose);return dispose;},
  sidebarRightTabs:{register(definition){
   // DSH SidebarRightTabRegistry.register consumes guide as an array and
   // dispatches the sidebar body by the definition's implementation id.
   assert.ok(Array.isArray(definition.guide),'DSH requires a guide entry array');
   assert.ok(definition.guide.length>0);
   assert.equal(new Set(definition.guide.map(entry=>entry.id)).size,definition.guide.length);
   for(const entry of definition.guide){assert.equal(typeof entry.id,'string');assert.ok(entry.id);assert.equal(typeof entry.title(),'string');}
   tabs.push(definition);return()=>tabs.splice(tabs.indexOf(definition),1);
  }},slots:{inject(_name,fn){return fn();},register(definition,Component){
   const contribution={...definition,Component};slots.push(contribution);return()=>slots.splice(slots.indexOf(contribution),1);
  }}};
 client.apply(ctx);
 assert.equal(tabs.length,1);assert.equal(tabs[0].kind,'wuying-asp');
 assert.equal(slots.length,2);
 assert.equal(slots.find(x=>x.name==='sidebar.right.pane.tab').key,tabs[0].id);
 assert.equal(slots.find(x=>x.name==='plugins.bundle.config').key,registration.id);
 for(const dispose of disposers.reverse())dispose();
 assert.equal(tabs.length,0);assert.equal(slots.length,0);
});

import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir,copyFile,cp,rm} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=dirname(fileURLToPath(import.meta.url));
const cli=resolve(root,'../../packages/cli');
const sdk=resolve(root,'../../packages/js-sdk');
const require=createRequire(import.meta.url);
const cliRequire=createRequire(join(cli,'package.json'));
let esbuild;
try{esbuild=require('esbuild');}
catch{esbuild=createRequire(join(sdk,'package.json'))('esbuild');}
// Keep the SDK/CLI as the source owners. Only generated release assets are copied.
const sdkRoot=dirname(dirname(cliRequire.resolve('@wuying-team/wuying-sdk')));
for(const name of ['dist/index.mjs','dist/index.js','dist-browser/index.mjs'])await readFile(join(sdkRoot,name));
const banner={js:'import {createRequire as __wuyingRequire} from "node:module";const require=__wuyingRequire(import.meta.url);'};
const shared={bundle:true,platform:'node',format:'esm',target:'node24',minify:true,nodePaths:[join(cli,'node_modules'),join(root,'node_modules')],external:['indexeddbshim','@wuying-team/wuying-sdk'],banner};
await esbuild.build({...shared,entryPoints:[join(cli,'bin/wuying.mjs')],outfile:join(root,'wuying-current.mjs')});
await esbuild.build({...shared,entryPoints:[join(root,'auth-worker-entry.mjs')],outfile:join(root,'auth-worker.mjs'),alias:Object.fromEntries(['main','session','profile','asp'].map(name=>['@wuying-cli/'+name,join(cli,'src',name+'.mjs')]))});
for(const name of ['asp-viewer.mjs','asp-viewer.html'])await copyFile(join(cli,'src',name),join(root,name));
await copyFile(join(cli,'scripts/patch-idb.mjs'),join(root,'patch-idb.mjs'));
const client=await esbuild.build({entryPoints:[join(root,'client-source.mjs')],bundle:true,platform:'browser',format:'cjs',target:'es2022',external:['react'],write:false});
await writeFile(join(root,'client.js'),'window.__ModuleLoader__.load({id:"dsh-wuying-cloud-desktops",factory(require){const module={exports:{}};const exports=module.exports;\n'+client.outputFiles[0].text+'\nreturn module.exports;}});\n');
const destination=join(root,'vendor/wuying-sdk');
await rm(destination,{recursive:true,force:true});
await mkdir(destination,{recursive:true});
for(const name of ['dist','dist-browser'])await cp(join(sdkRoot,name),join(destination,name),{recursive:true,filter:path=>!path.endsWith('.map')});
const manifest=JSON.parse(await readFile(join(sdkRoot,'package.json'),'utf8'));
const fields=['name','version','description','main','module','types','exports','type','engines','license'];
await writeFile(join(destination,'package.json'),JSON.stringify(Object.fromEntries(fields.filter(k=>manifest[k]!==undefined).map(k=>[k,manifest[k]])),null,2)+'\n');
await writeFile(join(root,'wuying.cmd'),'@echo off\r\nsetlocal DisableDelayedExpansion\r\nnode "%~dp0wuying-current.mjs" --data-dir "%~dp0data" --profile dsh %*\r\nexit /b %errorlevel%\r\n');
console.log(JSON.stringify({built:['auth-worker.mjs','client.js','wuying-current.mjs','asp-viewer.mjs','asp-viewer.html','patch-idb.mjs','wuying.cmd','vendor/wuying-sdk']}));

/* Development-only overlay of the pinned Node public DTO contract. Runtime has no Node dependency. */
const fs=require('fs'),path=require('path'),cp=require('child_process');
const root=path.resolve(__dirname,'..'),repo=path.dirname(root),baseline='4d52a1af8010507a829f3817c0b43c37fdd97a6e';
const ts=require(process.env.WUYING_TYPESCRIPT_PATH||require.resolve('typescript',{paths:[path.join(repo,'js-sdk')]}));
const out=path.join(root,'src/main/java/com/aliyun/wuying/sdk/model'),declarations=new Map(),stringEnums=new Set();
const rename={Config:'ConversationSettings',BusinessError:'BusinessException',Context:'CallContext'};
const existing=()=>new Set(fs.readdirSync(out).filter(x=>x.endsWith('.java')).map(x=>x.slice(0,-5)));
const read=relative=>{const disk=fs.readFileSync(path.join(repo,relative.replace(/^wuying-sdk-nodejs\//,'js-sdk/')),'utf8');const frozen=cp.execFileSync('git',['-C',repo,'show',baseline+':'+relative],{encoding:'utf8'});if(disk!==frozen)throw Error('Modified Node reference: '+relative);return frozen;};
const dtoSources=['model/business.ts','model/web-workspace.ts','model/agent.ts','model/credit.ts','model/desktop.ts','model/knowledge.ts','model/skill.ts','model/wydrive.ts','manager/cloud-agent-manager.ts','manager/skill-manager.ts','manager/credit-manager.ts'];
for(const relative of dtoSources.map(x=>'wuying-sdk-nodejs/src/'+x)){
 const source=ts.createSourceFile(relative,read(relative),ts.ScriptTarget.Latest,true);
 for(const node of source.statements){
  if(ts.isEnumDeclaration(node)&&node.members.every(m=>m.initializer&&ts.isStringLiteral(m.initializer)))stringEnums.add(node.name.text);
  if(ts.isInterfaceDeclaration(node)||ts.isTypeAliasDeclaration(node))declarations.set(node.name.text,{node,source,relative});
 }
}
const skip=new Set(['Context','Subscription','SubscriptionListener','BusinessError','MessageStream','Page','Snapshot','StreamChunk','ClientOptions','AgentManager','ConversationManager','ResourceManager','CreditPackageQuery']);
function parts(node){if(ts.isParenthesizedTypeNode(node))return parts(node.type);if(ts.isTypeLiteralNode(node))return node.members;if(ts.isIntersectionTypeNode(node)||ts.isUnionTypeNode(node))return node.types.flatMap(parts);return [];}
function stringType(node,seen=new Set()){
 if(!node)return false;if(node.kind===ts.SyntaxKind.StringKeyword||ts.isLiteralTypeNode(node)&&ts.isStringLiteral(node.literal))return true;
 if(ts.isUnionTypeNode(node))return node.types.every(n=>stringType(n,seen)||n.kind===ts.SyntaxKind.UndefinedKeyword||ts.isLiteralTypeNode(n)&&n.literal.kind===ts.SyntaxKind.NullKeyword);
 if(ts.isTypeReferenceNode(node)){const name=node.typeName.getText().replace(/^W\./,'');if(stringEnums.has(name))return true;if(seen.has(name))return false;const d=declarations.get(name);if(d&&ts.isTypeAliasDeclaration(d.node)){seen.add(name);return stringType(d.node.type,seen);}}return false;
}
const objects=new Set([...declarations].filter(([name,{node}])=>!skip.has(name)&&(ts.isInterfaceDeclaration(node)||parts(node.type).length)).map(([n])=>rename[n]||n));
let names=new Set([...existing(),...objects]);
function type(node,nested,name){
 if(!node)return 'Object';if(stringType(node))return 'String';if(ts.isIndexedAccessTypeNode(node)&&stringType(node.indexType))return 'String';if(ts.isLiteralTypeNode(node)&&ts.isNumericLiteral(node.literal))return 'Long';
 if(node.kind===ts.SyntaxKind.BooleanKeyword)return 'Boolean';if(node.kind===ts.SyntaxKind.NumberKeyword)return 'Long';
 if(ts.isArrayTypeNode(node))return 'java.util.List<'+type(node.elementType,nested,name+'Item')+'>';
 if(ts.isTypeOperatorNode(node))return type(node.type,nested,name);
 if(ts.isTypeReferenceNode(node)){
  const n=node.typeName.getText().replace(/^W\./,'');if(n==='Int64'||n==='Date')return 'String';if(['Array','ReadonlyArray'].includes(n))return 'java.util.List<'+type(node.typeArguments[0],nested,name+'Item')+'>';
  if(n==='Record')return 'java.util.Map<String,Object>';if(n==='Blob'||n==='Uint8Array')return 'byte[]';if(names.has(rename[n]||n))return rename[n]||n;return 'Object';
 }
 if(ts.isTypeLiteralNode(node)){let body=fields(node.members,nested);if(body){nested.push('    public static class '+name+' {\n'+body+'    }\n');return name;}return 'Object';}
 return 'Object';
}
function javaName(s){return ['default','class','package','native','public','private','transient'].includes(s)?s+'Value':s;}
function fields(members,nested,present=new Set()){
 let result='';for(const m of members){if(!ts.isPropertySignature(m)||!m.name)continue;const wire=m.name.getText().replace(/^['"]|['"]$/g,'');if(present.has(wire))continue;present.add(wire);const name=javaName(wire);const t=type(m.type,nested,name[0].toUpperCase()+name.slice(1)+'Value');const aliases=[name,name.replace(/Os/g,'OS').replace(/Id(?=s?$|[A-Z])/g,'ID')].filter((v,i,a)=>v!==wire&&a.indexOf(v)===i);result+='    @com.fasterxml.jackson.annotation.JsonProperty("'+wire+'")\n    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)\n'+(aliases.length?'    @com.fasterxml.jackson.annotation.JsonAlias({'+aliases.map(x=>JSON.stringify(x)).join(', ')+'})\n':'')+'    public '+t+' '+name+';\n';}return result;
}
let created=0,updated=0;
for(const [original,{node,relative}] of declarations){const name=rename[original]||original;if(!objects.has(name)||skip.has(original))continue;const file=path.join(out,name+'.java');let nested=[],members=ts.isInterfaceDeclaration(node)?node.members:parts(node.type);
 let base="";if(ts.isTypeAliasDeclaration(node)&&ts.isIntersectionTypeNode(node.type)){const ref=node.type.types.find(t=>ts.isTypeReferenceNode(t));if(ref){base=ref.typeName.getText();if(base==="Extract"&&ref.typeArguments?.length)base=ref.typeArguments[0].getText();if(!names.has(base))base="";}}
 if(fs.existsSync(file)){
  let old=fs.readFileSync(file,'utf8');
  const aliases=new Map();
  old=old.replace(/((?:    @[^\n]*\n)+)(    public [^\n;=]+? (\w+)(?: = [^\n;]+)?;)/g,(all,annotations,field,javaField)=>{
    const property=annotations.match(/JsonProperty\("([^"]+)"\)/);
    if(!property)return all;
    const wireNames=[javaField,javaField.replace(/Os/g,'OS').replace(/Id(?=s?$|[A-Z])/g,'ID')];
    const values=new Set([...annotations.matchAll(/JsonAlias\(\{([^}]*)\}\)/g)].flatMap(alias=>[...alias[1].matchAll(/"([^"]+)"/g)].map(x=>x[1])));
    for(const wire of wireNames)if(wire!==property[1])values.add(wire);
    for(const wire of [property[1],...values])aliases.set(wire,javaField);
    const line=values.size?'    @com.fasterxml.jackson.annotation.JsonAlias({'+[...values].map(x=>JSON.stringify(x)).join(', ')+'})\n':'';
    annotations=annotations.replace(/^    @com\.fasterxml\.jackson\.annotation\.JsonAlias[^\n]*\n/gm,'')+line;
    return annotations+field;
  });
  for(const m of members){if(ts.isPropertySignature(m)&&m.name){const wire=m.name.getText().replace(/^['"]|['"]$/g,'');const target=aliases.get(wire)||aliases.get(wire.replace(/OS/g,'Os').replace(/IDs/g,'Ids').replace(/ID/g,'Id'));if(target)aliases.set(wire,target);}}
  if(base&&!old.includes(' extends '))old=old.replace('class '+name+' {','class '+name+' extends '+base+' {');const present=new Set([...old.matchAll(/@com\.fasterxml\.jackson\.annotation\.JsonProperty\("([^"]+)"\)/g)].map(m=>m[1]));let parentMatch=old.match(/ extends (\w+)/);while(parentMatch){const parentFile=path.join(out,parentMatch[1]+'.java');if(!fs.existsSync(parentFile))break;const source=fs.readFileSync(parentFile,'utf8');for(const field of source.matchAll(/@com\.fasterxml\.jackson\.annotation\.JsonProperty\("([^"\n]+)"\)/g))present.add(field[1]);parentMatch=source.match(/ extends (\w+)/);}for(const wire of aliases.keys())present.add(wire);let body=fields(members,nested,present);if(body){fs.writeFileSync(file,old.replace(/}\s*$/,body+nested.join('')+'}\n'));updated++;}else fs.writeFileSync(file,old);
 }else{
  let parent=base?' extends '+base:'';if(ts.isInterfaceDeclaration(node)&&node.heritageClauses){const bases=node.heritageClauses.flatMap(h=>h.types).map(t=>rename[t.expression.getText()]||t.expression.getText());if(bases.length===1&&names.has(bases[0]))parent=' extends '+bases[0]+(node.heritageClauses[0].types[0].typeArguments?.length?'<'+node.heritageClauses[0].types[0].typeArguments.map(a=>type(a,nested,'Generic')).join(',')+'>':'');}
  const body=fields(members,nested);fs.writeFileSync(file,'package com.aliyun.wuying.sdk.model;\n// Public Node DTO binding from '+relative+' at '+baseline+'.\n@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)\npublic class '+name+parent+' {\n'+body+nested.join('')+'}\n');created++;
 }
}
const ledger={baseline,languageBinding:'JDK8/11, CompletionStage and POJO; Blob uses byte[]; Int64 uses decimal String',managers:{}};
for(const file of fs.readdirSync(path.join(repo,'js-sdk/src/manager')).filter(x=>x.endsWith('-manager.ts'))){const relative='wuying-sdk-nodejs/src/manager/'+file;const text=read(relative),source=ts.createSourceFile(relative,text,ts.ScriptTarget.Latest,true);for(const decl of source.statements)if(ts.isClassDeclaration(decl)&&decl.name){ledger.managers[decl.name.text]=decl.members.filter(m=>ts.isMethodDeclaration(m)&&!(m.modifiers||[]).some(x=>[ts.SyntaxKind.PrivateKeyword,ts.SyntaxKind.ProtectedKeyword,ts.SyntaxKind.StaticKeyword].includes(x.kind))).map(m=>({name:m.name.getText(),source:relative,status:'pending-validation'}));}}
fs.writeFileSync(path.join(root,'docs/node-parity-baseline.json'),JSON.stringify(ledger,null,2)+'\n');console.log({created,updated,managerClasses:Object.keys(ledger.managers).length});

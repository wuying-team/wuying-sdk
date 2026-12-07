#!/usr/bin/env python3
"""Copy frozen Go vectors and declarative frame tables; no Go code in the Java runtime."""
from pathlib import Path
import re,json,shutil,hashlib,subprocess
project=Path(__file__).resolve().parent.parent
repo=project.parent
baseline='4d52a1af8010507a829f3817c0b43c37fdd97a6e'
base=repo/'go-sdk/internal/integrate/agentim'
main=project/'src/main/resources/protocol';test=project/'src/test/resources/protocol'
main.mkdir(parents=True,exist_ok=True);test.mkdir(parents=True,exist_ok=True)
manifest={}
def record(p):
 # 本地目录已改名，冻结提交与清单仍使用旧路径。
 relative='wuying-sdk-go/'+p.relative_to(repo/'go-sdk').as_posix()
 frozen=subprocess.check_output(['git','-C',str(repo),'show',baseline+':'+relative])
 if frozen!=p.read_bytes(): raise SystemExit('Reference file differs from frozen commit: '+str(p))
 manifest[relative]=hashlib.sha256(p.read_bytes()).hexdigest()
def table(text,name):
 return text[text.index('var '+name):].split('\n}',1)[0]
for name,source in [('agmsg',base/'agmessage'),('relay',base/'internal/relay')]:
 p=source/'protocol.go';text=p.read_text();record(p)
 names=dict(re.findall(r'(frame\w+)\s*=\s*"([^"]+)"',text))
 allowed={names[k]:re.findall(r'"([^"]+)"',v) for k,v in re.findall(r'(frame\w+):\s*\{([^}]+)\}',table(text,'frameAllowedFields'))}
 required={names[k]:re.findall(r'"([^"]+)"',v) for k,v in re.findall(r'(frame\w+):\s*\{([^}]+)\}',table(text,'frameRequiredFields'))}
 directions={names[k]:[a=='true',b=='true'] for k,a,b in re.findall(r'(frame\w+):\s*\{(true|false),\s*(true|false)\}',table(text,'frameDirections'))}
 if not allowed or set(allowed)!=set(required) or set(allowed)!=set(directions): raise SystemExit('Incomplete frame table extraction')
 out={'baseline':baseline,'allowed':allowed,'required':required,'directions':directions}
 if name=='agmsg':
  c=(source/'constants.go').read_text();record(source/'constants.go')
  record(source/'durable_batch.go')
  out['operations']=re.findall(r'\bOp\w+\s*=\s*"([^"]+)"',c) + ['durable_batch_publish_v1']
  out['errorCodes']=re.findall(r'\bCode\w+\s+ErrorCode\s*=\s*"([^"]+)"',(source/'errors.go').read_text());record(source/'errors.go')
 (main/(name+'-frames.json')).write_text(json.dumps(out,indent=2)+'\n')
 src=source/'testdata'
 for f in src.rglob('*.json'):
  dest=test/name/f.relative_to(src);dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(f,dest);record(f)
 if name=='relay':
  target=main/'relay-schema';shutil.copytree(src/'protocol/schema',target,dirs_exist_ok=True)
for f in (repo/'go-sdk/internal/business/testdata').glob('*.json'):
 dest=test/'business'/f.name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(f,dest);record(f)
(project/'docs/protocol-baseline.json').write_text(json.dumps({'baseline':baseline,'sources':manifest},indent=2)+'\n')
print('Frozen protocol and projection sources:',len(manifest))

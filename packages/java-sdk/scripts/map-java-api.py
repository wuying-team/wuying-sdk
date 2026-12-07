#!/usr/bin/env python3
"""Attach Java entry points to the frozen Go declaration inventory, without changing the baseline."""
from pathlib import Path
import collections, hashlib, json, re, subprocess
root=Path(__file__).resolve().parent.parent
baseline=json.loads((root/'docs/go-api-baseline.json').read_text())
sources=list((root/'src/main/java').rglob('*.java'))
classes={p.stem:p for p in sources}
def relative(p): return str(p.relative_to(root))
def method(name):
    # Initialisms retain the current public Java names; explicit mappings below document exceptions.
    return name[0].lower()+name[1:]
alias={'Client':'WuyingClient','BusinessError':'BusinessException','UserConfig':'SdkConfig','ExecutionContext':'CallContext','MessageStream':'MessageStream'}
entries=[]
for item in baseline['entries']:
    entry={k:item[k] for k in ('kind','name','receiver','source','line') if k in item}
    name=item['name']; receiver=item.get('receiver','').lstrip('*'); source=item['source']; java=classes.get(alias.get(name,name))
    if source.startswith('config/'):
        entry.update(status='language-binding',java=relative(classes['SdkConfig']),note='Immutable builder; retry/Go logger/internalConfig plumbing is not a second Java public configuration API.')
    elif source=='model/errors.go' or source=='model/credential.go' or name in ('BusinessError','NewBusinessError') or receiver=='BusinessError':
        entry.update(status='language-binding',java=relative(classes['BusinessException']),note='Sanitized BusinessException + CallContext/ClientOptions replace Go error/credential interfaces; no raw error cause/body.')
    elif item['kind']=='type' and java:
        entry.update(status='implemented-dto-or-interface',java=relative(java))
    elif source.startswith('transport/agmessage/'):
        target='AgMessageConfig' if name in ('Config','DefaultConfig') else 'TransportStore' if 'Store' in name else 'AgMessageClient'
        entry.update(status='language-binding',java=relative(classes[target]),note='One injected host client; Map results use frozen wire names and decimal cursor strings. See host method ledger.')
    elif item['kind']=='function':
        target='WuyingClient' if receiver=='Client' or name=='NewClient' else 'BusinessMessageStream' if receiver=='messageStream' else 'Subscription' if receiver=='subscription' else receiver
        if name.startswith('New') and name.endswith('Manager'):
            target='WuyingClient'; needle='build'+name[3:]
        else: needle=method(name)
        path=classes.get(target)
        if name in ('WithAsync','CallOptionsFrom'):
            entry.update(status='language-binding',java=relative(classes['WuyingClient']),note='CompletionStage replaces sync/async CallOption overloads.')
        elif name=='NewClient': entry.update(status='language-binding',java=relative(classes['WuyingClient']),note='Constructors replace NewClient.')
        elif path and re.search(r'\b'+re.escape(needle)+r'\s*\(',path.read_text()):
            entry.update(status='implemented-method',java=relative(path)+'#'+needle)
        else: entry.update(status='UNMAPPED')
    else:
        # Go's exported compatibility interfaces/options become Java-specific interfaces/builders.
        entry.update(status='language-binding',java=relative(classes['WuyingClient']),note='Go callbacks/options use Java interfaces/builders; string enums remain wire strings and Int64 remains a decimal string.')
    entries.append(entry)
host=[]
refs=root.parent/'go-sdk/internal/integrate/agentim/agmessage'
host_java=classes['AgMessageClient'].read_text()
renames={'UserID':'userId','SessionID':'sessionId','ClientInstanceID':'clientInstanceId','Connect':'connect','OnDurableMessage':'onDurableMessage','OnTransientMessage':'onTransientMessage','PublishStreamTransient':'publishStreamTransient'}
for path in sorted(refs.glob('*.go')):
    if path.name.endswith('_test.go'): continue
    for match in re.finditer(r'func\s+\(c\s+\*Client\)\s+([A-Z]\w*)\s*\(',path.read_text()):
        name=match.group(1); java_name=renames.get(name,method(name)); exists=bool(re.search(r'\b'+re.escape(java_name)+r'\s*\(',host_java))
        host.append({'name':name,'source':str(path.relative_to(root.parent/'go-sdk')),'java':'transport/AgMessageClient#'+java_name,'status':'mapped-method' if exists else 'UNMAPPED'})
unmapped=[e for e in entries+host if e['status']=='UNMAPPED']
result={'baseline':baseline['baseline'],'declarationInventorySha256':hashlib.sha256((root/'docs/go-api-baseline.json').read_bytes()).hexdigest(),'meaning':'Source entry-point mapping only. Runtime semantics and test/real/platform evidence are separate; a DTO mapping is not an integration acceptance. Go compatibility aliases are not separate Java classes.','counts':dict(collections.Counter(e['status'] for e in entries)),'entries':entries,'hostClientMethods':host}
(root/'docs/java-api-coverage.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print('Mapped',len(entries),'declarations and',len(host),'host methods; unmapped:',[e['name'] for e in unmapped])
if unmapped: raise SystemExit(1)

#!/usr/bin/env python3
"""Source API ledger. Functional evidence is recorded separately in node-alignment.md."""
from pathlib import Path
import json,re,hashlib,subprocess
root=Path(__file__).resolve().parent.parent
ledger=json.loads((root/'docs/node-parity-baseline.json').read_text())
checks=[]
for cls,entries in ledger['managers'].items():
    java=root/'src/main/java/com/aliyun/wuying/sdk/manager'/f'{cls}.java'
    source=java.read_text() if java.exists() else ''
    for entry in entries:
        frozen=subprocess.check_output(['git','-C',str(root.parent),'show',ledger['baseline']+':'+entry['source']])
        entry['nodeSourceSha256']=hashlib.sha256(frozen).hexdigest()
        if cls=='AspManager':
            entry.update(status='browser-platform',note='Node startAspStream explicitly requires DOM/Wuying WebSDK; outside JDK 8/11 JVM binding.')
        else:
            found=bool(re.search(r'public\s+[^;{]*\b'+re.escape(entry['name'])+r'\s*\(',source))
            entry.update(status='mapped-source-entry' if found else 'MISSING',java=str(java.relative_to(root)))
            checks.append(found)
ledger['sourceMappingOnly']=True
ledger['meaning']='Entry coverage is not per-method server acceptance. See node-alignment.md for fixture, fake, JVM and deployment evidence.'
ledger['counts']={'commonEntries':len(checks),'mapped':sum(checks),'browserOnlyEntries':3}
(root/'docs/node-parity-baseline.json').write_text(json.dumps(ledger,ensure_ascii=False,indent=2)+'\n')
print(ledger['counts'])
if not all(checks):raise SystemExit(1)

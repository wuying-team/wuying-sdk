#!/usr/bin/env python3
"""CycloneDX 1.5 runtime inventory; uses the separately verified runtime byte ledger."""
from pathlib import Path
import datetime, hashlib, json, uuid
root=Path(__file__).resolve().parent.parent
ledger=json.loads((root/'docs/runtime-dependencies.json').read_text())
jar=next((root/'target').glob('wuying-sdk-java-*-SNAPSHOT.jar'))
components=[]
for item in ledger['artifacts']:
    component={'type':'library','group':item['groupId'],'name':item['artifactId'],'version':item['version'],'scope':'required','purl':'pkg:maven/'+item['groupId']+'/'+item['artifactId']+'@'+item['version'],'hashes':[{'alg':'SHA-256','content':item['sha256']}]}
    licenses=[]
    for license in item.get('licensesDeclaredInArtifactPom',[]):
        if license.get('name'): licenses.append({'license':{k:v for k,v in license.items() if v}})
    if licenses: component['licenses']=licenses
    components.append(component)
bom={'$schema':'http://cyclonedx.org/schema/bom-1.5.schema.json','bomFormat':'CycloneDX','specVersion':'1.5','serialNumber':'urn:uuid:'+str(uuid.uuid4()),'version':1,'metadata':{'timestamp':datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z'),'component':{'type':'library','group':'com.aliyun','name':'wuying-sdk-java','version':'0.1.0-SNAPSHOT','purl':'pkg:maven/com.aliyun/wuying-sdk-java@0.1.0-SNAPSHOT','hashes':[{'alg':'SHA-256','content':hashlib.sha256(jar.read_bytes()).hexdigest()}]},'properties':[{'name':'wuying:scope','value':'resolved runtime JAR inventory; build/test/JDK/OS excluded'},{'name':'wuying:dependency-ledger-date','value':ledger['checkedOn']}]},'components':components}
(root/'target/wuying-sdk-java-runtime.cdx.json').write_text(json.dumps(bom,indent=2)+'\n')
print('Generated CycloneDX runtime inventory for',len(components),'dependencies')

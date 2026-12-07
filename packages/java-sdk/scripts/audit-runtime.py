#!/usr/bin/env python3
"""Verify resolved runtime JAR bytes against HTTPS Central, then query OSV.

Run after verify. No credentials or application content are read or transmitted.
Only public Maven coordinates/versions are sent to the OSV API.
"""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET

project = Path(__file__).resolve().parent.parent
classpath = (project / 'target/runtime-classpath.txt').read_text().strip().split(os.pathsep)
checked = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
artifacts = []
with tempfile.TemporaryDirectory(prefix='wuying-runtime-audit-') as tmp:
    for item in classpath:
        jar = Path(item)
        version, artifact = jar.parent.name, jar.parent.parent.name
        # Derive the group from the POM, resolving the conventional parent group.
        pom = ET.parse(jar.with_suffix('.pom')).getroot()
        ns = {'m': 'http://maven.apache.org/POM/4.0.0'}
        group = pom.findtext('m:groupId', namespaces=ns) or pom.findtext('m:parent/m:groupId', namespaces=ns)
        if not group or not all(re.fullmatch(r'[A-Za-z0-9_.-]+', x) for x in (group, artifact, version)):
            raise SystemExit('Unrecognized runtime coordinates')
        url = 'https://repo.maven.apache.org/maven2/' + group.replace('.', '/') + '/' + artifact + '/' + version + '/' + jar.name
        dest = Path(tmp) / jar.name
        subprocess.run(['curl', '--fail', '--silent', '--show-error', '--proto', '=https', '--max-time', '60', url, '-o', str(dest)], check=True)
        digest = hashlib.sha256(jar.read_bytes()).hexdigest()
        if digest != hashlib.sha256(dest.read_bytes()).hexdigest():
            raise SystemExit('Runtime JAR differs from HTTPS Maven Central: ' + artifact)
        licenses = [{'name': e.findtext('m:name', namespaces=ns), 'url': e.findtext('m:url', namespaces=ns)}
                    for e in pom.findall('m:licenses/m:license', ns)]
        artifacts.append(dict(groupId=group, artifactId=artifact, version=version, sha256=digest,
                              verifiedAgainst=url, licensesDeclaredInArtifactPom=licenses))
    artifacts.sort(key=lambda x: (x['groupId'], x['artifactId']))
    packages = [{'package': {'ecosystem': 'Maven', 'name': a['groupId'] + ':' + a['artifactId']}, 'version': a['version']} for a in artifacts]
    request, response = Path(tmp) / 'query.json', Path(tmp) / 'response.json'
    request.write_text(json.dumps({'queries': packages}))
    source = 'https://api.osv.dev/v1/querybatch'
    subprocess.run(['curl', '--fail', '--silent', '--show-error', '--proto', '=https', '--max-time', '60',
                    '-H', 'Content-Type: application/json', '--data-binary', '@' + str(request), source, '-o', str(response)], check=True)
    result = json.loads(response.read_text())
    if len(result.get('results', [])) != len(packages):
        raise SystemExit('Incomplete OSV result')
    (project / 'docs/runtime-dependencies.json').write_text(json.dumps(dict(checkedOn=checked, artifacts=artifacts), indent=2) + '\n')
    (project / 'docs/runtime-vulnerability-scan.json').write_text(json.dumps(dict(checkedOn=checked, source=source, packages=packages, response=result), indent=2) + '\n')
    count = sum(len(r.get('vulns', [])) for r in result['results'])
    print('Verified %d runtime JARs; OSV returned %d vulnerability entries.' % (len(artifacts), count))
    if count:
        raise SystemExit(1)

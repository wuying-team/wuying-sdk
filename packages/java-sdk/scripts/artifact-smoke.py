#!/usr/bin/env python3
"""Compile once, run the same packaged SDK JAR/dependencies with real JDK8 and 11."""
from pathlib import Path
import os, subprocess, tempfile, xml.etree.ElementTree as ET
root=Path(__file__).resolve().parent.parent
suffix='.exe' if os.name=='nt' else ''
homes={t.findtext('provides/version'):Path(t.findtext('configuration/jdkHome')) for t in ET.parse(root/'.toolchains.xml').getroot().findall('toolchain')}
jars=[next((root/'target').glob('wuying-sdk-java-*-SNAPSHOT.jar'))]+[Path(p) for p in (root/'target/runtime-classpath.txt').read_text().strip().split(os.pathsep)]
with tempfile.TemporaryDirectory(prefix='wuying-artifact-smoke-') as folder:
    work=Path(folder); libs=work/'lib'; libs.mkdir(); decoy=work/'host'; decoy.mkdir()
    import shutil
    for jar in jars: shutil.copy2(jar,libs/jar.name)
    (decoy/'wuying-sdk-java.properties').write_text('version=HOST-999\nbuild=HOST-BUILD\n')
    cp=os.pathsep.join([str(decoy)]+[str(p) for p in libs.glob('*.jar')]+[str(work)])
    subprocess.run([str(homes['11']/'bin'/('javac'+suffix)),'--release','8','-encoding','UTF-8','-cp',cp,'-d',str(work),str(root/'scripts/ArtifactSmoke.java')],check=True)
    for version in ('8','11'):
        subprocess.run([str(homes[version]/'bin'/('java'+suffix)),'-Dfile.encoding=UTF-8','-cp',cp,'ArtifactSmoke'],cwd=work,check=True)

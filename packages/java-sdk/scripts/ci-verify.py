#!/usr/bin/env python3
"""Portable CI entry point. Missing/wrong platform or JDK fails; never skips a matrix cell."""
from pathlib import Path
import os, platform, subprocess, sys
root=Path(__file__).resolve().parent.parent
os.chdir(root)
expected_os=os.environ.get('JAVA_SDK_OS')
expected_arch=os.environ.get('JAVA_SDK_ARCH')
actual_os={'Darwin':'macos','Windows':'windows','Linux':'linux'}.get(platform.system())
actual_arch={'aarch64':'arm64','arm64':'arm64','AMD64':'amd64','x86_64':'amd64'}.get(platform.machine())
if expected_os and expected_os!=actual_os or expected_arch and expected_arch!=actual_arch:
    raise SystemExit('Runner platform does not match matrix cell')
runtime=os.environ.get('JAVA_SDK_RUNTIME')
if runtime not in ('8','11'): raise SystemExit('Set JAVA_SDK_RUNTIME=8 or 11')
subprocess.run([sys.executable,'scripts/configure-toolchains.py'],check=True)
wrapper=str(root/('mvnw.cmd' if os.name=='nt' else 'mvnw'))
subprocess.run([wrapper,'-B','-ntp','-t','.toolchains.xml','-Dfile.encoding=UTF-8','clean','verify','-Pjdk'+runtime+'-runtime,fake-e2e'],check=True)
subprocess.run([sys.executable,'scripts/artifact-smoke.py'],check=True)

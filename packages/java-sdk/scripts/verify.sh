#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
if [ ! -f .toolchains.xml ]; then
  python3 scripts/configure-toolchains.py
fi
# The compiler always uses JDK 11 with release=8. Test runtimes are selected explicitly.
mkdir -p .local
rm -f .local/jdk8-test-reports.tar .local/jdk11-test-reports.tar
./mvnw -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 clean verify -Pjdk8-runtime
tar -cf .local/jdk8-test-reports.tar -C target surefire-reports failsafe-reports
./mvnw -B -ntp -t .toolchains.xml -Dfile.encoding=UTF-8 verify -Pjdk11-runtime
tar -cf .local/jdk11-test-reports.tar -C target surefire-reports failsafe-reports

python3 scripts/artifact-smoke.py

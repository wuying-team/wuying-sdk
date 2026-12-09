#!/usr/bin/env bash
set -euo pipefail

runtime="${1:-}"
run_id="${2:-}"
case "$runtime" in
  8|11) ;;
  *) echo "Java runtime must be 8 or 11" >&2; exit 2 ;;
esac
[[ "$run_id" =~ ^[0-9]+$ ]] || { echo "Aone run id must be numeric" >&2; exit 2; }

cd "${AONE_CI_SOURCE:?AONE_CI_SOURCE is required}"
result_dir=".ci-results/java-sdk-check-$runtime"
mkdir -p "$result_dir"
git rev-parse HEAD > "$result_dir/revision.txt"

snapshot_reports() {
  local report_root="$result_dir/test-reports" source target
  for source in packages/java-sdk/target/surefire-reports packages/java-sdk/target/failsafe-reports; do
    if [[ -d "$source" ]]; then
      target="$report_root/$(basename "$source")"
      mkdir -p "$target"
      cp -a "$source/." "$target/"
    fi
  done
}
trap 'status=$?; if (( status != 0 )); then snapshot_reports; fi; exit "$status"' EXIT

{
  test "${WY_JDK8_HOME:?}" != "${WY_JDK11_HOME:?}"
  "$WY_JDK8_HOME/bin/java" -version 2>&1 | grep 'version "1\.8\.'
  "$WY_JDK8_HOME/bin/javac" -version 2>&1 | grep '^javac 1\.8\.'
  "$WY_JDK11_HOME/bin/java" -version 2>&1 | grep 'version "11\.'
  "$WY_JDK11_HOME/bin/javac" -version 2>&1 | grep '^javac 11\.'
  python3 -c 'import sys; assert sys.version_info[:2] == (3, 11), sys.version; print(sys.version)'
} 2>&1 | tee "$result_dir/toolchains.log"

export JAVA_HOME="$WY_JDK11_HOME"
export PATH="$JAVA_HOME/bin:$PATH"
export JAVA_SDK_RUNTIME="$runtime"
export JAVA_SDK_OS=linux
bash scripts/ci/package-artifacts.sh begin java --runtime "$runtime" --platform aone --run-id "$run_id"
python3 packages/java-sdk/scripts/ci-verify.py 2>&1 | tee "$result_dir/verify.log"
for report_dir in packages/java-sdk/target/surefire-reports packages/java-sdk/target/failsafe-reports; do
  reports=("$report_dir"/TEST-*.xml)
  test -s "${reports[0]}"
done
bash scripts/ci/package-artifacts.sh collect java --runtime "$runtime" --platform aone --run-id "$run_id"

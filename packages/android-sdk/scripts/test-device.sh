#!/usr/bin/env bash
set -euo pipefail
android_root="$(cd "$(dirname "$0")/.." && pwd)"
: "${ANDROID_HOME:?Set ANDROID_HOME to an installed Android SDK}"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
command -v gradle >/dev/null || { echo 'Gradle 8.7 is required' >&2; exit 1; }
gradle --version | grep -q '^Gradle 8.7$' || { echo 'Gradle 8.7 is required' >&2; exit 1; }
[[ -f "$android_root/Artifacts/wuying-mobile.aar" && -f "$android_root/Artifacts/wuying-sdk-android.aar" ]] || { echo 'Build the real native AAR first' >&2; exit 1; }
serial="${ANDROID_SERIAL:-}"
if [[ -z "$serial" ]]; then
  count="$(adb devices | awk 'NR>1 && $2=="device" {n++} END {print n+0}')"
  [[ "$count" == 1 ]] || { echo 'Connect one device/emulator, or set ANDROID_SERIAL' >&2; exit 1; }
fi
(cd "$android_root" && gradle --no-daemon :smoke:connectedDebugAndroidTest)
echo 'Real Android JNI runtime tests completed; this does not verify live IM authentication.'

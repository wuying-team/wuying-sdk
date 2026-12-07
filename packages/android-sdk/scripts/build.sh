#!/usr/bin/env bash
set -euo pipefail
android_root="$(cd "$(dirname "$0")/.." && pwd)"
repo_root="$(dirname "$android_root")"
command -v gradle >/dev/null || { echo 'Install Gradle 8.7 (JDK 17) and add it to PATH' >&2; exit 1; }
gradle --version | grep -q '^Gradle 8.7$' || { echo 'Gradle 8.7 is required' >&2; exit 1; }
"$repo_root/go-sdk/scripts/mobile.sh" android
(cd "$android_root" && gradle --no-daemon :sdk:testReleaseUnitTest :sdk:assembleRelease)
cp "$android_root/sdk/build/outputs/aar/sdk-release.aar" "$android_root/Artifacts/wuying-sdk-android.aar"
(cd "$android_root/Artifacts" && shasum -a 256 wuying-sdk-android.aar > wuying-sdk-android.aar.sha256)
echo 'Deliver BOTH AARs in Artifacts; the wrapper does not embed the native AAR.'

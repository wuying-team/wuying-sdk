#!/usr/bin/env bash
# Install a pinned build toolchain in user-owned paths; never edit shell profiles.
set -euo pipefail
android_root="$(cd "$(dirname "$0")/.." && pwd)"
cache="$android_root/.tools/downloads"
sdk_dir="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
jdk_dir="${JAVA_HOME:-}"
if [[ -z "$jdk_dir" && "$(uname -s)" == Darwin ]]; then jdk_dir="$(/usr/libexec/java_home -v 17)"; fi
[[ -x "$jdk_dir/bin/java" ]] || { echo 'Set JAVA_HOME to JDK17' >&2; exit 1; }
"$jdk_dir/bin/java" -version 2>&1 | grep -q 'version "17\.' || { echo 'JDK17 required' >&2; exit 1; }
[[ "$(uname -s)" == Darwin ]] || { echo 'This bootstrap currently supports macOS only' >&2; exit 1; }
mkdir -p "$cache" "$sdk_dir/cmdline-tools"
fetch() {
  local file="$1" url="$2" expected="$3"
  if [[ ! -f "$file" ]]; then curl --fail --location --retry 3 "$url" -o "$file"; fi
  local actual
  actual="$(LC_ALL=C shasum -a 256 "$file" | awk '{print $1}')"
  [[ "$actual" == "$expected" ]] || { echo "Checksum mismatch: $file" >&2; exit 1; }
}
if [[ ! -d "$sdk_dir/cmdline-tools/12.0" ]]; then
  fetch "$cache/commandlinetools.zip" https://dl.google.com/android/repository/commandlinetools-mac-11076708_latest.zip 7bc5c72ba0275c80a8f19684fb92793b83a6b5c94d4d179fc5988930282d7e64
  stage="$(mktemp -d "$cache/cmdline.XXXXXX")"
  unzip -q "$cache/commandlinetools.zip" -d "$stage"
  mv "$stage/cmdline-tools" "$sdk_dir/cmdline-tools/12.0"
  rmdir "$stage"
fi
if [[ ! -d "$android_root/.tools/gradle-8.7" ]]; then
  fetch "$cache/gradle-8.7-bin.zip" https://services.gradle.org/distributions/gradle-8.7-bin.zip 544c35d6bd849ae8a5ed0bcea39ba677dc40f49df7d1835561582da2009b961d
  unzip -q "$cache/gradle-8.7-bin.zip" -d "$android_root/.tools"
fi
export JAVA_HOME="$jdk_dir"
# SDK licenses are shown interactively; no agreement is silently baked into this script.
"$sdk_dir/cmdline-tools/12.0/bin/sdkmanager" --sdk_root="$sdk_dir" --licenses
installed=false
for attempt in 1 2 3; do
  if "$sdk_dir/cmdline-tools/12.0/bin/sdkmanager" --sdk_root="$sdk_dir" 'platform-tools' 'platforms;android-34' 'build-tools;34.0.0' 'ndk;26.3.11579264'; then installed=true; break; fi
  echo "SDK package installation attempt $attempt failed; retrying incomplete downloads" >&2
done
[[ "$installed" == true ]] || { echo 'SDK installation failed; see the sdkmanager error above' >&2; exit 1; }
# Quote paths rather than assuming a username or allowing shell interpolation.
{
  printf 'export JAVA_HOME=%q\n' "$jdk_dir"
  printf 'export ANDROID_HOME=%q\n' "$sdk_dir"
  printf 'export ANDROID_NDK_HOME=%q\n' "$sdk_dir/ndk/26.3.11579264"
  printf 'export PATH=%q:"$PATH"\n' "$jdk_dir/bin:$sdk_dir/cmdline-tools/12.0/bin:$sdk_dir/platform-tools:$sdk_dir/emulator:$android_root/.tools/gradle-8.7/bin"
} > "$android_root/.tools/android-env.sh"
echo "Ready. Run: source '$android_root/.tools/android-env.sh'"

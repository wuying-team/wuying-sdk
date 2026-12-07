#!/usr/bin/env bash
set -euo pipefail
sdk_root="$(cd "$(dirname "$0")/.." && pwd)"
repo_root="$(dirname "$sdk_root")"
tool_root="$sdk_root/tools/mobile"
tool_bin="$sdk_root/.tools/mobile/bin"
mobile_version="v0.0.0-20240520174638-fa72addaaa1b"
export GOWORK=off
export PATH="$tool_bin:$PATH"
action="${1:-check}"
setup() {
  mkdir -p "$tool_bin"
  (cd "$tool_root" && GOBIN="$tool_bin" go install "golang.org/x/mobile/cmd/gobind@$mobile_version" && GOBIN="$tool_bin" go install "golang.org/x/mobile/cmd/gomobile@$mobile_version")
}
require_tools() {
  [[ -x "$tool_bin/gobind" && -x "$tool_bin/gomobile" ]] || { echo 'Run packages/go-sdk/scripts/mobile.sh setup first' >&2; exit 1; }
}
case "$action" in
  setup) setup ;;
  generate) (cd "$sdk_root" && go run ./scripts/generate-mobile) ;;
  check)
    require_tools
    output="${2:-$sdk_root/.tools/mobile/generated}"
    mkdir -p "$output"
    (cd "$tool_root" && gobind -lang=java,objc,go -javapkg=com.aliyun.wuying -prefix=WY -outdir="$output" github.com/aliyun/wuying-sdk-go/mobile)
    echo "Generated Java/Objective-C/Go bindings: $output (no native binary built)"
    ;;
  android)
    require_tools
    : "${ANDROID_HOME:?Set ANDROID_HOME to Android SDK with platform 34 and NDK installed}"
    : "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to the selected NDK directory}"
    [[ -f "$ANDROID_NDK_HOME/source.properties" ]] || { echo 'Invalid Android NDK' >&2; exit 1; }
    [[ -f "$ANDROID_HOME/platforms/android-34/android.jar" ]] || { echo 'Android platform 34 is missing' >&2; exit 1; }
    output="$repo_root/android-sdk/Artifacts"
    mkdir -p "$output"
    (cd "$tool_root" && gomobile bind -target=android/arm64,android/amd64 -androidapi=23 -javapkg=com.aliyun.wuying -o "$output/wuying-mobile.aar" github.com/aliyun/wuying-sdk-go/mobile)
    (cd "$output" && shasum -a 256 wuying-mobile.aar > wuying-mobile.aar.sha256)
    ;;
  ios)
    require_tools
    [[ "$(uname -s)" == Darwin ]] || { echo 'iOS requires macOS and full Xcode' >&2; exit 1; }
    xcrun --sdk iphoneos --show-sdk-path >/dev/null
    xcrun --sdk iphonesimulator --show-sdk-path >/dev/null
    output="$repo_root/ios-sdk/Artifacts"
    mkdir -p "$output"
    (cd "$tool_root" && gomobile bind -target=ios/arm64,iossimulator/arm64,iossimulator/amd64 -iosversion=13.0 -prefix=WY -o "$output/WuyingMobile.xcframework" github.com/aliyun/wuying-sdk-go/mobile)
    ;;
  *) echo 'Usage: mobile.sh setup|generate|check [absolute-output]|android|ios' >&2; exit 2 ;;
esac

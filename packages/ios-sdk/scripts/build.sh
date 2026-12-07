#!/usr/bin/env bash
set -euo pipefail
ios_root="$(cd "$(dirname "$0")/.." && pwd)"
repo_root="$(dirname "$ios_root")"
"$repo_root/go-sdk/scripts/mobile.sh" ios
(cd "$ios_root" && xcodebuild -scheme WuyingSDK -destination 'generic/platform=iOS' -derivedDataPath .build/device CODE_SIGNING_ALLOWED=NO build)
(cd "$ios_root" && xcodebuild -scheme WuyingSDK -destination 'generic/platform=iOS Simulator' -derivedDataPath .build/simulator CODE_SIGNING_ALLOWED=NO build)
(cd "$ios_root/Artifacts" && ditto -c -k --sequesterRsrc --keepParent WuyingMobile.xcframework WuyingMobile.xcframework.zip && shasum -a 256 WuyingMobile.xcframework.zip > WuyingMobile.xcframework.zip.sha256)
echo 'Deliver this Swift package with Artifacts/WuyingMobile.xcframework; the package detects the binary automatically.'

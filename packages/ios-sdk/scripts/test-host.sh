#!/usr/bin/env bash
set -euo pipefail
ios_root="$(cd "$(dirname "$0")/.." && pwd)"
repo_root="$(dirname "$ios_root")"
cache="$ios_root/.build/host-contracts"
mkdir -p "$cache/objc-module"
"$repo_root/go-sdk/scripts/mobile.sh" check "$cache/generated"
cat > "$cache/objc-module/module.modulemap" <<MODULE
module WuyingMobile {
  header "$cache/generated/src/gobind/WYMobile.objc.h"
  export *
}
MODULE
# Verify the adapter against the REAL gobind header, without a native binary.
swiftc -typecheck -I "$cache/objc-module" "$ios_root"/Sources/WuyingSDK/*.swift
# Compile the source example against the public Swift module.
swiftc -emit-module -module-name WuyingSDK -emit-module-path "$cache/WuyingSDK.swiftmodule" "$ios_root"/Sources/WuyingSDK/*.swift
swiftc -typecheck -I "$cache" "$ios_root"/Examples/*.swift
# Run native conversion/lifecycle contracts independently of XCTest and the Go runtime.
swiftc -o "$cache/contracts" "$ios_root"/Sources/WuyingSDK/*.swift "$ios_root/ContractTests/main.swift"
"$cache/contracts"

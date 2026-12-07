// swift-tools-version: 5.8
import PackageDescription
import Foundation

// Source-only tests work without Xcode. The binary target is enabled after build.sh.
let packageRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let withBinary = FileManager.default.fileExists(atPath: packageRoot.appendingPathComponent("Artifacts/WuyingMobile.xcframework").path) && ProcessInfo.processInfo.environment["WUYING_SOURCE_ONLY"] != "1"
var targets: [Target] = []
if withBinary { targets.append(.binaryTarget(name: "WuyingMobile", path: "Artifacts/WuyingMobile.xcframework")) }
targets.append(.target(name: "WuyingSDK", dependencies: withBinary ? [.target(name: "WuyingMobile")] : []))
targets.append(.testTarget(name: "WuyingSDKTests", dependencies: ["WuyingSDK"]))
let package = Package(name: "WuyingSDK", platforms: [.iOS(.v13)], products: [.library(name: "WuyingSDK", targets: ["WuyingSDK"])], targets: targets)

// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "DeviceKeyNativeSupport",
  platforms: [.macOS(.v13)],
  products: [
    .library(name: "DeviceKeyNativeSupport", targets: ["DeviceKeyNativeSupport"]),
  ],
  targets: [
    .target(
      name: "DeviceKeyNativeSupport",
      path: "ios",
      sources: ["DeviceKeyFileSystem.swift", "DeviceIdentityRecord.swift", "DeviceProof.swift"]
    ),
    .testTarget(
      name: "DeviceKeyNativeSupportTests",
      dependencies: ["DeviceKeyNativeSupport"],
      path: "Tests"
    ),
  ]
)

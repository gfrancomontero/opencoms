// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OpenComs",
    platforms: [.macOS(.v14)],
    targets: [
        // Menu-bar app: starts the local server, shows the UI, owns the Full Disk Access grant.
        .executableTarget(name: "OpenComs", path: "Sources/OpenComs", swiftSettings: [.swiftLanguageMode(.v5)]),
        // Small CLI the server calls for PDF text, OCR, Trash and iCloud metadata.
        .executableTarget(name: "opencoms-helper", path: "Sources/opencoms-helper"),
    ]
)

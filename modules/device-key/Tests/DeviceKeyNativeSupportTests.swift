import Darwin
import Foundation
import XCTest
@testable import DeviceKeyNativeSupport

final class DeviceKeyFileSystemTests: XCTestCase {
  func testBothCocoaMissingFileCodesAreNotFound() {
    let codes = [CocoaError.fileNoSuchFile, CocoaError.fileReadNoSuchFile]
    for code in codes {
      XCTAssertEqual(
        DeviceKeyFileSystem.classify(NSError(domain: NSCocoaErrorDomain, code: code.rawValue)),
        .notFound
      )
    }
  }

  func testPosixMissingParentAndPermissionCodesRemainDistinct() {
    XCTAssertEqual(classify(ENOENT), .notFound)
    XCTAssertEqual(classify(ENOTDIR), .notDirectory)
    XCTAssertEqual(classify(EACCES), .accessDenied)
    XCTAssertEqual(classify(EPERM), .accessDenied)
  }

  func testNestedPosixErrorIsClassifiedWithoutExposingItsDescription() {
    let underlying = NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES), userInfo: [NSLocalizedDescriptionKey: "private path"])
    let wrapped = NSError(domain: NSCocoaErrorDomain, code: -1, userInfo: [NSUnderlyingErrorKey: underlying])

    XCTAssertEqual(DeviceKeyFileSystem.classify(wrapped), .accessDenied)
    XCTAssertEqual(DeviceKeyFileSystem.classify(NSError(domain: "private.internal", code: 42)), .io)
  }

  func testMissingOuterErrorCannotHideAccessDeniedOrInvalidParent() {
    let missing = CocoaError.fileReadNoSuchFile.rawValue
    for code in [EACCES, EPERM] {
      let underlying = NSError(domain: NSPOSIXErrorDomain, code: Int(code))
      let wrapped = NSError(domain: NSCocoaErrorDomain, code: missing, userInfo: [NSUnderlyingErrorKey: underlying])
      XCTAssertEqual(DeviceKeyFileSystem.classify(wrapped), .accessDenied)
    }

    let invalidParent = NSError(domain: NSPOSIXErrorDomain, code: Int(ENOTDIR))
    let wrapped = NSError(domain: NSCocoaErrorDomain, code: missing, userInfo: [NSUnderlyingErrorKey: invalidParent])
    XCTAssertEqual(DeviceKeyFileSystem.classify(wrapped), .notDirectory)
  }

  func testOuterAndInnerErrorOrderDoesNotDowngradeFailureToMissing() {
    let missing = NSError(domain: NSCocoaErrorDomain, code: CocoaError.fileNoSuchFile.rawValue)
    let denied = NSError(domain: NSPOSIXErrorDomain, code: Int(EACCES))
    let outerMissing = NSError(domain: NSCocoaErrorDomain, code: CocoaError.fileReadNoSuchFile.rawValue,
      userInfo: [NSUnderlyingErrorKey: denied])
    let outerDenied = NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM),
      userInfo: [NSUnderlyingErrorKey: missing])

    XCTAssertEqual(DeviceKeyFileSystem.classify(outerMissing), .accessDenied)
    XCTAssertEqual(DeviceKeyFileSystem.classify(outerDenied), .accessDenied)
  }

  func testUnknownUnderlyingErrorPreventsMissingClassification() {
    let unknown = NSError(domain: "private.internal", code: 42)
    let wrapped = NSError(domain: NSCocoaErrorDomain, code: CocoaError.fileNoSuchFile.rawValue,
      userInfo: [NSUnderlyingErrorKey: unknown])

    XCTAssertEqual(DeviceKeyFileSystem.classify(wrapped), .io)
  }

  func testFoundationReadsExistingBytesAndPreservesCorruptBytesForValidation() throws {
    try withTemporaryDirectory { directory in
      let file = directory.appendingPathComponent("identity.json")
      let corruptBytes = Data([0x7b, 0x00, 0xff])
      try corruptBytes.write(to: file)

      XCTAssertEqual(try DeviceKeyFileSystem.readBytes(at: file), corruptBytes)
    }
  }

  func testFoundationReportsAnAbsentFileAsNil() throws {
    try withTemporaryDirectory { directory in
      let absent = directory.appendingPathComponent("not-created")
      XCTAssertNil(try DeviceKeyFileSystem.readBytes(at: absent))
    }
  }

  func testFoundationPermissionFailureIsNotTreatedAsAbsence() throws {
    try withTemporaryDirectory { directory in
      let file = directory.appendingPathComponent("restricted")
      try Data("identity".utf8).write(to: file)
      try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
      defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path) }

      XCTAssertThrowsError(try DeviceKeyFileSystem.readBytes(at: file)) { error in
        XCTAssertEqual(error as? DeviceKeyFileSystemFailure, .accessDenied)
      }
    }
  }

  func testDirectoryReadFailureIsGenericIoRatherThanAbsent() throws {
    try withTemporaryDirectory { directory in
      XCTAssertThrowsError(try DeviceKeyFileSystem.readBytes(at: directory)) { error in
        XCTAssertEqual(error as? DeviceKeyFileSystemFailure, .io)
      }
    }
  }

  private func classify(_ code: Int32) -> DeviceKeyFileSystemFailure {
    DeviceKeyFileSystem.classify(NSError(domain: NSPOSIXErrorDomain, code: Int(code)))
  }

  private func withTemporaryDirectory(_ body: (URL) throws -> Void) throws {
    let directory = FileManager.default.temporaryDirectory
      .appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: directory) }
    try body(directory)
  }
}

final class DeviceIdentityRecordTests: XCTestCase {
  private let installationId = "11111111-1111-4111-8111-111111111111"

  func testNoRecordAndNoMarkerIsUninitialized() throws {
    XCTAssertNil(try DeviceKeyIdentityRecord.validated(nil, marker: nil))
  }

  func testReservedRecordMayBeReadBeforeMarkerIsWritten() throws {
    let record = try DeviceKeyIdentityRecord.validated(recordData(stage: "reserved", fingerprint: nil), marker: nil)
    XCTAssertEqual(record?.stage, "reserved")
  }

  func testMissingRecordWithMarkerIsCorrupt() {
    XCTAssertThrowsError(try DeviceKeyIdentityRecord.validated(nil, marker: Data(installationId.utf8))) { error in
      XCTAssertEqual(error as? DeviceKeyRecordFailure, .corrupt)
    }
  }

  func testMalformedRecordAndMarkerMismatchAreCorrupt() {
    XCTAssertThrowsError(try DeviceKeyIdentityRecord.validated(Data("not-json".utf8), marker: nil)) { error in
      XCTAssertEqual(error as? DeviceKeyRecordFailure, .corrupt)
    }
    XCTAssertThrowsError(try DeviceKeyIdentityRecord.validated(
      recordData(stage: "reserved", fingerprint: nil), marker: Data("different-id".utf8)
    )) { error in
      XCTAssertEqual(error as? DeviceKeyRecordFailure, .corrupt)
    }
  }

  func testReadyRecordRequiresItsMatchingMarker() {
    let ready = recordData(stage: "ready", fingerprint: String(repeating: "A", count: 43))
    XCTAssertThrowsError(try DeviceKeyIdentityRecord.validated(ready, marker: nil)) { error in
      XCTAssertEqual(error as? DeviceKeyRecordFailure, .corrupt)
    }
  }

  private func recordData(stage: String, fingerprint: String?) -> Data {
    let record = StoredIdentity(id: installationId, stage: stage, fingerprint: fingerprint)
    return try! JSONEncoder().encode(record)
  }
}

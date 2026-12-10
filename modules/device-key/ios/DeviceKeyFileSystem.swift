import Darwin
import Foundation

enum DeviceKeyFileSystemFailure: Error, Equatable {
  case notFound
  case notDirectory
  case accessDenied
  case io
}

enum DeviceKeyFileSystem {
  static func classify(_ error: Error) -> DeviceKeyFileSystemFailure {
    var current: NSError? = error as NSError
    var foundMissingFile = false
    var foundUnknownError = false
    for _ in 0..<5 {
      guard let value = current else { break }
      var recognized = false
      if value.domain == NSPOSIXErrorDomain {
        if value.code == Int(ENOENT) {
          foundMissingFile = true
          recognized = true
        } else if value.code == Int(ENOTDIR) {
          return .notDirectory
        } else if value.code == Int(EACCES) || value.code == Int(EPERM) {
          return .accessDenied
        }
      }
      if value.domain == NSCocoaErrorDomain {
        if value.code == CocoaError.fileNoSuchFile.rawValue ||
            value.code == CocoaError.fileReadNoSuchFile.rawValue {
          foundMissingFile = true
          recognized = true
        } else if value.code == CocoaError.fileReadNoPermission.rawValue {
          return .accessDenied
        }
      }
      if !recognized { foundUnknownError = true }
      current = value.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    if current != nil { foundUnknownError = true }
    if foundUnknownError { return .io }
    if foundMissingFile { return .notFound }
    return .io
  }

  static func readBytes(at target: URL) throws -> Data? {
    do {
      let handle = try FileHandle(forReadingFrom: target)
      defer { try? handle.close() }
      return try handle.read(upToCount: 1025) ?? Data()
    } catch {
      let failure = classify(error)
      if failure == .notFound { return nil }
      throw failure
    }
  }
}

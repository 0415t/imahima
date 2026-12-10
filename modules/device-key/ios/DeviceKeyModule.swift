import CryptoKit
import Darwin
import ExpoModulesCore
import Foundation
import Security

public final class DeviceKeyModule: Module {
  private static let queue = DispatchQueue(label: "imahima.device-key")
  private static let diagnosticsQueue = DispatchQueue(label: "imahima.device-key-diagnostics", qos: .utility)

  public func definition() -> ModuleDefinition {
    Name("ImahimaDeviceKey")
    AsyncFunction("getIdentity") { self.perform { try $0.getIdentity().result } }
    AsyncFunction("createInstallation") { self.perform { try $0.createInstallation().result } }
    AsyncFunction("diagnoseIdentity") { self.diagnoseIdentity() }
    AsyncFunction("signDeviceProof") { (request: [String: String]) in
      self.signProof { identity in
        try DeviceProof.message(request, installation: identity.record.id, publicKey: identity.publicKey)
      }
    }
    AsyncFunction("signLogoutRecoveryProof") { (request: [String: String]) in
      self.signProof { identity in
        try DeviceProof.recoveryMessage(request, installation: identity.record.id)
      }
    }
  }

  private func signProof(_ encode: (Identity) throws -> Data) -> [String: String] {
    perform { store in
      let identity = try store.getIdentity()
      let message = try encode(identity)
      var error: Unmanaged<CFError>?
      guard let der = SecKeyCreateSignature(identity.key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error)
      else {
        _ = error?.takeRetainedValue()
        throw DeviceKeyStageFailure(status: .unavailable, code: .secureEnclaveSignatureFailed)
      }
      let signature = try P256.Signing.ECDSASignature(derRepresentation: der as Data).rawRepresentation
      return ["status": "ready", "signature": DeviceProof.encode(signature)]
    }
  }

  private func perform(_ operation: (Store) throws -> [String: String]) -> [String: String] {
    Self.queue.sync {
      do {
        guard SecureEnclave.isAvailable else { throw DeviceKeyFailure.unsupported }
        return try operation(Store())
      } catch let error as DeviceKeyStageFailure {
        return ["status": error.status.rawValue, "reason": error.code.rawValue]
      } catch let error as DeviceKeyFailure {
        return ["status": error.rawValue, "reason": Self.reason(for: error).rawValue]
      } catch {
        return ["status": "unavailable", "reason": DeviceKeyDiagnosticCode.nativeDiagnosticUnclassified.rawValue]
      }
    }
  }

  private static func reason(for failure: DeviceKeyFailure) -> DeviceKeyDiagnosticCode {
    switch failure {
    case .unsupported: return .secureEnclaveUnavailable
    case .corrupt: return .identityRecordCorrupt
    case .keyLoss: return .keychainKeyNotFound
    case .unavailable: return .nativeDiagnosticUnclassified
    case .uninitialized, .initializing, .invalidRequest: return .diagnosticNotApplicable
    }
  }

  private func diagnoseIdentity() -> [String: Any] {
    Self.diagnosticsQueue.sync { Store.diagnose() }
  }
}

private struct StoredIdentity: Codable, Equatable {
  let id: String
  let stage: String
  let fingerprint: String?
}

private struct Identity {
  let record: StoredIdentity
  let key: SecKey
  let publicKey: String
  let fingerprint: String
  var result: [String: String] {
    ["status": "ready", "installationId": record.id, "publicKey": publicKey, "protection": "secure-enclave"]
  }
}

private struct DiagnosticCheck {
  let name: String
  let status: String
  let code: DeviceKeyDiagnosticCode
  var result: [String: String] { ["name": name, "status": status, "code": code.rawValue] }
}

private enum FileSystemFailure {
  case notFound, notDirectory, accessDenied, io
}

private struct Store {
  private let directoryPresent: Bool
  private let file: URL
  private let marker: URL

  init(readOnly: Bool = false) throws {
    let support: URL
    do {
      support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
        appropriateFor: nil, create: !readOnly)
    } catch {
      throw DeviceKeyStageFailure(status: .unavailable, code: .appSupportUnavailable)
    }
    var folder = support.appendingPathComponent("imahima-device-key", isDirectory: true)
    if !readOnly {
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
      } catch {
        throw DeviceKeyStageFailure(status: .unavailable, code: Self.directoryErrorCode(error))
      }
      directoryPresent = true
    } else {
      directoryPresent = try Self.validateExistingDirectory(folder)
    }
    file = folder.appendingPathComponent("identity-v1.json")
    marker = folder.appendingPathComponent("identity-v1.marker")
  }

  private static func classifyFileSystemError(_ error: Error) -> FileSystemFailure {
    var current: NSError? = error as NSError
    for _ in 0..<5 {
      guard let value = current else { break }
      if value.domain == NSPOSIXErrorDomain {
        if value.code == Int(ENOENT) { return .notFound }
        if value.code == Int(ENOTDIR) { return .notDirectory }
        if value.code == Int(EACCES) || value.code == Int(EPERM) { return .accessDenied }
      }
      if value.domain == NSCocoaErrorDomain {
        if value.code == CocoaError.fileReadNoSuchFile.rawValue { return .notFound }
        if value.code == CocoaError.fileReadNoPermission.rawValue { return .accessDenied }
      }
      current = value.userInfo[NSUnderlyingErrorKey] as? NSError
    }
    return .io
  }

  private static func directoryErrorCode(_ error: Error) -> DeviceKeyDiagnosticCode {
    switch classifyFileSystemError(error) {
    case .notFound, .notDirectory: return .appSupportDirectoryInvalid
    case .accessDenied: return .appSupportDirectoryAccessDenied
    case .io: return .appSupportDirectoryIOError
    }
  }

  private static func validateExistingDirectory(_ folder: URL) throws -> Bool {
    do {
      let attributes = try FileManager.default.attributesOfItem(atPath: folder.path)
      guard attributes[.type] as? FileAttributeType == .typeDirectory else {
        throw DeviceKeyStageFailure(status: .unavailable, code: .appSupportDirectoryInvalid)
      }
      _ = try FileManager.default.contentsOfDirectory(atPath: folder.path)
      return true
    } catch let failure as DeviceKeyStageFailure {
      throw failure
    } catch {
      let code: DeviceKeyDiagnosticCode
      switch classifyFileSystemError(error) {
      case .notFound: return false
      case .notDirectory: code = .appSupportDirectoryInvalid
      case .accessDenied: code = .appSupportDirectoryAccessDenied
      case .io: code = .appSupportDirectoryIOError
      }
      throw DeviceKeyStageFailure(status: .unavailable, code: code)
    }
  }

  private func readBytes(_ target: URL) throws -> Data? {
    do {
      let handle = try FileHandle(forReadingFrom: target)
      defer { try? handle.close() }
      return try handle.read(upToCount: 1025) ?? Data()
    } catch {
      switch Self.classifyFileSystemError(error) {
      case .notFound:
        return nil
      case .notDirectory:
        throw DeviceKeyStageFailure(status: .unavailable,
          code: target == marker ? .identityMarkerParentInvalid : .identityRecordParentInvalid)
      case .accessDenied:
        throw DeviceKeyStageFailure(status: .unavailable,
          code: target == marker ? .identityMarkerAccessDenied : .identityRecordAccessDenied)
      case .io:
        throw DeviceKeyStageFailure(status: .unavailable,
          code: target == marker ? .identityMarkerIOError : .identityRecordIOError)
      }
    }
  }

  private func read() throws -> StoredIdentity? {
    let known = try readBytes(marker)
    let bytes = try readBytes(file)
    return try validatedRecord(bytes, marker: known)
  }

  private func validatedRecord(_ bytes: Data?, marker known: Data?) throws -> StoredIdentity? {
    guard let bytes else {
      if known != nil { throw DeviceKeyStageFailure(status: .corrupt, code: .identityRecordCorrupt) }
      return nil
    }
    guard bytes.count <= 1024,
          let record = try? JSONDecoder().decode(StoredIdentity.self, from: bytes),
          DeviceProof.validUuid(record.id),
          known == nil || known == Data(record.id.utf8),
          record.stage != "ready" || known != nil,
          (record.stage == "reserved" && record.fingerprint == nil) ||
            (record.stage == "ready" && record.fingerprint.map({ DeviceProof.matches($0, "[A-Za-z0-9_-]{43}") }) == true)
    else { throw DeviceKeyStageFailure(status: .corrupt, code: .identityRecordCorrupt) }
    return record
  }

  static func diagnose() -> [String: Any] {
    var checks: [DiagnosticCheck] = []
    let enclaveAvailable = SecureEnclave.isAvailable
    checks.append(DiagnosticCheck(name: "secure-enclave", status: enclaveAvailable ? "OK" : "FAILED",
      code: enclaveAvailable ? .secureEnclaveAvailable : .secureEnclaveUnavailable))

    let store: Store
    do {
      store = try Store(readOnly: true)
      checks.append(DiagnosticCheck(name: "application-support", status: "OK", code:
        store.directoryPresent ? .identityStorageDirectoryAccessible : .identityStorageDirectoryAbsent))
    } catch let failure as DeviceKeyStageFailure {
      checks.append(DiagnosticCheck(name: "application-support", status: "FAILED", code: failure.code))
      checks.append(DiagnosticCheck(name: "identity-marker", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "identity-record", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "record-validation", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      return ["status": "unavailable", "reason": failure.code.rawValue, "checks": checks.map(\.result)]
    } catch {
      checks.append(DiagnosticCheck(name: "application-support", status: "FAILED", code: .appSupportUnavailable))
      checks.append(DiagnosticCheck(name: "identity-marker", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "identity-record", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "record-validation", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      return ["status": "unavailable", "reason": DeviceKeyDiagnosticCode.appSupportUnavailable.rawValue,
        "checks": checks.map(\.result)]
    }

    guard store.directoryPresent else {
      checks.append(DiagnosticCheck(name: "identity-marker", status: "OK", code: .identityMarkerAbsent))
      checks.append(DiagnosticCheck(name: "identity-record", status: "OK", code: .identityRecordAbsent))
      checks.append(DiagnosticCheck(name: "record-validation", status: "OK", code: .identityUninitialized))
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "NOT_APPLICABLE", code: .diagnosticNotApplicable))
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_APPLICABLE", code: .diagnosticNotApplicable))
      return ["status": enclaveAvailable ? "uninitialized" : "unsupported",
        "reason": (enclaveAvailable ? DeviceKeyDiagnosticCode.identityUninitialized
          : DeviceKeyDiagnosticCode.secureEnclaveUnavailable).rawValue,
        "checks": checks.map(\.result)]
    }

    let markerData: Data?
    do {
      markerData = try store.readBytes(store.marker)
      checks.append(DiagnosticCheck(name: "identity-marker", status: "OK",
        code: markerData == nil ? .identityMarkerAbsent : .identityMarkerPresent))
    } catch let failure as DeviceKeyStageFailure {
      markerData = nil
      checks.append(DiagnosticCheck(name: "identity-marker", status: "FAILED", code: failure.code))
    } catch {
      markerData = nil
      checks.append(DiagnosticCheck(name: "identity-marker", status: "FAILED", code: .identityMarkerReadFailed))
    }

    let recordData: Data?
    do {
      recordData = try store.readBytes(store.file)
      checks.append(DiagnosticCheck(name: "identity-record", status: "OK",
        code: recordData == nil ? .identityRecordAbsent : .identityRecordPresent))
    } catch let failure as DeviceKeyStageFailure {
      recordData = nil
      checks.append(DiagnosticCheck(name: "identity-record", status: "FAILED", code: failure.code))
    } catch {
      recordData = nil
      checks.append(DiagnosticCheck(name: "identity-record", status: "FAILED", code: .identityRecordReadFailed))
    }

    if checks[2].status != "OK" || checks[3].status != "OK" {
      checks.append(DiagnosticCheck(name: "record-validation", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      let reason = checks[2].status != "OK" ? checks[2].code : checks[3].code
      return ["status": "unavailable", "reason": reason.rawValue, "checks": checks.map(\.result)]
    }

    let record: StoredIdentity?
    do {
      record = try store.validatedRecord(recordData, marker: markerData)
      checks.append(DiagnosticCheck(name: "record-validation", status: "OK",
        code: record == nil ? .identityUninitialized : .identityRecordValid))
    } catch {
      checks.append(DiagnosticCheck(name: "record-validation", status: "FAILED", code: .identityRecordCorrupt))
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      return ["status": "corrupt", "reason": DeviceKeyDiagnosticCode.identityRecordCorrupt.rawValue,
        "checks": checks.map(\.result)]
    }

    guard let record else {
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "NOT_APPLICABLE", code: .diagnosticNotApplicable))
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_APPLICABLE", code: .diagnosticNotApplicable))
      return ["status": "uninitialized", "reason": DeviceKeyDiagnosticCode.identityUninitialized.rawValue,
        "checks": checks.map(\.result)]
    }

    let key: SecKey?
    do {
      key = try store.find(record.id)
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "OK",
        code: key == nil ? .keychainKeyNotFound : .keychainKeyFound))
    } catch let failure as DeviceKeyStageFailure {
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "FAILED", code: failure.code))
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      return ["status": failure.status.rawValue, "reason": failure.code.rawValue,
        "checks": checks.map(\.result)]
    } catch {
      checks.append(DiagnosticCheck(name: "keychain-lookup", status: "FAILED", code: .keychainSearchFailed))
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      return ["status": "unavailable", "reason": DeviceKeyDiagnosticCode.keychainSearchFailed.rawValue,
        "checks": checks.map(\.result)]
    }

    guard let key else {
      checks.append(DiagnosticCheck(name: "key-inspection", status: "NOT_CHECKED", code: .diagnosticNotChecked))
      if record.stage == "ready" {
        return ["status": "key-loss", "reason": DeviceKeyDiagnosticCode.keychainKeyNotFound.rawValue,
          "checks": checks.map(\.result)]
      }
      return ["status": "initializing", "reason": DeviceKeyDiagnosticCode.diagnosticNotApplicable.rawValue,
        "checks": checks.map(\.result)]
    }

    do {
      _ = try store.inspect(record, key)
      checks.append(DiagnosticCheck(name: "key-inspection", status: "OK", code: .deviceKeyValid))
      return ["status": record.stage == "ready" ? "ready" : "initializing",
        "reason": record.stage == "ready" ? DeviceKeyDiagnosticCode.deviceKeyValid.rawValue
          : DeviceKeyDiagnosticCode.diagnosticNotApplicable.rawValue,
        "checks": checks.map(\.result)]
    } catch let failure as DeviceKeyStageFailure {
      checks.append(DiagnosticCheck(name: "key-inspection", status: "FAILED", code: failure.code))
      return ["status": failure.status.rawValue, "reason": failure.code.rawValue,
        "checks": checks.map(\.result)]
    } catch {
      checks.append(DiagnosticCheck(name: "key-inspection", status: "FAILED", code: .deviceKeyCorrupt))
      return ["status": "corrupt", "reason": DeviceKeyDiagnosticCode.deviceKeyCorrupt.rawValue,
        "checks": checks.map(\.result)]
    }
  }

  private func write(_ record: StoredIdentity) throws {
    do {
      try JSONEncoder().encode(record).write(to: file, options: [.atomic, .completeFileProtection])
    } catch {
      throw DeviceKeyStageFailure(status: .unavailable, code: .identityRecordWriteFailed)
    }
    guard try read() == record else {
      throw DeviceKeyStageFailure(status: .unavailable, code: .identityRecordReadbackMismatch)
    }
  }

  private func tag(_ id: String) -> Data { Data("imahima.device-key.v1.\(id)".utf8) }

  private func find(_ id: String) throws -> SecKey? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag(id),
      kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
      kSecMatchLimit as String: kSecMatchLimitOne, kSecReturnRef as String: true
    ]
    var item: CFTypeRef?
    let result = SecItemCopyMatching(query as CFDictionary, &item)
    if result == errSecItemNotFound { return nil }
    guard result == errSecSuccess else {
      let code: DeviceKeyDiagnosticCode
      if result == errSecInteractionNotAllowed || result == errSecAuthFailed {
        code = .keychainAccessDenied
      } else if result == errSecNotAvailable {
        code = .keychainUnavailable
      } else {
        code = .keychainSearchFailed
      }
      throw DeviceKeyStageFailure(status: .unavailable, code: code)
    }
    guard let item = item, CFGetTypeID(item) == SecKeyGetTypeID() else {
      throw DeviceKeyStageFailure(status: .corrupt, code: .deviceKeyCorrupt)
    }
    return (item as! SecKey)
  }

  private func generate(_ id: String) throws -> SecKey {
    var failure: Unmanaged<CFError>?
    guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
      .privateKeyUsage, &failure) else {
      _ = failure?.takeRetainedValue()
      throw DeviceKeyStageFailure(status: .unavailable, code: .secureEnclaveKeyCreateFailed)
    }
    let params: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256,
      kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag(id),
        kSecAttrAccessControl as String: access
      ]
    ]
    guard let key = SecKeyCreateRandomKey(params as CFDictionary, &failure) else {
      _ = failure?.takeRetainedValue()
      throw DeviceKeyStageFailure(status: .unavailable, code: .secureEnclaveKeyCreateFailed)
    }
    return key
  }

  private func inspect(_ record: StoredIdentity, _ key: SecKey) throws -> Identity {
    guard let attributes = SecKeyCopyAttributes(key) as? [String: Any] else {
      throw DeviceKeyStageFailure(status: .unsupported, code: .deviceKeyAttributesUnavailable)
    }
    guard attributes[kSecAttrTokenID as String] as? String == kSecAttrTokenIDSecureEnclave as String
    else { throw DeviceKeyStageFailure(status: .unsupported, code: .deviceKeyTypeUnsupported) }
    guard attributes[kSecAttrKeySizeInBits as String] as? Int == 256,
          attributes[kSecAttrKeyType as String] as? String == kSecAttrKeyTypeECSECPrimeRandom as String,
          let publicKey = SecKeyCopyPublicKey(key),
          let point = SecKeyCopyExternalRepresentation(publicKey, nil) as Data?,
          point.count == 65, point.first == 4 else {
      throw DeviceKeyStageFailure(status: .corrupt, code: .deviceKeyCorrupt)
    }
    let fingerprint = DeviceProof.encode(Data(SHA256.hash(data: point)))
    if let expected = record.fingerprint, expected != fingerprint {
      throw DeviceKeyStageFailure(status: .corrupt, code: .deviceKeyCorrupt)
    }
    return Identity(record: record, key: key, publicKey: DeviceProof.encode(point), fingerprint: fingerprint)
  }

  func getIdentity() throws -> Identity {
    guard let record = try read() else { throw DeviceKeyFailure.uninitialized }
    guard record.stage == "ready" else { throw DeviceKeyFailure.initializing }
    guard let key = try find(record.id) else { throw DeviceKeyFailure.keyLoss }
    return try inspect(record, key)
  }

  func createInstallation() throws -> Identity {
    let record: StoredIdentity
    if let stored = try read() {
      if stored.stage == "ready" { return try getIdentity() }
      record = stored
    } else {
      record = StoredIdentity(id: UUID().uuidString.lowercased(), stage: "reserved", fingerprint: nil)
      guard try find(record.id) == nil else { throw DeviceKeyFailure.corrupt }
      try write(record)
    }
    if try readBytes(marker) == nil {
      let bytes = Data(record.id.utf8)
      do {
        try bytes.write(to: marker, options: [.atomic, .completeFileProtection])
      } catch {
        throw DeviceKeyStageFailure(status: .unavailable, code: .identityMarkerWriteFailed)
      }
      guard try readBytes(marker) == bytes else {
        throw DeviceKeyStageFailure(status: .unavailable, code: .identityMarkerReadbackMismatch)
      }
    }
    let key = try find(record.id) ?? generate(record.id)
    let identity = try inspect(record, key)
    let ready = StoredIdentity(id: record.id, stage: "ready", fingerprint: identity.fingerprint)
    try write(ready)
    return Identity(record: ready, key: key, publicKey: identity.publicKey, fingerprint: identity.fingerprint)
  }
}

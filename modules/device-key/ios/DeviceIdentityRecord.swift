import Foundation

struct StoredIdentity: Codable, Equatable {
  let id: String
  let stage: String
  let fingerprint: String?
}

enum DeviceKeyRecordFailure: Error, Equatable {
  case corrupt
}

enum DeviceKeyIdentityRecord {
  static func validated(_ bytes: Data?, marker known: Data?) throws -> StoredIdentity? {
    guard let bytes else {
      if known != nil { throw DeviceKeyRecordFailure.corrupt }
      return nil
    }
    guard bytes.count <= 1024,
          let record = try? JSONDecoder().decode(StoredIdentity.self, from: bytes),
          DeviceProof.validUuid(record.id),
          known == nil || known == Data(record.id.utf8),
          record.stage != "ready" || known != nil,
          (record.stage == "reserved" && record.fingerprint == nil) ||
            (record.stage == "ready" && record.fingerprint.map({ DeviceProof.matches($0, "[A-Za-z0-9_-]{43}") }) == true)
    else { throw DeviceKeyRecordFailure.corrupt }
    return record
  }
}

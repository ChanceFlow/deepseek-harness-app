import Foundation

/**
 * The Flutter client's `backends.json`, for the one-time registry migration.
 *
 * Flutter's `path_provider` documents directory is the app's
 * `Documents/` folder, so the legacy registry is
 * `Documents/backends.json`. A missing or unreadable file answers nil: there
 * is nothing to migrate, and the migration must not fail the startup that
 * asks. An oversized file also answers nil — a real registry is a handful of
 * host entries, and a multi-megabyte file in its place is not one.
 */
enum DshLegacyFiles {
  private static let maxBytes = 2 * 1024 * 1024
  private static let fileName = "backends.json"

  static func readBackendsJson() -> String? {
    guard let documents = FileManager.default.urls(
      for: .documentDirectory,
      in: .userDomainMask
    ).first else {
      return nil
    }
    let file = documents.appendingPathComponent(fileName)
    guard FileManager.default.fileExists(atPath: file.path) else {
      return nil
    }
    do {
      let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
      if let size = attributes[.size] as? NSNumber, size.intValue > maxBytes {
        return nil
      }
      let data = try Data(contentsOf: file)
      return String(data: data, encoding: .utf8)
    } catch {
      return nil
    }
  }
}

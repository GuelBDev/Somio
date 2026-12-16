import ExpoModulesCore
import WebKit
import AVFoundation

@_silgen_name("sonora_request")
private func sonoraRequest(_ request: UnsafePointer<CChar>, _ cache: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>
@_silgen_name("sonora_free")
private func sonoraFree(_ value: UnsafeMutablePointer<CChar>)

/// Accesses only YouTube cookies from the same persistent store as the service player.
public class SonoraSessionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SonoraSession")
    AsyncFunction("coreRequest") { (request: String) async throws -> String in
      let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].path
      return await Task.detached(priority: .userInitiated) {
        request.withCString { input in
          cache.withCString { folder in
            let result = sonoraRequest(input, folder)
            defer { sonoraFree(result) }
            return String(cString: result)
          }
        }
      }.value
    }
    AsyncFunction("readAudioMetadata") { (uri: String) async throws -> [String: Any] in
      guard let url = URL(string: uri), url.isFileURL else { return [:] }
      let asset = AVURLAsset(url: url)
      let metadata = try await asset.load(.commonMetadata)
      var result: [String: Any] = [:]
      let mediaTime = try await asset.load(.duration)
      let duration = mediaTime.seconds
      if duration.isFinite { result["duration"] = duration }
      for item in metadata {
        switch item.commonKey?.rawValue {
        case AVMetadataKey.commonKeyTitle.rawValue: result["title"] = try await item.load(.stringValue)
        case AVMetadataKey.commonKeyArtist.rawValue: result["artist"] = try await item.load(.stringValue)
        case AVMetadataKey.commonKeyAlbumName.rawValue: result["album"] = try await item.load(.stringValue)
        case AVMetadataKey.commonKeyArtwork.rawValue:
          if let data = try await item.load(.dataValue) {
            let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("artwork", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appendingPathComponent(UUID().uuidString + ".jpg")
            try data.write(to: file, options: .atomic)
            result["cover"] = file.absoluteString
          }
        default: break
        }
      }
      return result
    }
    AsyncFunction("youtubeCookies") { (promise: Promise) in
      WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
        let matching = cookies.filter { $0.domain == "youtube.com" || $0.domain.hasSuffix(".youtube.com") }
        promise.resolve(matching.map { "\($0.name)=\($0.value)" }.joined(separator: "; "))
      }
    }.runOnQueue(.main)
    AsyncFunction("setYouTubeCookies") { (header: String, promise: Promise) in
      guard !header.contains("\n"), !header.contains("\r") else {
        promise.reject("INVALID_COOKIE", "Invalid cookie header")
        return
      }
      let store = WKWebsiteDataStore.default().httpCookieStore
      let group = DispatchGroup()
      for pair in header.split(separator: ";") {
        let parts = pair.trimmingCharacters(in: .whitespaces).split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2, let cookie = HTTPCookie(properties: [
          .domain: ".youtube.com", .path: "/", .name: String(parts[0]), .value: String(parts[1]),
          .secure: "TRUE", .expires: Date().addingTimeInterval(31536000)
        ]) else { continue }
        group.enter()
        store.setCookie(cookie) { group.leave() }
      }
      group.notify(queue: .main) { promise.resolve(nil) }
    }.runOnQueue(.main)
    AsyncFunction("clearYouTubeCookies") { (promise: Promise) in
      let store = WKWebsiteDataStore.default().httpCookieStore
      store.getAllCookies { cookies in
        let group = DispatchGroup()
        for cookie in cookies where cookie.domain == "youtube.com" || cookie.domain.hasSuffix(".youtube.com") {
          group.enter()
          store.delete(cookie) { group.leave() }
        }
        group.notify(queue: .main) { promise.resolve(nil) }
      }
    }.runOnQueue(.main)
  }
}

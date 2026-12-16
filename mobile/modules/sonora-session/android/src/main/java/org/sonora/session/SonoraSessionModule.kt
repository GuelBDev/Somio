package org.sonora.session

import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.webkit.CookieManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject

/** Connects the Expo app to Rust, the Android cookie store, and the playback foreground service. */
class SonoraSessionModule : Module() {
  private val context get() = appContext.reactContext?.applicationContext ?: error("Android context unavailable")

  override fun definition() = ModuleDefinition {
    Name("SonoraSession")

    AsyncFunction("coreRequest") { request: String ->
      val app = context
      RustCore.initializeAudio(app)
      RustCore.initializeTls(app)
      val withPrivateDirectory = JSONObject(request).put("privateDir", app.noBackupFilesDir.absolutePath).toString()
      RustCore.requestNative(withPrivateDirectory, app.cacheDir.absolutePath)
        ?: throw IllegalStateException("Native core returned no response")
    }

    AsyncFunction("readAudioMetadata") { uri: String ->
      val retriever = MediaMetadataRetriever()
      try {
        retriever.setDataSource(context, Uri.parse(uri))
        val result = mutableMapOf<String, Any>()
        retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?.let { result["title"] = it }
        retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)?.let { result["artist"] = it }
        retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)?.let { result["album"] = it }
        retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()?.let { result["duration"] = it / 1000.0 }
        retriever.embeddedPicture?.let { bytes ->
          val folder = File(context.filesDir, "artwork").apply { mkdirs() }
          val file = File(folder, "${System.nanoTime()}.jpg")
          file.writeBytes(bytes)
          result["cover"] = Uri.fromFile(file).toString()
        }
        result
      } finally {
        retriever.release()
      }
    }

    AsyncFunction("youtubeCookies") {
      CookieManager.getInstance().getCookie("https://music.youtube.com/") ?: ""
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setYouTubeCookies") { header: String, promise: Promise ->
      if (header.contains('\n') || header.contains('\r') || !header.contains("SAPISID=") && !header.contains("__Secure-3PAPISID=")) {
        promise.reject("INVALID_COOKIE", "Invalid YouTube cookie header", null)
        return@AsyncFunction
      }
      val cookies = header.split(';').map { it.trim() }.filter { it.contains('=') }
      if (cookies.isEmpty()) {
        promise.reject("INVALID_COOKIE", "Invalid YouTube cookie header", null)
        return@AsyncFunction
      }
      val manager = CookieManager.getInstance()
      val remaining = AtomicInteger(cookies.size)
      for (cookie in cookies) {
        manager.setCookie("https://music.youtube.com/", "$cookie; Domain=.youtube.com; Path=/; Secure; Max-Age=31536000") {
          if (remaining.decrementAndGet() == 0) {
            manager.flush()
            promise.resolve(null)
          }
        }
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("clearYouTubeCookies") { promise: Promise ->
      clearCookies("https://music.youtube.com/", promise)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("accountCookies") { provider: String ->
      val url = accountUrl(provider) ?: return@AsyncFunction ""
      CookieManager.getInstance().getCookie(url) ?: ""
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("clearAccountCookies") { provider: String, promise: Promise ->
      val url = accountUrl(provider)
      if (url == null) promise.resolve(null) else clearCookies(url, promise)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("engineStart") { title: String, artist: String, labels: String ->
      val app = context
      val intent = Intent(app, PlaybackForegroundService::class.java)
        .putExtra(PlaybackForegroundService.EXTRA_TITLE, title.take(180))
        .putExtra(PlaybackForegroundService.EXTRA_ARTIST, artist.take(180))
        .putExtra(PlaybackForegroundService.EXTRA_LABELS, labels.take(1024))
      app.startForegroundService(intent)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("engineStop") {
      context.stopService(Intent(context, PlaybackForegroundService::class.java))
      null
    }.runOnQueue(Queues.MAIN)
  }

  private fun accountUrl(provider: String): String? = when (provider) {
    "spotify" -> "https://accounts.spotify.com/"
    "deezer" -> "https://www.deezer.com/"
    "tidal" -> "https://listen.tidal.com/"
    "apple" -> "https://music.apple.com/"
    else -> null
  }

  private fun clearCookies(url: String, promise: Promise) {
    val manager = CookieManager.getInstance()
    val existing = manager.getCookie(url).orEmpty().split(';').map { it.trim().substringBefore('=') }.filter { it.isNotBlank() }
    if (existing.isEmpty()) {
      promise.resolve(null)
      return
    }
    val remaining = AtomicInteger(existing.size)
    for (name in existing) {
      manager.setCookie(url, "$name=; Path=/; Max-Age=0; Secure") {
        if (remaining.decrementAndGet() == 0) {
          manager.flush()
          promise.resolve(null)
        }
      }
    }
  }
}

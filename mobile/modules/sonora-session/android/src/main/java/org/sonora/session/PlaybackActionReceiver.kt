package org.sonora.session

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONObject

/** Sends media notification actions to the same Rust queue used by the player screen. */
class PlaybackActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = when (intent?.action) {
      PlaybackForegroundService.ACTION_PREVIOUS -> "previous"
      PlaybackForegroundService.ACTION_TOGGLE -> "toggle"
      PlaybackForegroundService.ACTION_NEXT -> "next"
      else -> return
    }
    val pending = goAsync()
    Thread {
      try {
        val app = context.applicationContext
        RustCore.initializeAudio(app)
        RustCore.initializeTls(app)
        val privateDir = context.noBackupFilesDir.absolutePath
        if (action == "toggle") {
          val snapshot = JSONObject()
            .put("op", "engine")
            .put("action", "snapshot")
            .put("privateDir", privateDir)
            .toString()
          val current = RustCore.requestNative(snapshot, context.cacheDir.absolutePath)
          val playing = current?.let { JSONObject(it).optBoolean("playing") } ?: false
          sendEngineAction(context, if (playing) "pause" else "play", privateDir)
        } else {
          sendEngineAction(context, action, privateDir)
        }
      } finally {
        pending.finish()
      }
    }.start()
  }

  private fun sendEngineAction(context: Context, action: String, privateDir: String) {
    val request = JSONObject().put("op", "engine").put("action", action).put("privateDir", privateDir).toString()
    RustCore.requestNative(request, context.cacheDir.absolutePath)
  }
}

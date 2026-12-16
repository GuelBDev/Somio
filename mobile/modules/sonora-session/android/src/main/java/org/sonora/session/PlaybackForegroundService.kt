package org.sonora.session

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import org.json.JSONObject

/** Keeps Rust-backed music active and exposes standard Android notification controls. */
class PlaybackForegroundService : Service() {
  override fun onCreate() {
    super.onCreate()
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(NotificationChannel(CHANNEL_ID, "Somio playback", NotificationManager.IMPORTANCE_LOW))
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Somio"
    val artist = intent?.getStringExtra(EXTRA_ARTIST) ?: ""
    val notification = notification(title, artist)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun notification(title: String, artist: String): Notification {
    val labels = try { JSONObject(intent?.getStringExtra(EXTRA_LABELS) ?: "{}") } catch (_: Exception) { JSONObject() }
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_media_play)
      .setContentTitle(title)
      .setContentText(artist)
      .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .addAction(android.R.drawable.ic_media_previous, labels.optString("previous", "Previous"), actionIntent(ACTION_PREVIOUS))
      .addAction(android.R.drawable.ic_media_pause, labels.optString("pause", "Pause"), actionIntent(ACTION_TOGGLE))
      .addAction(android.R.drawable.ic_media_next, labels.optString("next", "Next"), actionIntent(ACTION_NEXT))
      .build()
  }

  private fun actionIntent(action: String): PendingIntent {
    val intent = Intent(this, PlaybackActionReceiver::class.java).setAction(action)
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
    return PendingIntent.getBroadcast(this, action.hashCode(), intent, flags)
  }

  companion object {
    const val EXTRA_TITLE = "title"
    const val EXTRA_ARTIST = "artist"
    const val EXTRA_LABELS = "labels"
    const val CHANNEL_ID = "somio-playback"
    const val NOTIFICATION_ID = 0x534f
    const val ACTION_PREVIOUS = "org.sonora.session.PREVIOUS"
    const val ACTION_TOGGLE = "org.sonora.session.TOGGLE"
    const val ACTION_NEXT = "org.sonora.session.NEXT"
  }
}

package com.nanomusic.player

import android.app.Activity
import android.content.ComponentName
import android.os.SystemClock
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.net.Uri
import androidx.media3.common.Player
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executor

@InvokeArg
class NativeTrackArgs {
  lateinit var path: String
  var title: String = ""
  var artist: String = ""
  var album: String? = null
  var coverPath: String? = null
  var source: String = "queue"
}

@InvokeArg
class PlaybackArgs {
  var action: String = "state"
  var tracks: Array<NativeTrackArgs> = emptyArray()
  var index: Int = 0
  var positionMs: Long = 0
  var volume: Double = 0.72
  var repeatMode: String = "all"
  var milliseconds: Long = 0
  var includeAnalysis: Boolean = false
  var knownQueueRevision: Long = -1
}

@UnstableApi
class NativePlaybackBridge(private val activity: Activity) {
  private val thread = HandlerThread("NanoMusic-media-bridge").apply { start() }
  private val handler = Handler(thread.looper)
  @Volatile private var closed = false
  private val executor = Executor { task -> if (!closed) handler.post(task) }
  private val active = mutableSetOf<Invoke>()
  private var future: ListenableFuture<MediaController>? = null

  fun invoke(invoke: Invoke) {
    val entered = if (BuildConfig.DEBUG) SystemClock.elapsedRealtimeNanos() / 1e6 else 0.0
    if (closed || !handler.post { invokeOnController(invoke, entered) }) invoke.reject("Native playback bridge is closed")
  }

  // MediaController enforces its application looper. Keep that single owner
  // off the Activity's GPU/compositor-bound main looper, including responses.
  private fun invokeOnController(invoke: Invoke, entered: Double) {
    if (closed) { invoke.reject("Native playback bridge is closed"); return }
    active.add(invoke)
    try {
      val args = invoke.parseArgs(PlaybackArgs::class.java)
      val pending = future ?: MediaController.Builder(activity, SessionToken(activity, ComponentName(activity, PlaybackService::class.java)))
        .setApplicationLooper(thread.looper).buildAsync().also { future = it }
      pending.addListener(controllerReady@{
        if (closed) return@controllerReady
        val mainEntered = if (BuildConfig.DEBUG) SystemClock.elapsedRealtimeNanos() / 1e6 else 0.0
        try {
          val controller = try {
            pending.get().also { check(it.isConnected) { "Playback service disconnected" } }
          } catch (error: Exception) {
            // Drop only this attachment. The next state poll may bind again, but
            // never replay a user command whose outcome is no longer known.
            if (future === pending) {
              future = null
              MediaController.releaseFuture(pending)
            }
            throw error
          }
          when (args.action) {
            "state" -> Unit
            "load", "preview", "restorePlaying", "restorePaused" -> {
              require(args.tracks.isNotEmpty() && args.tracks.size <= 5000 && args.index in args.tracks.indices) { "Invalid audio queue" }
              val preview = args.action == "preview"
              val items = if (preview) {
                // Skip stale imported files without mutating the library or losing the entire queue.
                args.tracks.mapNotNull { try { importedItem(it, true) } catch (_: IllegalArgumentException) { null } }
              } else args.tracks.map { importedItem(it) }
              require(args.index in items.indices) { "No playable audio" }
              if (args.action == "restorePaused") controller.pause()
              controller.setMediaItems(items, args.index, args.positionMs.coerceAtLeast(0))
              controller.prepare()
              if (args.action != "restorePaused") controller.play()
            }
            "play" -> {
              if (controller.playbackState == Player.STATE_ENDED) controller.seekToDefaultPosition()
              if (controller.playbackState == Player.STATE_IDLE) controller.prepare()
              controller.play()
            }
            "pause" -> controller.pause()
            "stop" -> { controller.pause(); controller.seekTo(0) }
            "clear" -> { controller.stop(); controller.clearMediaItems() }
            "seek" -> controller.seekTo(args.positionMs.coerceAtLeast(0))
            "next" -> controller.seekToNextMediaItem()
            "previous" -> controller.seekToPrevious()
            "fadeVolume" -> require(args.volume.isFinite())
            "volume" -> { require(args.volume.isFinite()); controller.volume = args.volume.toFloat().coerceIn(0f, 1f) }
            "repeat" -> {
              require(args.repeatMode in setOf("all", "single", "order", "shuffle"))
              controller.repeatMode = when (args.repeatMode) { "single" -> Player.REPEAT_MODE_ONE; "order" -> Player.REPEAT_MODE_OFF; else -> Player.REPEAT_MODE_ALL }
              controller.shuffleModeEnabled = args.repeatMode == "shuffle"
            }
            "sleep" -> require(args.milliseconds in 0L..86400000L)
            else -> throw IllegalArgumentException("Unsupported playback action")
          }
          val command = if (args.action == "sleep") PlaybackService.SLEEP else PlaybackService.SNAPSHOT
          val data = Bundle().apply {
            if (args.action == "sleep") putLong("milliseconds", args.milliseconds)
            if (args.action == "fadeVolume") putFloat("fadeVolume", args.volume.toFloat().coerceIn(0f, 1f))
            if (args.action == "volume") putBoolean("endFade", true)
            putBoolean("analysis", args.includeAnalysis)
            putLong("knownQueueRevision", args.knownQueueRevision)
          }
          val sent = if (BuildConfig.DEBUG) SystemClock.elapsedRealtimeNanos() / 1e6 else 0.0
          val response = controller.sendCustomCommand(SessionCommand(command, Bundle.EMPTY), data)
          response.addListener(resultReady@{
            if (closed) return@resultReady
            try {
              val result = response.get()
              require(result.resultCode == SessionResult.RESULT_SUCCESS) { "Native session rejected bridge command (${result.resultCode})" }
              val json = result.extras.getString("snapshot") ?: throw IllegalStateException("Native session did not return a snapshot")
              val responseEntered = if (BuildConfig.DEBUG) SystemClock.elapsedRealtimeNanos() / 1e6 else 0.0
              val value = JSObject(json)
              if (BuildConfig.DEBUG) value.put("bridgeTiming", JSObject()
                .put("enteredMs", entered).put("controllerEnteredMs", mainEntered).put("sentMs", sent)
                .put("serviceStartedMs", result.extras.getDouble("serviceStartedMs"))
                .put("serviceFinishedMs", result.extras.getDouble("serviceFinishedMs"))
                .put("serviceEncodingStartedMs", result.extras.getDouble("serviceEncodingStartedMs"))
                .put("responseEnteredMs", responseEntered).put("resolveMs", SystemClock.elapsedRealtimeNanos() / 1e6))
              active.remove(invoke); invoke.resolve(value)
            } catch (error: Exception) { active.remove(invoke); invoke.reject(error.cause?.message ?: error.message ?: "Native snapshot failed") }
          }, executor)
        } catch (error: Exception) { active.remove(invoke); invoke.reject(error.cause?.message ?: error.message ?: "Native playback failed") }
      }, executor)
    } catch (error: Exception) { active.remove(invoke); invoke.reject(error.message ?: "Invalid playback request") }
  }

  private fun importedItem(track: NativeTrackArgs, preview: Boolean = false): MediaItem {
    val file = File(track.path).canonicalFile
    require(file.isFile && file.path.startsWith(File(activity.filesDir, "imported-music").canonicalPath + File.separator)) { "Playback requires an imported audio document" }
    val metadata = MediaMetadata.Builder().setTitle(track.title).setArtist(track.artist).setAlbumTitle(track.album)
    metadata.setExtras(Bundle().apply {
      putString(PlaybackService.SOURCE, track.source)
      if (preview) putBoolean(PlaybackService.PREVIEW, true)
    })
    track.coverPath?.let {
      val cover = File(it).canonicalFile
      if (cover.isFile && cover.path.startsWith(File(activity.applicationInfo.dataDir).canonicalPath + File.separator)) metadata.setArtworkUri(Uri.fromFile(cover))
    }
    return MediaItem.Builder().setMediaId(track.path).setUri(Uri.fromFile(file)).setMediaMetadata(metadata.build()).build()
  }

  fun close() {
    if (closed) return
    closed = true
    handler.post {
      active.forEach { it.reject("Native playback bridge is closed") }; active.clear()
      future?.let { MediaController.releaseFuture(it) }; future = null
      thread.quitSafely()
    }
  }
}

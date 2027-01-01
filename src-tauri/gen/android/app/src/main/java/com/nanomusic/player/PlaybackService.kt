package com.nanomusic.player

import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.Bundle
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import android.content.Context
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/** Owns playback independently of the WebView and Activity lifecycle. */
@UnstableApi
class PlaybackService : MediaSessionService() {
  private var session: MediaSession? = null
  private lateinit var player: ExoPlayer
  private lateinit var listening: NativeListeningJournal
  private var listeningPath: String? = null
  private var previewing = false
  private var playSource = "queue"
  private fun observeListening(newPlay: Boolean = false, reason: String = "skip") {
    if (previewing) return
    val mode = when {
      player.shuffleModeEnabled -> "shuffle"
      player.repeatMode == Player.REPEAT_MODE_ONE -> "single"
      player.repeatMode == Player.REPEAT_MODE_ALL -> "all"
      else -> "order"
    }
    listening.observe(player.currentMediaItem?.mediaId, player.isPlaying, newPlay, reason, playSource, mode, player.duration)
  }
  private var fading = false
  private val analysis = PcmAnalysis { SystemClock.elapsedRealtime() }
  // A controller can reconnect with a revision from a previous service.
  private val serviceEpoch = SystemClock.elapsedRealtimeNanos().toString()
  private var queueRevision = SystemClock.elapsedRealtime() * 1000L
  private var snapshotSequence = 0L
  private var queueIds = emptyList<String>()
  private var lastTimeline: androidx.media3.common.Timeline? = null
  private val handler = Handler(Looper.getMainLooper())
  private var sleepDeadline = 0L
  private val sleep = Runnable { player.pause(); sleepDeadline = 0L; saveState() }
  private val persist = object : Runnable {
    override fun run() {
      if (player.isPlaying && !previewing) { saveState(); observeListening() }
      handler.postDelayed(this, 5000)
    }
  }

  companion object {
    const val SOURCE = "nanomusic.play.source"
    const val PREVIEW = "nanomusic.report.preview"
    const val SNAPSHOT = "nanomusic.snapshot"
    const val SLEEP = "nanomusic.sleep"
  }

  override fun onCreate() {
    super.onCreate()
    listening = NativeListeningJournal(this)
    val renderers = object : DefaultRenderersFactory(this) {
      override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioOutputPlaybackParams: Boolean): AudioSink {
        return AnalysisAudioSink(DefaultAudioSink.Builder(context).setEnableFloatOutput(false)
          .setEnableAudioOutputPlaybackParameters(enableAudioOutputPlaybackParams).build(), analysis)
      }
    }
    player = ExoPlayer.Builder(this, renderers).build().apply {
      setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
      setHandleAudioBecomingNoisy(true)
      setWakeMode(C.WAKE_MODE_LOCAL)
      repeatMode = Player.REPEAT_MODE_ALL
      addListener(object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
          saveState()
          // Volume/metadata changes must not become extra journal writes.
          // The existing 5s heartbeat checkpoints uninterrupted playback.
          if (!previewing && events.contains(Player.EVENT_IS_PLAYING_CHANGED)) {
            observeListening()
          }
        }
        override fun onPlaybackStateChanged(playbackState: Int) {
          if (!previewing && playbackState == Player.STATE_ENDED) listening.observe(null, false, reason = "ended")
        }
        override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
          if (!previewing) listening.observe(null, false, reason = "error")
        }
        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
          // Keep the interrupted journal entry paused throughout a report.
          val wasPreview = previewing
          previewing = mediaItem?.mediaMetadata?.extras?.getBoolean(PREVIEW) == true
          if (previewing) {
            if (!wasPreview) listening.observe(listeningPath, false)
          } else {
            listeningPath = mediaItem?.mediaId
            val auto = reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO
            val repeat = reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT
            if (!wasPreview) playSource = when {
              repeat -> "repeat"
              auto -> if (this@PlaybackService.player.shuffleModeEnabled) "shuffle" else "auto"
              reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK -> "queue"
              else -> mediaItem?.mediaMetadata?.extras?.getString(SOURCE) ?: "queue"
            }
            observeListening(!wasPreview, if (auto || repeat) "ended" else if (mediaItem == null) "removed" else "skip")
          }
        }
      })
    }
    val activity = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    session = MediaSession.Builder(this, player).setSessionActivity(activity)
      .setCallback(object : MediaSession.Callback {
        override fun onConnect(session: MediaSession, controller: MediaSession.ControllerInfo): MediaSession.ConnectionResult {
          // Notification, headset and trusted system controllers can control
          // playback; unrelated apps cannot inject URLs or replace our queue.
          if (controller.packageName != packageName && !controller.isTrusted) return MediaSession.ConnectionResult.reject()
          val defaults = super.onConnect(session, controller)
          val commands = defaults.availableSessionCommands.buildUpon()
          // Private bridge commands are restricted to this application's UID/package.
          if (controller.packageName == packageName) {
            commands.add(SessionCommand(SNAPSHOT, Bundle.EMPTY)).add(SessionCommand(SLEEP, Bundle.EMPTY))
          }
          return MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller).setAvailableSessionCommands(commands.build()).build()
        }
        override fun onCustomCommand(session: MediaSession, controller: MediaSession.ControllerInfo, command: SessionCommand, args: Bundle): ListenableFuture<SessionResult> {
          if (controller.packageName != packageName) return Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_PERMISSION_DENIED))
          if (command.customAction == SLEEP) {
            val milliseconds = args.getLong("milliseconds")
            if (milliseconds !in 0L..86400000L) return Futures.immediateFuture(SessionResult(SessionResult.RESULT_ERROR_BAD_VALUE))
            setSleepTimer(milliseconds)
          } else if (command.customAction != SNAPSHOT) return super.onCustomCommand(session, controller, command, args)
          // Keep intermediate fade levels out of the persisted player state.
          if (args.containsKey("fadeVolume")) {
            fading = true
            player.volume = args.getFloat("fadeVolume").coerceIn(0f, 1f)
          } else if (args.getBoolean("endFade") && fading) {
            fading = false
            saveState()
          }
          val started = if (BuildConfig.DEBUG) SystemClock.elapsedRealtimeNanos() / 1e6 else 0.0
          val value = snapshot(args.getBoolean("analysis"), args.getLong("knownQueueRevision", -1))
          val encodingStarted = if (BuildConfig.DEBUG) SystemClock.elapsedRealtimeNanos() / 1e6 else 0.0
          val encoded = value.toString()
          val data = Bundle().apply {
            putString("snapshot", encoded)
            if (BuildConfig.DEBUG) {
              putDouble("serviceStartedMs", started)
              putDouble("serviceFinishedMs", SystemClock.elapsedRealtimeNanos() / 1e6)
              putDouble("serviceEncodingStartedMs", encodingStarted)
            }
          }
          return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS, data))
        }
      }).build()
    restoreState()
    handler.postDelayed(persist, 5000)
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

  fun setSleepTimer(milliseconds: Long) {
    handler.removeCallbacks(sleep)
    sleepDeadline = if (milliseconds > 0) SystemClock.elapsedRealtime() + milliseconds else 0
    if (milliseconds > 0) handler.postDelayed(sleep, milliseconds)
  }

  fun sleepRemainingMs(): Long = (sleepDeadline - SystemClock.elapsedRealtime()).coerceAtLeast(0)

  private fun snapshot(includeAnalysis: Boolean, knownQueueRevision: Long): JSONObject {
    if (lastTimeline !== player.currentTimeline) {
      val ids = (0 until player.mediaItemCount).map { player.getMediaItemAt(it).mediaId }
      if (ids != queueIds) { queueIds = ids; queueRevision++ }
      lastTimeline = player.currentTimeline
    }
    val state = JSONObject().put("backend", "media3").put("mediaId", player.currentMediaItem?.mediaId ?: JSONObject.NULL)
      .put("serviceEpoch", serviceEpoch).put("snapshotSequence", ++snapshotSequence)
      .put("queueRevision", queueRevision).put("index", player.currentMediaItemIndex).put("playing", player.isPlaying).put("playWhenReady", player.playWhenReady)
      .put("positionMs", player.currentPosition.coerceAtLeast(0)).put("durationMs", player.duration.coerceAtLeast(0))
      .put("bufferedMs", player.bufferedPosition.coerceAtLeast(0)).put("playbackState", player.playbackState)
      .put("repeatMode", player.repeatMode).put("shuffle", player.shuffleModeEnabled).put("volume", player.volume.toDouble())
      .put("error", player.playerError?.message ?: JSONObject.NULL).put("sampledAtMs", SystemClock.elapsedRealtime())
      .put("sleepRemainingMs", sleepRemainingMs())
    if (knownQueueRevision != queueRevision) state.put("queue", JSONArray(queueIds))
    analysis.demand(includeAnalysis && player.isPlaying)
    if (includeAnalysis) {
      val frame = analysis.frame(player.currentPosition.coerceAtLeast(0), player.isPlaying)
      state.put("analysis", JSONObject().put("available", frame.available).put("reason", frame.reason)
        .put("frequency", JSONArray(frame.frequency.toList())).put("timeDomain", JSONArray(frame.timeDomain.toList()))
        .put("sampleRate", frame.sampleRate).put("fftSize", PcmAnalysis.FFT_SIZE).put("presentationMs", frame.presentationMs)
        .put("offsetMs", frame.offsetMs).put("ageMs", frame.ageMs).put("sequence", frame.sequence).put("generation", frame.generation).put("rms", frame.rms))
    }
    if (BuildConfig.DEBUG) state.put("analysisStats", JSONObject(analysis.statistics()))
    if (BuildConfig.DEBUG) state.put("listeningJournal", JSONObject(listening.diagnostics()))
    return state
  }

  fun importedItem(path: String, title: String, artist: String, album: String?, cover: String?): MediaItem {
    val file = File(path).canonicalFile
    require(file.isFile && file.path.startsWith(File(filesDir, "imported-music").canonicalPath + File.separator)) { "Playback requires an imported audio document" }
    val metadata = MediaMetadata.Builder().setTitle(title).setArtist(artist).setAlbumTitle(album)
    if (!cover.isNullOrBlank()) {
      val image = File(cover).canonicalFile
      if (image.isFile && image.path.startsWith(File(applicationInfo.dataDir).canonicalPath + File.separator)) metadata.setArtworkUri(Uri.fromFile(image))
    }
    return MediaItem.Builder().setMediaId(path).setUri(Uri.fromFile(file)).setMediaMetadata(metadata.build()).build()
  }

  private fun saveState() {
    if (!::player.isInitialized || previewing || fading) return
    val items = JSONArray()
    for (index in 0 until player.mediaItemCount) {
      val item = player.getMediaItemAt(index)
      items.put(JSONObject().put("path", item.mediaId).put("title", item.mediaMetadata.title).put("artist", item.mediaMetadata.artist)
        .put("album", item.mediaMetadata.albumTitle).put("cover", item.mediaMetadata.artworkUri?.path))
    }
    getSharedPreferences("native-playback", MODE_PRIVATE).edit().putString("queue", items.toString())
      .putInt("index", player.currentMediaItemIndex.coerceAtLeast(0)).putLong("position", player.currentPosition.coerceAtLeast(0))
      .putInt("repeat", player.repeatMode).putBoolean("shuffle", player.shuffleModeEnabled).putFloat("volume", player.volume).apply()
  }

  private fun restoreState() {
    val saved = getSharedPreferences("native-playback", MODE_PRIVATE)
    val json = saved.getString("queue", null) ?: return
    try {
      val stored = JSONArray(json)
      val items = (0 until stored.length()).mapNotNull { index ->
        val entry = stored.getJSONObject(index)
        try { importedItem(entry.getString("path"), entry.optString("title"), entry.optString("artist"), entry.optString("album"), entry.optString("cover")) }
        catch (_: Exception) { null } // Missing copies are not presented as playable media.
      }
      if (items.isNotEmpty()) {
        player.setMediaItems(items, saved.getInt("index", 0).coerceIn(0, items.lastIndex), saved.getLong("position", 0).coerceAtLeast(0))
        player.repeatMode = saved.getInt("repeat", Player.REPEAT_MODE_ALL)
        player.shuffleModeEnabled = saved.getBoolean("shuffle", false)
        player.volume = saved.getFloat("volume", 0.72f).coerceIn(0f, 1f)
        player.prepare() // Restoring never starts audio without a new play intent.
      }
    } catch (error: Exception) { android.util.Log.w("NanoPlayback", "Cannot restore saved queue", error) }
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    if (!player.playWhenReady || player.mediaItemCount == 0 || player.playbackState == Player.STATE_ENDED) {
      player.pause(); stopSelf()
    }
  }

  override fun onDestroy() {
    saveState()
    listening.close()
    handler.removeCallbacksAndMessages(null)
    session?.release(); session = null
    player.release()
    super.onDestroy()
  }
}

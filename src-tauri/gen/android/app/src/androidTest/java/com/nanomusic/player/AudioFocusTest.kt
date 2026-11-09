package com.nanomusic.player

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.common.util.concurrent.ListenableFuture
import java.io.File
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real AudioManager focus loss/gain against the installed Media3 service. */
@RunWith(AndroidJUnit4::class)
@UnstableApi
class AudioFocusTest {
  @Test fun transientFocusLossPausesAndResumes() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    val context = instrumentation.targetContext
    instrumentation.startActivitySync(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    lateinit var pending: ListenableFuture<MediaController>
    instrumentation.runOnMainSync {
      pending = MediaController.Builder(context, SessionToken(context, ComponentName(context, PlaybackService::class.java))).buildAsync()
    }
    val controller = pending.get(15, TimeUnit.SECONDS)
    fun <T> read(work: () -> T): T {
      var result: T? = null
      instrumentation.runOnMainSync { result = work() }
      @Suppress("UNCHECKED_CAST") return result as T
    }
    fun until(description: String, condition: () -> Boolean) {
      val deadline = System.currentTimeMillis() + 10000
      while (System.currentTimeMillis() < deadline) {
        if (read(condition)) return
        Thread.sleep(100)
      }
      fail(description)
    }
    val originalItems = read { (0 until controller.mediaItemCount).map { controller.getMediaItemAt(it) } }
    val originalIndex = read { controller.currentMediaItemIndex }
    val originalPosition = read { controller.currentPosition }
    val originalVolume = read { controller.volume }
    val originalRepeat = read { controller.repeatMode }
    val fixture = originalItems.find { it.mediaId.endsWith("Nano Validation - M1 Tone.wav") }
      ?: throw AssertionError("Import the on-device validation WAV through SAF before running this test")
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
      .setOnAudioFocusChangeListener({}, Handler(Looper.getMainLooper())).build()
    try {
      instrumentation.runOnMainSync {
        controller.volume = 0.05f
        controller.setMediaItems(listOf(fixture), 0, 0)
        controller.repeatMode = Player.REPEAT_MODE_ONE
        controller.prepare(); controller.play()
      }
      until("Native player did not start", { controller.isPlaying })
      val grant = audio.requestAudioFocus(focus)
      assertEquals(AudioManager.AUDIOFOCUS_REQUEST_GRANTED, grant)
      until("Transient focus loss did not suppress native playback", { !controller.isPlaying })
      val retainedPlayIntent = read { controller.playWhenReady }
      assertTrue("The player's play intent should survive transient focus loss", retainedPlayIntent)
      audio.abandonAudioFocusRequest(focus)
      until("Native playback did not resume after focus gain", { controller.isPlaying })
      File(context.filesDir, "m2-focus-verification.json").writeText(JSONObject()
        .put("status", "PASS").put("focusRequest", grant).put("playIntentRetained", retainedPlayIntent)
        .put("resumed", read { controller.isPlaying }).put("timestampMs", System.currentTimeMillis()).toString())
    } finally {
      audio.abandonAudioFocusRequest(focus)
      instrumentation.runOnMainSync {
        controller.pause()
        controller.setMediaItems(originalItems, originalIndex.coerceIn(0, originalItems.lastIndex.coerceAtLeast(0)), originalPosition)
        controller.repeatMode = originalRepeat
        controller.volume = originalVolume
        controller.prepare()
        controller.release()
      }
    }
  }
}

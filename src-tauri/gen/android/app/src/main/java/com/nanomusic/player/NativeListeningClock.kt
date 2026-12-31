package com.nanomusic.player

import java.util.UUID
import kotlin.math.abs

/** Called on the journal worker with actual Player.isPlaying observations.
 * Positions are deliberately absent: a seek cannot become listening time. */
internal class NativeListeningClock(
  private val sink: Sink,
  private val nextId: () -> String = { UUID.randomUUID().toString() },
) {
  interface Sink {
    fun play(id: String, path: String, atMs: Long): Boolean
    fun open(id: String, path: String, atMs: Long): Boolean
    fun advance(id: String, endMs: Long, closed: Boolean)
    fun finish(id: String, path: String, atMs: Long, reason: String) {}
    fun gap(milliseconds: Long, reason: String)
    fun clockAdjusted(milliseconds: Long, atWallMs: Long)
  }
  private data class Segment(val id: String, val path: String, val start: Long, val elapsed: Long, var end: Long)
  private var active: Segment? = null
  private var path: String? = null
  private var playId: String? = null
  private var playAt: Long? = null
  private var counted = false
  private var lastElapsed: Long? = null
  private var wasPlaying = false

  fun observe(mediaId: String?, playing: Boolean, wallMs: Long, elapsedMs: Long, newPlay: Boolean = false, reason: String = "skip") {
    require(wallMs >= 0 && elapsedMs >= 0)
    val audible = playing && !mediaId.isNullOrBlank()
    val changed = mediaId != path || newPlay
    val delta = lastElapsed?.let { elapsedMs - it } ?: 0
    val previous = active
    if (previous != null) {
      val mappedEnd = previous.start + elapsedMs - previous.elapsed
      val valid = delta >= 0 && delta <= MAX_GAP_MS
      if (valid) {
        // Network/manual wall-clock correction does not make the observed
        // monotonic playing interval disappear. Close the old epoch at its
        // verified elapsed end, then anchor a new segment to the new clock.
        val clockShifted = abs(wallMs - mappedEnd) > MAX_CLOCK_DRIFT_MS
        previous.end = mappedEnd.coerceAtLeast(previous.end)
        val closed = !audible || changed || clockShifted || previous.end - previous.start >= MAX_SEGMENT_MS
        sink.advance(previous.id, previous.end, closed)
        if (closed) active = null
        if (clockShifted) sink.clockAdjusted(wallMs - mappedEnd, wallMs)
      } else {
        sink.advance(previous.id, previous.end, true)
        sink.gap(delta.coerceAtLeast(0), if (delta > MAX_GAP_MS) "observation-gap" else "monotonic-clock-reversed")
        active = null
      }
    } else if (wasPlaying && delta > 0) {
      // Capacity/storage rejection never silently turns into recorded time.
      sink.gap(delta, "unrecorded")
    }
    if (changed) {
      if (counted) sink.finish(playId!!, path!!, wallMs, reason)
      path = mediaId; playId = null; playAt = null; counted = false
    }
    if (audible) {
      val selected = mediaId!!
      if (!counted) {
        val id = playId ?: "play:${nextId()}".also { playId = it }
        val at = playAt ?: wallMs.also { playAt = it }
        counted = sink.play(id, selected, at)
      }
      if (active == null) {
        val id = "segment:${nextId()}"
        if (sink.open(id, selected, wallMs)) active = Segment(id, selected, wallMs, elapsedMs, wallMs)
      }
    }
    wasPlaying = audible; lastElapsed = elapsedMs
  }

  /** I/O failed: retain only durable checkpoints, never extrapolate a gap. */
  fun abandon() { active = null; wasPlaying = false; lastElapsed = null }

  companion object {
    const val MAX_GAP_MS = 15_000L
    const val MAX_CLOCK_DRIFT_MS = 1_000L
    const val MAX_SEGMENT_MS = 600_000L
  }
}

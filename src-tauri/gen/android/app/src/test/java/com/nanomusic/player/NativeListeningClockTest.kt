package com.nanomusic.player

import org.junit.Assert.*
import org.junit.Test

class NativeListeningClockTest {
  private class Records : NativeListeningClock.Sink {
    val plays = mutableSetOf<String>()
    val segments = mutableMapOf<String, Triple<Long, Long, Boolean>>()
    val endings = mutableListOf<Pair<String,String>>()
    override fun finish(id: String, path: String, atMs: Long, reason: String) { endings.add(id to reason) }
    var skipped = 0L
    val corrections = mutableListOf<Pair<Long, Long>>()
    var admit = true
    override fun play(id: String, path: String, atMs: Long): Boolean = admit.also { if (it) plays.add(id) }
    override fun open(id: String, path: String, atMs: Long): Boolean = admit.also { if (it) segments[id] = Triple(atMs, atMs, false) }
    override fun advance(id: String, endMs: Long, closed: Boolean) { segments[id] = Triple(segments.getValue(id).first, endMs, closed) }
    override fun gap(milliseconds: Long, reason: String) { skipped += milliseconds }
    override fun clockAdjusted(milliseconds: Long, atWallMs: Long) { corrections.add(milliseconds to atWallMs) }
    val duration get() = segments.values.sumOf { it.second - it.first }
  }

  @Test fun pauseAndBufferingDoNotAddTimeOrDuplicateAPlayButRepeatDoes() {
    val sink = Records(); var id = 0
    val clock = NativeListeningClock(sink) { (++id).toString() }
    clock.observe("track", true, 1000, 0)
    clock.observe("track", true, 6000, 5000)
    clock.observe("track", false, 8000, 7000)
    clock.observe("track", true, 20000, 19000)
    clock.observe("track", true, 24000, 23000)
    assertEquals(11000L, sink.duration); assertEquals(1, sink.plays.size)
    // A media-position jump is never an input to this clock.
    clock.observe("track", true, 29000, 28000, newPlay = true)
    assertEquals(16000L, sink.duration); assertEquals(2, sink.plays.size)
  }

  @Test fun previewPauseAndNaturalRepeatKeepDistinctSessions() {
    val sink = Records()
    val clock = NativeListeningClock(sink)
    clock.observe("a", true, 1000, 0)
    clock.observe("a", false, 2000, 1000)
    clock.observe("a", true, 10000, 9000)
    assertTrue(sink.endings.isEmpty())
    val original = sink.plays.single()
    clock.observe("a", true, 11000, 10000, newPlay = true, reason = "ended")
    clock.observe("b", true, 12000, 11000, newPlay = true)
    clock.observe(null, false, 13000, 12000, reason = "closed")
    assertEquals(original to "ended", sink.endings.first())
    assertEquals(listOf("ended", "skip", "closed"), sink.endings.map { it.second })
    assertEquals(3, sink.plays.size)
    assertEquals(4000L, sink.duration)
  }

  @Test fun longUnobservedGapsStaySkippedAcrossLaterClockCorrections() {
    val sink = Records(); val clock = NativeListeningClock(sink)
    clock.observe("track", true, 1000, 0)
    clock.observe("track", true, 21000, 20000)
    clock.observe("track", true, 26000, 25000)
    clock.observe("track", true, 100000, 30000)
    assertEquals(10000L, sink.duration); assertEquals(20000L, sink.skipped)
    assertEquals(listOf(69000L to 100000L), sink.corrections)
    assertEquals(1, sink.plays.size)
  }

  @Test fun rotationKeepsThePlayIdentityAndRejectedStorageNeverInventsTime() {
    val sink = Records(); val clock = NativeListeningClock(sink)
    clock.observe("track", true, 1000, 0)
    for (i in 1..120) clock.observe("track", true, 1000L + i * 5000, i * 5000L)
    assertEquals(600000L, sink.duration); assertEquals(1, sink.plays.size)
    assertEquals(2, sink.segments.size); assertEquals(1, sink.segments.values.count { it.third })
    clock.observe("track", false, 601000, 600000)
    sink.admit = false
    clock.observe("other", true, 602000, 601000)
    clock.observe("other", true, 607000, 606000)
    assertEquals(600000L, sink.duration); assertEquals(5000L, sink.skipped)
  }

  @Test fun networkWallClockCorrectionDoesNotDiscardVerifiedPlayingTime() {
    // Device failure: a roughly1.3s network clock step caused the previous
    //5.003s of continuous isPlaying observations to be discarded.
    val sink = Records(); val clock = NativeListeningClock(sink)
    clock.observe("track", true, 1000, 0)
    clock.observe("track", true, 6000, 5000)
    clock.observe("track", true, 12298, 10003)
    clock.observe("track", false, 17298, 15003)
    assertEquals(15003L, sink.duration)
    assertEquals(0L, sink.skipped)
    assertEquals(1, sink.plays.size)
    assertEquals(listOf(1295L to 12298L), sink.corrections)
  }

  @Test fun backwardWallClockCorrectionUsesANewEpochWithoutInventingAPauseOrPlay() {
    val sink = Records(); val clock = NativeListeningClock(sink)
    clock.observe("track", true, 1000, 0)
    clock.observe("track", true, 6000, 5000)
    clock.observe("track", true, 9003, 10003)
    clock.observe("track", false, 14003, 15003)
    assertEquals(15003L, sink.duration); assertEquals(0L, sink.skipped)
    assertEquals(1, sink.plays.size)
    assertEquals(listOf(-2000L to 9003L), sink.corrections)
    assertEquals(2, sink.segments.size)
    assertTrue(sink.segments.values.all { it.third })
  }
}

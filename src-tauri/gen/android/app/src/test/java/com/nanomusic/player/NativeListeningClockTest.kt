package com.nanomusic.player

import org.junit.Assert.*
import org.junit.Test

class NativeListeningClockTest {
  private class Records : NativeListeningClock.Sink {
    val plays = mutableSetOf<String>()
    val segments = mutableMapOf<String, Triple<Long, Long, Boolean>>()
    var skipped = 0L
    var admit = true
    override fun play(id: String, path: String, atMs: Long): Boolean = admit.also { if (it) plays.add(id) }
    override fun open(id: String, path: String, atMs: Long): Boolean = admit.also { if (it) segments[id] = Triple(atMs, atMs, false) }
    override fun advance(id: String, endMs: Long, closed: Boolean) { segments[id] = Triple(segments.getValue(id).first, endMs, closed) }
    override fun gap(milliseconds: Long, reason: String) { skipped += milliseconds }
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

  @Test fun longObserverGapsAndWallClockChangesAreExplicitlySkipped() {
    val sink = Records(); val clock = NativeListeningClock(sink)
    clock.observe("track", true, 1000, 0)
    clock.observe("track", true, 21000, 20000)
    clock.observe("track", true, 26000, 25000)
    clock.observe("track", true, 100000, 30000)
    assertEquals(5000L, sink.duration); assertEquals(25000L, sink.skipped)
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
}

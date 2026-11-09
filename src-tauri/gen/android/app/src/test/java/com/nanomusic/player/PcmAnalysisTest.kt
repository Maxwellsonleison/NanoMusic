package com.nanomusic.player

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.sin
import org.junit.Assert.*
import org.junit.Test

class PcmAnalysisTest {
  @Test fun realPcmToneHasExpectedFrequencyAndTimestamp() {
    var now = 1000L
    val analysis = PcmAnalysis { now }
    analysis.configure(48000, 2, 2); analysis.demand(true)
    val data = ByteBuffer.allocate(PcmAnalysis.FFT_SIZE * 4).order(ByteOrder.LITTLE_ENDIAN)
    for (index in 0 until PcmAnalysis.FFT_SIZE) {
      // Stay below the Web Audio-compatible -30 dB display ceiling so adjacent
      // bins do not both saturate to 255 and obscure the peak-bin assertion.
      val value = (sin(2 * PI * 440 * index / 48000) * 1000).toInt().toShort()
      data.putShort(value); data.putShort(value)
    }
    analysis.offer(data, 0, data.position(), 1000000.0)
    val frame = analysis.frame(1021, true)
    assertTrue(frame.available)
    assertEquals(19, frame.frequency.indices.maxByOrNull { frame.frequency[it] })
    assertEquals(1021.3333, frame.presentationMs, 0.01)
    assertTrue(frame.rms > .02)
    now += 1200
    assertEquals("stale-pcm", analysis.frame(1021, true).reason)
  }

  @Test fun pauseSeekAndExpiredDemandDoNotManufactureSpectrum() {
    var now = 0L
    val analysis = PcmAnalysis { now }
    analysis.configure(48000, 1, 2); analysis.demand(true)
    val silence = ByteBuffer.allocate(PcmAnalysis.FFT_SIZE * 2)
    analysis.offer(silence, 0, silence.capacity(), 0.0)
    val frame = analysis.frame(21, true)
    assertTrue(frame.available)
    assertTrue(frame.frequency.all { it == 0 })
    assertTrue(frame.timeDomain.all { it == 128 })
    assertFalse(analysis.frame(21, false).available)
    assertFalse(analysis.frame(5000, true).available)
    val windows = analysis.statistics()["windows"]
    now = 501
    analysis.offer(silence, 0, silence.capacity(), 5000000.0)
    assertEquals(windows, analysis.statistics()["windows"])
    analysis.reset()
    assertFalse(analysis.frame(21, true).available)
  }
}

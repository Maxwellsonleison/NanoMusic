package com.nanomusic.player

import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer

/** Observes only bytes accepted by the actual decoder/sink, without consuming them twice. */
@UnstableApi
class AnalysisAudioSink(sink: AudioSink, private val analysis: PcmAnalysis) : ForwardingAudioSink(sink) {
  private var bytesPerFrame = 0
  private var sampleRate = 0
  private var currentBuffer: ByteBuffer? = null
  private var currentPts = Long.MIN_VALUE
  private var initialPosition = 0
  private var streamOffsetUs = 0L
  private var periodOffsetUs = 0L

  override fun configure(config: AudioSink.AudioSinkConfig) {
    val format = config.format
    sampleRate = format.sampleRate
    val bytes = when (format.pcmEncoding) { 2 -> 2; 4, 0x30000000 -> 4; 0x20000000 -> 3; else -> 0 }
    bytesPerFrame = bytes * format.channelCount
    periodOffsetUs = 0
    config.mediaPeriodId?.let {
      if (!config.timeline.isEmpty) periodOffsetUs = config.timeline.getPeriodByUid(it.periodUid, androidx.media3.common.Timeline.Period()).positionInWindowUs
    }
    analysis.configure(sampleRate, format.channelCount, format.pcmEncoding)
    super.configure(config)
  }

  override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
    val start = buffer.position()
    if (buffer !== currentBuffer || currentPts != presentationTimeUs) {
      currentBuffer = buffer; currentPts = presentationTimeUs; initialPosition = start
    }
    val accepted = super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
    if (bytesPerFrame > 0 && sampleRate > 0 && analysis.demanded()) {
      val offsetUs = (start - initialPosition).toDouble() / bytesPerFrame * 1000000 / sampleRate
      analysis.offer(buffer, start, buffer.position(), presentationTimeUs - streamOffsetUs + periodOffsetUs + offsetUs)
    } else if (BuildConfig.DEBUG) {
      analysis.noteDemandMiss(buffer.position() - start)
    }
    return accepted
  }

  override fun flush() { analysis.reset(); currentBuffer = null; super.flush() }
  override fun reset() { analysis.reset(); currentBuffer = null; super.reset() }
  override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
    if (streamOffsetUs != outputStreamOffsetUs) analysis.reset()
    streamOffsetUs = outputStreamOffsetUs
    super.setOutputStreamOffsetUs(outputStreamOffsetUs)
  }
}

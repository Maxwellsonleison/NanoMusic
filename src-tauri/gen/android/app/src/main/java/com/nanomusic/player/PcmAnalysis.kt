package com.nanomusic.player

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*

data class PcmFrame(
  val available: Boolean, val reason: String, val frequency: IntArray = intArrayOf(),
  val timeDomain: IntArray = intArrayOf(), val sampleRate: Int = 0,
  val presentationMs: Double = 0.0, val offsetMs: Double = 0.0, val ageMs: Long = 0,
  val sequence: Long = 0, val generation: Int = 0, val rms: Double = 0.0,
)

/** Bounded, timestamped PCM history. FFT never runs on the audio output thread. */
class PcmAnalysis(private val now: () -> Long) {
  companion object { const val FFT_SIZE = 2048; private const val WINDOWS = 64 }
  private val history = Array(WINDOWS) { FloatArray(FFT_SIZE) }
  private val times = DoubleArray(WINDOWS)
  private val capturedAt = LongArray(WINDOWS)
  private val sequences = LongArray(WINDOWS)
  private val accumulator = FloatArray(FFT_SIZE)
  private val scratch = FloatArray(FFT_SIZE)
  private val real = DoubleArray(FFT_SIZE)
  private val imaginary = DoubleArray(FFT_SIZE)
  private val hann = DoubleArray(FFT_SIZE) { .5 - .5 * cos(2 * PI * it / (FFT_SIZE - 1)) }
  private val cosine = DoubleArray(FFT_SIZE / 2) { cos(2 * PI * it / FFT_SIZE) }
  private val sine = DoubleArray(FFT_SIZE / 2) { -sin(2 * PI * it / FFT_SIZE) }
  private var rate = 0
  private var channels = 0
  private var encoding = 0
  private var bytesPerSample = 0
  private var accumulated = 0
  private var firstUs = 0.0
  private var next = 0
  private var count = 0
  private var sequence = 0L
  private var generation = 0
  @Volatile private var demandUntil = 0L
  var fftRuns = 0L; private set
  private var offerCalls = 0L
  private var offerNanos = 0L
  private var maxOfferNanos = 0L
  private var missedDemandBytes = 0L
  private var fftNanos = 0L
  private var maxFftNanos = 0L
  private var lastSelectionNanos = 0L
  private var lastFftNanos = 0L

  @Synchronized fun noteDemandMiss(bytes: Int) { if (BuildConfig.DEBUG && bytes > 0) missedDemandBytes += bytes }

  fun demand(active: Boolean) { demandUntil = if (active) now() + 500 else 0 }
  fun demanded(): Boolean = now() < demandUntil
  @Synchronized fun configure(sampleRate: Int, channelCount: Int, pcmEncoding: Int) {
    rate = sampleRate; channels = channelCount; encoding = pcmEncoding
    bytesPerSample = when (pcmEncoding) { 2 -> 2; 4, 0x30000000 -> 4; 0x20000000 -> 3; else -> 0 }
    reset()
  }
  @Synchronized fun reset() { accumulated = 0; count = 0; next = 0; generation++ }

  @Synchronized fun offer(buffer: ByteBuffer, start: Int, end: Int, presentationUs: Double) {
    if (!demanded() || rate <= 0 || channels !in 1..8 || bytesPerSample == 0 || end <= start) return
    val started = if (BuildConfig.DEBUG) System.nanoTime() else 0L
    val source = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN)
    source.position(start); source.limit(end)
    val frameSize = channels * bytesPerSample
    var frameIndex = 0
    while (source.remaining() >= frameSize) {
      var mono = 0f
      repeat(channels) {
        mono += when (encoding) {
          2 -> source.short / 32768f
          4 -> source.float.let { if (it.isFinite()) it.coerceIn(-1f, 1f) else 0f }
          0x20000000 -> ((source.get().toInt() and 255) or ((source.get().toInt() and 255) shl 8) or (source.get().toInt() shl 16)) / 8388608f
          else -> source.int / 2147483648f
        }
      }
      if (accumulated == 0) firstUs = presentationUs + frameIndex * 1000000.0 / rate
      accumulator[accumulated++] = mono / channels
      frameIndex++
      if (accumulated == FFT_SIZE) {
        accumulator.copyInto(history[next])
        times[next] = (firstUs + FFT_SIZE * 500000.0 / rate) / 1000
        capturedAt[next] = now(); sequences[next] = ++sequence
        next = (next + 1) % WINDOWS; count = (count + 1).coerceAtMost(WINDOWS); accumulated = 0
      }
    }
    if (BuildConfig.DEBUG) {
      val elapsed = System.nanoTime() - started
      offerCalls++; offerNanos += elapsed; maxOfferNanos = maxOf(maxOfferNanos, elapsed)
    }
  }

  /** Select PCM near the current audible playback position, not the newest decoded buffer. */
  fun frame(positionMs: Long, playing: Boolean): PcmFrame {
    val started = if (BuildConfig.DEBUG) System.nanoTime() else 0L
    if (BuildConfig.DEBUG) { lastSelectionNanos = 0; lastFftNanos = 0 }
    if (!playing) return PcmFrame(false, "not-playing")
    var selectedSequence = 0L; var selectedGeneration = 0; var presentation = 0.0; var age = 0L; var sampleRate = 0
    synchronized(this) {
      if (bytesPerSample == 0 || rate <= 0) return PcmFrame(false, "unsupported-pcm")
      var best = -1; var distance = Double.MAX_VALUE
      for (index in 0 until count) {
        val difference = times[index] - positionMs
        // Do not visualize material decoded far ahead of what is being heard.
        if (difference <= 50 && abs(difference) < distance) { best = index; distance = abs(difference) }
      }
      if (best < 0 || distance > 250) return PcmFrame(false, "waiting-for-pcm")
      age = now() - capturedAt[best]
      if (age > 1000) return PcmFrame(false, "stale-pcm")
      history[best].copyInto(scratch); presentation = times[best]; sampleRate = rate
      selectedSequence = sequences[best]; selectedGeneration = generation
    }
    val fftStarted = if (BuildConfig.DEBUG) System.nanoTime() else 0L
    if (BuildConfig.DEBUG) lastSelectionNanos = fftStarted - started
    // Runs on the service's command looper, outside the producer's monitor.
    var sumSquares = 0.0
    for (index in scratch.indices) { real[index] = scratch[index] * hann[index]; imaginary[index] = 0.0; sumSquares += scratch[index] * scratch[index] }
    var reversed = 0
    for (index in 1 until FFT_SIZE) {
      var bit = FFT_SIZE shr 1
      while (reversed and bit != 0) { reversed = reversed xor bit; bit = bit shr 1 }
      reversed = reversed xor bit
      if (index < reversed) { val value = real[index]; real[index] = real[reversed]; real[reversed] = value }
    }
    var length = 2
    while (length <= FFT_SIZE) {
      val half = length / 2; val step = FFT_SIZE / length
      for (base in 0 until FFT_SIZE step length) for (offset in 0 until half) {
        val twiddle = offset * step; val left = base + offset; val right = left + half
        val r = real[right] * cosine[twiddle] - imaginary[right] * sine[twiddle]
        val i = real[right] * sine[twiddle] + imaginary[right] * cosine[twiddle]
        real[right] = real[left] - r; imaginary[right] = imaginary[left] - i
        real[left] += r; imaginary[left] += i
      }
      length *= 2
    }
    fftRuns++
    val bins = IntArray(FFT_SIZE / 2) { index ->
      val magnitude = hypot(real[index], imaginary[index]) * 2 / FFT_SIZE
      val db = 20 * log10(magnitude.coerceAtLeast(1e-10))
      (((db + 100) / 70) * 255).roundToInt().coerceIn(0, 255)
    }
    val waveform = IntArray(1024) { (128 + scratch[it] * 127).roundToInt().coerceIn(0, 255) }
    if (BuildConfig.DEBUG) {
      lastFftNanos = System.nanoTime() - fftStarted
      fftNanos += lastFftNanos; maxFftNanos = maxOf(maxFftNanos, lastFftNanos)
    }
    return PcmFrame(true, "pcm", bins, waveform, sampleRate, presentation, presentation - positionMs, age,
      selectedSequence, selectedGeneration, sqrt(sumSquares / FFT_SIZE))
  }

  @Synchronized fun statistics(): Map<String, Any> = mapOf("windows" to sequence, "fftRuns" to fftRuns,
    "generation" to generation, "demandActive" to demanded(), "sampleRate" to rate, "channels" to channels, "encoding" to encoding,
    "latestPresentationMs" to if (count > 0) times[(next + WINDOWS - 1) % WINDOWS] else 0.0,
    "offerCalls" to offerCalls, "offerTotalMs" to offerNanos / 1e6, "offerMaxMs" to maxOfferNanos / 1e6,
    "missedDemandBytes" to missedDemandBytes, "fftTotalMs" to fftNanos / 1e6, "fftMaxMs" to maxFftNanos / 1e6,
    "selectionMs" to lastSelectionNanos / 1e6, "fftMs" to lastFftNanos / 1e6)
}

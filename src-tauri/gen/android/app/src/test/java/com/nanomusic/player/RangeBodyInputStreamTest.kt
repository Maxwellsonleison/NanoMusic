package com.nanomusic.player

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream

class RangeBodyInputStreamTest {
  @Test fun interceptedSliceIsNotSkippedTwice() {
    val stream = RangeBodyInputStream(1024000, ByteArrayInputStream(byteArrayOf(11, 22, 33)))
    assertEquals(1024003, stream.available())
    assertEquals(1024000L, stream.skip(1024000))
    assertArrayEquals(byteArrayOf(11, 22, 33), stream.readBytes())
  }
  @Test fun futureWebviewWithoutExtraSkipStillReadsSlice() {
    val stream = RangeBodyInputStream(999, ByteArrayInputStream(byteArrayOf(4, 5)))
    assertArrayEquals(byteArrayOf(4, 5), stream.readBytes())
  }
  @Test fun largeVirtualPrefixDoesNotAllocateOrOverflow() {
    val prefix = Int.MAX_VALUE.toLong() + 1024
    val stream = RangeBodyInputStream(prefix, ByteArrayInputStream(byteArrayOf(7)))
    assertEquals(0, stream.available())
    assertEquals(Int.MAX_VALUE.toLong(), stream.skip(prefix))
    assertEquals(1024L, stream.skip(1024))
    assertEquals(7, stream.read())
  }
}

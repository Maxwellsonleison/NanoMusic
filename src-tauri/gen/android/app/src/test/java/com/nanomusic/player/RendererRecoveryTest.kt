package com.nanomusic.player

import org.junit.Assert.*
import org.junit.Test

class RendererRecoveryTest {
  @Test fun onlyTheSameUidMainUiProcessCanBeRetired() {
    assertTrue(isFailedUiProcess(12, "com.nanomusic.player", 10043, 13, 10043, "com.nanomusic.player"))
    assertFalse(isFailedUiProcess(12, "com.nanomusic.player:playback", 10043, 13, 10043, "com.nanomusic.player"))
    assertFalse(isFailedUiProcess(12, "com.nanomusic.player:recovery", 10043, 13, 10043, "com.nanomusic.player"))
    assertFalse(isFailedUiProcess(12, "com.nanomusic.player", 10044, 13, 10043, "com.nanomusic.player"))
    assertFalse(isFailedUiProcess(13, "com.nanomusic.player", 10043, 13, 10043, "com.nanomusic.player"))
    assertFalse(isFailedUiProcess(-1, null, 10043, 13, 10043, "com.nanomusic.player"))
  }
}

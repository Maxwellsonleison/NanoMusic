package com.nanomusic.player

import java.io.File
import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ImportedDurationReaderTest {
  @get:Rule val temporary = TemporaryFolder()
  private fun spec(file: File) = DurationFileArgs().apply {
    path = file.path; expectedBytes = file.length(); expectedModifiedMs = file.lastModified()
  }
  private fun audio(files: File): File = File(files, "imported-music/provider/song.m4a").apply { parentFile!!.mkdirs(); writeText("actual file fingerprint") }

  @Test fun acceptsOnlyTheUnchangedOwnedAudioFile() {
    val files = temporary.newFolder("files"); val file = audio(files)
    assertEquals(file.canonicalFile, ImportedDurationReader.ownedFile(files, spec(file)))
    val stale = spec(file); file.appendText("changed")
    assertThrows(IllegalArgumentException::class.java) { ImportedDurationReader.ownedFile(files, stale) }
  }

  @Test fun rejectsSiblingDirectoryAndSymlinkEscape() {
    val files = temporary.newFolder("files"); val outside = File(temporary.newFolder("imported-music-other"), "song.m4a").apply { writeText("outside") }
    assertThrows(IllegalArgumentException::class.java) { ImportedDurationReader.ownedFile(files, spec(outside)) }
    val owner = File(files, "imported-music").apply { mkdirs() }; val link = File(owner, "escape.m4a")
    Files.createSymbolicLink(link.toPath(), outside.toPath())
    assertThrows(IllegalArgumentException::class.java) { ImportedDurationReader.ownedFile(files, spec(link)) }
  }

  @Test fun rejectsNonAudioAndMissingFiles() {
    val files = temporary.newFolder("files"); val file = audio(files)
    val json = File(file.parentFile, "source.json").apply { writeText("{}") }
    assertThrows(IllegalArgumentException::class.java) { ImportedDurationReader.ownedFile(files, spec(json)) }
    val missing = spec(file); file.delete()
    assertThrows(IllegalArgumentException::class.java) { ImportedDurationReader.ownedFile(files, missing) }
  }

  @Test fun rejectsOversizedEmptyAndDuplicateBatchesBeforeInvokingAndroidReader() {
    val files = temporary.newFolder("files"); val file = spec(audio(files))
    assertThrows(IllegalArgumentException::class.java) { ImportedDurationReader.read(files, emptyArray()) }
    assertThrows(IllegalArgumentException::class.java) { ImportedDurationReader.read(files, Array(17) { file }) }
    assertThrows(IllegalArgumentException::class.java) { ImportedDurationReader.read(files, arrayOf(file, file)) }
  }
}

package com.nanomusic.player

import android.media.MediaMetadataRetriever
import android.os.Process
import android.os.SystemClock
import android.util.Log
import app.tauri.annotation.InvokeArg
import java.io.File
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

@InvokeArg
class DurationFileArgs {
  var path: String = ""
  var expectedBytes: Long = -1
  var expectedModifiedMs: Long = -1
}

@InvokeArg
class DurationBatchArgs { var files: Array<DurationFileArgs> = emptyArray() }

/** Optional index metadata only. Never touches the playback/PCM worker. */
internal object ImportedDurationReader {
  const val MAX_BATCH = 16
  private val worker = ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, ArrayBlockingQueue<Runnable>(1)) { task ->
    Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND); task.run() }, "NanoMusic-metadata").apply { isDaemon = true }
  }.apply { allowCoreThreadTimeOut(true) }

  fun submit(task: () -> Unit) = worker.execute(task)

  fun ownedFile(filesDir: File, spec: DurationFileArgs): File {
    val owner = File(filesDir, "imported-music").canonicalPath + File.separator
    val file = File(spec.path).canonicalFile
    require(file.isFile && file.path.startsWith(owner)) { "Duration source is outside imported music" }
    require(file.extension.lowercase() in setOf("mp3", "m4a", "aac", "flac", "wav", "ogg", "opus", "aiff", "aif")) { "Not an imported audio file" }
    require(spec.expectedBytes > 0 && spec.expectedModifiedMs > 0 &&
      file.length() == spec.expectedBytes && file.lastModified() == spec.expectedModifiedMs) { "Duration source changed since indexing" }
    return file
  }

  fun read(filesDir: File, files: Array<DurationFileArgs>): JSONObject {
    require(files.size in 1..MAX_BATCH) { "Duration batch must contain 1..$MAX_BATCH files" }
    require(files.map { it.path }.distinct().size == files.size) { "Duplicate duration source" }
    val started = SystemClock.elapsedRealtime()
    val rows = JSONArray()
    var positive = 0
    var errors = 0
    for (spec in files) {
      val row = JSONObject().put("path", spec.path).put("bytes", spec.expectedBytes).put("modifiedMs", spec.expectedModifiedMs)
      var retriever: MediaMetadataRetriever? = null
      try {
        val file = ownedFile(filesDir, spec)
        retriever = MediaMetadataRetriever()
        retriever.setDataSource(file.path)
        val duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
        // Check again after the native reader returns; no stale metadata commits.
        ownedFile(filesDir, spec)
        if (duration != null && duration > 0) { row.put("durationMs", duration); positive++ }
        else { row.put("durationMs", JSONObject.NULL).put("error", "Native duration unavailable"); errors++ }
      } catch (error: Exception) {
        row.put("durationMs", JSONObject.NULL).put("error", error.javaClass.simpleName + ":" + error.message); errors++
      } finally {
        try { retriever?.release() } catch (error: Exception) {
          if (!row.isNull("durationMs")) positive--
          if (!row.has("error")) errors++
          row.put("durationMs", JSONObject.NULL).put("releaseError", error.javaClass.simpleName)
        }
      }
      rows.put(row)
    }
    Log.i("NanoMusicMetadata", "duration files=${files.size} positive=$positive errors=$errors elapsedMs=${SystemClock.elapsedRealtime() - started}")
    return JSONObject().put("rows", rows)
  }
}

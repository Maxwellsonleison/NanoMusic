package com.nanomusic.player

import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Surface
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.security.MessageDigest
import org.json.JSONObject
import androidx.media3.common.util.UnstableApi

@InvokeArg
class LyricImportArgs { lateinit var path: String }
@InvokeArg
class VisualImportArgs { var assets: Boolean = false }

@InvokeArg
class PlayerRotationArgs {
  var playingPage: Boolean = false
  var lyricsPage: Boolean = false
}

@TauriPlugin
@UnstableApi
class MediaPlugin(private val activity: Activity) : Plugin(activity) {
  override fun load(webView: android.webkit.WebView) { (activity as? MainActivity)?.configureWebInsets(webView) }
  @Command
  fun displayInsets(invoke: Invoke) {
    activity.runOnUiThread {
      val insets = androidx.core.view.ViewCompat.getRootWindowInsets(activity.window.decorView)
      val safe = playerSafeInsets(insets)
      val density = activity.resources.displayMetrics.density
      invoke.resolve(JSObject().put("top", safe.top / density).put("right", safe.right / density)
        .put("bottom", safe.bottom / density).put("left", safe.left / density)
        .put("statusBarVisible", insets?.isVisible(androidx.core.view.WindowInsetsCompat.Type.statusBars()) ?: false)
        .put("navigationBarVisible", insets?.isVisible(androidx.core.view.WindowInsetsCompat.Type.navigationBars()) ?: false))
    }
  }
  private var matchingLyrics = false
  private var restoreLockedLandscape = false
  private var rotationObserver: ContentObserver? = null

  private fun followsSensor(): Boolean =
    Settings.System.getInt(activity.contentResolver, Settings.System.ACCELEROMETER_ROTATION, 0) != 0

  private fun clearRotationObserver() {
    rotationObserver?.let(activity.contentResolver::unregisterContentObserver)
    rotationObserver = null
  }

  @Command
  fun setPlayerRotation(invoke: Invoke) {
    val args = invoke.parseArgs(PlayerRotationArgs::class.java)
    activity.runOnUiThread {
      val wasMatchingLyrics = matchingLyrics
      matchingLyrics = args.playingPage && args.lyricsPage
      if (matchingLyrics && !wasMatchingLyrics) {
        restoreLockedLandscape = !followsSensor() &&
          activity.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
      }
      clearRotationObserver()
      val userRotation = Settings.System.getInt(activity.contentResolver, Settings.System.USER_ROTATION, Surface.ROTATION_0)
      // Some Android builds reset the user's rotation lock to portrait during
      // the lyrics screen. Preserve the playback direction without writing system settings.
      val restoreLandscape = args.playingPage && wasMatchingLyrics && !matchingLyrics &&
        restoreLockedLandscape && !followsSensor() &&
        (userRotation == Surface.ROTATION_0 || userRotation == Surface.ROTATION_180)
      val orientation = when {
        !args.playingPage || matchingLyrics -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        restoreLandscape -> ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE
        else -> ActivityInfo.SCREEN_ORIENTATION_USER
      }
      if (activity.requestedOrientation != orientation) activity.requestedOrientation = orientation
      if (restoreLandscape) {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
          override fun onChange(selfChange: Boolean) {
            if (rotationObserver !== this) return
            clearRotationObserver()
            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_USER
          }
        }
        rotationObserver = observer
        activity.contentResolver.registerContentObserver(
          Settings.System.getUriFor(Settings.System.ACCELEROMETER_ROTATION), false, observer
        )
      }
      invoke.resolve()
    }
  }

  private var nativePlayback: NativePlaybackBridge? = null
  private val visualImporter = VisualDocumentImport(activity.applicationContext)
  private var importingAssets = false

  @Command
  fun importStatus(invoke: Invoke) { invoke.resolve(JSObject(visualImporter.progress().toString())) }

  @Command
  fun readDurations(invoke: Invoke) {
    try {
      val files = invoke.parseArgs(DurationBatchArgs::class.java).files
      require(files.size in 1..ImportedDurationReader.MAX_BATCH) { "Invalid duration batch size" }
      ImportedDurationReader.submit {
        try {
          val result = ImportedDurationReader.read(context.filesDir, files)
          activity.runOnUiThread { invoke.resolve(JSObject(result.toString())) }
        } catch (error: Exception) {
          activity.runOnUiThread { invoke.reject(error.message ?: "Duration read failed") }
        }
      }
    } catch (error: Exception) { invoke.reject(error.message ?: "Duration reader busy") }
  }

  @Command
  fun pickVisualFolder(invoke: Invoke) {
    if (picking) { invoke.reject("A document import is already in progress"); return }
    try {
      importingAssets = invoke.parseArgs(VisualImportArgs::class.java).assets
      picking = true
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
      }
      startActivityForResult(invoke, intent, "visualsPicked")
    } catch (error: Exception) { picking = false; invoke.reject(error.message ?: "Cannot choose resource folder") }
  }

  @ActivityCallback
  fun visualsPicked(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) {
      picking = false; invoke.resolve(JSObject().put("cancelled", true)); return
    }
    val assets = importingAssets
    Thread({
      try {
        val copied = visualImporter.copy(uri, result.data!!.flags, assets)
        activity.runOnUiThread { picking = false; invoke.resolve(JSObject(copied.toString())) }
      } catch (error: Exception) {
        activity.runOnUiThread { picking = false; invoke.reject(error.message ?: "Resource import failed") }
      }
    }, "NanoMusic-visual-import").start()
  }

  @Command
  fun playback(invoke: Invoke) {
    val bridge = nativePlayback ?: NativePlaybackBridge(activity).also { nativePlayback = it }
    bridge.invoke(invoke)
  }

  override fun onDestroy(activity: AppCompatActivity) {
    clearRotationObserver()
    nativePlayback?.close(); nativePlayback = null
    super.onDestroy(activity)
  }
  private val context = activity.applicationContext
  private val root get() = File(context.filesDir, "imported-music")
  private var picking = false
  private var lyricTarget: File? = null

  @Command
  fun pickMusic(invoke: Invoke) = pick(invoke, false)

  @Command
  fun pickLyrics(invoke: Invoke) {
    if (picking) { invoke.reject("A file selection is already in progress"); return }
    try {
      val target = File(invoke.parseArgs(LyricImportArgs::class.java).path).canonicalFile
      require(target.isFile && target.path.startsWith(root.canonicalPath + File.separator)) { "Track is not an imported Android media file" }
      lyricTarget = target
      pick(invoke, true)
    } catch (error: Exception) { invoke.reject(error.message ?: "Invalid lyric target") }
  }

  private fun pick(invoke: Invoke, lyrics: Boolean) {
    if (picking) { invoke.reject("A file selection is already in progress"); return }
    picking = true
    try {
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = if (lyrics) "*/*" else "audio/*"
        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, !lyrics)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
      }
      startActivityForResult(invoke, intent, if (lyrics) "lyricsPicked" else "musicPicked")
    } catch (error: Exception) {
      picking = false
      invoke.reject(error.message ?: "Unable to open Android documents")
    }
  }

  @ActivityCallback
  fun musicPicked(invoke: Invoke, result: ActivityResult) = finishPick(invoke, result, false)

  @ActivityCallback
  fun lyricsPicked(invoke: Invoke, result: ActivityResult) = finishPick(invoke, result, true)

  private fun finishPick(invoke: Invoke, result: ActivityResult, lyrics: Boolean) {
    if (result.resultCode != Activity.RESULT_OK || result.data == null) {
      picking = false
      lyricTarget = null
      invoke.resolve(JSObject().put("cancelled", true))
      return
    }
    val data = result.data!!
    val uris = (data.clipData?.let { clip -> (0 until clip.itemCount).map { clip.getItemAt(it).uri } }
      ?: listOfNotNull(data.data)).distinct()
    val target = lyricTarget
    Thread({
      val errors = JSArray()
      var imported = 0
      try {
        root.mkdirs()
        for (uri in uris) {
          var name = "document"
          try {
            require(uri.scheme == "content") { "Only document-provider content URIs are accepted" }
            name = displayName(uri)
            var persisted = false
            if (data.flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION != 0) {
              try {
                context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                persisted = true
              } catch (_: SecurityException) { /* Imported copies remain usable without a retained source grant. */ }
            }
            if (lyrics) {
              require(target != null && name.endsWith(".lrc", true)) { "Choose a .lrc file for this track" }
              copyDocument(uri, File(target.parentFile, target.nameWithoutExtension + ".lrc"), 2L * 1024 * 1024)
            } else {
              val safeName = name.replace(Regex("[\\\\/\\p{Cntrl}]"), "_").take(180)
              require(safeName.substringAfterLast('.', "").lowercase() in setOf("mp3", "m4a", "aac", "flac", "wav", "ogg", "opus", "aiff", "aif")) { "Unsupported audio filename" }
              val digest = MessageDigest.getInstance("SHA-256").digest(uri.toString().toByteArray()).joinToString("") { "%02x".format(it) }
              val directory = File(root, digest).apply { mkdirs() }
              val destination = File(directory, safeName)
              copyDocument(uri, destination, 2L * 1024 * 1024 * 1024)
              File(directory, "source.json").writeText(JSONObject().put("uri", uri.toString()).put("displayName", name)
                .put("persistedReadGrant", persisted).put("importedAtMs", System.currentTimeMillis()).toString())
            }
            imported++
          } catch (error: Exception) { errors.put("$name: ${error.message ?: "Import failed"}") }
        }
        activity.runOnUiThread {
          picking = false; lyricTarget = null
          invoke.resolve(JSObject().put("cancelled", false).put("importedCount", imported).put("errors", errors))
        }
      } catch (error: Exception) {
        activity.runOnUiThread { picking = false; lyricTarget = null; invoke.reject(error.message ?: "Import failed") }
      }
    }, "NanoMusic-import").start()
  }

  @Command
  fun pickCoverImage(invoke: Invoke) {
    if (picking) { invoke.reject("A file selection is already in progress"); return }
    picking = true
    try {
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "image/*"
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      startActivityForResult(invoke, intent, "coverImagePicked")
    } catch (error: Exception) {
      picking = false
      invoke.reject(error.message ?: "Unable to select a cover image")
    }
  }

  @ActivityCallback
  fun coverImagePicked(invoke: Invoke, result: ActivityResult) {
    val uri = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || uri == null) {
      picking = false
      invoke.resolve(JSObject())
      return
    }
    Thread {
      var destination: File? = null
      try {
        val extension = displayName(uri).substringAfterLast('.', "").lowercase()
        require(extension in setOf("jpg", "jpeg", "png", "gif", "bmp")) { "Supported cover formats: JPG, PNG, GIF, BMP" }
        val directory = File(context.cacheDir, "playlist-cover-picks")
        check(directory.isDirectory || directory.mkdirs()) { "Cannot create cover cache" }
        destination = File.createTempFile("cover-", ".$extension", directory)
        copyDocument(uri, destination, 20L * 1024 * 1024)
        val path = destination.path
        activity.runOnUiThread {
          picking = false
          invoke.resolve(JSObject().put("path", path))
        }
      } catch (error: Exception) {
        destination?.delete()
        activity.runOnUiThread {
          picking = false
          invoke.reject(error.message ?: "Unable to read the cover image")
        }
      }
    }.start()
  }

  private fun displayName(uri: Uri): String {
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) return cursor.getString(0) ?: "audio"
    }
    throw IllegalArgumentException("The provider did not return a document name")
  }

  private fun copyDocument(uri: Uri, destination: File, limit: Long) {
    val staging = File(destination.parentFile, destination.name + ".pending")
    try {
      context.contentResolver.openInputStream(uri)?.use { input ->
        staging.outputStream().use { output ->
          val buffer = ByteArray(64 * 1024)
          var total = 0L
          while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            total += read
            require(total <= limit) { "Document exceeds import size limit ($limit bytes)" }
            output.write(buffer, 0, read)
          }
          require(total > 0) { "The selected document is empty" }
          output.fd.sync()
        }
      } ?: throw IllegalArgumentException("Cannot open the selected document")
      check(staging.renameTo(destination)) { "Cannot finalize imported document" }
    } finally { staging.delete() }
  }
}

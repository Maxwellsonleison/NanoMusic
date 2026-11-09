package com.nanomusic.player

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import java.io.File
import java.security.MessageDigest
import org.json.JSONObject

/** Explicit SAF tree grant -> immutable app-private resource snapshot. */
class VisualDocumentImport(private val context: Context) {
  @Volatile var files = 0L; private set
  @Volatile var bytes = 0L; private set
  @Volatile var running = false; private set

  fun progress() = JSONObject().put("running", running).put("files", files).put("bytes", bytes)

  fun copy(tree: Uri, grantFlags: Int, assets: Boolean): JSONObject {
    require(tree.scheme == "content" && DocumentsContract.isTreeUri(tree)) { "Select a document-provider folder" }
    running = true; files = 0; bytes = 0
    val owner = File(context.filesDir, "imported-visuals").apply { mkdirs() }
    // Only abandoned, importer-owned staging directories are removed. Source
    // media and committed snapshots are never deleted by this importer.
    owner.listFiles()?.filter { it.name.startsWith(".pending-") }?.forEach { it.deleteRecursively() }
    val digest = MessageDigest.getInstance("SHA-256").digest(tree.toString().toByteArray()).joinToString("") { "%02x".format(it) }
    val staging = File(owner, ".pending-${System.nanoTime()}").apply { mkdirs() }
    val preferences = context.getSharedPreferences("visual-imports", Context.MODE_PRIVATE)
    val key = "${if (assets) "assets" else "library"}-$digest"
    val previous = preferences.getString(key, null)
    var persisted = false
    try {
      if (grantFlags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION != 0) {
        try { context.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION); persisted = true }
        catch (_: SecurityException) { /* A completed snapshot is still durable app data. */ }
      }
      val visited = HashSet<String>()
      val rootId = DocumentsContract.getTreeDocumentId(tree)
      copyChildren(tree, rootId, staging, 0, visited)
      require(files > 0) { "The selected folder is empty" }
      val parent = File(owner, key).apply { mkdirs() }
      val snapshot = File(parent, "snapshot-${System.currentTimeMillis()}")
      check(staging.renameTo(snapshot)) { "Cannot commit resource snapshot" }
      File(parent, "${snapshot.name}.source.json").writeText(JSONObject().put("uri", tree.toString()).put("persistedReadGrant", persisted)
        .put("files", files).put("bytes", bytes).put("importedAtMs", System.currentTimeMillis()).toString())
      preferences.edit().putString(key, snapshot.absolutePath).apply()
      return JSONObject().put("cancelled", false).put("path", snapshot.absolutePath).put("previousPath", previous ?: JSONObject.NULL)
        .put("files", files).put("bytes", bytes).put("persistedReadGrant", persisted)
    } catch (error: Exception) {
      staging.deleteRecursively()
      throw error
    } finally { running = false }
  }

  private fun copyChildren(tree: Uri, id: String, directory: File, depth: Int, visited: MutableSet<String>) {
    require(depth <= 32 && visited.size < 10000 && visited.add(id)) { "Resource folder is too deep, too large, or cyclic" }
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id)
    val projection = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE)
    context.contentResolver.query(children, projection, null, null, null)?.use { cursor ->
      while (cursor.moveToNext()) {
        val childId = cursor.getString(0)
        val name = cursor.getString(1)
        require(name.isNotBlank() && name != "." && name != ".." && !name.any { it == '/' || it == '\\' || it.code < 32 } && name.toByteArray().size <= 255) { "Unsafe resource filename" }
        val target = File(directory, name)
        if (cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) {
          check(target.mkdir()) { "Cannot create resource folder" }
          copyChildren(tree, childId, target, depth + 1, visited)
        } else {
          require(++files <= 10000) { "Resource folder exceeds 10000 files" }
          val uri = DocumentsContract.buildDocumentUriUsingTree(tree, childId)
          context.contentResolver.openInputStream(uri)?.use { input ->
            target.outputStream().use { output ->
              val buffer = ByteArray(64 * 1024)
              var size = 0L
              while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                size += count; bytes += count
                require(size <= 2L * 1024 * 1024 * 1024 && bytes <= 40L * 1024 * 1024 * 1024) { "Resource import exceeds the 2 GiB/file or 40 GiB/folder limit" }
                require(context.filesDir.usableSpace > 128L * 1024 * 1024) { "Not enough free space to import resources" }
                output.write(buffer, 0, count)
              }
              output.fd.sync()
            }
          } ?: throw IllegalArgumentException("Cannot read $name")
        }
      }
    } ?: throw IllegalArgumentException("Cannot read the selected resource folder")
  }
}

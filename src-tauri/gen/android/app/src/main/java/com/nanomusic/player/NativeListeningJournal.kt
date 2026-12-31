package com.nanomusic.player

import android.content.ContentValues
import android.content.Context
import android.database.DatabaseUtils
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/** Separate writer and database: neither the audio sink nor the bridge thread
 * waits for history I/O. Rust imports durable rows with replay receipts. */
internal class NativeListeningJournal(context: Context) {
  private val thread = HandlerThread("NanoMusic-listening-journal").apply { start() }
  private val handler = Handler(thread.looper)
  private val closed = AtomicBoolean(false)
  private val failures = AtomicLong(0)
  @Volatile private var lastError: String? = null
  private var pendingFailures = 0L
  private var recover = false
  private val helper = JournalDatabase(context.applicationContext)
  private var rowCount = -1L
  private var currentSession: String? = null
  private var source = "queue"
  private var mode = "order"
  private var durationMs = 0L

  private fun database(): SQLiteDatabase = helper.writableDatabase.also { db ->
    if (recover) {
      db.execSQL("UPDATE journal_events SET closed=1 WHERE kind=1 AND closed=0")
      recover = false
    }
    if (pendingFailures > 0) {
      db.execSQL("UPDATE journal_meta SET value=value+? WHERE key='io_failures'", arrayOf(pendingFailures))
      pendingFailures = 0
    }
  }

  private fun insert(id: String, kind: Int, path: String, atMs: Long, reason: String? = null): Boolean {
    val db = database()
    db.rawQuery("SELECT id FROM journal_events WHERE id=?", arrayOf(id)).use { if (it.moveToFirst()) return true }
    if (rowCount < 0 || rowCount >= MAX_ROWS) rowCount = DatabaseUtils.queryNumEntries(db, "journal_events")
    if (rowCount >= MAX_ROWS) {
      db.execSQL("UPDATE journal_meta SET value=value+1 WHERE key='capacity_rejections'")
      return false
    }
    db.insertOrThrow("journal_events", null, ContentValues().apply {
      put("id", id); put("kind", kind); put("path", path)
      put("start_ms", atMs); put("end_ms", atMs); put("closed", if (kind == 1) 0 else 1)
      put("session_id", if (kind == 0) id else currentSession)
      if (kind == 0) {
        put("source", source); put("repeat_mode", mode)
        put("utc_offset_min", java.util.TimeZone.getDefault().getOffset(atMs) / 60000)
        if (durationMs > 0) put("duration_ms", durationMs)
      }
      if (reason != null) put("end_reason", reason)
    })
    rowCount++
    return true
  }

  private val clock = NativeListeningClock(object : NativeListeningClock.Sink {
    override fun play(id: String, path: String, atMs: Long) = insert(id, 0, path, atMs).also {
      currentSession = if (it) id else null
    }
    override fun finish(id: String, path: String, atMs: Long, reason: String) {
      insert("end:$id", 2, path, atMs, reason)
      currentSession = null
    }
    override fun open(id: String, path: String, atMs: Long) = insert(id, 1, path, atMs)
    override fun advance(id: String, endMs: Long, closed: Boolean) {
      val changed = database().update("journal_events", ContentValues().apply {
        put("end_ms", endMs); put("closed", if (closed) 1 else 0)
      }, "id=? AND kind=1 AND closed=0", arrayOf(id))
      check(changed == 1) { "Active listening checkpoint is unavailable" }
    }
    override fun gap(milliseconds: Long, reason: String) {
      val db = database()
      db.beginTransactionNonExclusive()
      try {
        db.execSQL("UPDATE journal_meta SET value=value+? WHERE key='skipped_ms'", arrayOf(milliseconds))
        db.execSQL("UPDATE journal_meta SET value=value+1 WHERE key='skipped_intervals'")
        val code = when (reason) { "observation-gap" -> 1; "monotonic-clock-reversed" -> 2; "unrecorded" -> 3; else -> 0 }
        db.execSQL("UPDATE journal_meta SET value=? WHERE key='last_gap_reason_code'", arrayOf(code))
        db.setTransactionSuccessful()
      } finally { db.endTransaction() }
      Log.w("NanoMusic-listening", "Skipped listening interval: $reason (${milliseconds}ms)")
    }
    override fun clockAdjusted(milliseconds: Long, atWallMs: Long) {
      val db = database()
      db.beginTransactionNonExclusive()
      try {
        db.execSQL("UPDATE journal_meta SET value=value+1 WHERE key='clock_adjustments'")
        db.execSQL("UPDATE journal_meta SET value=? WHERE key='last_clock_adjustment_ms'", arrayOf(milliseconds))
        db.execSQL("UPDATE journal_meta SET value=? WHERE key='last_clock_adjustment_at_ms'", arrayOf(atWallMs))
        db.setTransactionSuccessful()
      } finally { db.endTransaction() }
      Log.i("NanoMusic-listening", "Wall clock corrected by ${milliseconds}ms; verified monotonic listening retained")
    }
  })

  fun observe(path: String?, playing: Boolean, newPlay: Boolean = false, reason: String = "skip",
              origin: String = "queue", repeat: String = "order", duration: Long = 0L) {
    if (closed.get()) return
    val wall = System.currentTimeMillis(); val elapsed = SystemClock.elapsedRealtime()
    handler.post { write {
      source = origin; mode = repeat; durationMs = duration
      clock.observe(path, playing, wall, elapsed, newPlay, reason)
    } }
  }

  private fun write(action: () -> Unit) {
    try { database(); action() }
    catch (error: Exception) {
      failures.incrementAndGet(); pendingFailures++; lastError = error.message?.take(256)
      clock.abandon(); recover = true
      Log.e("NanoMusic-listening", "Cannot persist native listening checkpoint", error)
    }
  }

  fun diagnostics(): Map<String, Any?> = mapOf("writeFailures" to failures.get(), "lastError" to lastError)

  fun close() {
    if (!closed.compareAndSet(false, true)) return
    val wall = System.currentTimeMillis(); val elapsed = SystemClock.elapsedRealtime()
    handler.post { try { write { clock.observe(null, false, wall, elapsed, reason = "closed") } } finally { helper.close() } }
    thread.quitSafely()
  }

  private class JournalDatabase(context: Context) : SQLiteOpenHelper(context, "native-listening.sqlite3", null, 2) {
    init { setWriteAheadLoggingEnabled(true) }
    override fun onCreate(db: SQLiteDatabase) {
      db.execSQL("CREATE TABLE journal_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,kind INTEGER NOT NULL,path TEXT NOT NULL,start_ms INTEGER NOT NULL,end_ms INTEGER NOT NULL,closed INTEGER NOT NULL)")
      addSessions(db)
      db.execSQL("CREATE TABLE journal_meta(key TEXT PRIMARY KEY NOT NULL,value INTEGER NOT NULL)")
      for (key in listOf("skipped_ms", "skipped_intervals", "capacity_rejections", "io_failures")) {
        db.execSQL("INSERT INTO journal_meta(key,value) VALUES(?,0)", arrayOf(key))
      }
    }
    override fun onOpen(db: SQLiteDatabase) {
      super.onOpen(db)
      // Additive diagnostics for existing v1 journals. Historical gap and
      // failure counters are never cleared or rewritten by an upgrade.
      for (key in listOf("clock_adjustments", "last_clock_adjustment_ms", "last_clock_adjustment_at_ms", "last_gap_reason_code")) {
        db.execSQL("INSERT OR IGNORE INTO journal_meta(key,value) VALUES(?,0)", arrayOf(key))
      }
      // A previous process may have died between checkpoints. Keep its last
      // durable end; never count the time while no playback process existed.
      db.execSQL("UPDATE journal_events SET closed=1 WHERE kind=1 AND closed=0")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
      check(oldVersion == 1 && newVersion == 2)
      addSessions(db)
    }
    private fun addSessions(db: SQLiteDatabase) {
      for (column in listOf("session_id TEXT", "source TEXT", "repeat_mode TEXT", "utc_offset_min INTEGER", "duration_ms INTEGER", "end_reason TEXT")) {
        db.execSQL("ALTER TABLE journal_events ADD COLUMN $column")
      }
    }
  }

  companion object { const val MAX_ROWS = 8192L }
}

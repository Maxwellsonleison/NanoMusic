package com.nanomusic.player

import android.app.Activity
import android.app.ActivityManager
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import java.util.Locale
import org.json.JSONObject

internal fun isFailedUiProcess(pid: Int, name: String?, uid: Int, ownPid: Int, ownUid: Int, packageName: String) =
  pid > 0 && pid != ownPid && uid == ownUid && name == packageName

/** Never reuses a dead WebView or recreates Wry inside its old native runtime.
 * The small native screen runs separately; the existing :playback service is
 * unaffected. A fresh UI process requires the recovery button or a later
 * user launcher tap after a hidden renderer failure. */
internal object AndroidRendererRecovery {
  private var launched = false

  private fun hasVisibleOwner(context: Context): Boolean {
    var current = context
    repeat(8) {
      if (current is LifecycleOwner) return (current as LifecycleOwner).lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
      current = (current as? ContextWrapper)?.baseContext ?: return false
    }
    return false
  }

  fun showReopenNotice(activity: Activity) {
    val prefs = activity.getSharedPreferences("renderer-recovery", 0)
    if (!prefs.getBoolean("pendingUiReopenNotice", false)) return
    prefs.edit().putBoolean("pendingUiReopenNotice", false).commit()
    val chinese = Locale.getDefault().language == "zh"
    Toast.makeText(activity, if (chinese) "上次画面遇到错误，已重新打开界面。歌曲与资源已保留。"
      else "The display has reopened after an error. Your songs and resources have been kept.", Toast.LENGTH_LONG).show()
    Log.i("NanoMusic-renderer", "Reopened UI after background renderer exit")
  }

  @android.annotation.TargetApi(26)
  fun onGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
    val context = view.context.applicationContext
    val visible = hasVisibleOwner(view.context)
    val prefs = context.getSharedPreferences("renderer-recovery", 0)
    val event = JSONObject().put("atMs", System.currentTimeMillis()).put("uiPid", Process.myPid())
      .put("didCrash", detail.didCrash()).put("priorityAtExit", detail.rendererPriorityAtExit())
      .put("webViewVersion", WebView.getCurrentWebViewPackage()?.versionName)
      .put("uiVisible", visible)
    Log.e("NanoMusic-renderer", event.toString())
    // Persist the callback, without paths or music data, before retiring UI.
    prefs.edit().putString("lastFailure", event.toString())
      .putInt("callbacks", prefs.getInt("callbacks", 0) + 1)
      .putBoolean("pendingUiReopenNotice", !visible).commit()
    (view.parent as? ViewGroup)?.removeView(view)
    view.destroy()
    if (!visible) {
      // Android 16 can silently block startActivity from a hidden app, even
      // while :playback is a foreground service. Return the handled callback
      // first, then retire this failed UI only. The user's next launcher tap
      // creates a fresh Wry process; never reuse the dead WebView on resume.
      Handler(Looper.getMainLooper()).post {
        Log.w("NanoMusic-renderer", "Retiring failed background UI pid=${Process.myPid()}; playback retained; reopen deferred to user")
        Process.killProcess(Process.myPid())
      }
      return true
    }
    if (!launched) {
      try {
        context.startActivity(Intent(context, RendererRecoveryActivity::class.java)
          .putExtra("failedUiPid", Process.myPid()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        launched = true
      } catch (error: Exception) {
        Log.e("NanoMusic-renderer", "Unable to open native recovery", error)
        return false // Do not report a handled failure while leaving a dead view.
      }
    }
    return true
  }
}

class RendererRecoveryActivity : Activity() {
  private fun retireFailedUi() {
    val failedPid = intent.getIntExtra("failedUiPid", -1)
    val manager = getSystemService(ACTIVITY_SERVICE) as ActivityManager
    manager.runningAppProcesses?.firstOrNull { it.pid == failedPid }?.let {
      if (isFailedUiProcess(it.pid, it.processName, it.uid, Process.myPid(), Process.myUid(), packageName)) {
        Log.w("NanoMusic-renderer", "Retiring failed UI pid=$failedPid; playback process is retained")
        Process.killProcess(failedPid)
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    // The user may have left this screen via Home and reopened the app from
    // its launcher. A later renderer failure must retire the new failed PID,
    // rather than reusing the first failure's now-stale recovery intent.
    retireFailedUi()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    retireFailedUi()
    val chinese = Locale.getDefault().language == "zh"
    val density = resources.displayMetrics.density
    val padding = (24 * density).toInt()
    val layout = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setPadding(padding, padding, padding, padding)
      setBackgroundColor(Color.rgb(11, 10, 18))
    }
    layout.addView(TextView(this).apply {
      text = if (chinese) "画面暂时无法显示" else "The display is unavailable"
      textSize = 24f; setTextColor(Color.WHITE); gravity = Gravity.CENTER
    })
    layout.addView(TextView(this).apply {
      text = if (chinese) "播放界面遇到错误，歌曲与资源未被清除。" else "The player display encountered an error. Your songs and resources have been kept."
      textSize = 16f; setTextColor(Color.LTGRAY); gravity = Gravity.CENTER
      setPadding(0, padding, 0, padding)
    })
    layout.addView(Button(this).apply {
      text = if (chinese) "重新打开界面" else "Reopen player"
      backgroundTintList = ColorStateList.valueOf(Color.rgb(139, 92, 246)); setTextColor(Color.WHITE)
      setOnClickListener {
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
          try {
            startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP))
            finish()
          } catch (error: Exception) { Log.e("NanoMusic-renderer", "Unable to reopen UI", error) }
        }
      }
    })
    layout.setOnApplyWindowInsetsListener { view, insets ->
      if (Build.VERSION.SDK_INT >= 30) {
        val safe = insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
        view.setPadding(padding + safe.left, padding + safe.top, padding + safe.right, padding + safe.bottom)
      }
      insets
    }
    setContentView(layout)
  }

  @Deprecated("Keep the recovery surface available when the task returns")
  override fun onBackPressed() { moveTaskToBack(true) }
}

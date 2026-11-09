package com.nanomusic.player

import android.os.Bundle
import android.os.Build
import android.graphics.Color
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.graphics.Insets

internal fun playerSafeInsets(insets: WindowInsetsCompat?): Insets {
  val cutout = insets?.getInsets(WindowInsetsCompat.Type.displayCutout()) ?: Insets.NONE
  val gestures = insets?.getInsets(WindowInsetsCompat.Type.mandatorySystemGestures()) ?: Insets.NONE
  return Insets.of(cutout.left, cutout.top, cutout.right, maxOf(cutout.bottom, gestures.bottom))
}

class MainActivity : TauriActivity() {
  private var playerWebView: WebView? = null
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    AndroidRendererRecovery.showReopenNotice(this)
    window.attributes = window.attributes.apply {
      if (Build.VERSION.SDK_INT >= 30) layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
      else if (Build.VERSION.SDK_INT >= 28) layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
    }
    hideSystemBars()
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val webView = playerWebView
        if (webView == null) {
          moveTaskToBack(true)
          return
        }
        webView.evaluateJavascript("document.dispatchEvent(new Event('nanomusic:android-back', { bubbles: true, cancelable: true }))") { unhandled ->
          if (unhandled != "false" && hasWindowFocus()) moveTaskToBack(true)
        }
      }
    })
    // The wallpaper fills the display. Only the keyboard resizes content;
    // cutout/gesture margins are applied to controls inside the WebView.
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(Color.rgb(11, 10, 18))
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(0, 0, 0, keyboard.bottom)
      insets
    }
    ViewCompat.requestApplyInsets(content)
  }

  private fun hideSystemBars() {
    WindowCompat.getInsetsController(window, window.decorView).apply {
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      hide(WindowInsetsCompat.Type.systemBars())
    }
  }

  override fun onResume() { super.onResume(); hideSystemBars() }
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) hideSystemBars()
  }

  fun configureWebInsets(webView: WebView) {
    playerWebView = webView
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val safe = playerSafeInsets(insets)
      val density = view.resources.displayMetrics.density
      val values = listOf("top" to safe.top, "right" to safe.right, "bottom" to safe.bottom, "left" to safe.left)
      val script = values.joinToString(";") { (side, value) -> "document.documentElement?.style.setProperty('--mobile-safe-$side','${value / density}px')" }
      val keyboardVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
      webView.evaluateJavascript("$script;document.documentElement?.toggleAttribute('data-android-ime', $keyboardVisible)", null)
      insets
    }
    ViewCompat.requestApplyInsets(webView)
  }
}

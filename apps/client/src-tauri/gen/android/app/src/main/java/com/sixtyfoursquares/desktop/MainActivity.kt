package com.sixtyfoursquares.desktop

import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // Status and navigation bar sizes in CSS pixels. The app draws edge to
  // edge, and older web views report no safe-area insets, so the page reads
  // them from here (see src/safeArea.ts in the interface).
  @Volatile private var top = 0f
  @Volatile private var bottom = 0f
  @Volatile private var left = 0f
  @Volatile private var right = 0f

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    webView.addJavascriptInterface(SafeArea(), "AndroidSafeArea")
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      // Drawing edge to edge, the window no longer shrinks for the
      // keyboard, so its height counts as part of the bottom edge.
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      val density = resources.displayMetrics.density
      top = bars.top / density
      bottom = maxOf(bars.bottom, keyboard.bottom) / density
      left = bars.left / density
      right = bars.right / density
      webView.post {
        webView.evaluateJavascript("window.dispatchEvent(new Event('safeareachange'))", null)
      }
      ViewCompat.onApplyWindowInsets(view, insets)
    }
  }

  inner class SafeArea {
    @JavascriptInterface fun top(): Float = top
    @JavascriptInterface fun bottom(): Float = bottom
    @JavascriptInterface fun left(): Float = left
    @JavascriptInterface fun right(): Float = right
  }
}

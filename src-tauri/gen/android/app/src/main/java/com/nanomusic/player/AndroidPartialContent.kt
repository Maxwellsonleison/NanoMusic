package com.nanomusic.player

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.InputStream

/** Android WebView double-skips intercepted 206 bodies in the locked Wry 0.55.1.
 * Same stream-prefix approach as https://github.com/tauri-apps/wry/pull/1865.
 * This changes neither file scopes nor response bytes, and requires no full-file buffer.
 */
object AndroidPartialContent {
  fun wrap(request: WebResourceRequest, response: WebResourceResponse) {
    if (response.statusCode != 206) return
    val range = request.requestHeaders.entries.firstOrNull { it.key.equals("Range", true) }?.value ?: return
    if (!Regex("bytes=\\d+-\\d*").matches(range.trim())) return
    val content = response.responseHeaders?.entries?.firstOrNull { it.key.equals("Content-Range", true) }?.value ?: return
    val start = Regex("bytes (\\d+)-\\d+/\\d+").matchEntire(content)?.groupValues?.get(1)?.toLongOrNull() ?: return
    val body = response.data ?: return
    response.data = RangeBodyInputStream(start, body)
  }
}

/** Virtual prefix absorbs Chromium's range seek; reads always return the actual slice. */
internal class RangeBodyInputStream(prefix: Long, private val body: InputStream) : InputStream() {
  private var remaining = prefix.coerceAtLeast(0)
  override fun available(): Int {
    val size = remaining + body.available().toLong()
    return if (size > Int.MAX_VALUE) 0 else size.toInt()
  }
  override fun skip(n: Long): Long {
    if (n <= 0) return 0
    if (remaining == 0L) return body.skip(n)
    return minOf(n, remaining, Int.MAX_VALUE.toLong()).also { remaining -= it }
  }
  override fun read(): Int = body.read()
  override fun read(bytes: ByteArray, offset: Int, length: Int): Int = body.read(bytes, offset, length)
  override fun close() = body.close()
}

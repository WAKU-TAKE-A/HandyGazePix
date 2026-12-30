package expo.modules.hgpvision

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.media.ExifInterface
import android.provider.Settings
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

// Bridge to the C++ core (hgpvision.cpp). The C++ side returns a JSON
// string that always contains the stage log; it is converted to a
// Map/List here so JS receives structured data. Errors are returned as
// {ok:false, error, stages} instead of rejecting, so the stage log is
// never lost.
class HgpVisionModule : Module() {

  companion object {
    init {
      System.loadLibrary("hgpvision")
    }
  }

  private val bridgeRunning = AtomicBoolean(false)
  private var serverSocket: ServerSocket? = null
  private var serverThread: Thread? = null
  private val pendingResponses = ConcurrentHashMap<String, CompletableFuture<Pair<Int, String>>>()

  private external fun nativePing(): String
  private external fun nativeNormalizeOrientation(
    srcPath: String,
    dstPath: String,
    rotationDeg: Int,
    flipHorizontal: Boolean,
  ): String
  private external fun nativeOrbMatch(
    templatePath: String,
    imagePath: String,
    nfeatures: Int,
    ratioThreshold: Double,
    ransacThreshold: Double,
    cacheKey: String
  ): String
  private external fun nativeOrbMatchBuffer(
    templatePath: String,
    grayBytes: ByteArray,
    width: Int,
    height: Int,
    nfeatures: Int,
    ratioThreshold: Double,
    ransacThreshold: Double,
    cacheKey: String
  ): String
  private external fun nativeShapeMatch(
    templatePath: String,
    imagePath: String,
    angleStartDeg: Double,
    angleEndDeg: Double,
    angleStepDeg: Double,
    scaleMin: Double,
    scaleMax: Double,
    scaleStep: Double,
    scoreThreshold: Double,
    gradientThreshold: Double,
    maxFeatures: Int,
    cacheKey: String
  ): String
  private external fun nativeShapeMatchBuffer(
    templatePath: String,
    grayBytes: ByteArray,
    width: Int,
    height: Int,
    angleStartDeg: Double,
    angleEndDeg: Double,
    angleStepDeg: Double,
    scaleMin: Double,
    scaleMax: Double,
    scaleStep: Double,
    scoreThreshold: Double,
    gradientThreshold: Double,
    maxFeatures: Int,
    cacheKey: String
  ): String

  override fun definition() = ModuleDefinition {
    Name("HgpVision")
    Events("onAdbRequest")

    OnDestroy {
      stopBridgeInternal()
    }

    Function("getExternalFilesDir") {
      appContext.reactContext?.getExternalFilesDir(null)?.absolutePath ?: ""
    }

    Function("ensureDir") { path: String ->
      val f = File(stripFileScheme(path))
      f.mkdirs() || f.isDirectory
    }

    Function("writeTextFile") { path: String, content: String ->
      val f = File(stripFileScheme(path))
      f.parentFile?.mkdirs()
      f.writeText(content, StandardCharsets.UTF_8)
      true
    }

    Function("copyFile") { from: String, to: String ->
      val src = File(stripFileScheme(from))
      val dst = File(stripFileScheme(to))
      dst.parentFile?.mkdirs()
      src.copyTo(dst, overwrite = true)
      true
    }

    Function("listDir") { path: String ->
      File(stripFileScheme(path)).list()?.toList() ?: emptyList<String>()
    }

    Function("deletePath") { path: String ->
      File(stripFileScheme(path)).deleteRecursively()
    }

    Function("getImageDimensions") { path: String ->
      val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(stripFileScheme(path), opts)
      mapOf("width" to opts.outWidth, "height" to opts.outHeight)
    }

    Function("renderOverlayImage") { srcPath: String, dstPath: String, overlayJson: String ->
      val src = File(stripFileScheme(srcPath))
      val dst = File(stripFileScheme(dstPath))
      if (!src.exists()) return@Function false
      val decoded = BitmapFactory.decodeFile(src.absolutePath) ?: return@Function false
      val bitmap = decoded.copy(Bitmap.Config.ARGB_8888, true)
      if (decoded !== bitmap) decoded.recycle()
      val canvas = Canvas(bitmap)
      val spec = JSONObject(overlayJson)

      // Semi-transparent cyan fill for run-length masks
      val masks = spec.optJSONArray("masks")
      if (masks != null && masks.length() > 0) {
        val maskPaint = Paint().apply {
          color = Color.argb(105, 0, 220, 255)
          style = Paint.Style.FILL
        }
        for (mi in 0 until masks.length()) {
          val runs = masks.optJSONObject(mi)?.optJSONArray("runs") ?: continue
          var i = 0
          while (i + 2 < runs.length()) {
            val y = runs.optInt(i).toFloat()
            val x0 = runs.optInt(i + 1).toFloat()
            val x1 = runs.optInt(i + 2).toFloat()
            if (x1 > x0) {
              canvas.drawRect(x0, y, x1, y + 1f, maskPaint)
            }
            i += 3
          }
        }
      }

      // Blue outline for ROIs
      val rois = spec.optJSONArray("rois")
      if (rois != null && rois.length() > 0) {
        val roiPaint = Paint().apply {
          color = Color.rgb(0, 140, 255)
          style = Paint.Style.STROKE
          strokeWidth = 3f
        }
        for (ri in 0 until rois.length()) {
          val r = rois.optJSONObject(ri) ?: continue
          val x = r.optDouble("x", 0.0).toFloat()
          val y = r.optDouble("y", 0.0).toFloat()
          val w = r.optDouble("width", 0.0).toFloat()
          val h = r.optDouble("height", 0.0).toFloat()
          if (w > 0f && h > 0f) {
            canvas.drawRect(x, y, x + w, y + h, roiPaint)
          }
        }
      }

      // Green outline for detected blobs (up to 500)
      val blobs = spec.optJSONArray("blobs")
      if (blobs != null && blobs.length() > 0) {
        val blobPaint = Paint().apply {
          color = Color.rgb(0, 230, 60)
          style = Paint.Style.STROKE
          strokeWidth = 2f
        }
        val limit = minOf(500, blobs.length())
        for (bi in 0 until limit) {
          val b = blobs.optJSONObject(bi) ?: continue
          val x = b.optDouble("x", 0.0).toFloat()
          val y = b.optDouble("y", 0.0).toFloat()
          val w = maxOf(1.0, b.optDouble("width", 1.0)).toFloat()
          val h = maxOf(1.0, b.optDouble("height", 1.0)).toFloat()
          canvas.drawRect(x, y, x + w, y + h, blobPaint)
        }
      }

      dst.parentFile?.mkdirs()
      dst.outputStream().use { out ->
        bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)
      }
      bitmap.recycle()
      true
    }

    // Bake the EXIF orientation into the pixels (2026-12-27): decode,
    // rotate/flip per the EXIF tag, write dst with no EXIF rotation
    // left, so display / ML Kit / OpenCV / ONNX share one coordinate
    // system. No downscaling; JPEG re-encode quality 95 (only when a
    // transform is actually needed -- identity copies the file as-is).
    AsyncFunction("normalizeImageOrientation") { srcPath: String, dstPath: String ->
      val src = File(stripFileScheme(srcPath))
      val dst = File(stripFileScheme(dstPath))
      if (!src.exists()) {
        return@AsyncFunction mapOf("ok" to false, "error" to "画像ファイルがありません: ${src.absolutePath}")
      }
      val exif = try {
        ExifInterface(src.absolutePath).getAttributeInt(
          ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_UNDEFINED
        )
      } catch (e: Exception) {
        ExifInterface.ORIENTATION_UNDEFINED
      }
      // rotationDeg clockwise, then horizontal flip (core/orientation.ts).
      val transform = when (exif) {
        ExifInterface.ORIENTATION_NORMAL -> Pair(0, false)
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> Pair(0, true)
        ExifInterface.ORIENTATION_ROTATE_180 -> Pair(180, false)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> Pair(180, true)
        ExifInterface.ORIENTATION_TRANSPOSE -> Pair(90, true)
        ExifInterface.ORIENTATION_ROTATE_90 -> Pair(90, false)
        ExifInterface.ORIENTATION_TRANSVERSE -> Pair(270, true)
        ExifInterface.ORIENTATION_ROTATE_270 -> Pair(270, false)
        else -> null
      }
      if (transform == null) {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(src.absolutePath, opts)
        return@AsyncFunction mapOf(
          "ok" to true, "normalized" to false, "exifOrientation" to exif,
          "rotationDeg" to 0, "flipHorizontal" to false,
          "width" to opts.outWidth, "height" to opts.outHeight
        )
      }
      val (rotationDeg, flipHorizontal) = transform
      if (rotationDeg == 0 && !flipHorizontal) {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(src.absolutePath, opts)
        return@AsyncFunction mapOf(
          "ok" to true, "normalized" to false, "exifOrientation" to exif,
          "rotationDeg" to 0, "flipHorizontal" to false,
          "width" to opts.outWidth, "height" to opts.outHeight
        )
      }
      dst.parentFile?.mkdirs()
      try {
        val nativeRes = JSONObject(nativeNormalizeOrientation(src.absolutePath, dst.absolutePath, rotationDeg, flipHorizontal))
        if (nativeRes.optBoolean("ok", false)) {
          return@AsyncFunction mapOf(
            "ok" to true, "normalized" to true, "exifOrientation" to exif,
            "rotationDeg" to rotationDeg, "flipHorizontal" to flipHorizontal,
            "width" to nativeRes.optInt("width"), "height" to nativeRes.optInt("height")
          )
        }
      } catch (_: Throwable) {
        // fall back to Bitmap path below
      }
      val decoded = BitmapFactory.decodeFile(src.absolutePath)
        ?: return@AsyncFunction mapOf("ok" to false, "error" to "画像をデコードできませんでした: ${src.absolutePath}")
      val matrix = Matrix()
      matrix.postRotate(rotationDeg.toFloat())
      if (flipHorizontal) matrix.postScale(-1f, 1f)
      val rotated = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
      if (rotated !== decoded) decoded.recycle()
      dst.parentFile?.mkdirs()
      val isPng = dst.name.lowercase().endsWith(".png")
      dst.outputStream().use { out ->
        if (isPng) rotated.compress(Bitmap.CompressFormat.PNG, 100, out)
        else rotated.compress(Bitmap.CompressFormat.JPEG, 95, out)
      }
      val w = rotated.width
      val h = rotated.height
      rotated.recycle()
      mapOf(
        "ok" to true, "normalized" to true, "exifOrientation" to exif,
        "rotationDeg" to rotationDeg, "flipHorizontal" to flipHorizontal,
        "width" to w, "height" to h
      )
    }

    Function("isAdbEnabled") {
      isAdbEnabledInternal()
    }

    Function("startAdbBridge") { port: Int ->
      startBridgeInternal(port)
    }

    Function("stopAdbBridge") {
      stopBridgeInternal()
    }

    Function("resolveAdbResponse") { requestId: String, statusCode: Int, jsonBody: String ->
      pendingResponses.remove(requestId)?.complete(Pair(statusCode, jsonBody))
    }

    AsyncFunction("ping") {
      jsonToMap(nativePing())
    }

    AsyncFunction("orbMatch") { templatePath: String, imagePath: String, options: Map<String, Any?> ->
      jsonToMap(
        nativeOrbMatch(
          stripFileScheme(templatePath),
          stripFileScheme(imagePath),
          (options["nfeatures"] as? Number)?.toInt() ?: 2000,
          (options["ratioThreshold"] as? Number)?.toDouble() ?: 0.75,
          (options["ransacThreshold"] as? Number)?.toDouble() ?: 3.0,
          (options["cacheKey"] as? String) ?: ""
        )
      )
    }

    AsyncFunction("shapeMatch") { templatePath: String, imagePath: String, options: Map<String, Any?> ->
      jsonToMap(
        nativeShapeMatch(
          stripFileScheme(templatePath),
          stripFileScheme(imagePath),
          (options["angleStartDeg"] as? Number)?.toDouble() ?: -30.0,
          (options["angleEndDeg"] as? Number)?.toDouble() ?: 30.0,
          (options["angleStepDeg"] as? Number)?.toDouble() ?: 5.0,
          (options["scaleMin"] as? Number)?.toDouble() ?: 0.9,
          (options["scaleMax"] as? Number)?.toDouble() ?: 1.1,
          (options["scaleStep"] as? Number)?.toDouble() ?: 0.05,
          (options["scoreThreshold"] as? Number)?.toDouble() ?: 0.7,
          (options["gradientThreshold"] as? Number)?.toDouble() ?: 10.0,
          (options["maxFeatures"] as? Number)?.toInt() ?: 128,
          (options["cacheKey"] as? String) ?: ""
        )
      )
    }

    AsyncFunction("orbMatchBuffer") { templatePath: String, grayBytes: ByteArray, width: Int, height: Int, options: Map<String, Any?> ->
      jsonToMap(
        nativeOrbMatchBuffer(
          stripFileScheme(templatePath),
          grayBytes,
          width,
          height,
          (options["nfeatures"] as? Number)?.toInt() ?: 2000,
          (options["ratioThreshold"] as? Number)?.toDouble() ?: 0.75,
          (options["ransacThreshold"] as? Number)?.toDouble() ?: 3.0,
          (options["cacheKey"] as? String) ?: ""
        )
      )
    }

    AsyncFunction("shapeMatchBuffer") { templatePath: String, grayBytes: ByteArray, width: Int, height: Int, options: Map<String, Any?> ->
      jsonToMap(
        nativeShapeMatchBuffer(
          stripFileScheme(templatePath),
          grayBytes,
          width,
          height,
          (options["angleStartDeg"] as? Number)?.toDouble() ?: -30.0,
          (options["angleEndDeg"] as? Number)?.toDouble() ?: 30.0,
          (options["angleStepDeg"] as? Number)?.toDouble() ?: 5.0,
          (options["scaleMin"] as? Number)?.toDouble() ?: 0.9,
          (options["scaleMax"] as? Number)?.toDouble() ?: 1.1,
          (options["scaleStep"] as? Number)?.toDouble() ?: 0.05,
          (options["scoreThreshold"] as? Number)?.toDouble() ?: 0.7,
          (options["gradientThreshold"] as? Number)?.toDouble() ?: 10.0,
          (options["maxFeatures"] as? Number)?.toInt() ?: 128,
          (options["cacheKey"] as? String) ?: ""
        )
      )
    }
  }

  private fun isAdbEnabledInternal(): Boolean {
    return try {
      val ctx = appContext.reactContext ?: run {
        Log.w("HgpAdbBridge", "reactContext is null")
        return false
      }
      val settingEnabled = Settings.Global.getInt(ctx.contentResolver, Settings.Global.ADB_ENABLED, 0) == 1
      val intentEnabled = appContext.currentActivity?.intent?.getBooleanExtra("hgp_adb_bridge", false) == true
      val flagFile = ctx.getExternalFilesDir(null)?.let { File(it, ".adb_bridge") }
      val fileEnabled = flagFile?.exists() == true
      val enabled = settingEnabled || intentEnabled || fileEnabled
      Log.i("HgpAdbBridge", "isAdbEnabled=$enabled (setting=$settingEnabled, intent=$intentEnabled, file=$fileEnabled, path=${flagFile?.absolutePath})")
      enabled
    } catch (e: Throwable) {
      Log.e("HgpAdbBridge", "isAdbEnabled error", e)
      false
    }
  }

  @Synchronized
  private fun startBridgeInternal(port: Int): Boolean {
    if (!isAdbEnabledInternal()) return false
    if (bridgeRunning.get()) return true
    bridgeRunning.set(true)
    val thread = Thread({
      try {
        val socket = ServerSocket(port, 8, InetAddress.getByName("127.0.0.1"))
        serverSocket = socket
        Log.i("HgpAdbBridge", "listening on 127.0.0.1:$port")
        while (bridgeRunning.get()) {
          val client = try {
            socket.accept()
          } catch (_: SocketException) {
            break
          } catch (_: Throwable) {
            continue
          }
          Thread({ handleBridgeClient(client) }, "HgpAdbClient").apply {
            isDaemon = true
            start()
          }
        }
      } catch (e: Throwable) {
        Log.e("HgpAdbBridge", "startBridge error on port $port", e)
        stopBridgeInternal()
      }
    }, "HgpAdbBridge").apply {
      isDaemon = true
      start()
    }
    serverThread = thread
    return true
  }

  @Synchronized
  private fun stopBridgeInternal() {
    bridgeRunning.set(false)
    try {
      serverSocket?.close()
    } catch (_: Throwable) {
    }
    serverSocket = null
    serverThread = null
    for ((id, future) in pendingResponses) {
      pendingResponses.remove(id)
      future.complete(Pair(503, """{"ok":false,"error":"bridge stopped"}"""))
    }
  }

  private fun handleBridgeClient(client: Socket) {
    client.use { sock ->
      try {
        sock.soTimeout = 15000
        val input = BufferedInputStream(sock.getInputStream())
        val headerBytes = ByteArrayOutputStream()
        var state = 0
        while (true) {
          val b = input.read()
          if (b == -1) return
          headerBytes.write(b)
          state = when {
            state == 0 && b == '\r'.code -> 1
            state == 1 && b == '\n'.code -> 2
            state == 2 && b == '\r'.code -> 3
            state == 3 && b == '\n'.code -> 4
            b == '\r'.code -> 1
            else -> 0
          }
          if (state == 4) break
          if (headerBytes.size() > 65536) {
            writeHttpResponse(sock, 431, """{"ok":false,"error":"header too large"}""")
            return
          }
        }

        val headerText = headerBytes.toString(StandardCharsets.UTF_8.name())
        val lines = headerText.split("\r\n")
        if (lines.isEmpty()) return
        val reqParts = lines[0].split(" ")
        if (reqParts.size < 2) return
        val method = reqParts[0].uppercase()
        val rawPath = reqParts[1].substringBefore("?")

        var contentLength = 0
        for (i in 1 until lines.size) {
          val line = lines[i]
          val colon = line.indexOf(':')
          if (colon > 0 && line.substring(0, colon).trim().equals("content-length", ignoreCase = true)) {
            contentLength = line.substring(colon + 1).trim().toIntOrNull() ?: 0
          }
        }

        val bodyBytes = if (contentLength > 0) {
          val buf = ByteArray(contentLength)
          var read = 0
          while (read < contentLength) {
            val n = input.read(buf, read, contentLength - read)
            if (n == -1) break
            read += n
          }
          if (read == contentLength) buf else buf.copyOf(read)
        } else {
          ByteArray(0)
        }
        val body = String(bodyBytes, StandardCharsets.UTF_8)

        val requestId = UUID.randomUUID().toString()
        val future = CompletableFuture<Pair<Int, String>>()
        pendingResponses[requestId] = future

        sendEvent(
          "onAdbRequest",
          mapOf(
            "requestId" to requestId,
            "method" to method,
            "path" to rawPath,
            "body" to body
          )
        )

        val (status, respBody) = try {
          future.get(120, TimeUnit.SECONDS)
        } catch (_: Throwable) {
          pendingResponses.remove(requestId)
          Pair(504, """{"ok":false,"error":"JS handler timeout"}""")
        }
        writeHttpResponse(sock, status, respBody)
      } catch (_: Throwable) {
        try {
          writeHttpResponse(sock, 500, """{"ok":false,"error":"bridge internal error"}""")
        } catch (_: Throwable) {
        }
      }
    }
  }

  private fun writeHttpResponse(sock: Socket, status: Int, jsonBody: String) {
    val reason = when (status) {
      200 -> "OK"
      400 -> "Bad Request"
      404 -> "Not Found"
      503 -> "Service Unavailable"
      504 -> "Gateway Timeout"
      else -> "Error"
    }
    val bodyBytes = jsonBody.toByteArray(StandardCharsets.UTF_8)
    val header = (
      "HTTP/1.1 $status $reason\r\n" +
        "Content-Type: application/json; charset=utf-8\r\n" +
        "Content-Length: ${bodyBytes.size}\r\n" +
        "Connection: close\r\n\r\n"
      ).toByteArray(StandardCharsets.US_ASCII)
    val out = sock.getOutputStream()
    out.write(header)
    out.write(bodyBytes)
    out.flush()
  }

  private fun stripFileScheme(path: String): String =
    if (path.startsWith("file://")) path.removePrefix("file://") else path

  private fun jsonToMap(json: String): Map<String, Any?> {
    val obj = JSONObject(json)
    val out = mutableMapOf<String, Any?>()
    val keys = obj.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      out[key] = convert(obj.get(key))
    }
    return out
  }

  private fun convert(value: Any?): Any? = when (value) {
    is JSONObject -> {
      val out = mutableMapOf<String, Any?>()
      val keys = value.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        out[key] = convert(value.get(key))
      }
      out
    }
    is JSONArray -> (0 until value.length()).map { convert(value.get(it)) }
    JSONObject.NULL -> null
    else -> value
  }
}

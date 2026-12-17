package expo.modules.hgpvision

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray
import org.json.JSONObject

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

  private external fun nativePing(): String
  private external fun nativeOrbMatch(
    templatePath: String,
    imagePath: String,
    nfeatures: Int,
    ratioThreshold: Double,
    ransacThreshold: Double
  ): String
  private external fun nativeShapeMatch(templatePath: String, imagePath: String): String

  override fun definition() = ModuleDefinition {
    Name("HgpVision")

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
          (options["ransacThreshold"] as? Number)?.toDouble() ?: 3.0
        )
      )
    }

    AsyncFunction("shapeMatch") { templatePath: String, imagePath: String, options: Map<String, Any?> ->
      jsonToMap(nativeShapeMatch(stripFileScheme(templatePath), stripFileScheme(imagePath)))
    }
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

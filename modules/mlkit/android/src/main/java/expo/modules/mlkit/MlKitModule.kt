package expo.modules.mlkit
import android.net.Uri
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.objects.ObjectDetection
import com.google.mlkit.vision.objects.defaults.ObjectDetectorOptions
import com.google.mlkit.vision.pose.PoseDetection
import com.google.mlkit.vision.pose.defaults.PoseDetectorOptions
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
class MlKitModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MlKit")
    AsyncFunction("analyze") { task: String, uri: String, promise: Promise ->
      try {
        val image = InputImage.fromFilePath(appContext.reactContext!!, Uri.parse(uri))
        when (task) {
          "ocr" -> TextRecognition.getClient(JapaneseTextRecognizerOptions.Builder().build()).process(image)
            .addOnSuccessListener { promise.resolve(mapOf("text" to it.text, "count" to it.textBlocks.size)) }
            .addOnFailureListener { promise.reject("MLKIT_OCR", it.message, it) }
          "barcode" -> BarcodeScanning.getClient().process(image)
            .addOnSuccessListener { list -> promise.resolve(mapOf("count" to list.size, "values" to list.map { it.rawValue ?: "" })) }
            .addOnFailureListener { promise.reject("MLKIT_BARCODE", it.message, it) }
          "object-mlkit" -> ObjectDetection.getClient(ObjectDetectorOptions.Builder().build()).process(image)
            .addOnSuccessListener { list -> promise.resolve(mapOf("count" to list.size)) }
            .addOnFailureListener { promise.reject("MLKIT_OBJECT", it.message, it) }
          "pose-mlkit" -> PoseDetection.getClient(PoseDetectorOptions.Builder().build()).process(image)
            .addOnSuccessListener { pose -> promise.resolve(mapOf("count" to pose.allPoseLandmarks.size)) }
            .addOnFailureListener { promise.reject("MLKIT_POSE", it.message, it) }
          "face" -> FaceDetection.getClient().process(image)
            .addOnSuccessListener { list -> promise.resolve(mapOf("count" to list.size)) }
            .addOnFailureListener { promise.reject("MLKIT_FACE", it.message, it) }
          else -> promise.reject("MLKIT_TASK", "未対応タスク: $task", null)
        }
      } catch (e: Exception) { promise.reject("MLKIT_ERROR", e.message, e) }
    }
  }
}

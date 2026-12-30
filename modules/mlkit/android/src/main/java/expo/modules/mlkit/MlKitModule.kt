package expo.modules.mlkit
import android.graphics.Rect
import android.net.Uri
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.FaceContour
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetectorOptions
import com.google.mlkit.vision.face.FaceLandmark
import com.google.mlkit.vision.objects.ObjectDetection
import com.google.mlkit.vision.objects.defaults.ObjectDetectorOptions
import com.google.mlkit.vision.pose.PoseDetection
import com.google.mlkit.vision.pose.defaults.PoseDetectorOptions
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise

// All coordinates are in captured-image pixels (InputImage.fromFilePath
// applies no rotation, so they match the file's pixel grid).
// Rectangles ML Kit could not provide are reported as width/height 0.
private fun rectMap(box: Rect?): Map<String, Any> = mapOf(
  "x" to (box?.left ?: 0),
  "y" to (box?.top ?: 0),
  "width" to (box?.width() ?: 0),
  "height" to (box?.height() ?: 0)
)

// ML Kit pose landmark type numbers 0..32 (PoseLandmark constants).
private val POSE_LANDMARK_NAMES = listOf(
  "nose", "leftEyeInner", "leftEye", "leftEyeOuter",
  "rightEyeInner", "rightEye", "rightEyeOuter",
  "leftEar", "rightEar", "leftMouth", "rightMouth",
  "leftShoulder", "rightShoulder", "leftElbow", "rightElbow",
  "leftWrist", "rightWrist", "leftPinky", "rightPinky",
  "leftIndex", "rightIndex", "leftThumb", "rightThumb",
  "leftHip", "rightHip", "leftKnee", "rightKnee",
  "leftAnkle", "rightAnkle", "leftHeel", "rightHeel",
  "leftFootIndex", "rightFootIndex"
)

private val FACE_LANDMARK_NAMES = mapOf(
  FaceLandmark.LEFT_EYE to "leftEye",
  FaceLandmark.RIGHT_EYE to "rightEye",
  FaceLandmark.NOSE_BASE to "noseBase",
  FaceLandmark.MOUTH_LEFT to "mouthLeft",
  FaceLandmark.MOUTH_RIGHT to "mouthRight",
  FaceLandmark.MOUTH_BOTTOM to "mouthBottom",
  FaceLandmark.LEFT_CHEEK to "leftCheek",
  FaceLandmark.RIGHT_CHEEK to "rightCheek",
  FaceLandmark.LEFT_EAR to "leftEar",
  FaceLandmark.RIGHT_EAR to "rightEar"
)

private val FACE_CONTOUR_NAMES = mapOf(
  FaceContour.FACE to "face",
  FaceContour.LEFT_EYEBROW_TOP to "leftEyebrowTop",
  FaceContour.LEFT_EYEBROW_BOTTOM to "leftEyebrowBottom",
  FaceContour.RIGHT_EYEBROW_TOP to "rightEyebrowTop",
  FaceContour.RIGHT_EYEBROW_BOTTOM to "rightEyebrowBottom",
  FaceContour.LEFT_EYE to "leftEye",
  FaceContour.RIGHT_EYE to "rightEye",
  FaceContour.UPPER_LIP_TOP to "upperLipTop",
  FaceContour.UPPER_LIP_BOTTOM to "upperLipBottom",
  FaceContour.LOWER_LIP_TOP to "lowerLipTop",
  FaceContour.LOWER_LIP_BOTTOM to "lowerLipBottom",
  FaceContour.NOSE_BRIDGE to "noseBridge",
  FaceContour.NOSE_BOTTOM to "noseBottom",
  FaceContour.LEFT_CHEEK to "leftCheek",
  FaceContour.RIGHT_CHEEK to "rightCheek"
)

class MlKitModule : Module() {
  // Clients are created once and reused (2026-12-25): getClient() per
  // analyze() call repeated client/model setup on every capture.
  private val textRecognizer by lazy {
    TextRecognition.getClient(JapaneseTextRecognizerOptions.Builder().build())
  }
  private val barcodeScanner by lazy { BarcodeScanning.getClient() }
  private val objectDetector by lazy {
    ObjectDetection.getClient(
      ObjectDetectorOptions.Builder()
        .setDetectorMode(ObjectDetectorOptions.SINGLE_IMAGE_MODE)
        .enableMultipleObjects()
        .enableClassification()
        .build()
    )
  }
  private val poseDetector by lazy {
    PoseDetection.getClient(PoseDetectorOptions.Builder().build())
  }
  private val faceDetector by lazy {
    FaceDetection.getClient(
      FaceDetectorOptions.Builder()
        .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_ACCURATE)
        .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_ALL)
        .setContourMode(FaceDetectorOptions.CONTOUR_MODE_ALL)
        .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
        .build()
    )
  }

  override fun definition() = ModuleDefinition {
    Name("MlKit")
    AsyncFunction("analyze") { task: String, uri: String, promise: Promise ->
      try {
        val image = InputImage.fromFilePath(appContext.reactContext!!, Uri.parse(uri))
        when (task) {
          "ocr" -> textRecognizer.process(image)
            .addOnSuccessListener { result ->
              promise.resolve(mapOf(
                "text" to result.text,
                "count" to result.textBlocks.size,
                "blocks" to result.textBlocks.map { block ->
                  rectMap(block.boundingBox) + mapOf("text" to block.text)
                }
              ))
            }
            .addOnFailureListener { promise.reject("MLKIT_OCR", it.message, it) }
          "barcode" -> barcodeScanner.process(image)
            .addOnSuccessListener { list ->
              promise.resolve(mapOf(
                "count" to list.size,
                "values" to list.map { it.rawValue ?: "" },
                "codes" to list.map { code ->
                  rectMap(code.boundingBox) + mapOf(
                    "value" to (code.rawValue ?: ""),
                    "format" to code.format
                  )
                }
              ))
            }
            .addOnFailureListener { promise.reject("MLKIT_BARCODE", it.message, it) }
          // Multiple objects + classification: without these options ML
          // Kit returns at most one object and no labels. A detection
          // without a classification label gets label "" and score 0.
          "object-mlkit" -> objectDetector.process(image)
            .addOnSuccessListener { list ->
              val detections = list.map { obj ->
                val best = obj.labels.maxByOrNull { it.confidence }
                rectMap(obj.boundingBox) + mapOf(
                  "label" to (best?.text ?: ""),
                  "score" to (best?.confidence?.toDouble() ?: 0.0)
                )
              }
              promise.resolve(mapOf(
                "count" to list.size,
                "labels" to detections.map { it["label"] },
                "detections" to detections
              ))
            }
            .addOnFailureListener { promise.reject("MLKIT_OBJECT", it.message, it) }
          "pose-mlkit" -> poseDetector.process(image)
            .addOnSuccessListener { pose ->
              promise.resolve(mapOf(
                "count" to pose.allPoseLandmarks.size,
                "landmarks" to pose.allPoseLandmarks.map { lm ->
                  mapOf(
                    "type" to lm.landmarkType,
                    "name" to (POSE_LANDMARK_NAMES.getOrNull(lm.landmarkType) ?: ""),
                    "x" to lm.position.x.toDouble(),
                    "y" to lm.position.y.toDouble(),
                    "z" to lm.position3D.z.toDouble(),
                    "likelihood" to lm.inFrameLikelihood.toDouble()
                  )
                }
              ))
            }
            .addOnFailureListener { promise.reject("MLKIT_POSE", it.message, it) }
          "face" -> faceDetector.process(image)
            .addOnSuccessListener { list ->
              promise.resolve(mapOf(
                "count" to list.size,
                "faces" to list.map { face ->
                  val row = mutableMapOf<String, Any?>(
                    "x" to face.boundingBox.left,
                    "y" to face.boundingBox.top,
                    "width" to face.boundingBox.width(),
                    "height" to face.boundingBox.height(),
                    "headEulerAngleX" to face.headEulerAngleX.toDouble(),
                    "headEulerAngleY" to face.headEulerAngleY.toDouble(),
                    "headEulerAngleZ" to face.headEulerAngleZ.toDouble(),
                    "smilingProbability" to face.smilingProbability?.toDouble(),
                    "leftEyeOpenProbability" to face.leftEyeOpenProbability?.toDouble(),
                    "rightEyeOpenProbability" to face.rightEyeOpenProbability?.toDouble(),
                    "landmarks" to face.allLandmarks.map { lm ->
                      mapOf(
                        "type" to lm.landmarkType,
                        "name" to (FACE_LANDMARK_NAMES[lm.landmarkType] ?: ""),
                        "x" to lm.position.x.toDouble(),
                        "y" to lm.position.y.toDouble()
                      )
                    },
                    "contours" to face.allContours.map { c ->
                      mapOf(
                        "type" to c.faceContourType,
                        "name" to (FACE_CONTOUR_NAMES[c.faceContourType] ?: ""),
                        "points" to c.points.map { p ->
                          mapOf("x" to p.x.toDouble(), "y" to p.y.toDouble())
                        }
                      )
                    }
                  )
                  row
                }
              ))
            }
            .addOnFailureListener { promise.reject("MLKIT_FACE", it.message, it) }
          else -> promise.reject("MLKIT_TASK", "未対応タスク: $task", null)
        }
      } catch (e: Exception) { promise.reject("MLKIT_ERROR", e.message, e) }
    }
  }
}

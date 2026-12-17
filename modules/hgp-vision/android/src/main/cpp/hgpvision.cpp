// HgpVision native core: ORB feature matching (OpenCV) and, in a later
// stage, gradient-orientation shape matching (shape_based_matching).
//
// Logging policy: every stage records {stage, ms, detail} and the full
// list is returned to JS even on failure, so a failure can be isolated
// from the app log alone. The same stages are written to logcat under
// the "HgpVision" tag. Image-scale data never crosses to JS; only
// measured numbers and stage logs do.
#include <jni.h>
#include <android/log.h>
#include <chrono>
#include <cmath>
#include <sstream>
#include <string>
#include <vector>

#include <opencv2/core.hpp>
#include <opencv2/features2d.hpp>
#include <opencv2/calib3d.hpp>
#include <opencv2/imgcodecs.hpp>

#define LOG_TAG "HgpVision"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

using Clock = std::chrono::steady_clock;

struct Stage {
  std::string name;
  double ms;
  std::string detail;
};

struct StageLog {
  std::vector<Stage> stages;
  Clock::time_point last = Clock::now();

  void mark(const std::string& name, const std::string& detail = "") {
    auto now = Clock::now();
    double ms = std::chrono::duration<double, std::milli>(now - last).count();
    last = now;
    stages.push_back({name, ms, detail});
    LOGI("stage=%s ms=%.2f %s", name.c_str(), ms, detail.c_str());
  }

  std::string toJson() const {
    std::ostringstream os;
    os << "[";
    for (size_t i = 0; i < stages.size(); i++) {
      if (i) os << ",";
      os << "{\"stage\":\"" << stages[i].name << "\",\"ms\":" << stages[i].ms;
      if (!stages[i].detail.empty()) os << ",\"detail\":\"" << stages[i].detail << "\"";
      os << "}";
    }
    os << "]";
    return os.str();
  }
};

std::string jsonEscape(const std::string& s) {
  std::string out;
  for (char c : s) {
    if (c == '"' || c == '\\') out += '\\';
    if (c == '\n') { out += "\\n"; continue; }
    out += c;
  }
  return out;
}

std::string errorJson(const std::string& error, const StageLog& log) {
  LOGE("error=%s", error.c_str());
  std::ostringstream os;
  os << "{\"ok\":false,\"error\":\"" << jsonEscape(error)
     << "\",\"stages\":" << log.toJson() << "}";
  return os.str();
}

std::string jstringToStd(JNIEnv* env, jstring s) {
  if (!s) return "";
  const char* chars = env->GetStringUTFChars(s, nullptr);
  std::string out = chars ? chars : "";
  if (chars) env->ReleaseStringUTFChars(s, chars);
  return out;
}

jstring stdToJstring(JNIEnv* env, const std::string& s) {
  return env->NewStringUTF(s.c_str());
}

std::string pingImpl() {
  StageLog log;
  log.mark("module_loaded");
  std::string version = cv::getVersionString();
  log.mark("opencv_version", version);
  std::ostringstream os;
  os << "{\"ok\":true,\"opencvVersion\":\"" << version
     << "\",\"stages\":" << log.toJson() << "}";
  return os.str();
}

std::string orbMatchImpl(const std::string& templatePath,
                         const std::string& imagePath,
                         int nfeatures,
                         double ratioThreshold,
                         double ransacThreshold) {
  StageLog log;
  try {
    cv::Mat templ = cv::imread(templatePath, cv::IMREAD_GRAYSCALE);
    if (templ.empty()) return errorJson("template decode failed: " + templatePath, log);
    log.mark("decode_template",
             std::to_string(templ.cols) + "x" + std::to_string(templ.rows));

    cv::Mat image = cv::imread(imagePath, cv::IMREAD_GRAYSCALE);
    if (image.empty()) return errorJson("image decode failed: " + imagePath, log);
    log.mark("decode_image",
             std::to_string(image.cols) + "x" + std::to_string(image.rows));

    auto orb = cv::ORB::create(nfeatures > 0 ? nfeatures : 2000);
    std::vector<cv::KeyPoint> kpTempl, kpImage;
    cv::Mat descTempl, descImage;
    orb->detectAndCompute(templ, cv::noArray(), kpTempl, descTempl);
    log.mark("detect_template", "keypoints=" + std::to_string(kpTempl.size()));
    orb->detectAndCompute(image, cv::noArray(), kpImage, descImage);
    log.mark("detect_image", "keypoints=" + std::to_string(kpImage.size()));
    if (descTempl.empty() || descImage.empty())
      return errorJson("no descriptors extracted", log);

    cv::BFMatcher matcher(cv::NORM_HAMMING);
    std::vector<std::vector<cv::DMatch>> knn;
    matcher.knnMatch(descTempl, descImage, knn, 2);
    std::vector<cv::DMatch> good;
    for (const auto& pair : knn) {
      if (pair.size() == 2 &&
          pair[0].distance < ratioThreshold * pair[1].distance)
        good.push_back(pair[0]);
    }
    log.mark("match", "candidates=" + std::to_string(knn.size()) +
                           " good=" + std::to_string(good.size()));
    if (good.size() < 4)
      return errorJson("not enough good matches: " + std::to_string(good.size()), log);

    std::vector<cv::Point2f> src, dst;
    src.reserve(good.size());
    dst.reserve(good.size());
    for (const auto& m : good) {
      src.push_back(kpTempl[m.queryIdx].pt);
      dst.push_back(kpImage[m.trainIdx].pt);
    }
    cv::Mat inlierMask;
    cv::Mat H = cv::findHomography(src, dst, cv::RANSAC, ransacThreshold, inlierMask);
    if (H.empty()) return errorJson("homography estimation failed", log);
    int inliers = cv::countNonZero(inlierMask);
    log.mark("homography", "inliers=" + std::to_string(inliers));

    std::vector<cv::Point2f> corners = {
        {0.f, 0.f},
        {(float)templ.cols, 0.f},
        {(float)templ.cols, (float)templ.rows},
        {0.f, (float)templ.rows}};
    std::vector<cv::Point2f> mapped;
    cv::perspectiveTransform(corners, mapped, H);
    cv::Point2f center(0, 0);
    for (const auto& p : mapped) center += p;
    center *= 0.25f;
    double angleDeg = std::atan2(mapped[1].y - mapped[0].y,
                                 mapped[1].x - mapped[0].x) * 180.0 / CV_PI;
    double score = good.empty() ? 0.0 : (double)inliers / (double)good.size();
    log.mark("result", "score=" + std::to_string(score));

    std::ostringstream os;
    os << "{\"ok\":true"
       << ",\"templateKeypoints\":" << kpTempl.size()
       << ",\"imageKeypoints\":" << kpImage.size()
       << ",\"matches\":" << good.size()
       << ",\"inliers\":" << inliers
       << ",\"score\":" << score
       << ",\"center\":{\"x\":" << center.x << ",\"y\":" << center.y << "}"
       << ",\"angleDeg\":" << angleDeg
       << ",\"corners\":[";
    for (size_t i = 0; i < mapped.size(); i++) {
      if (i) os << ",";
      os << "{\"x\":" << mapped[i].x << ",\"y\":" << mapped[i].y << "}";
    }
    os << "],\"stages\":" << log.toJson() << "}";
    return os.str();
  } catch (const cv::Exception& e) {
    log.mark("exception");
    return errorJson(std::string("OpenCV exception: ") + e.what(), log);
  } catch (const std::exception& e) {
    log.mark("exception");
    return errorJson(std::string("exception: ") + e.what(), log);
  }
}

std::string shapeMatchImpl() {
  StageLog log;
  log.mark("module_loaded");
  // TODO(next stage): embed shape_based_matching (meiqua, BSD-2-Clause).
  // See modules/hgp-vision/README.md for the integration plan.
  return errorJson("shape matching not implemented yet", log);
}

}  // namespace

extern "C" {

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativePing(JNIEnv* env, jobject) {
  return stdToJstring(env, pingImpl());
}

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativeOrbMatch(
    JNIEnv* env, jobject, jstring templatePath, jstring imagePath,
    jint nfeatures, jdouble ratioThreshold, jdouble ransacThreshold) {
  return stdToJstring(env, orbMatchImpl(jstringToStd(env, templatePath),
                                        jstringToStd(env, imagePath),
                                        nfeatures, ratioThreshold,
                                        ransacThreshold));
}

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativeShapeMatch(
    JNIEnv* env, jobject, jstring, jstring) {
  return stdToJstring(env, shapeMatchImpl());
}

}  // extern "C"

// HgpVision native core: ORB feature matching (OpenCV) and gradient-
// direction shape matching (self-implemented, LINEMOD style).
//
// Logging policy: every stage records {stage, ms, detail} and the full
// list is returned to JS even on failure, so a failure can be isolated
// from the app log alone. The same stages are written to logcat under
// the "HgpVision" tag. Image-scale data never crosses to JS; only
// measured numbers and stage logs do.
#include <jni.h>
#include <android/log.h>
#include <sys/stat.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <iomanip>
#include <list>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

#include <opencv2/core.hpp>
#include <opencv2/features2d.hpp>
#include <opencv2/calib3d.hpp>
#include <opencv2/imgcodecs.hpp>
#include <opencv2/imgproc.hpp>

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

// ---------------------------------------------------------------------------
// Template derived-data cache
//
// When the caller passes a non-empty cacheKey (an opaque hash of the
// template model definition plus the parameters that affect template
// feature extraction, computed on the JS side), the template-derived data
// (ORB keypoints/descriptors, shape gradient features, and the template
// size) is kept in-process so repeated matches against the same model
// skip template decoding and feature extraction. The cache key combines
// the caller key with the template file's size and modification time, so
// replacing the template file invalidates the entry. An empty cacheKey
// disables caching entirely (recompute on every call, as before).
//
// Each matcher has its own cache capped at kMaxTemplateCacheEntries;
// inserting beyond the cap evicts the least recently used entry. Entries
// are handed out as shared_ptr<const Entry>, so an entry evicted while
// another thread is using it stays alive until that call finishes. All
// map/list access is serialized by a mutex; feature extraction itself
// runs outside the lock, so two concurrent first calls for the same key
// may both extract and the later insert simply overwrites the earlier.
// ---------------------------------------------------------------------------

constexpr size_t kMaxTemplateCacheEntries = 16;

struct TemplateFileStamp {
  long long size = -1;
  long long mtimeSec = 0;
  long mtimeNsec = 0;
};

bool statTemplateFile(const std::string& path, TemplateFileStamp& stamp) {
  struct stat st;
  if (::stat(path.c_str(), &st) != 0) return false;
  stamp.size = (long long)st.st_size;
  stamp.mtimeSec = (long long)st.st_mtim.tv_sec;
  stamp.mtimeNsec = (long)st.st_mtim.tv_nsec;
  return true;
}

bool sameStamp(const TemplateFileStamp& a, const TemplateFileStamp& b) {
  return a.size == b.size && a.mtimeSec == b.mtimeSec &&
         a.mtimeNsec == b.mtimeNsec;
}

// Internal key: matcher kind (so ORB and shape entries never collide even
// for the same caller key), the caller key length-prefixed so its content
// cannot blur into the file stamp, then file size and mtime (sec.nsec).
std::string templateCacheKey(const char* kind, const std::string& cacheKey,
                             const TemplateFileStamp& stamp) {
  return std::string(kind) + ":" + std::to_string(cacheKey.size()) + ":" +
         cacheKey + ":" + std::to_string(stamp.size) + ":" +
         std::to_string(stamp.mtimeSec) + "." +
         std::to_string(stamp.mtimeNsec);
}

template <typename Entry>
struct TemplateCache {
  std::mutex mutex;
  // Front is most recently used, back is the eviction candidate.
  std::list<std::string> order;
  std::unordered_map<
      std::string,
      std::pair<std::shared_ptr<const Entry>, std::list<std::string>::iterator>>
      entries;

  std::shared_ptr<const Entry> get(const std::string& key) {
    std::lock_guard<std::mutex> lock(mutex);
    auto it = entries.find(key);
    if (it == entries.end()) return nullptr;
    if (it->second.second != order.begin())
      order.splice(order.begin(), order, it->second.second);
    return it->second.first;
  }

  void put(const std::string& key, std::shared_ptr<const Entry> entry) {
    std::lock_guard<std::mutex> lock(mutex);
    auto it = entries.find(key);
    if (it != entries.end()) {
      it->second.first = std::move(entry);
      if (it->second.second != order.begin())
        order.splice(order.begin(), order, it->second.second);
      return;
    }
    order.push_front(key);
    entries.emplace(key, std::make_pair(std::move(entry), order.begin()));
    while (entries.size() > kMaxTemplateCacheEntries) {
      entries.erase(order.back());
      order.pop_back();
    }
  }
};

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

struct OrbTemplateCacheEntry {
  int width = 0;
  int height = 0;
  std::vector<cv::KeyPoint> keypoints;
  cv::Mat descriptors;
};

TemplateCache<OrbTemplateCacheEntry>& orbTemplateCache() {
  static TemplateCache<OrbTemplateCacheEntry> cache;
  return cache;
}

std::string orbMatchWithMat(const std::string& templatePath,
                            const cv::Mat& image,
                            const std::string& imageSourceLabel,
                            int nfeatures,
                            double ratioThreshold,
                            double ransacThreshold,
                            const std::string& cacheKey,
                            StageLog& log) {
  try {
    const bool cacheEnabled = !cacheKey.empty();
    TemplateFileStamp stamp;
    const bool stampOk =
        cacheEnabled && statTemplateFile(templatePath, stamp);
    const std::string key =
        stampOk ? templateCacheKey("orb", cacheKey, stamp) : "";
    std::shared_ptr<const OrbTemplateCacheEntry> cached =
        stampOk ? orbTemplateCache().get(key) : nullptr;
    const std::string cacheDetail =
        !cacheEnabled ? " cache=off" : (cached ? " cache=hit" : " cache=miss");

    cv::Mat templ;
    int templW = 0;
    int templH = 0;
    std::vector<cv::KeyPoint> kpTempl;
    cv::Mat descTempl;
    if (cached) {
      // Template decoding and detection are skipped; the cached size,
      // keypoints, and descriptors stand in for them.
      templW = cached->width;
      templH = cached->height;
      kpTempl = cached->keypoints;
      descTempl = cached->descriptors;
    } else {
      templ = cv::imread(templatePath, cv::IMREAD_GRAYSCALE);
      if (templ.empty()) return errorJson("template decode failed: " + templatePath, log);
      templW = templ.cols;
      templH = templ.rows;
    }
    log.mark("decode_template",
             std::to_string(templW) + "x" + std::to_string(templH) +
                 cacheDetail);

    if (image.empty()) return errorJson("image empty: " + imageSourceLabel, log);
    log.mark("decode_image",
             std::to_string(image.cols) + "x" + std::to_string(image.rows) +
                 " src=" + imageSourceLabel);

    auto orb = cv::ORB::create(nfeatures > 0 ? nfeatures : 2000);
    std::vector<cv::KeyPoint> kpImage;
    cv::Mat descImage;
    if (!cached) {
      orb->detectAndCompute(templ, cv::noArray(), kpTempl, descTempl);
      // Cache only usable extractions, and only if the template file did
      // not change while it was being decoded/detected.
      if (stampOk && !kpTempl.empty() && !descTempl.empty()) {
        TemplateFileStamp stampAfter;
        if (statTemplateFile(templatePath, stampAfter) &&
            sameStamp(stamp, stampAfter)) {
          auto entry = std::make_shared<OrbTemplateCacheEntry>();
          entry->width = templW;
          entry->height = templH;
          entry->keypoints = kpTempl;
          entry->descriptors = descTempl.clone();
          orbTemplateCache().put(key, std::move(entry));
        }
      }
    }
    log.mark("detect_template",
             "keypoints=" + std::to_string(kpTempl.size()) + cacheDetail);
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
        {(float)templW, 0.f},
        {(float)templW, (float)templH},
        {0.f, (float)templH}};
    std::vector<cv::Point2f> mapped;
    cv::perspectiveTransform(corners, mapped, H);
    cv::Point2f center(0, 0);
    for (const auto& p : mapped) center += p;
    center *= 0.25f;
    double angleDeg = std::atan2(mapped[1].y - mapped[0].y,
                                 mapped[1].x - mapped[0].x) * 180.0 / CV_PI;
    double scaleX = templW > 0 ? std::hypot(mapped[1].x - mapped[0].x, mapped[1].y - mapped[0].y) / (double)templW : 1.0;
    double scaleY = templH > 0 ? std::hypot(mapped[3].x - mapped[0].x, mapped[3].y - mapped[0].y) / (double)templH : 1.0;
    double scale = 0.5 * (scaleX + scaleY);
    double score = good.empty() ? 0.0 : (double)inliers / (double)good.size();
    log.mark("result", "score=" + std::to_string(score) + " scale=" + std::to_string(scale));

    std::ostringstream os;
    os << "{\"ok\":true"
       << ",\"templateKeypoints\":" << kpTempl.size()
       << ",\"imageKeypoints\":" << kpImage.size()
       << ",\"matches\":" << good.size()
       << ",\"inliers\":" << inliers
       << ",\"score\":" << score
       << ",\"scale\":" << scale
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

// ---------------------------------------------------------------------------
// Gradient-direction shape matching (self-implemented, LINEMOD style)
//
// Method:
//   1. Template: Sobel gradients after a 3x3 Gaussian blur. Pixels whose
//      gradient magnitude reaches gradientThreshold are candidates; the
//      strongest ones are selected with a minimum-distance rule so they
//      scatter over the template instead of clustering on one edge.
//   2. Coarse search: the search image is reduced (pyramid level) and 16
//      orientation response maps are built. Map b holds, per pixel,
//      max(0, cos(phi - theta_b)) quantized to 0..255 (0 where the search
//      gradient is weak), dilated 3x3 (response spreading) to tolerate
//      small displacements. For every (angle, scale) variant the template
//      feature offsets/directions are transformed analytically and the
//      response sum is evaluated at strided center positions. The score
//      is the mean response, 0..1.
//   3. Refinement: around the coarse candidate, at full resolution and
//      without dilation or orientation quantization, position/angle/scale
//      are re-searched on progressively finer grids. The reported score
//      is this exact mean of max(0, cos(direction difference)).
//
// Conventions: x/y are the matched template center in search-image
// pixels. angleDeg is positive clockwise in image coordinates
// (atan2(dy, dx) convention, same as orbMatch). scale is the template
// size multiplier in the search image. The response is polarity
// sensitive: a contrast-inverted object does not match.
// ---------------------------------------------------------------------------

struct ShapeOptionsNative {
  double angleStartDeg;
  double angleEndDeg;
  double angleStepDeg;
  double scaleMin;
  double scaleMax;
  double scaleStep;
  double scoreThreshold;
  double gradientThreshold;
  int maxFeatures;
  std::string cacheKey;
};

struct TemplateFeature {
  double dx;  // offset from template center, template pixels
  double dy;
  float ux;  // unit gradient direction
  float uy;
  float magnitude;  // normalized gradient magnitude (Sobel magnitude / 4)
};

struct TransformedFeature {
  int dx;
  int dy;
  int bin;  // orientation bin 0..kOrientationBins-1
  float ox;  // unit gradient direction after rotation
  float oy;
};

struct ShapeCandidate {
  double score = -1.0;
  double x = 0.0;  // template center in search-image pixels
  double y = 0.0;
  double angleDeg = 0.0;
  double scale = 1.0;
  bool found = false;
};

constexpr int kOrientationBins = 16;
constexpr int kMinTemplateFeatures = 8;
constexpr int kMaxVariants = 720;
constexpr double kSearchGradientFactor = 0.5;  // search side threshold ratio
constexpr double kCoarseLongSide = 800.0;
constexpr double kCoarseMaxPixels = 1200000.0;  // bounds response-map memory
// Upper bound on coarse response lookups (positions x variants x
// features, before partial-sum pruning). The center stride grows to
// stay near it; refinement then covers the larger stride.
constexpr double kCoarseLookupBudget = 400000000.0;
constexpr double kDegToRad = CV_PI / 180.0;

std::string num(double v, int precision = 3) {
  std::ostringstream os;
  os << std::fixed << std::setprecision(precision) << v;
  return os.str();
}

// Grid values from start, stepping by step, not exceeding end. A full
// 360-degree angle range excludes the duplicated endpoint.
std::vector<double> gridValues(double start, double end, double step,
                               bool isAngle) {
  std::vector<double> values;
  if (isAngle && end - start >= 360.0 - 1e-9) {
    int count = std::max(1, (int)std::floor(360.0 / step));
    for (int i = 0; i < count; i++) values.push_back(start + i * step);
    return values;
  }
  int count = (int)std::floor((end - start) / step + 1e-9) + 1;
  for (int i = 0; i < count; i++) values.push_back(start + i * step);
  return values;
}

std::string validateShapeOptions(const ShapeOptionsNative& o,
                                 std::vector<double>& angles,
                                 std::vector<double>& scales) {
  const double fields[] = {o.angleStartDeg, o.angleEndDeg, o.angleStepDeg,
                           o.scaleMin,      o.scaleMax,    o.scaleStep,
                           o.scoreThreshold, o.gradientThreshold};
  for (double v : fields)
    if (!std::isfinite(v)) return "shape options must be finite numbers";
  if (o.angleStepDeg <= 0) return "angleStepDeg must be > 0";
  if (o.angleEndDeg < o.angleStartDeg)
    return "angleEndDeg must be >= angleStartDeg";
  if (o.angleEndDeg - o.angleStartDeg > 360.0)
    return "angle range must be <= 360 degrees";
  if (o.scaleMin < 0.05 || o.scaleMax > 8.0 || o.scaleMax < o.scaleMin)
    return "scale range must satisfy 0.05 <= scaleMin <= scaleMax <= 8";
  if (o.scaleStep <= 0) return "scaleStep must be > 0";
  if (o.scoreThreshold < 0.0 || o.scoreThreshold > 1.0)
    return "scoreThreshold must be within 0..1";
  if (o.gradientThreshold <= 0.0 || o.gradientThreshold > 255.0)
    return "gradientThreshold must be within (0, 255]";
  if (o.maxFeatures < kMinTemplateFeatures || o.maxFeatures > 1024)
    return "maxFeatures must be within 8..1024";
  angles = gridValues(o.angleStartDeg, o.angleEndDeg, o.angleStepDeg, true);
  scales = gridValues(o.scaleMin, o.scaleMax, o.scaleStep, false);
  long long variants = (long long)angles.size() * (long long)scales.size();
  if (variants > kMaxVariants)
    return "too many angle/scale variants: " + std::to_string(variants) +
           " > " + std::to_string(kMaxVariants) +
           " (narrow the range or increase the step)";
  return "";
}

void computeGradients(const cv::Mat& gray, cv::Mat& gx, cv::Mat& gy) {
  cv::Mat blurred;
  cv::GaussianBlur(gray, blurred, cv::Size(3, 3), 0);
  cv::Sobel(blurred, gx, CV_32F, 1, 0, 3);
  cv::Sobel(blurred, gy, CV_32F, 0, 1, 3);
}

struct EdgeCandidate {
  int x;
  int y;
  float magnitude;  // Sobel magnitude / 4
  float ux;
  float uy;
};

// Select scattered strong-gradient template points. Returns false with an
// error message when the template has too few usable edge points.
bool extractTemplateFeatures(const cv::Mat& templ,
                             const ShapeOptionsNative& options,
                             std::vector<TemplateFeature>& out,
                             std::string& detail, std::string& error) {
  cv::Mat gx, gy;
  computeGradients(templ, gx, gy);
  const double thresholdRaw = 4.0 * options.gradientThreshold;
  std::vector<EdgeCandidate> candidates;
  for (int y = 2; y < templ.rows - 2; y++) {
    const float* gxRow = gx.ptr<float>(y);
    const float* gyRow = gy.ptr<float>(y);
    for (int x = 2; x < templ.cols - 2; x++) {
      double vx = gxRow[x];
      double vy = gyRow[x];
      double magRaw = std::sqrt(vx * vx + vy * vy);
      if (magRaw >= thresholdRaw) {
        candidates.push_back({x, y, (float)(magRaw / 4.0),
                              (float)(vx / magRaw), (float)(vy / magRaw)});
      }
    }
  }
  std::sort(candidates.begin(), candidates.end(),
            [](const EdgeCandidate& a, const EdgeCandidate& b) {
              return a.magnitude > b.magnitude;
            });

  std::vector<int> selected;
  std::vector<char> taken(candidates.size(), 0);
  // Greedy strongest-first selection rejecting points closer than
  // minDist to an already selected point (grid-accelerated).
  auto selectPass = [&](double minDist) {
    int cell = std::max(1, (int)std::ceil(minDist));
    int gridW = (templ.cols + cell - 1) / cell;
    int gridH = (templ.rows + cell - 1) / cell;
    std::vector<std::vector<int>> grid((size_t)gridW * gridH);
    for (int idx : selected)
      grid[(size_t)(candidates[idx].y / cell) * gridW +
           candidates[idx].x / cell]
          .push_back(idx);
    double minDist2 = minDist * minDist;
    for (size_t i = 0; i < candidates.size(); i++) {
      if (taken[i]) continue;
      if ((int)selected.size() >= options.maxFeatures) break;
      const EdgeCandidate& c = candidates[i];
      int cellX = c.x / cell;
      int cellY = c.y / cell;
      bool blocked = false;
      for (int gyCell = std::max(0, cellY - 1);
           gyCell <= std::min(gridH - 1, cellY + 1) && !blocked; gyCell++) {
        for (int gxCell = std::max(0, cellX - 1);
             gxCell <= std::min(gridW - 1, cellX + 1) && !blocked; gxCell++) {
          for (int idx : grid[(size_t)gyCell * gridW + gxCell]) {
            double dx = c.x - candidates[idx].x;
            double dy = c.y - candidates[idx].y;
            if (dx * dx + dy * dy < minDist2) {
              blocked = true;
              break;
            }
          }
        }
      }
      if (!blocked) {
        selected.push_back((int)i);
        taken[i] = 1;
        grid[(size_t)cellY * gridW + cellX].push_back((int)i);
      }
    }
  };

  double minDist1 = std::max(
      2.0, std::sqrt((double)templ.cols * templ.rows / options.maxFeatures) *
               0.5);
  selectPass(minDist1);
  if ((int)selected.size() < options.maxFeatures)
    selectPass(std::max(2.0, minDist1 / 3.0));
  if ((int)selected.size() < kMinTemplateFeatures) selectPass(1.0);

  // Strongest first: the coarse/refine evaluators prune on partial sums,
  // which works best when likely-present edges are evaluated early.
  std::sort(selected.begin(), selected.end(), [&](int a, int b) {
    return candidates[a].magnitude > candidates[b].magnitude;
  });

  detail = "candidates=" + std::to_string(candidates.size()) +
           " selected=" + std::to_string(selected.size()) +
           " gradientThreshold=" + num(options.gradientThreshold, 1) +
           " minDist=" + num(minDist1, 1);
  if ((int)selected.size() < kMinTemplateFeatures) {
    error = "not enough template edge features: selected=" +
            std::to_string(selected.size()) + " candidates=" +
            std::to_string(candidates.size()) +
            " (lower gradientThreshold or use a template with more edges)";
    return false;
  }
  double centerX = (templ.cols - 1) / 2.0;
  double centerY = (templ.rows - 1) / 2.0;
  out.reserve(selected.size());
  for (int idx : selected) {
    const EdgeCandidate& c = candidates[idx];
    out.push_back({c.x - centerX, c.y - centerY, c.ux, c.uy, c.magnitude});
  }
  return true;
}

// Rotate/scale template features analytically for one variant. Coincident
// points (same rounded offset and orientation bin, common at coarse
// pyramid levels) are deduplicated, keeping the strongest.
std::vector<TransformedFeature> transformFeatures(
    const std::vector<TemplateFeature>& base, double angleDeg,
    double scaleEff) {
  double rad = angleDeg * kDegToRad;
  double c = std::cos(rad);
  double s = std::sin(rad);
  std::vector<TransformedFeature> out;
  out.reserve(base.size());
  for (const TemplateFeature& f : base) {
    TransformedFeature t;
    t.dx = (int)std::lround(scaleEff * (f.dx * c - f.dy * s));
    t.dy = (int)std::lround(scaleEff * (f.dx * s + f.dy * c));
    t.ox = (float)(f.ux * c - f.uy * s);
    t.oy = (float)(f.ux * s + f.uy * c);
    int bin = (int)std::lround(std::atan2(t.oy, t.ox) /
                               (2.0 * CV_PI / kOrientationBins));
    bin %= kOrientationBins;
    if (bin < 0) bin += kOrientationBins;
    t.bin = bin;
    bool duplicate = false;
    for (const TransformedFeature& e : out) {
      if (e.dx == t.dx && e.dy == t.dy && e.bin == t.bin) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) out.push_back(t);
  }
  return out;
}

void variantHalfExtents(int templW, int templH, double angleDeg,
                        double scaleEff, int& hx, int& hy) {
  double rad = angleDeg * kDegToRad;
  double c = std::fabs(std::cos(rad));
  double s = std::fabs(std::sin(rad));
  hx = (int)std::ceil(scaleEff * (templW * 0.5 * c + templH * 0.5 * s));
  hy = (int)std::ceil(scaleEff * (templW * 0.5 * s + templH * 0.5 * c));
}

struct ResponseMaps {
  int width = 0;
  int height = 0;
  std::vector<cv::Mat> bins;  // kOrientationBins maps, CV_8U, 0..255
  long long edgePixels = 0;
};

ResponseMaps buildResponseMaps(const cv::Mat& gray,
                               double gradientThreshold) {
  ResponseMaps maps;
  maps.width = gray.cols;
  maps.height = gray.rows;
  cv::Mat gx, gy;
  computeGradients(gray, gx, gy);
  for (int b = 0; b < kOrientationBins; b++)
    maps.bins.push_back(cv::Mat::zeros(gray.rows, gray.cols, CV_8U));
  double binCos[kOrientationBins];
  double binSin[kOrientationBins];
  for (int b = 0; b < kOrientationBins; b++) {
    double theta = 2.0 * CV_PI * b / kOrientationBins;
    binCos[b] = std::cos(theta);
    binSin[b] = std::sin(theta);
  }
  const double thresholdRaw =
      4.0 * gradientThreshold * kSearchGradientFactor;
  std::vector<unsigned char*> rows(kOrientationBins);
  for (int y = 0; y < gray.rows; y++) {
    const float* gxRow = gx.ptr<float>(y);
    const float* gyRow = gy.ptr<float>(y);
    for (int b = 0; b < kOrientationBins; b++)
      rows[b] = maps.bins[b].ptr<unsigned char>(y);
    for (int x = 0; x < gray.cols; x++) {
      double vx = gxRow[x];
      double vy = gyRow[x];
      double magRaw = std::sqrt(vx * vx + vy * vy);
      if (magRaw < thresholdRaw) continue;
      maps.edgePixels++;
      double ux = vx / magRaw;
      double uy = vy / magRaw;
      for (int b = 0; b < kOrientationBins; b++) {
        double dot = ux * binCos[b] + uy * binSin[b];
        if (dot > 0)
          rows[b][x] = (unsigned char)std::lround(255.0 * std::min(1.0, dot));
      }
    }
  }
  // Response spreading: tolerate displacement of about one coarse pixel.
  cv::Mat kernel =
      cv::getStructuringElement(cv::MORPH_RECT, cv::Size(3, 3));
  for (int b = 0; b < kOrientationBins; b++)
    cv::dilate(maps.bins[b], maps.bins[b], kernel);
  return maps;
}

struct CoarseStats {
  int variants = 0;
  int skippedVariants = 0;
  int stride = 1;
  long long positions = 0;
  long long lookups = 0;
  double estimatedLookups = 0.0;
  bool overBudget = false;
};

// Sliding-window response sum over strided centers. The template must fit
// fully inside the coarse image; centers are restricted accordingly, so
// the inner loop needs no bounds checks. best.x/y are coarse-image
// coordinates here; the caller maps them back to full resolution.
bool coarseSearch(const ResponseMaps& maps,
                  const std::vector<TemplateFeature>& base, int templW,
                  int templH, double coarseScale,
                  const std::vector<double>& angles,
                  const std::vector<double>& scales, ShapeCandidate& best,
                  CoarseStats& stats) {
  double approxW = std::max(
      0.0, maps.width - coarseScale * scales.front() * templW);
  double approxH = std::max(
      0.0, maps.height - coarseScale * scales.front() * templH);
  double approxPositions = approxW * approxH;
  double workPerPosition =
      (double)angles.size() * scales.size() * base.size();
  stats.stride = 1;
  while (approxPositions / ((double)stats.stride * stats.stride) *
                 workPerPosition >
             kCoarseLookupBudget &&
         stats.stride < 16)
    stats.stride++;
  stats.estimatedLookups = approxPositions /
                           ((double)stats.stride * stats.stride) *
                           workPerPosition;
  if (stats.estimatedLookups > 4.0 * kCoarseLookupBudget) {
    stats.overBudget = true;
    return false;
  }

  std::vector<const unsigned char*> binData(kOrientationBins);
  for (int b = 0; b < kOrientationBins; b++) binData[b] = maps.bins[b].data;

  best.score = -1.0;
  best.found = false;
  for (double scale : scales) {
    for (double angle : angles) {
      std::vector<TransformedFeature> features =
          transformFeatures(base, angle, coarseScale * scale);
      int hx, hy;
      variantHalfExtents(templW, templH, angle, coarseScale * scale, hx, hy);
      int xMin = hx;
      int xMax = maps.width - 1 - hx;
      int yMin = hy;
      int yMax = maps.height - 1 - hy;
      if ((int)features.size() < kMinTemplateFeatures || xMin > xMax ||
          yMin > yMax) {
        stats.skippedVariants++;
        continue;
      }
      stats.variants++;
      const int n = (int)features.size();
      std::vector<int> offsets(n);
      std::vector<const unsigned char*> featureBin(n);
      for (int i = 0; i < n; i++) {
        offsets[i] = features[i].dy * maps.width + features[i].dx;
        featureBin[i] = binData[features[i].bin];
      }
      double pruneLimit = best.score * 255.0 * n;
      for (int cy = yMin; cy <= yMax; cy += stats.stride) {
        for (int cx = xMin; cx <= xMax; cx += stats.stride) {
          stats.positions++;
          int centerIdx = cy * maps.width + cx;
          int sum = 0;
          bool pruned = false;
          for (int start = 0; start < n; start += 16) {
            int end = std::min(start + 16, n);
            for (int i = start; i < end; i++)
              sum += featureBin[i][centerIdx + offsets[i]];
            if (end < n &&
                (double)sum + (n - end) * 255.0 <= pruneLimit) {
              stats.lookups += end;
              pruned = true;
              break;
            }
          }
          if (pruned) continue;
          stats.lookups += n;
          double score = sum / (255.0 * n);
          if (score > best.score) {
            best.score = score;
            best.x = cx;
            best.y = cy;
            best.angleDeg = angle;
            best.scale = scale;
            best.found = true;
            pruneLimit = best.score * 255.0 * n;
          }
        }
      }
    }
  }
  return best.found;
}

struct RefineStats {
  int variants = 0;
  long long positions = 0;
  long long lookups = 0;
  bool angleBoundary = false;
  bool scaleBoundary = false;
  bool positionBoundary = false;
};

// One refinement round at full resolution: exact (unquantized, undilated)
// response computed from Sobel gradients of the blurred crop on demand,
// so no full-resolution response maps are materialized. Angle/scale stay
// within the user-specified ranges. Samples outside the crop/image count
// as response 0.
bool refineRound(const cv::Mat& blurredCrop, int cropOriginX,
                 int cropOriginY, const std::vector<TemplateFeature>& base,
                 const ShapeOptionsNative& options,
                 const ShapeCandidate& start, int radius, int posStride,
                 double angleStep, double scaleStep, ShapeCandidate& best,
                 RefineStats& stats) {
  std::vector<const unsigned char*> rows(blurredCrop.rows);
  for (int y = 0; y < blurredCrop.rows; y++)
    rows[y] = blurredCrop.ptr<unsigned char>(y);
  const double thresholdRaw =
      4.0 * options.gradientThreshold * kSearchGradientFactor;
  const int startX = (int)std::lround(start.x);
  const int startY = (int)std::lround(start.y);

  best.score = -1.0;
  best.found = false;
  for (int kAngle = -5; kAngle <= 5; kAngle++) {
    double angle = start.angleDeg + kAngle * angleStep;
    if (angle < options.angleStartDeg - 1e-9 ||
        angle > options.angleEndDeg + 1e-9)
      continue;
    angle = std::min(options.angleEndDeg,
                     std::max(options.angleStartDeg, angle));
    for (int kScale = -5; kScale <= 5; kScale++) {
      double scale = start.scale + kScale * scaleStep;
      if (scale < options.scaleMin - 1e-9 ||
          scale > options.scaleMax + 1e-9)
        continue;
      scale = std::min(options.scaleMax, std::max(options.scaleMin, scale));
      std::vector<TransformedFeature> features =
          transformFeatures(base, angle, scale);
      if ((int)features.size() < kMinTemplateFeatures) continue;
      stats.variants++;
      const int n = (int)features.size();
      double pruneLimit = best.score * n;
      for (int cy = startY - radius; cy <= startY + radius;
           cy += posStride) {
        for (int cx = startX - radius; cx <= startX + radius;
             cx += posStride) {
          stats.positions++;
          double sum = 0.0;
          bool pruned = false;
          for (int chunk = 0; chunk < n; chunk += 16) {
            int end = std::min(chunk + 16, n);
            for (int i = chunk; i < end; i++) {
              int px = cx + features[i].dx - cropOriginX;
              int py = cy + features[i].dy - cropOriginY;
              if (px < 1 || py < 1 || px >= blurredCrop.cols - 1 ||
                  py >= blurredCrop.rows - 1)
                continue;
              const unsigned char* r0 = rows[py - 1];
              const unsigned char* r1 = rows[py];
              const unsigned char* r2 = rows[py + 1];
              int gxVal = (r0[px + 1] + 2 * r1[px + 1] + r2[px + 1]) -
                          (r0[px - 1] + 2 * r1[px - 1] + r2[px - 1]);
              int gyVal = (r2[px - 1] + 2 * r2[px] + r2[px + 1]) -
                          (r0[px - 1] + 2 * r0[px] + r0[px + 1]);
              double magRaw =
                  std::sqrt((double)gxVal * gxVal + (double)gyVal * gyVal);
              if (magRaw < thresholdRaw) continue;
              double dot =
                  (gxVal * features[i].ox + gyVal * features[i].oy) / magRaw;
              if (dot > 0) sum += dot;
            }
            if (end < n && sum + (n - end) <= pruneLimit) {
              stats.lookups += end;
              pruned = true;
              break;
            }
          }
          if (pruned) continue;
          stats.lookups += n;
          double score = sum / n;
          if (score > best.score) {
            best.score = score;
            best.x = cx;
            best.y = cy;
            best.angleDeg = angle;
            best.scale = scale;
            best.found = true;
            pruneLimit = best.score * n;
          }
        }
      }
    }
  }
  if (best.found) {
    stats.angleBoundary =
        std::fabs(best.angleDeg - (start.angleDeg - 5 * angleStep)) < 1e-9 ||
        std::fabs(best.angleDeg - (start.angleDeg + 5 * angleStep)) < 1e-9 ||
        std::fabs(best.angleDeg - options.angleStartDeg) < 1e-9 ||
        std::fabs(best.angleDeg - options.angleEndDeg) < 1e-9;
    stats.scaleBoundary =
        std::fabs(best.scale - (start.scale - 5 * scaleStep)) < 1e-9 ||
        std::fabs(best.scale - (start.scale + 5 * scaleStep)) < 1e-9 ||
        std::fabs(best.scale - options.scaleMin) < 1e-9 ||
        std::fabs(best.scale - options.scaleMax) < 1e-9;
    stats.positionBoundary =
        std::fabs(best.x - startX) > radius - posStride ||
        std::fabs(best.y - startY) > radius - posStride;
  }
  return best.found;
}

std::string candidateFieldsJson(const ShapeCandidate& c) {
  std::ostringstream os;
  os << ",\"score\":" << num(c.score, 6) << ",\"x\":" << num(c.x, 2)
     << ",\"y\":" << num(c.y, 2) << ",\"angleDeg\":" << num(c.angleDeg, 3)
     << ",\"scale\":" << num(c.scale, 5);
  return os.str();
}

struct ShapeTemplateCacheEntry {
  int width = 0;
  int height = 0;
  std::vector<TemplateFeature> features;
  // extractTemplateFeatures detail from when the entry was created, so a
  // cache hit reports the same extraction numbers as the original miss.
  std::string detail;
};

TemplateCache<ShapeTemplateCacheEntry>& shapeTemplateCache() {
  static TemplateCache<ShapeTemplateCacheEntry> cache;
  return cache;
}

std::string shapeMatchWithMat(const std::string& templatePath,
                              const cv::Mat& image,
                              const std::string& imageSourceLabel,
                              const ShapeOptionsNative& options,
                              StageLog& log) {
  try {
    std::vector<double> angles, scales;
    std::string validationError =
        validateShapeOptions(options, angles, scales);
    if (!validationError.empty()) {
      log.mark("validate_options", validationError);
      return errorJson(validationError, log);
    }
    log.mark("validate_options",
             "angle=[" + num(options.angleStartDeg, 1) + "," +
                 num(options.angleEndDeg, 1) + "] step=" +
                 num(options.angleStepDeg, 2) + " scale=[" +
                 num(options.scaleMin, 3) + "," + num(options.scaleMax, 3) +
                 "] step=" + num(options.scaleStep, 3) + " variants=" +
                 std::to_string(angles.size() * scales.size()) +
                 " scoreThreshold=" + num(options.scoreThreshold, 2));

    const bool cacheEnabled = !options.cacheKey.empty();
    TemplateFileStamp stamp;
    const bool stampOk =
        cacheEnabled && statTemplateFile(templatePath, stamp);
    const std::string key =
        stampOk ? templateCacheKey("shape", options.cacheKey, stamp) : "";
    std::shared_ptr<const ShapeTemplateCacheEntry> cached =
        stampOk ? shapeTemplateCache().get(key) : nullptr;
    const std::string cacheDetail =
        !cacheEnabled ? " cache=off" : (cached ? " cache=hit" : " cache=miss");

    cv::Mat templ;
    int templW = 0;
    int templH = 0;
    std::vector<TemplateFeature> baseFeatures;
    std::string detail;
    if (cached) {
      // Template decoding and feature extraction are skipped; the cached
      // size and gradient features stand in for them.
      templW = cached->width;
      templH = cached->height;
      baseFeatures = cached->features;
      detail = cached->detail;
    } else {
      templ = cv::imread(templatePath, cv::IMREAD_GRAYSCALE);
      if (templ.empty())
        return errorJson("template decode failed: " + templatePath, log);
      templW = templ.cols;
      templH = templ.rows;
    }
    log.mark("decode_template",
             std::to_string(templW) + "x" + std::to_string(templH) +
                 cacheDetail);

    if (image.empty())
      return errorJson("image empty: " + imageSourceLabel, log);
    log.mark("decode_image",
             std::to_string(image.cols) + "x" + std::to_string(image.rows) +
                 " src=" + imageSourceLabel);

    if (!cached) {
      std::string error;
      bool extracted = extractTemplateFeatures(templ, options, baseFeatures,
                                               detail, error);
      log.mark("extract_template_features", detail + cacheDetail);
      if (!extracted) return errorJson(error, log);
      // Cache only successful extractions, and only if the template file
      // did not change while it was being decoded/extracted.
      if (stampOk) {
        TemplateFileStamp stampAfter;
        if (statTemplateFile(templatePath, stampAfter) &&
            sameStamp(stamp, stampAfter)) {
          auto entry = std::make_shared<ShapeTemplateCacheEntry>();
          entry->width = templW;
          entry->height = templH;
          entry->features = baseFeatures;
          entry->detail = detail;
          shapeTemplateCache().put(key, std::move(entry));
        }
      }
    } else {
      log.mark("extract_template_features", detail + cacheDetail);
    }

    // Pyramid level: long side <= 800, but keep the template short side
    // near 40 px when possible; cap total pixels to bound map memory.
    double scaleBySearch =
        std::min(1.0, kCoarseLongSide / std::max(image.cols, image.rows));
    double scaleByTemplate =
        40.0 / std::min(templW, templH);
    double coarseScale = std::min(
        1.0, std::max(scaleBySearch, std::min(scaleByTemplate, 1.0)));
    double scaleByPixels =
        std::sqrt(kCoarseMaxPixels / ((double)image.cols * image.rows));
    coarseScale = std::min(coarseScale, scaleByPixels);
    cv::Mat coarseImage;
    if (coarseScale < 0.999) {
      cv::resize(image, coarseImage,
                 cv::Size(std::max(1, (int)std::lround(image.cols * coarseScale)),
                          std::max(1, (int)std::lround(image.rows * coarseScale))),
                 0, 0, cv::INTER_AREA);
    } else {
      coarseScale = 1.0;
      coarseImage = image;
    }
    ResponseMaps maps =
        buildResponseMaps(coarseImage, options.gradientThreshold);
    log.mark("build_coarse_response",
             "coarseScale=" + num(coarseScale, 4) + " size=" +
                 std::to_string(coarseImage.cols) + "x" +
                 std::to_string(coarseImage.rows) + " bins=" +
                 std::to_string(kOrientationBins) + " dilate=3x3 edgePixels=" +
                 std::to_string(maps.edgePixels));

    ShapeCandidate candidate;
    CoarseStats coarseStats;
    bool coarseFound =
        coarseSearch(maps, baseFeatures, templW, templH, coarseScale,
                     angles, scales, candidate, coarseStats);
    double scaleX = (double)coarseImage.cols / image.cols;
    double scaleY = (double)coarseImage.rows / image.rows;
    if (coarseFound) {
      candidate.x = (candidate.x + 0.5) / scaleX - 0.5;
      candidate.y = (candidate.y + 0.5) / scaleY - 0.5;
    }
    log.mark("coarse_search",
             "stride=" + std::to_string(coarseStats.stride) + " variants=" +
                 std::to_string(coarseStats.variants) + " skipped=" +
                 std::to_string(coarseStats.skippedVariants) + " positions=" +
                 std::to_string(coarseStats.positions) + " lookups=" +
                 std::to_string(coarseStats.lookups) + " estimatedLookups=" +
                 num(coarseStats.estimatedLookups / 1e6, 1) + "M bestScore=" +
                 num(candidate.score, 4) + " angle=" +
                 num(candidate.angleDeg, 2) + " scale=" +
                 num(candidate.scale, 3) + " center=(" + num(candidate.x, 1) +
                 "," + num(candidate.y, 1) + ")");
    if (coarseStats.overBudget)
      return errorJson(
          "estimated coarse search too large: lookups~" +
              num(coarseStats.estimatedLookups / 1e6, 0) +
              "M (narrow the angle/scale range, increase the step, or "
              "reduce maxFeatures)",
          log);
    if (!coarseFound)
      return errorJson(
          "no coarse candidate: template does not fit in the image at any "
          "angle/scale in range, or too few features survive the pyramid "
          "level (skipped variants=" +
              std::to_string(coarseStats.skippedVariants) + ")",
          log);
    // Free the response maps before refinement allocates its crop.
    maps.bins.clear();
    maps.bins.shrink_to_fit();

    int radius = (int)std::ceil((coarseStats.stride * 0.5 + 1.5) /
                                coarseScale) +
                 2;
    radius = std::min(48, std::max(3, radius));
    int posStride = std::max(1, (radius + 11) / 12);
    double halfDiagonal =
        0.5 * std::sqrt((double)templW * templW +
                        (double)templH * templH) *
        options.scaleMax;
    double cropExtent = radius + halfDiagonal + 19.0;
    int cropX0 = std::max(0, (int)std::floor(candidate.x - cropExtent));
    int cropY0 = std::max(0, (int)std::floor(candidate.y - cropExtent));
    int cropX1 =
        std::min(image.cols, (int)std::ceil(candidate.x + cropExtent));
    int cropY1 =
        std::min(image.rows, (int)std::ceil(candidate.y + cropExtent));
    cv::Mat blurredCrop;
    cv::GaussianBlur(
        image(cv::Rect(cropX0, cropY0, cropX1 - cropX0, cropY1 - cropY0)),
        blurredCrop, cv::Size(3, 3), 0);

    double prevAngleStep = options.angleStepDeg;
    double prevScaleStep = options.scaleStep;
    for (int round = 1; round <= 5; round++) {
      double angleStep = prevAngleStep / 5.0;
      double scaleStep = prevScaleStep / 5.0;
      ShapeCandidate refined;
      RefineStats stats;
      bool ok = refineRound(blurredCrop, cropX0, cropY0, baseFeatures,
                            options, candidate, radius, posStride, angleStep,
                            scaleStep, refined, stats);
      log.mark("refine_" + std::to_string(round),
               "radius=" + std::to_string(radius) + " posStride=" +
                   std::to_string(posStride) + " angleStep=" +
                   num(angleStep, 3) + " scaleStep=" + num(scaleStep, 4) +
                   " variants=" + std::to_string(stats.variants) +
                   " positions=" + std::to_string(stats.positions) +
                   " lookups=" + std::to_string(stats.lookups) +
                   " bestScore=" + num(refined.score, 4) + " angle=" +
                   num(refined.angleDeg, 2) + " scale=" +
                   num(refined.scale, 4) + " center=(" + num(refined.x, 1) +
                   "," + num(refined.y, 1) + ")" +
                   (stats.angleBoundary ? " angleBoundary=1" : "") +
                   (stats.scaleBoundary ? " scaleBoundary=1" : "") +
                   (stats.positionBoundary ? " positionBoundary=1" : ""));
      if (!ok)
        return errorJson("refinement found no candidate", log);
      candidate = refined;
      prevAngleStep = angleStep;
      prevScaleStep = scaleStep;
      radius = posStride + 2;
      posStride = 1;
      if (angleStep <= 0.5 && scaleStep <= 0.005) break;
    }

    log.mark("result",
             "score=" + num(candidate.score, 4) + " x=" + num(candidate.x, 1) +
                 " y=" + num(candidate.y, 1) + " angleDeg=" +
                 num(candidate.angleDeg, 2) + " scale=" +
                 num(candidate.scale, 4) + " scoreThreshold=" +
                 num(options.scoreThreshold, 2));
    if (candidate.score < options.scoreThreshold) {
      std::string message = "score below threshold: " +
                            num(candidate.score, 4) + " < " +
                            num(options.scoreThreshold, 4);
      LOGE("error=%s", message.c_str());
      std::ostringstream os;
      os << "{\"ok\":false,\"error\":\"" << jsonEscape(message) << "\""
         << candidateFieldsJson(candidate)
         << ",\"stages\":" << log.toJson() << "}";
      return os.str();
    }
    std::ostringstream os;
    os << "{\"ok\":true" << candidateFieldsJson(candidate)
       << ",\"stages\":" << log.toJson() << "}";
    return os.str();
  } catch (const cv::Exception& e) {
    log.mark("exception");
    return errorJson(std::string("OpenCV exception: ") + e.what(), log);
  } catch (const std::exception& e) {
    log.mark("exception");
    return errorJson(std::string("exception: ") + e.what(), log);
  }
}

std::string orbMatchImpl(const std::string& templatePath,
                         const std::string& imagePath,
                         int nfeatures,
                         double ratioThreshold,
                         double ransacThreshold,
                         const std::string& cacheKey) {
  StageLog log;
  cv::Mat image = cv::imread(imagePath, cv::IMREAD_GRAYSCALE);
  if (image.empty()) return errorJson("image decode failed: " + imagePath, log);
  return orbMatchWithMat(templatePath, image, "file", nfeatures, ratioThreshold,
                         ransacThreshold, cacheKey, log);
}

std::string shapeMatchImpl(const std::string& templatePath,
                           const std::string& imagePath,
                           const ShapeOptionsNative& options) {
  StageLog log;
  cv::Mat image = cv::imread(imagePath, cv::IMREAD_GRAYSCALE);
  if (image.empty()) return errorJson("image decode failed: " + imagePath, log);
  return shapeMatchWithMat(templatePath, image, "file", options, log);
}

static std::string normalizeOrientationImpl(
    const std::string& srcPath, const std::string& dstPath,
    int rotationDeg, bool flipHorizontal) {
  cv::Mat img = cv::imread(srcPath, cv::IMREAD_UNCHANGED | cv::IMREAD_IGNORE_ORIENTATION);
  if (img.empty()) {
    return "{\"ok\":false,\"error\":\"cv::imread failed\"}";
  }
  if (rotationDeg == 90) {
    cv::rotate(img, img, cv::ROTATE_90_CLOCKWISE);
  } else if (rotationDeg == 180) {
    cv::rotate(img, img, cv::ROTATE_180);
  } else if (rotationDeg == 270) {
    cv::rotate(img, img, cv::ROTATE_90_COUNTERCLOCKWISE);
  }
  if (flipHorizontal) {
    cv::flip(img, img, 1);
  }
  std::vector<int> params;
  std::string lower = dstPath;
  std::transform(lower.begin(), lower.end(), lower.begin(),
                 [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  if (lower.size() >= 4 && lower.compare(lower.size() - 4, 4, ".png") == 0) {
    params = {cv::IMWRITE_PNG_COMPRESSION, 3};
  } else {
    params = {cv::IMWRITE_JPEG_QUALITY, 92};
  }
  if (!cv::imwrite(dstPath, img, params)) {
    return "{\"ok\":false,\"error\":\"cv::imwrite failed\"}";
  }
  std::ostringstream oss;
  oss << "{\"ok\":true,\"width\":" << img.cols << ",\"height\":" << img.rows << "}";
  return oss.str();
}

}  // namespace

extern "C" {

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativeNormalizeOrientation(
    JNIEnv* env, jobject, jstring srcPath, jstring dstPath,
    jint rotationDeg, jboolean flipHorizontal) {
  return stdToJstring(env, normalizeOrientationImpl(
      jstringToStd(env, srcPath), jstringToStd(env, dstPath),
      rotationDeg, flipHorizontal == JNI_TRUE));
}

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativePing(JNIEnv* env, jobject) {
  return stdToJstring(env, pingImpl());
}

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativeOrbMatch(
    JNIEnv* env, jobject, jstring templatePath, jstring imagePath,
    jint nfeatures, jdouble ratioThreshold, jdouble ransacThreshold,
    jstring cacheKey) {
  return stdToJstring(env, orbMatchImpl(jstringToStd(env, templatePath),
                                        jstringToStd(env, imagePath),
                                        nfeatures, ratioThreshold,
                                        ransacThreshold,
                                        jstringToStd(env, cacheKey)));
}

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativeShapeMatch(
    JNIEnv* env, jobject, jstring templatePath, jstring imagePath,
    jdouble angleStartDeg, jdouble angleEndDeg, jdouble angleStepDeg,
    jdouble scaleMin, jdouble scaleMax, jdouble scaleStep,
    jdouble scoreThreshold, jdouble gradientThreshold, jint maxFeatures,
    jstring cacheKey) {
  ShapeOptionsNative options{angleStartDeg, angleEndDeg, angleStepDeg,
                             scaleMin,      scaleMax,    scaleStep,
                             scoreThreshold, gradientThreshold, maxFeatures,
                             jstringToStd(env, cacheKey)};
  return stdToJstring(env, shapeMatchImpl(jstringToStd(env, templatePath),
                                          jstringToStd(env, imagePath),
                                          options));
}

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativeOrbMatchBuffer(
    JNIEnv* env, jobject, jstring templatePath, jbyteArray grayBytes,
    jint width, jint height, jint nfeatures, jdouble ratioThreshold,
    jdouble ransacThreshold, jstring cacheKey) {
  StageLog log;
  if (!grayBytes || width <= 0 || height <= 0) {
    return stdToJstring(env, errorJson("invalid gray buffer dimensions", log));
  }
  const jlong expected = static_cast<jlong>(width) * static_cast<jlong>(height);
  const jsize len = env->GetArrayLength(grayBytes);
  if (len < expected) {
    return stdToJstring(env, errorJson("gray buffer too small", log));
  }
  jboolean isCopy = JNI_FALSE;
  jbyte* bytes = env->GetByteArrayElements(grayBytes, &isCopy);
  if (!bytes) {
    return stdToJstring(env, errorJson("failed to pin gray buffer", log));
  }
  cv::Mat image(height, width, CV_8UC1, bytes);
  std::string result = orbMatchWithMat(
      jstringToStd(env, templatePath), image, "buffer", nfeatures,
      ratioThreshold, ransacThreshold, jstringToStd(env, cacheKey), log);
  env->ReleaseByteArrayElements(grayBytes, bytes, JNI_ABORT);
  return stdToJstring(env, result);
}

JNIEXPORT jstring JNICALL
Java_expo_modules_hgpvision_HgpVisionModule_nativeShapeMatchBuffer(
    JNIEnv* env, jobject, jstring templatePath, jbyteArray grayBytes,
    jint width, jint height, jdouble angleStartDeg, jdouble angleEndDeg,
    jdouble angleStepDeg, jdouble scaleMin, jdouble scaleMax,
    jdouble scaleStep, jdouble scoreThreshold, jdouble gradientThreshold,
    jint maxFeatures, jstring cacheKey) {
  StageLog log;
  if (!grayBytes || width <= 0 || height <= 0) {
    return stdToJstring(env, errorJson("invalid gray buffer dimensions", log));
  }
  const jlong expected = static_cast<jlong>(width) * static_cast<jlong>(height);
  const jsize len = env->GetArrayLength(grayBytes);
  if (len < expected) {
    return stdToJstring(env, errorJson("gray buffer too small", log));
  }
  jboolean isCopy = JNI_FALSE;
  jbyte* bytes = env->GetByteArrayElements(grayBytes, &isCopy);
  if (!bytes) {
    return stdToJstring(env, errorJson("failed to pin gray buffer", log));
  }
  cv::Mat image(height, width, CV_8UC1, bytes);
  ShapeOptionsNative options{angleStartDeg, angleEndDeg, angleStepDeg,
                             scaleMin,      scaleMax,    scaleStep,
                             scoreThreshold, gradientThreshold, maxFeatures,
                             jstringToStd(env, cacheKey)};
  std::string result = shapeMatchWithMat(
      jstringToStd(env, templatePath), image, "buffer", options, log);
  env->ReleaseByteArrayElements(grayBytes, bytes, JNI_ABORT);
  return stdToJstring(env, result);
}

}  // extern "C"

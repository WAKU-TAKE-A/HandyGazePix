# hgp-vision

HandyGazePix の自前ネイティブモジュール。fast-opencv が公開していない
マッチング系（ORB特徴点マッチング、勾配方向の形状マッチング）を
JS から呼べるようにする。アルゴリズムは既存ライブラリを使い、
自前で書くのは橋渡し（Kotlin / JNI / C++）だけ。

## 構成

- `src/index.ts` — JS API と型
- `android/src/main/java/expo/modules/hgpvision/HgpVisionModule.kt` — Expo モジュール定義、JNI 宣言
- `android/src/main/cpp/hgpvision.cpp` — C++ 本体（OpenCV 4.12.0、fast-opencv と同版）
- `android/src/main/cpp/CMakeLists.txt` — prefab 経由で `OpenCV::opencv_java4` をリンク

## API

- `ping(): Promise<PingResult>` — モジュール読込と OpenCV バージョン確認
- `orbMatch(templatePath, imagePath, options?): Promise<OrbResult>`
  ORB + BFMatcher(NORM_HAMMING) + knnMatch ratio test + findHomography(RANSAC)。
  戻り値: keypoints 数、matches、inliers、score（inliers/matches）、
  テンプレート四隅の変換後座標、中心、角度
- `shapeMatch(templatePath, imagePath, options?): Promise<ShapeResult>`
  現在は未実装スタブ（`{ok:false, error, stages}` を返す）

## ログ形式

全 API が `stages: {stage, ms, detail?}[]` を必ず返す。失敗時も
例外で投げず `{ok:false, error, stages}` で返すので、どの段階まで
進んで何件処理したかがアプリログだけで切り分けできる。
同じ内容を logcat（タグ `HgpVision`）にも出す。
画像規模のデータは JS に渡さず、測定値と段階ログだけを返す。

ORB の段階: `decode_template` / `decode_image` / `detect_template` /
`detect_image` / `match` / `homography` / `result`（detail に件数）。

## 形状マッチング組み込み方針（次段階）

- ライブラリ: meiqua/shape_based_matching（BSD-2-Clause）。
  HALCON 形状マッチング／LINEMOD 系の勾配方向量子化方式
- 取得元: https://github.com/meiqua/shape_based_matching
  （URL は取得時に確認すること）
- 配置: `android/src/main/cpp/shape_based_matching/` に
  `line2Dup.cpp` / `line2Dup.h` と `MIPP/`（SIMD、ARM NEON 対応）を置き、
  CMakeLists にソース追加。ライセンス表記（BSD-2-Clause）を同フォルダに保持
- OpenCV 依存: 同じ prefab OpenCV 4.12.0 を使う
- API: テンプレート学習（回転・スケール範囲）→ 照合。
  学習結果の保存形式は組み込み時に決める

## 未検証事項

- EAS ビルドで CMake / prefab リンクが通るか（ローカルでは未コンパイル）
- 実機でのモジュール読込（`System.loadLibrary`）と ORB 実行、所要時間
- ABI: arm64-v8a / armeabi-v7a / x86_64 を指定。APK サイズ増分は未測定
- fast-opencv と同一 OpenCV 版（4.12.0）に揃えてあるが、
  重複リンクや .so 競合が起きないかはビルドで確認する

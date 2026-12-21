# hgp-vision

HandyGazePix の自前ネイティブモジュール。fast-opencv が公開していない
マッチング系（ORB特徴点マッチング、勾配方向の形状マッチング）を
JS から呼べるようにする。ORB は OpenCV の実装を使い、形状マッチングは
勾配方向方式（LINEMOD / HALCON 系）を C++ で自前実装している。
画像規模の処理はすべて C++ 内で行い、JS へは測定値と段階ログだけを返す。

## 構成

- `src/index.ts` — JS API と型
- `android/src/main/java/expo/modules/hgpvision/HgpVisionModule.kt` — Expo モジュール定義、JNI 宣言、オプション既定値
- `android/src/main/cpp/hgpvision.cpp` — C++ 本体（OpenCV 4.12.0、fast-opencv と同版）
- `android/src/main/cpp/CMakeLists.txt` — prefab 経由で `OpenCV::opencv_java4` をリンク

## API

- `ping(): Promise<PingResult>` — モジュール読込と OpenCV バージョン確認
- `orbMatch(templatePath, imagePath, options?): Promise<OrbResult>`
  ORB + BFMatcher(NORM_HAMMING) + knnMatch ratio test + findHomography(RANSAC)。
  戻り値: keypoints 数、matches、inliers、score（inliers/matches）、
  テンプレート四隅の変換後座標、中心、角度
- `shapeMatch(templatePath, imagePath, options?): Promise<ShapeResult>`
  勾配方向方式の形状マッチング（下記）。戻り値: `score`（0..1）、
  `x` / `y`（一致したテンプレート中心の探索画像座標、整数ピクセル）、
  `angleDeg`（画像座標系で時計回り正。ORB の角度と同一規約）、
  `scale`（探索画像中でのテンプレートのサイズ倍率）

## 形状マッチング方式

1. **テンプレート特徴点**: 3x3 ガウシアンブラー後に Sobel 勾配を計算し、
   勾配強度が `gradientThreshold` 以上の画素を候補とする。候補を強度順に、
   最小距離条件で散布選択する（1 本のエッジに集中させない）。
   選択点は中心からの相対座標と勾配方向（単位ベクトル）で保持する。
2. **粗探索（ピラミッド）**: 探索画像を縮小し（長辺 800px 目安、ただし
   テンプレート短辺が約 40px を下回らないよう調整、総画素数にも上限あり）、
   勾配方向を 16 分割した応答マップを作る。各マップの値は
   `max(0, cos(探索勾配方向 - 分割方向))`（0..255 に量子化、探索側の
   勾配強度しきい値はテンプレート側の半分）。応答マップは 3x3 で膨張
   （拡散）させ、数ピクセルのずれを許容する。角度・スケールの各組み合わせ
   について特徴点座標・方向を解析的に回転・拡大し、中心位置をストライド
   間隔で走査して応答の平均をスコアとする。部分和による枝刈りあり。
   ストライドは推定参照回数（位置数 × 組み合わせ数 × 特徴点数）が
   約 4 億回に収まるよう自動調整する。
3. **精密化（フル解像度）**: 粗探索の最良候補の周辺で、膨張なし・方向
   量子化なしの厳密な応答 `max(0, cos(方向差))` の平均を、位置・角度・
   スケールの格子を段階的に細かくしながら再探索する（角度刻み 0.5 度
   以下、スケール刻み 0.005 以下まで）。報告する `score` はこの厳密値。
   角度・スケールは指定範囲の外へは出ない。

スコアは特徴点ごとの方向一致度の平均なので、遮蔽やテンプレート内の
無関係な背景エッジの分だけ下がる。テンプレートは対象物に絞って
切り取ること。極性（明暗の向き）に敏感で、コントラスト反転した
対象には一致しない。等方スケールのみで、透視変形には対応しない。
テンプレートは探索画像内に完全に入る位置だけを探索する
（はみ出す位置は対象外）。サブピクセル位置は出さない。

### オプション（ShapeOptions、既定値は Kotlin 側）

| オプション | 既定値 | 意味 |
|---|---|---|
| `angleStartDeg` / `angleEndDeg` | -30 / 30 | 探索角度範囲（度、時計回り正、範囲幅は 360 まで） |
| `angleStepDeg` | 5 | 粗探索の角度刻み。精密化で細分する |
| `scaleMin` / `scaleMax` | 0.9 / 1.1 | スケール範囲（0.05〜8） |
| `scaleStep` | 0.05 | 粗探索のスケール刻み。精密化で細分する |
| `scoreThreshold` | 0.7 | これ未満は `ok:false`（最良候補の値も併せて返す） |
| `gradientThreshold` | 10 | テンプレートのエッジ強度しきい値。正規化勾配強度（3x3 ブラー後の Sobel 強度 / 4、エッジ両側の濃淡差に概ね対応）。低コントラストなら下げる |
| `maxFeatures` | 128 | 散布選択する特徴点数の上限（8〜1024） |

角度 × スケールの組み合わせ数が 720 を超える指定、推定参照回数が
上限の 4 倍を超える指定は、実行せずエラーで返す（範囲を絞るか
刻みを大きくすること）。テンプレートのエッジ特徴点が 8 点未満の場合も
エラーで返す。

## ログ形式

全 API が `stages: {stage, ms, detail?}[]` を必ず返す。失敗時も
例外で投げず `{ok:false, error, stages}` で返すので、どの段階まで
進んで何件処理したかがアプリログだけで切り分けできる。
同じ内容を logcat（タグ `HgpVision`）にも出す。
画像規模のデータは JS に渡さず、測定値と段階ログだけを返す。

ORB の段階: `decode_template` / `decode_image` / `detect_template` /
`detect_image` / `match` / `homography` / `result`（detail に件数）。

形状マッチングの段階: `validate_options` / `decode_template` /
`decode_image` / `extract_template_features`（候補数・選択数）/
`build_coarse_response`（縮小率・サイズ・エッジ画素数）/
`coarse_search`（ストライド・組み合わせ数・位置数・参照回数・推定参照回数・
最良スコア/角度/スケール/中心）/ `refine_1` … `refine_N`
（半径・刻み・最良値。探索範囲の境界で最良になった場合は
`angleBoundary=1` 等が付く）/ `result`。

## 未検証事項

- 形状マッチングは実機未確認。Android ビルド（CMake / prefab リンク）も
  この実装時点では未実施。ローカルには OpenCV ヘッダが無いため、
  C++ 構文確認はスタブヘッダによる `g++ -fsyntax-only` と、スタブ実装
  （PGM 読込、ぼかし、Sobel、縮小、膨張を自前で置き換えたもの）での
  合成画像テストまで。実 OpenCV でのコンパイル・実行ではない
- 合成画像テスト（既知の回転・スケール・位置に図形を配置）では
  位置 1px 以内、角度 1 度以内、スケール 0.01 以内で復元できたが、
  実写画像でのスコア分布・誤検出・照明変化への耐性は未測定
- 性能未測定。粗探索の参照回数は段階ログに出るが、実機での所要時間は
  未確認。特に一致が無い画像では枝刈りが効きにくく、推定参照回数に
  近い回数まで実行する
- 実機での ORB 実行と所要時間（モジュール読込は確認済み）
- ABI: arm64-v8a / armeabi-v7a / x86_64 を指定。APK サイズ増分は未測定
- fast-opencv と同一 OpenCV 版（4.12.0）に揃えてあるが、
  重複リンクや .so 競合が起きないかはビルドで確認する

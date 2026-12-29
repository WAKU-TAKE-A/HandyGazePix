# HandyGazePix 詳細仕様書

対象: dev 2ed1f27（2026-12-17 previewビルド a78ff04a）
スキーマ版数: 1

## 1. 概要

スマホ向け汎用画像検査プラットフォーム。検査対象は固定せず、撮像・前処理・検査・判定・分岐・通信をジョブとして組み立てる。
システム・ジョブ・パラメータはJSONで表し、AIエージェントが見れば一目瞭然で簡単に修正できることを最重要原則とする。
話し言葉でAIエージェントに頼んでフローを作り、インポートしてテストできる形を目指す。

## 2. 構成

- Expo SDK 55 / React Native 0.83 / VisionCamera 4.7.3、Android package: com.wakutakea.handygazepix
- preview APK + OTA運用。JS/TS変更はOTA、ネイティブ変更時のみAPK再ビルド
- 画像処理はライブラリで行う。画像規模の配列をJSで直接処理しない。データ化後の配列計算（プロファイル、輪郭点列等）は可
- 公開されていない機能は、計算で何とかなるものは計算で補う。HuMomentsは不要
- 引数・ダイアログ項目はIJToolsUsingOpenCVと同じにする（キー名・選択肢・既定値一致）
- 検査画像は縮小しない。実解像度のまま処理する

### ネイティブ構成
- react-native-fast-opencv: 濃淡、エリア＋色、ブロブ、プロファイル、NCCマッチング、アナログメーター、前処理
- modules/mlkit（自前Kotlinモジュール）: 文字認識、コード読取、物体検出、姿勢検出、顔検出
- modules/hgp-vision（自前Kotlin+C++モジュール）: 特徴点マッチングORB。形状マッチングは未実装スタブ
- onnxruntime-react-native: ONNX物体検出・分類・セグメンテーションの推論前後処理（推測契約・判断待ち、実機・実モデル未確認）
- ネイティブモジュールは遅延読み込み。読み込み直前に節目（breadcrumb）を同期書き込みし、クラッシュ時に最後の節目が分かる

## 3. JSON契約

- スキーマは独立ファイル schema/hgp.schema.json（JSON Schema + x-拡張）。エクスポートには版数のみ入れる
- 未知キーは警告して取り込む。型・範囲違反と参照切れはエラーで取り込みを止め、問題箇所を一覧で返す。範囲外の黙った丸めはしない
- 参照はユニット名。名前は1ジョブ内でユニーク。文字種は半角英数・日本語・アンダースコアのみ
- 撮像条件・画像ソースの参照解決は名前優先（`src/core/captureRefs.ts`）。名前（`captureUnitName` / `sourceName`）があれば名前一致のみで解決し、併記されたID（`captureUnitId` / `sourceId`）が古くても黙ってフォールバックしない。IDは名前が無い旧形式の場合のみ使う。解決できない参照は理由付きエラー／再割り当て対象になり、別の撮像先で黙って撮ることはない。GUIの選択は名前とIDを両方設定し、改名は参照側へ追随する（分岐・繰り返し内のブロック含む）
- 画像の向き正規化: 撮像直後（カメラ・ファイル・フォルダ・ネットワークカメラ共通、マスター登録・テンプレート元画像も）にEXIF回転をネイティブでピクセルへ焼き込み、EXIF回転なしの画像として保存する（縮小なし、回転時のみJPEG品質95で再エンコード、無回転はファイルそのまま）。以降の表示・ML Kit・OpenCV・ONNX・オーバーレイ・ログ画像はすべて正規化後の座標系で、`FrameRef` の幅・高さは正規化後の値、`orientation` は0。旧APKでネイティブ正規化が無い場合は警告ログを出して従来の格納寸法＋向き記録にフォールバックする
- 改名時は参照する式が自動追随する
- 撮像条件の設定（2026-12-29）: 同じカメラでも撮像条件ごとに違う設定を持てる。`captureUnits[].settings`（`CaptureSettings`、未設定項目はカメラ側のまま、旧JSONはそのまま動く）。画像ソース選択は検索付き別ダイアログ（未参照のみ✕）、画面はソース種別ごとに切り替わる。スマホ/UVC（VisionCamera）: 露出補正・ズーム・フラッシュ・トーチ・画質優先が設定可。AEロック/AWBロック/ISO/シャッター手動はVisionCameraにAPIがなく未対応で、JSONに入っていれば検証エラー、画面にも明示する。Axis: 露出モード（hold=露出ロック）・WBモード（hold=WBロック）・露出値・明るさ等をparam.cgiで撮像前に適用し撮像後に元の値へ復元（デバイス全体設定のため適用中は他利用者にも影響）、解像度・圧縮・カメラ番号はスナップショット指定。ONVIF: スナップショットURI手入力のみでImaging service未実装のため条件ロック不可（設定が入れば理由付きエラー）。ファイル/フォルダ: ロック概念なし（設定が入ればエラー）。種別に適用できないキーは検証エラーで、黙って無視しない。ソース切替時は適用可能なキーだけ残す
- 判定は処理パラメータから分離し、出力値ごとの上下限リストが基本。判定式も任意で追加可。NG理由は項目単位で出す
- 同名ジョブのインポートは別名追加。不足参照は再割り当てを求める。認証情報はエクスポートに含めない

## 4. ジョブ実行

- ジョブ並列実行はしない。実行中トリガーは即ビジー
- フローは縦一列。分岐はswitch、繰り返しはブロック、break/continue、ジョブ呼出は関数型（戻って続きを実行）
- 変数はジョブ内とシステム共通。型は数値・文字列・真偽・日時、基本的に配列として扱う
- ログは必須。OK/NGとも記録し、CSVは1実行1行の横持ちで自動出力
- 画像保存はOK/NG/all/none切替。保存画像があるときはシミュレーション可能
- 実行タブ: ジョブの全撮像ブロック（分岐・繰り返し・ジョブ呼出先含む）を名前優先で解決し、スマホ前後・USB UVCが1つでもあればカメラプレビュー＋実行ボタン、無ければカメラをマウントせず撮像条件ごとの表示（画像ファイルはプレビュー＋ファイル名、フォルダはフォルダ名、ネットワークカメラはその旨、未解決参照は理由）を出す。背面/前面/外部・中央AF・マスター登録ボタンはカメラ要の場合のみ表示。ジョブ切替・定義変更で判定は追随する。実行後は実行後は撮像画像にオーバーレイ（各ブロックが画像座標系で出す矩形・region・点・線・テキスト。生成は `src/core/overlay.ts` に一元化し、ブロックごとに表示コードは書かない）を重ね、下部に結果シート（全体判定を大きく、ブロックごとの判定と主要出力を一覧）。ブロック行タップでそのブロックのオーバーレイだけ強調、「再撮像」でプレビューに戻る。シミュレーション実行も同じ表示
- オーバーレイは焼き込みでなくデータ（`UnitResult.overlay`＋`overlayFrame`）としてログDBとブロックログJSONに保存し、ログタブで再描画できる。旧ログ（オーバーレイ無し）はテキストのみ表示。上限はシステム設定のrunLog（最大マスク数・ラン数・ブロブ描画数）に従い、超過分は件数を明示して省略

## 5. デバッグログ

- 起動ログ、実行時ログ、ユニット開始・終了、ネイティブ検査の成否をJSON Linesで記録
- 初期値は1ファイル1MiB × 10世代、1レコード最大8KiB。システム設定で変更可能
- 時刻は端末ローカル時刻＋オフセット
- パスワード・トークン等のキーは伏せ字

## 6. ユニット仕様

### 撮像

実装状態: js

captureUnitNameでシステム登録の撮像条件を指定する（名前優先。captureUnitIdは名前が無い場合のみ使う旧形式の参照で、名前と食い違うIDは使わない）。

引数なし。

出力: frameId（フレームID）、sourceId（ソースID）、width（幅、px）、height（高さ、px）、uri（画像URI）

### 検査

実装状態: js

inspectionTypeで検査種別を指定する。種別ごとの定義はINSPECTION_TYPES参照。

引数なし。

### 分岐

実装状態: js

cases配列に条件とユニット列を持つ。conditionの無いケースがdefault。フォールスルーしない。

引数なし。

出力: case（選択ケース）

### 繰り返し

実装状態: js

body配列のユニット列を繰り返す。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| count | 回数 | integer | 3 | 0〜100000 |  |
| maxCount | 最大回数 | integer | 100 | 0〜100000 |  |
| timeoutSeconds | タイムアウト | number | 60 | 0 | s |
| until | 終了条件式 | string |  |  |  |

出力: timeout（タイムアウト）

### break

実装状態: js

引数なし。

### continue

実装状態: js

引数なし。

### 手動待機

実装状態: js

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| message | 表示文 | string | ステップ2 |  |  |
| timeoutSeconds | タイムアウト（0で無効） | number | 0 | 0 | s |
| timeoutAction | タイムアウト時の動作 | enum | ng-next | ng-next / abort |  |

出力: action（操作）、reason（理由）

### 四則演算

実装状態: js

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| expression | 代入式（複数行可） | string |  |  |  |

### ジョブ呼出

実装状態: js

params.jobNameで呼出先ジョブ名を指定する（旧jobIdも読む）。連鎖時にユニット名衝突をチェックする。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| jobName | 呼出先ジョブ名 | string |  |  |  |
| maxDepth | 深さ上限 | integer | 10 | 1〜100 |  |

出力: judgement（呼出先判定）

### ジョブ終了

実装状態: js

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| judgement | 終了判定 | enum | OK | OK / NG |  |

### 通信

実装状態: js

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| protocol | プロトコル | enum | http | http / tcp / udp / mqtt |  |
| url | URL（http/mqtt） | string |  |  |  |
| host | ホスト（tcp/udp） | string |  |  |  |
| port | ポート（tcp/udp） | integer |  | 1〜65535 |  |
| topic | トピック（mqtt） | string | inspection/result |  |  |
| method | HTTPメソッド | enum | POST | GET / POST / PUT / DELETE |  |
| payload | 送信データ | string | {} |  |  |

出力: sent（送信完了）、status（HTTPステータス）、ok（HTTP成功）

### PLC（三菱MC）

実装状態: js

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| series | シリーズ | enum | Q | Q / iQ-R |  |
| frame | フレーム | enum | 3E-binary | 3E-binary / 4E-binary / 3E-ascii / 4E-ascii |  |
| host | ホスト | string | 192.168.0.10 |  |  |
| port | ポート | integer | 5000 | 1〜65535 |  |
| device | デバイス | string | D |  |  |
| address | アドレス | integer | 100 | 0 |  |
| operation | 操作 | enum | read | read / write |  |
| count | 点数 | integer | 1 | 1〜960 |  |
| value | 書込値 | integer | 0 |  |  |

出力: endCode（終了コード）、values（読出値一覧）

### 濃淡検査（gray）

実装状態: native

3チャンネル入力は内部で1ch変換して測定し、meanR/meanG/meanBは色平均。1チャンネル入力（グレースケール化・2値化後）はそのまま測定し、meanR/meanG/meanBはmeanと同値。旧エリア＋色（area-color）は2026-12-24に廃止され、読み込み・インポート時に濃淡検査へ自動変換される（変換は警告として表示）。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| monoConversion | 画像モノクロ変換 | enum | gray | gray / r / g / b / r-g / g-b / b-r / 2r-g |  |

出力: mean（平均濃淡）、min（最小濃淡）、max（最大濃淡）、count（画素数、px）、meanR（平均R）、meanG（平均G）、meanB（平均B）

### ブロブ（blob）

実装状態: native

connectedComponentsWithStats。fast-opencv版はconnectivity引数を受けないため8連結固定。perimeter/circularity/angle/holesはfindContoursWithHierarchyの輪郭点列から、meanGrayはラベルマスクのmeanから実測する。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| threshold | 2値化しきい値 | integer | 128 | 0〜255 |  |
| invert | 暗ブロブ検出 | boolean | true |  |  |
| minArea | 最小面積 | integer | 3 | 1 | px |
| maxArea | 最大面積（0で無制限） | integer | 0 | 0 | px |
| monoConversion | 画像モノクロ変換 | enum | gray | gray / r / g / b / r-g / g-b / b-r / 2r-g |  |

出力: count（ブロブ数）、area（最大ブロブ面積、px）、centroidX（重心X、px）、centroidY（重心Y、px）、blobs（ブロブ一覧）

### プロファイル（profile）

実装状態: native

ROIは水平矩形・回転矩形・直線・フリーライン（polyline）のみ。投影軸が定義できない円・円環・多角形・フリーハンド（閉領域）・region・マスク外側は、インポート時の検証エラーおよび実行時の理由付きNGになる（黙って画像軸へ投影しない）。方向選択（direction）があるのは水平矩形だけ（x=幅方向、y=高さ方向）。回転矩形は方向選択なしで、投影軸はangle方向＝矩形の幅方向のみ（高さ方向のプロファイルが欲しい場合はangleを90度回す）。profileのposとedgePositionは矩形左上原点のローカル座標。直線・フリーラインは線に沿ってサンプリングし、posは始点からの累積距離、太さ（lineWidth）分を平均する。directionは水平矩形以外では無視される。フリーラインは指でなぞった開いた折れ線（points＋lineWidthの帯状領域）で、閉領域のフリーハンド（free）とは別形状。濃淡等の通常検査でも帯状領域として使える。実行タブの結果シートとログタブでは、プロファイルブロックの行に点列グラフ（横軸pos、縦軸value 0〜255、edgePositionの縦線マーカー、ピーク・谷の点）を表示する。表示は間引くが判定・保存データは全点のまま。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| direction | 投影方向 | enum | x | x / y |  | 水平矩形のみ有効。x=幅方向、y=高さ方向。回転矩形・直線・フリーラインでは無視される |
| smoothingWidth | 平滑化幅 | integer | 1 | 1〜101 | px |
| monoConversion | 画像モノクロ変換 | enum | gray | gray / r / g / b / r-g / g-b / b-r / 2r-g |  |

出力: edgePosition（エッジ位置、px）、edgeWidth（エッジ幅、px）、peak（ピーク値）、valley（谷値）、mean（平均）、min（最小）、max（最大）、profile（プロファイル点列）

### NCCマッチング（matching-ncc）

実装状態: native

OpenCV matchTemplate。テンプレート画像URIの指定が必須。形状マッチングとは別物。マスク（計測ROI∩ドメイン）外は空白化（0）し、テンプレート中心がマスク内に入る位置だけを探索する。ドメインがROI矩形より狭くてもエラーにせずマスク内で計算する。前処理も適用される。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| method | method | enum | TM_CCORR_NORMED | TM_SQDIFF_NORMED / TM_CCORR_NORMED / TM_CCOEFF_NORMED |  |
| monoConversion | 画像モノクロ変換 | enum | gray | gray / r / g / b / r-g / g-b / b-r / 2r-g |  |

出力: score（相関スコア）、x（位置X、px）、y（位置Y、px）

### 形状マッチング（shape-matching）

実装状態: native（推測実装・判断待ち、実機・性能未検証）

勾配方向方式（hgp-vision C++）。NCCマッチングとは別。入力はマスク（計測ROI∩ドメイン）の外接矩形で切り取りマスク外を25%暗転し、前処理も適用する。中心がマスク外の一致は未検出（score=0）。座標は撮像画像座標へ戻す。

引数なし。

出力: score（スコア）、x（位置X、px）、y（位置Y、px）、angle（角度、deg）

### 特徴点マッチング（ORB）（feature-matching）

実装状態: native

自前ネイティブモジュール hgp-vision 経由でOpenCV ORB＋BFMatcher＋ホモグラフィ。テンプレート画像URI必須。入力はマスク（計測ROI∩ドメイン）の外接矩形で切り取りマスク外を25%暗転し、前処理も適用する。中心がマスク外の一致は未検出（score=0）。座標は撮像画像座標へ戻す。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| maxFeatures | 最大特徴点数 | integer | 1000 | 10〜5000 |  |
| ratioThreshold | ratio testしきい値 | number | 0.75 | 0〜1 |  |
| ransacThreshold | RANSAC再投影しきい値 | number | 3 | 0 | px |

出力: score（スコア）、x（中心X、px）、y（中心Y、px）、angle（角度、deg）、matches（対応点数）、inliers（インライア数）

### マスク（計測ROI∩ドメイン）の共通規則

ROIのベースはマスク（ランレングスregion）であり、システムROIの矩形・円等の形状はJSONでマスクを指定する圧縮表現である。前処理ROIは結果画像のドメイン制限で、マスク外は非処理エリア（無効・空白）である。全検査ブロックは計測ROI∩ドメインだけを見る。交差が空なら理由付きNGで、黙って全画面処理には戻らない。

- マスク内画素だけで集計する検査（濃淡・エリア抽出・ブロブ・最小矩形/円・プロファイル）: マスク外画素は集計・抽出・ヒストグラムのいずれにも入らない。近傍処理（ラプラシアン等）もマスク外を空白化してから計算する。
- NCCマッチング: マスク外を空白化（0）し、テンプレート中心がマスク内に入る位置だけを探索する。
- アナログメーター: 角度プロファイルはマスク内画素だけの平均。ドメインがROIを切り取ってもエラーにせず有効部分で読む。
- ML Kit系（文字認識・コード読取・物体検出・姿勢検出・顔検出）・ORB・形状マッチング・ONNX系: 入力画像は前処理適用後、マスクの外接矩形で切り取り、マスク外は25%暗転して渡す。ROIが複数あればROIごとに実行し、出力はROI名で分かれる。全画面ROIでドメイン制限も前処理もなければ撮像画像をそのまま渡す。出力の矩形・座標は撮像画像ピクセル座標へ戻す。中心（セグメンテーションは重心）がマスク外にある結果は除外し、count等の要約は残った結果から作り直す。姿勢ランドマークは座標変換のみ行う。ONNX分類は位置を持たないため入力マスクのみ。
- 前処理ステップ: ROI付き前処理はドメインをそのROIへ制限する。近傍ステップ（ぼかし・メディアン・モルフォロジー・バイラテラル・エッジ・最小/最大値フィルター・平滑化差分）も各ステップ前にドメイン外を空白化し、無効な生画素を読まない。自動2値化のヒストグラムは有効画素のみ。
- マスク演算（mask-op）: 入力画像ブロックの画像がドメインを持つ場合、入力・出力ともドメインで制限される（反転・膨張でもドメイン外にマスクは生じない）。
- 位置補正: 探索にもマスク（探索ROI∩ドメイン）と前処理が適用される。ドメインは画像座標のまま運ばれ、補正はROI座標へだけ適用される。
- 撮像・判定合成・分岐・繰り返し・待機・四則演算・ジョブ呼出/終了・通信・PLCは画像領域を持たないためROI設定自体が検証エラーになる（黙って無視しない）。

### 文字認識（ocr）

実装状態: native

ML Kit（日本語）を使用。引数なし・固定（ML Kit側が受け付けないため）。

引数なし。

出力: text（認識文字列）、count（テキストブロック数）、blocks（テキストブロック一覧 text/x/y/width/height、撮像画像ピクセル座標）

### コード読取（barcode）

実装状態: native

ML Kitバーコードスキャンを使用。引数なし・固定。

引数なし。

出力: count（読取数）、values（読取値一覧）、valuesText（カンマ区切り要約、CSV・判定式用）、codes（value/format/x/y/width/height一覧、撮像画像ピクセル座標）

### 物体検出（ML Kit）（object-mlkit）

実装状態: native

ML Kitを使用（複数物体＋分類を有効化）。引数なし・固定。

引数なし。

出力: count（検出数）、labels（検出と同順のラベル一覧、分類なしは空文字）、labelsText（カンマ区切り要約）、detections（{label,score,x,y,width,height}一覧、撮像画像ピクセル座標。labelは最良分類名で分類なしは空文字、scoreはその信頼度で分類なしは0）、detectionsText（label:score;…要約）。判定式では `物体検出001.detections[0].label`、`len(物体検出001.detections)` が使える

### 姿勢検出（ML Kit）（pose-mlkit）

実装状態: native

ML Kitを使用。引数なし・固定。

引数なし。

出力: count（ランドマーク数）、landmarks（{type,name,x,y,z,likelihood}一覧、撮像画像ピクセル座標）

### 顔検出（face）

実装状態: native

ML Kitを使用。引数なし・固定。

引数なし。

出力: count（顔数）、faces（顔ごとの矩形 x/y/width/height、撮像画像ピクセル座標）

### アナログメーター（analog-meter）

実装状態: native

アナログメーター読み取りユニット。部分円環内の針エッジを検出し、最小/最大角度と値から現在値を換算する。ROIが円/円環なら中心・半径の既定値になる。角度プロファイルはマスク（計測ROI∩ドメイン）内画素だけの平均で計算し、ドメインがROIを切り取ってもエラーにせず有効部分で読む。前処理も適用される。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| centerX | 円の中心X | number |  |  | px |
| centerY | 円の中心Y | number |  |  | px |
| radius | 半径 | number |  | 1 | px |
| innerRadiusRatio | 内半径比 | number | 0.5 | 0〜0.95 |  |
| startAngleDeg | 始点角度 | number | 135 |  | deg |
| sweepAngleDeg | 角度の拡張（時計回り正） | number | 270 |  | deg |
| edgeDirection | エッジ検出方向 | enum | center-dark | all / dark-to-light / light-to-dark / center-dark / center-light |  |
| edgeThreshold | エッジ強度しきい値 | number | 10 | 0 |  |
| filterWidth | エッジフィルター幅 | integer | 5 | 1〜51 |  |
| needleWidthMinDeg | 針幅の最小値 | number | 0.5 | 0 | deg |
| needleWidthMaxDeg | 針幅の最大値 | number | 10 | 0 | deg |
| monoConversion | 画像モノクロ変換 | enum | gray | gray / r / g / b / r-g / g-b / b-r / 2r-g |  |
| minAngleDeg | メーター最小値の角度 | number | 135 |  | deg |
| minValue | メーターの最小値 | number | 0 |  |  |
| maxAngleDeg | メーター最大値までの回転角度 | number | 270 |  | deg |
| maxValue | メーターの最大値 | number | 100 |  |  |
| centerCorrectionDeg | 針中央の角度補正 | number | 0 |  | deg |

出力: value（メーター数値）、angleDeg（針角度、deg）、edgeStrength（エッジ強度）、count（検出数）

ONNX入力サイズ（全ONNX種別共通）: 推論前にセッションを作成し、入力メタデータ（`inputMetadata` の形状、NCHW）の静的次元（正の整数）をモデルの固定サイズとして優先する。モデル定義の `inputWidth` / `inputHeight` は動的次元（記号次元・0・負・欠落）の場合のみ使う。定義値とモデル値が食い違う場合はモデル値でリサイズ・テンソル・座標変換を行い、両値を警告ログ（`onnx_input_size_mismatch`）に記録する。形状が4次元でない等で読めない場合は定義値で続行し、その旨を警告ログ（`onnx_input_shape_unreadable`）に記録する（黙って落とさない）。モデルタブではファイル設定済みONNXモデルの入力形状を取得して表示し、静的入力では手入力欄の代わりに「モデル入力サイズ: 384×384（モデルから取得）」と表示する。動的次元のみ手入力欄を出し「動的入力のため定義値を使用」と明記する。取得中・取得失敗時はその旨を表示して手入力欄を出す。

### ONNX物体検出（onnx-detection）

実装状態: native

推測契約・判断待ち（2026-12-19）。rf-detr: pred_logits[1,Q,C]+pred_boxes[1,Q,4]（cxcywh正規化、sigmoid、クラス別NMS、全クラスが実クラス前提）。yolox: [1,N,5+C]（デコード済みcxcywh入力ピクセル座標、objectness×class、クラス別NMS）。マスク（計測ROI∩ドメイン）の外接矩形を切り出し、マスク外を25%暗転して入力サイズへリサイズし、検出座標は元画像座標で返す。中心がマスク外の検出は除外する。前処理ブロックの手順を適用後にリサイズする。実機・実モデル未確認。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| contract | 出力契約 | enum | rf-detr | rf-detr / yolox |  |
| inputWidth | モデル入力幅 | integer | 640 | 1〜4096 | px |
| inputHeight | モデル入力高さ | integer | 640 | 1〜4096 | px |
| meanR | 正規化mean R | number | 0.485 | -2〜2 |  |
| meanG | 正規化mean G | number | 0.456 | -2〜2 |  |
| meanB | 正規化mean B | number | 0.406 | -2〜2 |  |
| stdR | 正規化std R | number | 0.229 | 0.0001〜10 |  |
| stdG | 正規化std G | number | 0.224 | 0.0001〜10 |  |
| stdB | 正規化std B | number | 0.225 | 0.0001〜10 |  |
| labels | クラス名（カンマ区切り） | string |  |  |  |
| scoreThreshold | スコアしきい値 | number | 0.5 | 0〜1 |  |
| nmsThreshold | NMS IoUしきい値 | number | 0.5 | 0〜1 |  |
| maxDetections | 最大検出数 | integer | 100 | 1〜10000 |  |

出力: count（検出数）、bestScore（最高スコア）、bestLabel（最高スコアのクラス名）、detections（検出一覧（label/score/x/y/width/height、元画像座標px））

### セグメンテーション（onnx-segmentation）

実装状態: native

推測契約・判断待ち（2026-12-19）。rf-detr-seg: pred_logits[1,Q,C]+pred_boxes[1,Q,4]+pred_masks[1,Q,H,W]（クエリごとに最良クラス、NMSなし）。generic: [1,C,H,W]のargmaxでクラス別面積比（この場合bestScoreは最大クラスの面積比）。maskAreaRatioはマスク（計測ROI∩ドメイン）面積に対する比、重心は元画像座標。scoreThreshold/maskThresholdはrf-detr-segのみ有効（genericはargmax面積比のため使わない）。入力はマスク外接矩形の切り取り＋マスク外25%暗転で、重心がマスク外のセグメントは除外する。前処理ブロックの手順を適用後にリサイズする。実機・実モデル未確認。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| contract | 出力契約 | enum | rf-detr-seg | rf-detr-seg / generic |  |
| inputWidth | モデル入力幅 | integer | 640 | 1〜4096 | px |
| inputHeight | モデル入力高さ | integer | 640 | 1〜4096 | px |
| meanR | 正規化mean R | number | 0.485 | -2〜2 |  |
| meanG | 正規化mean G | number | 0.456 | -2〜2 |  |
| meanB | 正規化mean B | number | 0.406 | -2〜2 |  |
| stdR | 正規化std R | number | 0.229 | 0.0001〜10 |  |
| stdG | 正規化std G | number | 0.224 | 0.0001〜10 |  |
| stdB | 正規化std B | number | 0.225 | 0.0001〜10 |  |
| labels | クラス名（カンマ区切り） | string |  |  |  |
| scoreThreshold | スコアしきい値 | number | 0.5 | 0〜1 |  |
| maskThreshold | マスクしきい値 | number | 0.5 | 0〜1 |  |

出力: count（セグメント数）、bestLabel（最良セグメントのクラス名）、bestScore（最良スコア（genericでは最大面積比））、maskAreaRatio（最良マスク面積比（ROI比））、centroidX（最良マスク重心X、px）、centroidY（最良マスク重心Y、px）、segments（セグメント一覧（label/score/maskAreaRatio/centroidX/centroidY等））

### ONNX分類（onnx-classification）

実装状態: native

推測契約・判断待ち（2026-12-19）。generic: 出力[1,C]または[C]のlogitsをsoftmaxしtop1とtopKを返す。scoreThresholdは置かない（常にtop1を返し、判定はscore上下限とlabel一致で行う）。マスク（計測ROI∩ドメイン）の外接矩形を切り出し、マスク外を25%暗転して入力サイズへリサイズする。前処理ブロックの手順を適用後にリサイズする。実機・実モデル未確認。

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| contract | 出力契約 | enum | generic | generic |  |
| inputWidth | モデル入力幅 | integer | 224 | 1〜4096 | px |
| inputHeight | モデル入力高さ | integer | 224 | 1〜4096 | px |
| meanR | 正規化mean R | number | 0.485 | -2〜2 |  |
| meanG | 正規化mean G | number | 0.456 | -2〜2 |  |
| meanB | 正規化mean B | number | 0.406 | -2〜2 |  |
| stdR | 正規化std R | number | 0.229 | 0.0001〜10 |  |
| stdG | 正規化std G | number | 0.224 | 0.0001〜10 |  |
| stdB | 正規化std B | number | 0.225 | 0.0001〜10 |  |
| labels | クラス名（カンマ区切り） | string |  |  |  |
| topK | topK件数 | integer | 5 | 1〜1000 |  |

出力: label（分類クラス名）、score（分類スコア）、index（分類クラス番号）、topK（上位一覧（label/score/index））

## 7. 前処理仕様

### ぼかし（blur）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| ksize_x | ksize_x | integer | 3 | 1〜201 |  |
| ksize_y | ksize_y | integer | 3 | 1〜201 |  |
| sigma_x | sigma_x | number | 0 | 0 |  |
| sigma_y | sigma_y | number | 0 | 0 |  |
| borderType | borderType | enum | BORDER_REFLECT | BORDER_CONSTANT / BORDER_REPLICATE / BORDER_REFLECT / BORDER_REFLECT101 / BORDER_ISOLATED |  |

### 平滑化差分（smoothed-difference）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| small_ksize_x | small_ksize_x | integer | 3 | 1〜201 |  |
| small_ksize_y | small_ksize_y | integer | 3 | 1〜201 |  |
| large_ksize_x | large_ksize_x | integer | 31 | 1〜401 |  |
| large_ksize_y | large_ksize_y | integer | 31 | 1〜401 |  |
| offset | offset | number | 128 |  |  |
| borderType | borderType | enum | BORDER_REFLECT | BORDER_CONSTANT / BORDER_REPLICATE / BORDER_REFLECT / BORDER_REFLECT101 / BORDER_ISOLATED |  |

### 2値化（threshold）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| thresh | thresh | number | 125 | 0〜255 |  |
| maxval | maxval | number | 255 | 0〜255 |  |
| type | type | enum | THRESH_BINARY | THRESH_BINARY / THRESH_BINARY_INV / THRESH_TRUNC / THRESH_TOZERO / THRESH_TOZERO_INV / THRESH_OTSU / THRESH_OTSU_INV / THRESH_TRIANGLE |  |

### 適応的2値化（adaptive-threshold）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| maxValue | maxValue | number | 255 | 1〜255 |  |
| adaptiveMethod | adaptiveMethod | enum | ADAPTIVE_THRESH_MEAN_C | ADAPTIVE_THRESH_MEAN_C / ADAPTIVE_THRESH_GAUSSIAN_C |  |
| thresholdType | thresholdType | enum | THRESH_BINARY | THRESH_BINARY / THRESH_BINARY_INV |  |
| blockSize | blockSize | integer | 5 | 3〜255 |  |
| constSubtractedFromMean | constSubtractedFromMean | number | 10 |  |  |

### 反転（invert）

引数なし。

### コントラスト（contrast）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| factor | 係数alpha | number | 1.2 | 0〜10 |  |
| beta | オフセットbeta | number | 0 | -255〜255 |  |

### エッジ抽出（edge）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| threshold1 | threshold1 | number | 0 | 0〜255 |  |
| threshold2 | threshold2 | number | 0 | 0〜255 |  |

### 色抽出（color-extract）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| hue | 色相 | number | 0 | 0〜360 | deg |
| hueTolerance | 色相許容幅（半幅） | number | 15 | 1〜180 | deg |
| saturationMin | 彩度下限 | integer | 50 | 0〜255 |  |
| valueMin | 明度下限 | integer | 50 | 0〜255 |  |

### メディアン（median）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| ksize | ksize | integer | 3 | 1〜51 |  |

### モルフォロジー（morphology）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| operation | operation | enum | MORPH_ERODE | MORPH_ERODE / MORPH_DILATE / MORPH_OPEN / MORPH_CLOSE / MORPH_GRADIENT / MORPH_TOPHAT / MORPH_BLACKHAT |  |
| shape | shape | enum | MORPH_RECT | MORPH_RECT / MORPH_CROSS / MORPH_ELLIPSE |  |
| ksize_x | ksize_x | integer | 3 | 1〜201 |  |
| ksize_y | ksize_y | integer | 3 | 1〜201 |  |
| iterations | iterations | integer | 1 | 1〜100 |  |

### バイラテラル（bilateral）

| キー | 表示名 | 型 | 既定値 | 範囲/選択肢 | 単位 |
|---|---|---|---|---|---|
| diameter | diameter | integer | 5 | 0〜50 |  |
| sigmaColor | sigmaColor | number | 15 | 0 |  |
| sigmaSpace | sigmaSpace | number | 8 | 0 |  |
| borderType | borderType | enum | BORDER_REFLECT | BORDER_CONSTANT / BORDER_REPLICATE / BORDER_REFLECT / BORDER_REFLECT101 / BORDER_ISOLATED |  |

## 8. 実装状態と未検証事項

詳細は docs/implementation-audit-20261217.md を参照。
コードとして存在する割合は約70%、実機で動作確認済みは約25%（2026-12-17時点）。
残りの大物: 形状マッチング、ONNX前後処理、Axis/ONVIF/画像ファイル/フォルダ撮像、位置補正、トリガー配線。
レンズ歪み補正は、fast-opencvの公開APIにundistort/remapが無いため未対応（前処理項目から削除済み）。

## モデル定義と選択画面の削除マーク（2026-12-24）

形状マッチング・NCC・ORBのテンプレートとONNXモデルは、ジョブパラメータの生URI（旧 `params.templateUri` / `params.modelUri`）ではなく、システム定義 `system.models` に置き、ブロックが `modelName` で名前参照する（ROI・前処理定義と同じ方式）。編集は「モデル」タブのみ。

```json
"models": [
  { "id": "model-...", "name": "形状テンプレート001", "kind": "shape-template",
    "file": "file:///…/template.png", "params": { "gradientThreshold": 30, "maxFeatures": 300 } }
]
```

- kind: `shape-template` / `ncc-template` / `orb-template` / `onnx`。ブロック種別との整合は検証器がインポート時に検出する（参照切れは再割り当て対象、kind不一致・ONNX契約不一致はエラー）。
- モデル側paramsはモデル生成に関わるものだけ: 形状=勾配しきい値・最大特徴点数、ORB=最大特徴点数、NCC=なし、ONNX=出力契約・入力サイズ（静的入力のモデルではモデル側の形状が優先され、この値は動的入力の場合のみ使う）・正規化（mean/std）・ラベル。探索・判定パラメータ（角度/スケール探索範囲、ratio/RANSACしきい値、NCC方式、ONNXのスコア/NMS/topK等）はブロック側に残る。
- 位置補正も `modelName` を使える。未設定なら従来通りマスター画像をテンプレートにする。
- 旧形式ジョブはインポート・読み込み時にモデル定義へ自動変換され、警告が出る。同一kind+file+paramsは1定義に集約。変換後のエクスポートは名前参照になる。エクスポート時のモデルファイル同梱は判断待ち（未実装）。
- 派生データ（形状の勾配特徴点、ORB記述子）はネイティブ側でキャッシュする。キーはモデル定義（kind+file+params）のハッシュ＋テンプレートファイルのサイズ/mtime。ファイル差し替え・パラメータ変更で無効化。ONNXセッションも同じキーでキャッシュする。キャッシュ有効化にはネイティブ変更を含むAPK再ビルドが必要。

選択画面（検索付き一覧）では、未参照の定義の行右端に削除マーク（✕、赤背景白文字）が出て、確認ダイアログ後に削除できる。参照中の定義には✕が出ない。対象はジョブ選択・ROI・前処理・撮像条件・マスター画像・モデル・画像ソース。参照判定はジョブ／システム定義の名前・ID参照の全経路から行う。ジョブは他ジョブのジョブ呼出から参照中なら削除不可、最後の1件も削除不可。選択中ジョブを削除すると残りの先頭へ切り替わる。

## テンプレート作成（画像取り込み＋範囲設定、2026-12-24）

ユーザーの方針: 「基本テンプレートはファイルまたは撮像から画像を取り込み、範囲を設定する。(システムroiと同じ方法)しかし、これはroiやマスター画像とは異なる。」

- 対象はテンプレート系モデル（`shape-template` / `ncc-template` / `orb-template`）。モデルタブの「画像からテンプレート作成」から、①取り込み方法選択（ファイル／撮像、保持済みなら範囲の再編集も）→②画像取り込み→③範囲設定→④確定、の流れで作る。ONNXモデルは従来通りファイル選択のみで範囲設定はない。
- ファイル取り込みは画像選択ダイアログ。撮像取り込みは撮像条件を検索付き一覧で選び、その撮像条件の画像ソース・フォーカス方式で撮る（スマホ前後・USB UVCはカメラプレビュー、Axis/ONVIF・画像ファイル・フォルダは撮像条件の通常撮像経路。フォルダ撮像は通常撮像と同じく消費記録が付く）。
- 範囲設定画面はシステムROI編集と同じ描画操作（矩形ドラッグ、四隅ハンドル、移動、拡大・縮小・フィット、数値微調整）を使うが、保存先はモデル定義であり、システムROI一覧・マスター画像一覧には登録しない。範囲は矩形のみ（判断: 回転矩形の切り取りは向きをテンプレートに焼き込むことになり、角度探索はブロック側の探索パラメータで扱うため。円・フリーハンド等もテンプレート画像の切り取りには使わない）。
- 確定時に範囲をネイティブ（expo-image-manipulator）で原寸切り取りし、PNGでアプリ内 `models/<モデルid>-template.png` に保存してモデル定義の `file` に設定する。切り取り結果サイズが指定範囲と一致しない場合は理由付きエラーで確定しない。元画像も `models/<モデルid>-source.<拡張子>` に保持し、範囲と一緒にモデル定義へ記録するので「範囲を編集」で直せる。

```json
{ "id": "model-...", "name": "NCCテンプレート001", "kind": "ncc-template",
  "file": "file:///…/models/model-...-template.png", "params": {},
  "templateSource": {
    "file": "file:///…/models/model-...-source.jpg",
    "width": 4032, "height": 3024, "origin": "capture",
    "captureConditionName": "撮像条件001", "sourceName": "背面カメラ",
    "rect": { "x": 1200, "y": 800, "width": 640, "height": 480 },
    "createdAt": "2026-12-24T13:00:00.000Z" } }
```

- `templateSource.rect` は元画像ピクセル座標の整数矩形（最小4×4、元画像内に収まること）。描画範囲は画像内へクランプし、原点切り捨て・終端切り上げで整数化する（描いた範囲が触れる画素をすべて含む）。
- `templateSource` の無いモデル（ファイル直接選択・旧形式）は従来通りそのまま使える。「ファイル選択（切り取りなし）」で直接選び直すと、保持中の元画像・範囲情報は破棄される（確認ダイアログあり）。
- `captureConditionName` / `sourceName` は由来の記録であり参照ではない。再編集は保持した元画像で行うため、その撮像条件・画像ソースを削除してもモデルは壊れない（検証器も存在確認をしない）。
- 検証器は `templateSource` の形（必須項目、整数矩形、元画像内、最小サイズ、ONNXへの付与禁止、未知キー警告）を確認する。エクスポート時のテンプレート／元画像ファイル同梱は従来通り判断待ち（未実装）。

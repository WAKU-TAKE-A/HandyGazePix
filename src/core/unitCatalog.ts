// Single source of truth for unit kinds, inspection types, parameters and
// outputs. The JSON Schema in schema/hgp.schema.json is generated from this
// catalog (scripts/generate-schema.mjs); the settings editor and the import
// validator read this catalog directly. Keep it truthful: a parameter listed
// here must actually be read by the engine, otherwise mark it unimplemented.
export type ParamType = 'number' | 'integer' | 'string' | 'boolean' | 'enum';
export interface ParamDef {
  key: string;
  label: string;
  type: ParamType;
  min?: number;
  max?: number;
  default?: number | string | boolean;
  unit?: string;
  options?: string[];
  effect: 'processing' | 'control' | 'communication';
  description?: string;
}
export interface OutputDef {
  key: string;
  label: string;
  type: 'number' | 'integer' | 'string' | 'boolean' | 'array' | 'object';
  unit?: string;
}
export interface UnitTypeDef {
  kind: string;
  inspectionType?: string;
  label: string;
  implemented: 'js' | 'native' | 'partial' | 'unimplemented';
  note?: string;
  params: ParamDef[];
  outputs: OutputDef[];
}

const num = (key: string, label: string, extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'number', effect: 'processing', ...extra,
});
const int = (key: string, label: string, extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'integer', effect: 'processing', ...extra,
});
const str = (key: string, label: string, extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'string', effect: 'processing', ...extra,
});
const bool = (key: string, label: string, extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'boolean', effect: 'processing', ...extra,
});
const en = (key: string, label: string, options: string[], extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'enum', options, effect: 'processing', ...extra,
});
const out = (key: string, label: string, type: OutputDef['type'] = 'number', unit?: string): OutputDef => ({
  key, label, type, unit,
});

// Model definitions (system-level, 2026-12-24): templates and ONNX
// models live in system.models and job blocks reference them by name
// (modelName). MODEL_PARAM_DEFS is the single source for the params
// stored on a model definition: only what is involved in generating
// the model. Search / judgement params stay on the block (angle/scale
// search ranges, ratio/RANSAC thresholds, NCC method, ONNX score/NMS
// thresholds). The settings editor (model tab) and the validator read
// this table; defaults must match resolveOnnxParams in src/core/onnx.ts
// (a test asserts the ONNX defaults).
export const MODEL_KIND_LABELS: Record<string, string> = {
  'shape-template': '形状テンプレート',
  'ncc-template': 'NCCテンプレート',
  'orb-template': 'ORBテンプレート',
  'onnx': 'ONNXモデル',
};
export const MODEL_PARAM_DEFS: Record<string, ParamDef[]> = {
  'shape-template': [
    num('gradientThreshold', '勾配強度しきい値', { min: 0, max: 1000, default: 30, description: 'テンプレート特徴点の抽出に使う。変更すると派生データ（勾配特徴点）を作り直す' }),
    int('maxFeatures', '最大特徴点数', { min: 10, max: 5000, default: 300 }),
  ],
  'ncc-template': [],
  'orb-template': [
    int('maxFeatures', '最大特徴点数', { min: 10, max: 5000, default: 1000, description: 'ORB記述子の抽出に使う。変更すると派生データを作り直す' }),
  ],
  'onnx': [
    en('contract', '出力契約', ['rf-detr', 'yolox', 'rf-detr-seg', 'generic'], { default: 'rf-detr', description: 'rf-detr=pred_logits+pred_boxes（物体検出）、yolox=[1,N,5+C]デコード済み出力、rf-detr-seg=pred_logits+pred_boxes+pred_masks（セグメンテーション）、generic=分類[1,C]logits または セグメンテーション[1,C,H,W]argmax。ブロック種別と合わない契約は検証エラー' }),
    int('inputWidth', 'モデル入力幅', { min: 1, max: 4096, default: 640, unit: 'px', description: 'ROIをモデル入力サイズへ明示的にリサイズして入力する（検査画像の黙った縮小ではない。アスペクト比は保たない）。静的入力のモデルではモデル側の形状（セッションのinputMetadata）が優先され、この値は動的入力の場合のみ使う' }),
    int('inputHeight', 'モデル入力高さ', { min: 1, max: 4096, default: 640, unit: 'px', description: '静的入力のモデルではモデル側の形状が優先され、この値は動的入力の場合のみ使う' }),
    num('meanR', '正規化mean R', { min: -2, max: 2, default: 0.485, description: '(pixel/255-mean)/stdで正規化。既定はImageNet（RF-DETR・分類向け）。YOLOXはmean=0、std=1が目安（モデル依存・推測）' }),
    num('meanG', '正規化mean G', { min: -2, max: 2, default: 0.456 }),
    num('meanB', '正規化mean B', { min: -2, max: 2, default: 0.406 }),
    num('stdR', '正規化std R', { min: 0.0001, max: 10, default: 0.229 }),
    num('stdG', '正規化std G', { min: 0.0001, max: 10, default: 0.224 }),
    num('stdB', '正規化std B', { min: 0.0001, max: 10, default: 0.225 }),
    str('labels', 'クラス名（カンマ区切り）', { default: '', description: '例: OK,NG。空ならクラス番号を表示。クラス数より不足した分は番号表示' }),
  ],
};
// ONNX block params: search/judgement side only. The model side
// (contract / input size / normalization / labels) is on the model
// definition; see MODEL_PARAM_DEFS.onnx.
const onnxBlockParams = (extra: ParamDef[]): ParamDef[] => extra;

export const INSPECTION_TYPES: UnitTypeDef[] = [
  {
    kind: 'inspection', inspectionType: 'gray', label: '濃淡検査', implemented: 'native',
    note: '3チャンネル入力は内部で1ch変換して測定し、meanR/meanG/meanBは色平均。1チャンネル入力（グレースケール化・2値化後）はそのまま測定し、meanR/meanG/meanBはmeanと同値。色判定はjudgementのmeanR/meanG/meanB上下限で行う。旧エリア＋色（area-color）は濃淡検査へ自動変換される。',
    params: [],
    outputs: [out('mean', '平均濃淡'), out('min', '最小濃淡'), out('max', '最大濃淡'), out('count', '画素数', 'integer', 'px'), out('meanR', '平均R'), out('meanG', '平均G'), out('meanB', '平均B')],
  },
  {
    kind: 'inspection', inspectionType: 'area', label: 'エリア抽出', implemented: 'native',
    note: 'しきい値で抽出した領域全体を、離れていても1つのregion（union状態、RetRoi[0]）として出力し、面積も出す。regionはランレングスでファイル保存され、出力JSONにはファイル参照と要約数値だけが入る。後段ブロックはROI出力ブロック選択（roiBlockName）でこのregionを入力ROIとして使える。minArea未満の成分はunion前に除く。抽出なしでも面積0のregionを1つ出す。濃淡・色の平均測定は濃淡検査（gray）で行う。',
    params: [
      int('threshold', '2値化しきい値', { min: 0, max: 255, default: 128 }),
      bool('invert', '暗部抽出', { default: true, description: 'true: しきい値以下を抽出、false: しきい値超を抽出' }),
      int('minArea', '最小成分面積', { min: 1, default: 1, unit: 'px', description: 'この面積未満の連結成分はunion前に除く' }),
      en('connectivity', '連結性', ['4', '8'], { default: '8', description: '連結成分の判定。4=辺で接する画素のみ連結、8=斜め接触も連結' }),
    ],
    outputs: [out('area', '抽出面積', 'integer', 'px'), out('count', '連結成分の数', 'integer'), out('centroidX', '重心X', 'number', 'px'), out('centroidY', '重心Y', 'number', 'px'), out('x', '外接矩形左上X', 'integer', 'px'), out('y', '外接矩形左上Y', 'integer', 'px'), out('width', '外接矩形幅', 'integer', 'px'), out('height', '外接矩形高さ', 'integer', 'px'), out('meanGray', '抽出領域の平均濃淡'), out('RetRoi', 'region RetRoi[0]（ファイル参照＋要約）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'blob', label: 'ブロブ', implemented: 'native',
    note: '2値化（OpenCV）したマスクをランレングス化し、連結成分（connection、連結性パラメータで4/8を選択、既定8）を各ブロブのregionとして出力する（RetRoi[0]…、面積順）。regionはファイル保存され、出力JSONにはファイル参照と要約数値だけが入る。後段ブロックはROI出力ブロック選択（roiBlockName）でこのregionを入力ROIとして使える。perimeterは露出辺長、angleは2次モーメント、holesは背景成分、meanGrayはregion内平均。面積は画素数。',
    params: [
      int('threshold', '2値化しきい値', { min: 0, max: 255, default: 128 }),
      bool('invert', '暗ブロブ検出', { default: true, description: 'true: しきい値以下をブロブ、false: しきい値超をブロブ' }),
      int('minArea', '最小面積', { min: 1, default: 3, unit: 'px' }),
      int('maxArea', '最大面積（0で無制限）', { min: 0, default: 0, unit: 'px' }),
      en('connectivity', '連結性', ['4', '8'], { default: '8', description: '連結成分の判定。4=辺で接する画素のみ連結、8=斜め接触も連結' }),
    ],
    outputs: [out('count', 'ブロブ数', 'integer'), out('area', '最大ブロブ面積', 'integer', 'px'), out('areas', 'ブロブ面積一覧（面積順）', 'array'), out('centroidX', '重心X', 'number', 'px'), out('centroidY', '重心Y', 'number', 'px'), out('blobs', 'ブロブ一覧', 'array'), out('RetRoi', 'region一覧 RetRoi[i]（ファイル参照＋要約）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'geometry', label: '最小矩形・円（内接/外接）', implemented: 'native',
    note: 'IJTools OCV_BoundingRect/OCV_MinAreaRect/OCV_MinEnclosingCircle準拠で出力は数値+ROI。入力は自動2値化（auto=Otsu、fixed=しきい値）し、edgeMode=laplacianではラプラシアン→絶対値→Otsu。前景の明暗はforegroundで明示（推測しない）。外接円はfast-opencvにminEnclosingCircleが無いため輪郭点列から計算、内接円は距離変換の最大値、内接矩形は輪郭多角形内の最大矩形、内接回転矩形は凸包辺角度候補から最大。rois出力は後段ブロックのROI入力（roiBlockName）で使える。推測実装・判断待ち。',
    params: [
      en('shape', '形状', ['bounding-rect', 'min-area-rect', 'enclosing-circle', 'inscribed-rect', 'inscribed-rotated-rect', 'inscribed-circle'], { default: 'bounding-rect', description: 'bounding-rect=最小水平矩形、min-area-rect=最小回転矩形、enclosing-circle=最小外接円、inscribed-*=最大内接' }),
      en('target', '対象', ['largest', 'all'], { default: 'largest', description: 'largest=最大ブロブのみ、all=全前景ブロブ（面積順）' }),
      en('thresholdMode', '2値化', ['auto', 'fixed'], { default: 'auto', description: 'auto=Otsu自動、fixed=しきい値固定' }),
      int('threshold', '2値化しきい値（fixed時）', { min: 0, max: 255, default: 128 }),
      en('foreground', '前景', ['dark', 'light'], { default: 'dark', description: 'dark=しきい値以下が前景、light=しきい値超が前景' }),
      en('edgeMode', 'エッジ自動適用', ['none', 'laplacian'], { default: 'none', description: 'laplacian=ラプラシアンでエッジ抽出してから自動2値化（このときforegroundはlight推奨）' }),
      int('minArea', '最小面積', { min: 1, default: 10, unit: 'px' }),
    ],
    outputs: [out('count', '対象数', 'integer'), out('x', '左上X', 'number', 'px'), out('y', '左上Y', 'number', 'px'), out('width', '幅', 'number', 'px'), out('height', '高さ', 'number', 'px'), out('centerX', '中心X', 'number', 'px'), out('centerY', '中心Y', 'number', 'px'), out('angle', '角度', 'number', 'deg'), out('radius', '半径（円）', 'number', 'px'), out('area', '面積', 'number', 'px'), out('widths', '幅一覧', 'array'), out('heights', '高さ一覧', 'array'), out('areas', '面積一覧', 'array'), out('radii', '半径一覧', 'array'), out('centerXs', '中心X一覧', 'array'), out('centerYs', '中心Y一覧', 'array'), out('angles', '角度一覧', 'array'), out('rois', 'ROI一覧（後段で使用可）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'profile', label: 'プロファイル', implemented: 'native',
    note: 'ROIは水平矩形・回転矩形・直線・フリーラインのみ（投影軸が定義できる形状）。方向選択（direction）があるのは水平矩形だけ（x=幅方向、y=高さ方向）。回転矩形は方向選択なしで、投影軸はangle方向＝矩形の幅方向のみ（高さ方向が欲しければangleを90度回す）。posとedgePositionは矩形左上原点のローカル座標。直線・フリーラインは線に沿ってサンプリングし、posは始点からの累積距離。directionは水平矩形以外では無視される。円・円環・多角形・フリーハンド（閉領域）・region・マスク外側は理由付きエラー。',
    params: [en('direction', '投影方向', ['x', 'y'], { default: 'x', description: '水平矩形のみ有効。x=幅方向、y=高さ方向。回転矩形・直線・フリーラインでは無視される（回転矩形は常に幅方向＝angle方向、線は線に沿う）' }), int('smoothingWidth', '平滑化幅', { min: 1, max: 101, default: 1, unit: 'px', description: '1で平滑化なし。移動平均の窓幅' })],
    outputs: [out('edgePosition', 'エッジ位置', 'number', 'px'), out('edgeWidth', 'エッジ幅', 'number', 'px'), out('peak', 'ピーク値'), out('valley', '谷値'), out('mean', '平均'), out('min', '最小'), out('max', '最大'), out('profile', 'プロファイル点列', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'matching-ncc', label: 'NCCマッチング', implemented: 'native',
    note: 'OpenCV matchTemplate。モデル（ncc-template）をmodelNameで参照する。形状マッチングとは別物。マスク（計測ROI∩ドメイン）外は空白化（0）し、テンプレート中心がマスク内に入る位置だけを探索する。ドメインがROI矩形より狭くてもエラーにせずマスク内で計算する。前処理も適用される。',
    params: [
      en('method', 'method', ['TM_SQDIFF_NORMED', 'TM_CCORR_NORMED', 'TM_CCOEFF_NORMED'], { default: 'TM_CCORR_NORMED', description: 'IJTools OCV_MatchTemplate準拠。TM_SQDIFF_NORMEDはスコアが小さいほど一致' }),
    ],
    outputs: [out('score', '相関スコア'), out('x', '位置X', 'number', 'px'), out('y', '位置Y', 'number', 'px')],
  },
  {
    kind: 'inspection', inspectionType: 'shape-matching', label: '形状マッチング', implemented: 'native',
    note: '勾配方向方式（推測実装・判断待ち）。モデル（shape-template）をmodelNameで参照し、勾配しきい値・最大特徴点数はモデル側、角度・スケール探索範囲はブロック側。hgp-vision C++でテンプレート勾配方向とのコサイン類似度を角度・スケール探索する。NCCマッチングとは別。入力はマスク（計測ROI∩ドメイン）の外接矩形で切り取りマスク外を25%暗転し、前処理も適用する。中心がマスク外の一致は未検出（score=0）。座標は撮像画像座標へ戻す。スコアしきい値はネイティブ側に持たず（scoreThreshold=0で最良候補と実スコアを常に返す）、判定はブロックの判定リスト／判定式に一本化する。実機・性能未検証。',
    params: [
      num('angleStartDeg', '角度探索開始', { min: -360, max: 360, default: -30, unit: 'deg' }),
      num('angleEndDeg', '角度探索終了', { min: -360, max: 360, default: 30, unit: 'deg' }),
      num('angleStepDeg', '角度刻み', { min: 0.1, max: 45, default: 2, unit: 'deg' }),
      num('scaleMin', 'スケール下限', { min: 0.1, max: 4, default: 0.9 }),
      num('scaleMax', 'スケール上限', { min: 0.1, max: 4, default: 1.1 }),
      num('scaleStep', 'スケール刻み', { min: 0.01, max: 1, default: 0.1 }),
    ],
    outputs: [out('score', 'スコア'), out('x', '中心X', 'number', 'px'), out('y', '中心Y', 'number', 'px'), out('angle', '角度', 'number', 'deg'), out('scale', 'スケール')],
  },
  {
    kind: 'inspection', inspectionType: 'feature-matching', label: '特徴点マッチング（ORB）', implemented: 'native',
    note: '自前ネイティブモジュール hgp-vision 経由でOpenCV ORB＋BFMatcher＋ホモグラフィ。モデル（orb-template）をmodelNameで参照し、最大特徴点数はモデル側、ratio/RANSACしきい値はブロック側。入力はマスク（計測ROI∩ドメイン）の外接矩形で切り取りマスク外を25%暗転し、前処理も適用する。中心がマスク外の一致は未検出（score=0）。座標は撮像画像座標へ戻す。',
    params: [num('ratioThreshold', 'ratio testしきい値', { min: 0, max: 1, default: 0.75 }), num('ransacThreshold', 'RANSAC再投影しきい値', { min: 0, default: 3, unit: 'px' })],
    outputs: [out('score', 'スコア'), out('x', '中心X', 'number', 'px'), out('y', '中心Y', 'number', 'px'), out('angle', '角度', 'number', 'deg'), out('scale', 'スケール'), out('matches', '対応点数', 'integer'), out('inliers', 'インライア数', 'integer')],
  },
  {
    kind: 'inspection', inspectionType: 'ocr', label: '文字認識', implemented: 'native',
    note: 'ML Kit（日本語）を使用。引数なし・固定（ML Kit側が受け付けないため）。blocksはテキストブロックごとの文字列と矩形（撮像画像ピクセル座標）。テキストブロック矩形をランレングスregionとしてRetRoi[i]（rois）にも出力し、後続のROI入力・マスク演算・画像保存へ直接渡せる。入力は計測ROI∩ドメインのマスクで制限される（外接矩形で切り取り、マスク外は25%暗転した非処理エリア。前処理も適用される）。矩形・座標は撮像画像ピクセル座標へ戻して返す。',
    params: [],
    outputs: [out('text', '認識文字列', 'string'), out('count', 'テキストブロック数', 'integer'), out('blocks', 'テキストブロック一覧（text/x/y/width/height）', 'array'), out('RetRoi', 'region一覧（RetRoi[i]）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'barcode', label: 'コード読取', implemented: 'native',
    note: 'ML Kitバーコードスキャンを使用（1D/2Dコード両対応）。引数なし・固定。codesは値と矩形（撮像画像ピクセル座標、矩形が取れない場合はwidth/height=0）。valuesTextはCSV・判定式用のカンマ区切り要約。矩形が取得できたコードをランレングスregionとしてRetRoi[i]（rois）にも出力し、後続のROI入力・マスク演算・画像保存へ直接渡せる。入力は計測ROI∩ドメインのマスクで制限される（外接矩形で切り取り、マスク外は25%暗転した非処理エリア。前処理も適用される）。矩形・座標は撮像画像ピクセル座標へ戻して返す。',
    params: [],
    outputs: [out('count', '読取数', 'integer'), out('values', '読取値一覧', 'array'), out('valuesText', '読取値（カンマ区切り）', 'string'), out('codes', 'コード一覧（value/format/x/y/width/height）', 'array'), out('RetRoi', 'region一覧（RetRoi[i]）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'object-mlkit', label: '物体検出（ML Kit）', implemented: 'native',
    note: 'ML Kitを使用（複数物体＋分類を有効化）。引数なし・固定。detectionsは{label,score,x,y,width,height}一覧（撮像画像ピクセル座標、labelは最良分類名で分類なしは空文字、scoreはその信頼度で分類なしは0）。labelsはdetectionsと同順のラベル一覧。labelsText/detectionsTextはCSV・判定式用の要約。検出矩形をランレングスregionとしてRetRoi[i]（rois）にも出力し、後続のROI入力・マスク演算へ直接渡せる。判定式では 物体検出001.detections[0].label や len(物体検出001.detections) が使える。入力は計測ROI∩ドメインのマスクで制限される（外接矩形で切り取り、マスク外は25%暗転した非処理エリア。前処理も適用される）。矩形・座標は撮像画像ピクセル座標へ戻して返す。',
    params: [],
    outputs: [out('count', '検出数', 'integer'), out('labels', 'ラベル一覧（検出と同順、分類なしは空文字）', 'array'), out('labelsText', 'ラベル（カンマ区切り）', 'string'), out('detections', '検出一覧（label/score/x/y/width/height、撮像画像座標px）', 'array'), out('detectionsText', '検出要約（label:score;…）', 'string'), out('RetRoi', 'region一覧（RetRoi[i]）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'pose-mlkit', label: '姿勢検出（ML Kit）', implemented: 'native',
    note: 'ML Kitを使用。引数なし・固定。landmarksは{type,name,x,y,z,likelihood}一覧（撮像画像ピクセル座標、typeはML Kitのランドマーク番号0〜32）。ランドマークの外接矩形（8%パディング、likelihood>=0.3優先）をランレングスregionとしてRetRoi[0]（rois）にも出力し、後続のROI入力・マスク演算へ直接渡せる。入力は計測ROI∩ドメインのマスクで制限される（外接矩形で切り取り、マスク外は25%暗転した非処理エリア。前処理も適用される）。矩形・座標は撮像画像ピクセル座標へ戻して返す。',
    params: [],
    outputs: [out('count', 'ランドマーク数', 'integer'), out('landmarks', 'ランドマーク一覧（type/name/x/y/z/likelihood）', 'array'), out('RetRoi', 'region一覧（RetRoi[i]）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'face', label: '顔検出', implemented: 'native',
    note: 'ML Kitを使用（landmarks・contours・表情/開閉目分類・頭部角度をすべて有効化）。facesは顔ごとの矩形・頭部角度（headEulerAngleX/Y/Z）・表情/開閉目確率（smilingProbability/leftEyeOpenProbability/rightEyeOpenProbability）・ランドマーク（landmarks: 目・鼻・口・耳・頬）・輪郭点列（contours）を含む（撮像画像ピクセル座標）。顔矩形をランレングスregionとしてRetRoi[i]（rois）にも出力し、後続のROI入力・マスク演算へ直接渡せる。入力は計測ROI∩ドメインのマスクで制限される（外接矩形で切り取り、マスク外は25%暗転した非処理エリア。前処理も適用される）。矩形・座標は撮像画像ピクセル座標へ戻して返す。',
    params: [],
    outputs: [out('count', '顔数', 'integer'), out('faces', '顔一覧（x/y/width/height/headEulerAngle*/smilingProbability/*EyeOpenProbability/landmarks/contours）', 'array'), out('RetRoi', 'region一覧（RetRoi[i]）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'analog-meter', label: 'アナログメーター', implemented: 'native',
    note: 'アナログメーター読み取りユニット。部分円環内の針エッジを検出し、最小/最大角度と値から現在値を換算する。ROIが円/円環なら中心・半径の既定値になる。角度プロファイルはマスク（計測ROI∩ドメイン）内画素だけの平均で計算し、ドメインがROIを切り取ってもエラーにせず有効部分で読む。前処理も適用される。',
    params: [
      num('centerX', '円の中心X', { unit: 'px' }), num('centerY', '円の中心Y', { unit: 'px' }),
      num('radius', '半径', { min: 1, unit: 'px' }), num('innerRadiusRatio', '内半径比', { min: 0, max: 0.95, default: 0.5 }),
      num('startAngleDeg', '始点角度', { default: 135, unit: 'deg' }), num('sweepAngleDeg', '角度の拡張（時計回り正）', { default: 270, unit: 'deg' }),
      en('edgeDirection', 'エッジ検出方向', ['all', 'dark-to-light', 'light-to-dark', 'center-dark', 'center-light'], { default: 'center-dark' }),
      num('edgeThreshold', 'エッジ強度しきい値', { min: 0, default: 10 }),
      int('filterWidth', 'エッジフィルター幅', { min: 1, max: 51, default: 5 }),
      num('needleWidthMinDeg', '針幅の最小値', { min: 0, default: 0.5, unit: 'deg' }), num('needleWidthMaxDeg', '針幅の最大値', { min: 0, default: 10, unit: 'deg' }),
      num('minAngleDeg', 'メーター最小値の角度', { default: 135, unit: 'deg' }), num('minValue', 'メーターの最小値', { default: 0 }),
      num('maxAngleDeg', 'メーター最大値までの回転角度', { default: 270, unit: 'deg' }), num('maxValue', 'メーターの最大値', { default: 100 }),
      num('centerCorrectionDeg', '針中央の角度補正', { default: 0, unit: 'deg' }),
    ],
    outputs: [out('value', 'メーター数値'), out('angleDeg', '針角度', 'number', 'deg'), out('edgeStrength', 'エッジ強度'), out('count', '検出数', 'integer')],
  },
  {
    kind: 'inspection', inspectionType: 'onnx-detection', label: 'ONNX物体検出', implemented: 'native',
    note: '推測契約・判断待ち（2026-12-19）。rf-detr: pred_logits[1,Q,C]+pred_boxes[1,Q,4]（cxcywh正規化、sigmoid、クラス別NMS、全クラスが実クラス前提）。yolox: [1,N,5+C]（デコード済みcxcywh入力ピクセル座標、objectness×class、クラス別NMS）。検出矩形をランレングスregionとしてRetRoi[i]（rois）にも出力し、後続のROI入力・マスク演算へ直接渡せる。マスク（計測ROI∩ドメイン）の外接矩形を切り出し、マスク外を25%暗転して入力サイズへリサイズし、検出座標は元画像座標で返す。中心がマスク外の検出は除外する。前処理ブロックの手順を適用後にリサイズします。実機・実モデル未確認。',
    params: onnxBlockParams([
        num('scoreThreshold', 'スコアしきい値', { min: 0, max: 1, default: 0.5, description: 'この値以上の検出だけを返す' }),
        num('nmsThreshold', 'NMS IoUしきい値', { min: 0, max: 1, default: 0.5, description: 'クラス別NMSで重なりがこの値を超えた低スコア検出を除く' }),
        int('maxDetections', '最大検出数', { min: 1, max: 10000, default: 100 }),
    ]),
    outputs: [out('count', '検出数', 'integer'), out('bestScore', '最高スコア'), out('bestLabel', '最高スコアのクラス名', 'string'), out('detections', '検出一覧（label/score/x/y/width/height、元画像座標px）', 'array'), out('detectionsText', '検出要約（label:score;…）', 'string'), out('RetRoi', 'region一覧（RetRoi[i]）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'onnx-segmentation', label: 'セグメンテーション', implemented: 'native',
    note: '推測契約・判断待ち（2026-12-19）。rf-detr-seg: pred_logits[1,Q,C]+pred_boxes[1,Q,4]+pred_masks[1,Q,H,W]（クエリごとに最良クラス、NMSなし）。generic: [1,C,H,W]のargmaxでクラス別面積比（この場合bestScoreは最大クラスの面積比）。maskAreaRatioはマスク（計測ROI∩ドメイン）面積に対する比、重心は元画像座標。各セグメントのピクセルマスクをランレングスregionとしてRetRoi[i]（rois）にも出力し、後続のROI入力・マスク演算へ直接渡せる。scoreThreshold/maskThresholdはrf-detr-segのみ有効（genericはargmax面積比のため使わない）。入力はマスク外接矩形の切り取り＋マスク外25%暗転で、重心がマスク外のセグメントは除外する。前処理ブロックの手順を適用後にリサイズします。実機・実モデル未確認。',
    params: onnxBlockParams([
        num('scoreThreshold', 'スコアしきい値', { min: 0, max: 1, default: 0.5, description: 'rf-detr-segでこの値以上のインスタンスだけを返す。genericでは使わない（argmax面積比のため）' }),
        num('maskThreshold', 'マスクしきい値', { min: 0, max: 1, default: 0.5, description: 'rf-detr-segでsigmoid(マスクlogit)がこの値以上の画素をマスクとする。genericでは使わない' }),
    ]),
    outputs: [out('count', 'セグメント数', 'integer'), out('bestLabel', '最良セグメントのクラス名', 'string'), out('bestScore', '最良スコア（genericでは最大面積比）'), out('maskAreaRatio', '最良マスク面積比（ROI比）'), out('centroidX', '最良マスク重心X', 'number', 'px'), out('centroidY', '最良マスク重心Y', 'number', 'px'), out('segments', 'セグメント一覧（label/score/maskAreaRatio/centroidX/centroidY等）', 'array'), out('RetRoi', 'region一覧（RetRoi[i]）', 'array'), out('rois', 'region一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'onnx-classification', label: 'ONNX分類', implemented: 'native',
    note: '推測契約・判断待ち（2026-12-19）。generic: 出力[1,C]または[C]のlogitsをsoftmaxしtop1とtopKを返す。scoreThresholdは置かない（常にtop1を返し、判定はscore上下限とlabel一致で行う）。マスク（計測ROI∩ドメイン）の外接矩形を切り出し、マスク外を25%暗転して入力サイズへリサイズする。前処理ブロックの手順を適用後にリサイズします。実機・実モデル未確認。',
    params: onnxBlockParams([
        int('topK', 'topK件数', { min: 1, max: 1000, default: 5, description: 'topK出力に含める上位件数（クラス数で頭打ち）' }),
    ]),
    outputs: [out('label', '分類クラス名', 'string'), out('score', '分類スコア'), out('index', '分類クラス番号', 'integer'), out('topK', '上位一覧（label/score/index）', 'array')],
  },
];

export const UNIT_KINDS: UnitTypeDef[] = [
  {
    kind: 'capture', label: '撮像', implemented: 'js',
    note: 'captureUnitNameでシステム登録の撮像条件を指定する（名前優先。captureUnitIdは名前が無い場合のみ使う旧形式の参照で、名前と食い違うIDは使わない）。',
    params: [],
    outputs: [out('frameId', 'フレームID', 'string'), out('sourceId', 'ソースID', 'string'), out('width', '幅', 'integer', 'px'), out('height', '高さ', 'integer', 'px'), out('uri', '画像URI', 'string')],
  },
  { kind: 'preprocess', label: '前処理', implemented: 'js', note: 'captureBlockNameで入力画像ブロックを指定し、preprocessRefNameで参照するシステム前処理（前処理タブで編集）を適用した画像を以降のブロックが名前で参照できる。未選択はエラー。roiRefsでシステムROIを指定するとROI内だけに適用し（複数可、順に適用）、未設定は全画面。ROI付き前処理は結果画像のドメインをそのROIへ制限し（外側は無効・空白）、以降の計測はドメイン∩計測ROIのみ。近傍ステップもドメイン外の生画素を読まない（空白化してから適用）。', params: [], outputs: [out('width','幅','integer','px'),out('height','高さ','integer','px'),out('roiCount','ROI数','integer'),out('roiNames','ROI名一覧','array')] },
  {
    kind: 'position-correction', label: '位置補正', implemented: 'native',
    note: '推測実装・判断待ち。入力画像ブロックとモデル（modelName。方式に応じたテンプレートkind）またはマスター画像（テンプレート）から平行移動・回転・拡大縮小を推定し、以降のブロックが名前参照するとROI座標へ補正を適用する。位置補正（XY・角度θ）。失敗時はpositionCorrectionErrorに理由（基準未検出/座標不足/点配置不良/変換異常/ROI画像外/基準矛盾/入力値無効）を出し、既定は強制NG。roiRefsでシステムROIを指定すると探索範囲になる（NCC方式のみ、複数指定時は最良スコアを採用。推測・判断待ち）。未設定は全画面。探索にもマスク（探索ROI∩ドメイン）と前処理が適用される。ドメインは画像座標のまま運ばれ、補正はROI座標へだけ適用される。',
    params: [
      en('method', '方式', ['orb', 'ncc', 'shape'], { default: 'orb', description: 'orb=特徴点、ncc=テンプレート相関（平行移動のみ）、shape=勾配方向形状マッチング' }),
      num('referenceX', '基準点X（マスター座標）', { unit: 'px', description: '未設定ならマスター中心' }),
      num('referenceY', '基準点Y（マスター座標）', { unit: 'px' }),
      num('minScore', '最小スコア', { min: 0, max: 1, default: 0.3 }),
      num('maxAngleDeg', '許容回転角', { min: 0, max: 180, default: 45, unit: 'deg' }),
      num('minScale', '許容スケール下限', { min: 0.1, max: 4, default: 0.5 }),
      num('maxScale', '許容スケール上限', { min: 0.1, max: 4, default: 2 }),
      bool('allowFailure', '失敗時も補正なしで継続しOK判定可', { default: false }),
    ],
    outputs: [out('dx', '平行移動X', 'number', 'px'), out('dy', '平行移動Y', 'number', 'px'), out('angle', '回転角', 'number', 'deg'), out('scale', 'スケール'), out('score', 'スコア'), out('centerX', '基準点X（実画像）', 'number', 'px'), out('centerY', '基準点Y（実画像）', 'number', 'px'), out('roiCount', 'ROI数', 'integer'), out('roiNames', 'ROI名一覧', 'array')],
  },
  {
    kind: 'logic', label: 'AND/OR判定', implemented: 'js',
    note: '推測実装・判断待ち。targetBlockNamesで参照した先行ブロックの判定を合成する。複数画像系統の判定合成用。',
    params: [
      en('operation', '合成方式', ['and', 'or', 'nand', 'nor', 'majority'], { default: 'and', effect: 'control' }),
      bool('invert', '結果を反転', { default: false, effect: 'control' }),
    ],
    outputs: [out('okCount', 'OK数', 'integer'), out('ngCount', 'NG数', 'integer'), out('total', '対象数', 'integer')],
  },
  { kind: 'inspection', label: '検査', implemented: 'js', note: 'inspectionTypeで検査種別を指定する。種別ごとの定義はINSPECTION_TYPES参照。', params: [], outputs: [] },
  {
    kind: 'mask-op', label: 'マスク演算', implemented: 'js',
    note: 'ランレングス表現のマスク同士（およびシステムROI）に対して、結合(union)・交差(intersection)・差分(difference)・反転(complement)・分割(connection)・穴埋め(fill-holes)・膨張(dilation)・収縮(erosion)・オープニング(opening)・クロージング(closing)を実行し、RetRoi[i]として出力する。入力画像ブロック（captureBlockName）の画像がドメイン（前処理ROI）を持つ場合、入力・出力ともドメインで制限される（反転・膨張でもドメイン外にマスクは生じない）。ドメイン制限が要る場合は前処理ブロックを入力画像に指定する。',
    params: [
      en('operation', '演算', ['union', 'intersection', 'difference', 'complement', 'connection', 'fill-holes', 'dilation', 'erosion', 'opening', 'closing'], { default: 'union', description: '結合/交差/差分/反転/分割/穴埋め/膨張/収縮/オープニング/クロージング' }),
      en('connectivity', '連結性', ['4', '8'], { default: '8', description: '分割(connection)時の連結性' }),
      int('radius', '半径（膨張/収縮/開閉）', { min: 1, max: 100, default: 3, unit: 'px', description: 'dilation/erosion/opening/closingで使用する構造要素の半径' }),
    ],
    outputs: [out('count', 'マスク数', 'integer'), out('area', '面積', 'integer', 'px'), out('areas', '面積一覧', 'array'), out('RetRoi', 'マスク一覧（RetRoi[i]）', 'array'), out('rois', 'マスク一覧（RetRoiと同じ）', 'array')],
  },
  {
    kind: 'track', label: '追跡（エンティティ管理）', implemented: 'js',
    note: 'roiBlockName（必須）で指定した任意のRetRoi出力ブロックのregionをフレーム間で追跡し、ID付きエンティティ管理（見失い猶予maxMissed）とライン通過・ROI進入判定を行う。roi-enter / roi-line* では roiRefs でシステムROI（矩形・フリーハンド・直線・フリーライン）を指定する。outputMode="crossed"にすると条件成立した瞬間のエンティティだけをRetRoiへ出力し、後続のimage-save等へ直結できる。',
    params: [
      num('iouThreshold', 'IoUしきい値', { min: 0, max: 1, default: 0.2 }),
      num('maxDistanceRatio', '最大移動距離比（対角比）', { min: 0, max: 2, default: 0.35 }),
      int('maxMissed', '見失い猶予フレーム数', { min: 0, max: 100, default: 3 }),
      int('minHits', '確定ヒット数', { min: 1, max: 100, default: 1 }),
      en('crossLine', '通過ライン / ROI判定', ['none', 'vertical-right-to-left', 'vertical-left-to-right', 'horizontal-top-to-bottom', 'horizontal-bottom-to-top', 'roi-enter', 'roi-line', 'roi-line-left-to-right', 'roi-line-right-to-left'], { default: 'none' }),
      num('linePosition', 'ライン位置（0〜1）', { min: 0, max: 1, default: 0.5 }),
      en('outputMode', 'RetRoi出力対象', ['active', 'crossed'], { default: 'active' }),
    ],
    outputs: [
      out('count', '追跡中エンティティ数', 'integer'),
      out('crossedCount', '今フレーム通過数', 'integer'),
      out('totalCrossed', '累計通過数', 'integer'),
      out('enteredCount', '新規出現数', 'integer'),
      out('exitedCount', '消失数', 'integer'),
      out('tracks', '追跡エンティティ一覧', 'array'),
      out('crossedTracks', '今フレーム通過一覧', 'array'),
      out('RetRoi', 'region一覧（RetRoi[i]）', 'array'),
      out('rois', 'region一覧（RetRoiと同じ）', 'array'),
    ],
  },
  {
    kind: 'image-save', label: '画像保存', implemented: 'js',
    note: 'captureBlockName（必須）の画像を全画面またはROI範囲で切り抜いて保存する。roiRefs（システムROI）またはroiBlockName（エリア抽出・ブロブ・最小矩形/円・マスク演算・OCR・コード読取・pose-mlkit・face・object-mlkit・onnx-detection・onnx-segmentation・trackのRetRoi）を指定でき、未設定なら全画面を保存する。保存先はアプリ外部フォルダの saved_images/<subdir>/。',
    params: [
      en('target', '保存対象', ['all', 'first', 'largest'], { default: 'all' }),
      int('padding', '余白（パディング）', { min: 0, max: 500, default: 0, unit: 'px' }),
      en('maskOutside', 'マスク外の処理', ['none', 'darken'], { default: 'none' }),
      en('format', '画像形式', ['jpg', 'png'], { default: 'jpg' }),
      int('quality', 'JPEG品質', { min: 1, max: 100, default: 90 }),
      str('prefix', 'ファイル名接頭辞（空ならブロック名）', { default: '' }),
      str('subdir', 'サブフォルダ名（任意）', { default: '' }),
      int('maxCount', '最大保存枚数', { min: 1, max: 100, default: 10 }),
    ],
    outputs: [out('count', '保存枚数', 'integer'), out('saved', '保存完了', 'boolean'), out('file', '保存ファイル（先頭）', 'string'), out('files', '保存ファイル一覧', 'array'), out('width', '幅（先頭）', 'integer', 'px'), out('height', '高さ（先頭）', 'integer', 'px')],
  },
  {
    kind: 'switch', label: '分岐', implemented: 'js',
    note: 'cases配列に条件とユニット列（またはjobNameで呼出先ジョブ）を持つ。conditionの無いケースがdefault。フォールスルーしない。',
    params: [
      int('maxDepth', '深さ上限', { min: 1, max: 100, default: 10, effect: 'control' }),
    ],
    outputs: [out('case', '選択ケース', 'string'), out('judgement', '呼出先判定', 'string')],
  },
  {
    kind: 'state-machine', label: '状態遷移（作業支援）', implemented: 'js',
    note: 'cases配列を状態一覧として使う（label=状態名、unitsまたはjobNameがその状態の処理、guidanceが手順提示文、terminal=trueの状態に入ると処理実行後にOK終了）。現在状態はparams.stateVariable（system.名前のシステム変数、必須）に持ち、遷移のたびに書き戻す。既定は毎回initialStateから開始し、resumeState=trueのときだけ変数の現在値から再開する。transitionsは上から評価し、conditionなしは無条件。一致なしはcontinuous=trueならpollIntervalMs待って同じ状態を再実行（連続監視）、falseならNG。手順提示画面のボタン（次へ/戻る/ジャンプ/終了）でも遷移でき、イベント記録（transitions出力）にreason付きで残る。状態timeoutSeconds超過でtimeoutNextへ、処理例外はerrorNextへ。',
    params: [
      str('stateVariable', '状態変数（system.名前）', { default: 'system.状態', effect: 'control', description: '現在状態を持つシステム変数。設定タブで文字列変数として宣言し、永続化すると再起動後も状態が残る' }),
      str('initialState', '開始状態', { default: '', effect: 'control', description: '状態変数が空のときの開始状態（状態一覧の名前）' }),
      bool('resumeState', '前回の状態から再開', { default: false, effect: 'control', description: '有効にすると状態変数の現在値から再開する。無効（既定）は毎回initialStateから開始する' }),
      bool('continuous', '連続監視（一致まで再実行）', { default: false, effect: 'control', description: '遷移条件が一致するまでpollIntervalMs間隔で同じ状態を再実行する。ボタン遷移も受け付ける' }),
      int('pollIntervalMs', '監視間隔', { min: 50, max: 60000, default: 500, unit: 'ms', effect: 'control' }),
      int('maxTransitions', '最大遷移回数', { min: 1, max: 100000, default: 100, effect: 'control' }),
      num('timeoutSeconds', '全体タイムアウト（0で無効）', { min: 0, default: 0, unit: 's', effect: 'control' }),
      int('maxDepth', '深さ上限（状態ジョブ呼出）', { min: 1, max: 100, default: 10, effect: 'control' }),
    ],
    outputs: [
      out('state', '最終状態', 'string'),
      out('transitionCount', '遷移回数', 'integer'),
      out('transitions', '遷移イベント記録（from/to/at/stayMs/reason）', 'array'),
      out('stateDurations', '状態別滞在時間合計ms', 'object'),
      out('transitionsText', '遷移記録（文字列要約、CSV用）', 'string'),
      out('stateDurationsText', '状態別滞在時間（文字列要約、CSV用）', 'string'),
      out('polls', '監視再実行回数', 'integer'),
      out('elapsedMs', '実行時間', 'integer', 'ms'),
    ],
  },
  {
    kind: 'repeat', label: '繰り返し', implemented: 'js',
    note: 'body配列のユニット列、またはparams.jobNameで指定したジョブを繰り返す。',
    params: [
      str('jobName', '実行ジョブ（空なら本体ブロック）', { default: '', effect: 'control' }),
      en('stopOn', '中断条件', ['none', 'ok', 'ng'], { default: 'none', effect: 'control', description: '実行ジョブの判定で途中終了（ok=リトライ成功で終了、ng=失敗で即中断）' }),
      int('count', '回数', { min: 0, max: 100000, default: 3, effect: 'control' }),
      int('maxCount', '最大回数', { min: 0, max: 100000, default: 100, effect: 'control' }),
      num('timeoutSeconds', 'タイムアウト', { min: 0, default: 60, unit: 's', effect: 'control' }),
      str('until', '終了条件式', { default: '', effect: 'control', description: '成立したら繰り返しを抜ける式' }),
      int('maxDepth', '深さ上限', { min: 1, max: 100, default: 10, effect: 'control' }),
    ],
    outputs: [out('timeout', 'タイムアウト', 'boolean'), out('iterations', '実行回数', 'integer'), out('lastJudgement', '最終判定', 'string')],
  },
  { kind: 'break', label: '繰り返しを抜ける', implemented: 'js', params: [], outputs: [] },
  { kind: 'continue', label: '次の繰り返しへ', implemented: 'js', params: [], outputs: [] },
  {
    kind: 'wait', label: '手動待機', implemented: 'js',
    params: [
      str('title', 'タイトル（省略可）', { default: '', effect: 'control', description: 'ダイアログ上部の見出し。空ならブロック名を表示' }),
      str('message', '表示文', { default: 'ステップ2', effect: 'control' }),
      str('buttons', 'ボタン一覧（カンマ区切り・空で既定）', { default: '', effect: 'control', description: '例: OK, NG, 再撮像。空欄なら「次へ」「途中終了」' }),
      bool('showCancel', '途中終了ボタンを表示', { default: true, effect: 'control', description: 'ボタン一覧を指定したときも「途中終了」を残すか' }),
      num('timeoutSeconds', 'タイムアウト（0で無効）', { min: 0, default: 0, unit: 's', effect: 'control' }),
      en('timeoutAction', 'タイムアウト時の動作', ['ng-next', 'abort'], { default: 'ng-next', effect: 'control' }),
    ],
    outputs: [out('action', '操作', 'string'), out('button', '押下ボタン', 'string'), out('buttonIndex', 'ボタン番号', 'integer'), out('reason', '理由', 'string')],
  },
  {
    kind: 'setup-confirm', label: '段取り確認', implemented: 'js',
    note: '作業者選択と確認項目チェックを専用シートで表示し、全項目チェックで「確認完了」が押せる。「途中終了」はジョブをNG終了する。シミュレーションではシートを出さず、作業者は候補の先頭・全項目完了として扱う。',
    params: [
      str('operators', '作業者候補（カンマ区切り・空で選択なし）', { default: '', effect: 'control', description: '例: 山田, 佐藤, 鈴木' }),
      str('checks', '確認項目（カンマ区切り）', { default: '', effect: 'control', description: '例: 治具セット済み, 初品確認済み' }),
      str('message', '表示文', { default: '段取りを確認してください', effect: 'control' }),
    ],
    outputs: [out('operator', '作業者', 'string'), out('checksText', '完了項目（カンマ区切り）', 'string'), out('allDone', '全項目完了', 'boolean'), out('action', '操作', 'string')],
  },
  {
    kind: 'vibrate', label: '振動', implemented: 'js',
    note: '画面を見ずに結果を確認するための振動。success=短く1回、error=長め2回、short=短く、long=長く。シミュレーションでは振動しない。',
    params: [
      en('pattern', 'パターン', ['success', 'error', 'short', 'long'], { default: 'success', effect: 'control' }),
      int('repeat', '回数', { min: 1, max: 10, default: 1, effect: 'control' }),
    ],
    outputs: [out('pattern', 'パターン', 'string'), out('repeat', '回数', 'integer')],
  },
  {
    kind: 'arithmetic', label: '四則演算', implemented: 'js',
    params: [str('expression', '代入式（複数行可）', { default: '', effect: 'control', description: '例: job.NG数 = job.NG数 + 1' })],
    outputs: [],
  },
  {
    kind: 'job-call', label: 'ジョブ呼出', implemented: 'js',
    note: 'params.jobNameで呼出先ジョブ名を指定する（旧jobIdも読む）。連鎖時にユニット名衝突をチェックする。',
    params: [
      str('jobName', '呼出先ジョブ名', { default: '', effect: 'control' }),
      int('maxDepth', '深さ上限', { min: 1, max: 100, default: 10, effect: 'control' }),
    ],
    outputs: [out('judgement', '呼出先判定', 'string')],
  },
  {
    kind: 'job-end', label: 'ジョブ終了', implemented: 'js',
    params: [en('judgement', '終了判定', ['OK', 'NG'], { default: 'OK', effect: 'control' })],
    outputs: [],
  },
  {
    kind: 'communication', label: '通信', implemented: 'js',
    params: [
      en('protocol', 'プロトコル', ['http', 'tcp', 'udp', 'mqtt'], { default: 'http', effect: 'communication' }),
      str('url', 'URL（http/mqtt）', { default: '', effect: 'communication' }),
      str('host', 'ホスト（tcp/udp）', { default: '', effect: 'communication' }),
      int('port', 'ポート（tcp/udp）', { min: 1, max: 65535, effect: 'communication' }),
      str('topic', 'トピック（mqtt）', { default: 'inspection/result', effect: 'communication' }),
      en('method', 'HTTPメソッド', ['GET', 'POST', 'PUT', 'DELETE'], { default: 'POST', effect: 'communication' }),
      str('payload', '送信データ', { default: '{}', effect: 'communication' }),
      int('timeoutMs', 'タイムアウト', { min: 100, max: 60000, default: 5000, unit: 'ms', effect: 'communication' }),
    ],
    outputs: [out('sent', '送信完了', 'boolean'), out('status', 'HTTPステータス', 'integer'), out('ok', 'HTTP成功', 'boolean')],
  },
  {
    kind: 'plc', label: 'PLC（三菱MC）', implemented: 'js',
    params: [
      en('series', 'シリーズ', ['Q', 'iQ-R'], { default: 'Q', effect: 'communication' }),
      en('frame', 'フレーム', ['3E-binary', '4E-binary', '3E-ascii', '4E-ascii'], { default: '3E-binary', effect: 'communication', description: '現在は3Eバイナリのみ実装' }),
      str('host', 'ホスト', { default: '192.168.0.10', effect: 'communication' }),
      int('port', 'ポート', { min: 1, max: 65535, default: 5000, effect: 'communication' }),
      str('device', 'デバイス', { default: 'D', effect: 'communication' }),
      int('address', 'アドレス', { min: 0, default: 100, effect: 'communication' }),
      en('operation', '操作', ['read', 'write'], { default: 'read', effect: 'communication' }),
      int('count', '点数', { min: 1, max: 960, default: 1, effect: 'communication' }),
      int('value', '書込値', { default: 0, effect: 'communication' }),
      str('values', '書込値一覧（カンマ区切り、複数点書込時）', { default: '', effect: 'communication', description: '例: 100,200,300。指定時は点数と一致させる' }),
    ],
    outputs: [out('sent', '送信完了', 'boolean'), out('endCode', '終了コード', 'integer'), out('values', '読出値一覧', 'array')],
  },
];

// Preprocess parameter keys, choices and defaults follow the IJToolsUsingOpenCV
// dialogs (OCV_GaussianBlur, OCUtil_BluredImageDiff, OCV_Threshold,
// OCV_Canny, OCV_MedianBlur, OCV_MorphologyEx,
// OCV_BilateralFilter) so settings transfer between the two tools.
const BORDER_TYPES = ['BORDER_CONSTANT', 'BORDER_REPLICATE', 'BORDER_REFLECT', 'BORDER_REFLECT101', 'BORDER_ISOLATED'];
export const PREPROCESS_TYPES: { type: string; label: string; params: ParamDef[] }[] = [
  { type: 'grayscale', label: 'グレースケール化', params: [en('method', 'method', ['mean', 'weighted', 'R', 'G', 'B', 'H', 'S', 'V', 'R-G', 'G-B', 'B-R'], { default: 'mean', description: 'mean=単純平均, weighted=加重平均, R/G/B/H/S/V=チャンネル抽出, R-G等=チャンネル差分' }), num('offset', 'offset（差分用）', { min: -255, max: 255, default: 128 })] },
  { type: 'channel-extract', label: 'チャンネル抽出（RGB/HSV）', params: [en('channel', 'channel', ['R', 'G', 'B', 'H', 'S', 'V'], { default: 'R' })] },
  { type: 'blur', label: 'ぼかし', params: [int('ksize_x', 'ksize_x', { min: 1, max: 201, default: 3, description: '奇数化する' }), int('ksize_y', 'ksize_y', { min: 1, max: 201, default: 3, description: '奇数化する' }), num('sigma_x', 'sigma_x', { min: 0, default: 0 }), num('sigma_y', 'sigma_y', { min: 0, default: 0 }), en('borderType', 'borderType', BORDER_TYPES, { default: 'BORDER_REFLECT' })] },
  { type: 'smoothed-difference', label: '平滑化差分', params: [int('small_ksize_x', 'small_ksize_x', { min: 1, max: 201, default: 3 }), int('small_ksize_y', 'small_ksize_y', { min: 1, max: 201, default: 3 }), int('large_ksize_x', 'large_ksize_x', { min: 1, max: 401, default: 31 }), int('large_ksize_y', 'large_ksize_y', { min: 1, max: 401, default: 31 }), num('offset', 'offset', { default: 128 }), en('borderType', 'borderType', BORDER_TYPES, { default: 'BORDER_REFLECT' })] },
  { type: 'threshold', label: '2値化', params: [num('thresh', 'thresh', { min: 0, max: 255, default: 125 }), num('maxval', 'maxval', { min: 0, max: 255, default: 255 }), en('type', 'type', ['THRESH_BINARY', 'THRESH_BINARY_INV', 'THRESH_TRUNC', 'THRESH_TOZERO', 'THRESH_TOZERO_INV', 'THRESH_OTSU', 'THRESH_OTSU_INV', 'THRESH_TRIANGLE'], { default: 'THRESH_BINARY', description: 'otsu/triangleではthreshは自動決定' })] },
  { type: 'auto-threshold', label: '自動2値化', params: [en('method', 'method', ['OTSU', 'TRIANGLE'], { default: 'OTSU' }), en('type', 'type', ['THRESH_BINARY', 'THRESH_BINARY_INV'], { default: 'THRESH_BINARY' }), num('maxval', 'maxval', { min: 0, max: 255, default: 255 })] },
  { type: 'invert', label: '反転', params: [] },
  { type: 'contrast', label: 'コントラスト', params: [num('factor', '係数alpha', { min: 0, max: 10, default: 1.2 }), num('beta', 'オフセットbeta', { min: -255, max: 255, default: 0 })] },
  { type: 'edge', label: 'エッジ抽出', params: [num('threshold1', 'threshold1', { min: 0, max: 255, default: 0 }), num('threshold2', 'threshold2', { min: 0, max: 255, default: 0 })] }, // fast-opencv CannyはapertureSize/L2gradientを受けないため引数化しない
  { type: 'color-extract', label: '色抽出', params: [num('hue', '色相', { min: 0, max: 360, default: 0, unit: 'deg' }), num('hueTolerance', '色相許容幅（半幅）', { min: 1, max: 180, default: 15, unit: 'deg' }), int('saturationMin', '彩度下限', { min: 0, max: 255, default: 50 }), int('valueMin', '明度下限', { min: 0, max: 255, default: 50 })] },
  { type: 'median', label: 'メディアン', params: [int('ksize', 'ksize', { min: 1, max: 51, default: 3, description: '奇数化する' })] },
  { type: 'morphology', label: 'モルフォロジー', params: [en('operation', 'operation', ['MORPH_ERODE', 'MORPH_DILATE', 'MORPH_OPEN', 'MORPH_CLOSE', 'MORPH_GRADIENT', 'MORPH_TOPHAT', 'MORPH_BLACKHAT'], { default: 'MORPH_ERODE' }), en('shape', 'shape', ['MORPH_RECT', 'MORPH_CROSS', 'MORPH_ELLIPSE'], { default: 'MORPH_RECT' }), int('ksize_x', 'ksize_x', { min: 1, max: 201, default: 3 }), int('ksize_y', 'ksize_y', { min: 1, max: 201, default: 3 }), int('iterations', 'iterations', { min: 1, max: 100, default: 1 })] },
  { type: 'range-threshold', label: '範囲2値化', params: [num('min', '範囲下限', { min: 0, max: 255, default: 0 }), num('max', '範囲上限', { min: 0, max: 255, default: 128 }), num('insideValue', '範囲内の値', { min: 0, max: 255, default: 255 }), num('outsideValue', '範囲外の値', { min: 0, max: 255, default: 0 })] },
  { type: 'min-filter', label: '最小値フィルター（収縮）', params: [int('ksize_x', 'ksize_x', { min: 1, max: 201, default: 3 }), int('ksize_y', 'ksize_y', { min: 1, max: 201, default: 3 }), int('iterations', 'iterations', { min: 1, max: 100, default: 1 })] },
  { type: 'max-filter', label: '最大値フィルター（膨張）', params: [int('ksize_x', 'ksize_x', { min: 1, max: 201, default: 3 }), int('ksize_y', 'ksize_y', { min: 1, max: 201, default: 3 }), int('iterations', 'iterations', { min: 1, max: 100, default: 1 })] },
  { type: 'bilateral', label: 'バイラテラル', params: [int('diameter', 'diameter', { min: 0, max: 50, default: 5 }), num('sigmaColor', 'sigmaColor', { min: 0, default: 15 }), num('sigmaSpace', 'sigmaSpace', { min: 0, default: 8 }), en('borderType', 'borderType', BORDER_TYPES, { default: 'BORDER_REFLECT' })] },
  { type: 'resize', label: 'リサイズ', params: [en('mode', '指定方式', ['pixel', 'percent'], { default: 'percent', description: 'pixel=幅・高さ(px), percent=倍率(%)' }), int('width', '幅（px）', { min: 1, max: 16384 }), int('height', '高さ（px）', { min: 1, max: 16384 }), num('widthPercent', '幅（%）', { min: 1, max: 1000 }), num('heightPercent', '高さ（%）', { min: 1, max: 1000 })] },
];

export function findUnitType(kind: string, inspectionType?: string): UnitTypeDef | null {
  if (kind === 'inspection') return INSPECTION_TYPES.find((t) => t.inspectionType === inspectionType) ?? null;
  return UNIT_KINDS.find((t) => t.kind === kind) ?? null;
}

// Legacy judgement params read by older jobs. New jobs use the judgement list.
export const LEGACY_JUDGEMENT_PARAMS = ['minMean', 'maxMean', 'minCount', 'minScore', 'allowPositionCorrectionFailure'];

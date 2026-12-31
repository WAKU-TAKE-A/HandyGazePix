// Display labels for enum values (2026-12-26). JSON values never
// change; only what the GUI shows. Technical proper names (OpenCV
// constants TM_*/THRESH_*/MORPH_*/BORDER_*, model contracts such as
// rf-detr, protocols) stay as-is on purpose: they are the names used
// in IJToolsUsingOpenCV / OpenCV documentation and in the JSON.
import type { SourceKind } from './types';
import { findUnitType } from './unitCatalog';

export const SOURCE_KIND_LABELS: Record<SourceKind, string> = {
  'phone-back': 'スマホ背面カメラ',
  'phone-front': 'スマホ前面カメラ',
  'usb-uvc': 'USBカメラ',
  'axis-vapix': 'Axisカメラ',
  onvif: 'ONVIFカメラ',
  'image-file': '画像ファイル',
  folder: 'フォルダ',
};

export function sourceKindLabel(kind: string): string {
  return (SOURCE_KIND_LABELS as Record<string, string>)[kind] ?? kind;
}

export const FOCUS_MODE_LABELS: Record<string, string> = {
  tap: 'タップAF',
  center: '中央AF',
  continuous: '常時AF',
  'manual-distance': '手動距離（未対応）',
};

export function focusModeLabel(mode: string): string {
  return FOCUS_MODE_LABELS[mode] ?? mode;
}

// Capture-condition settings (CaptureUnit.settings). Field labels for
// the GUI plus the enum values; JSON keys/values never change.
export const CAPTURE_SETTING_LABELS: Record<string, string> = {
  captureMode: '撮像方式',
  exposureBias: '露出補正',
  zoom: 'ズーム',
  flash: 'フラッシュ',
  torch: 'トーチ（常時点灯）',
  photoQualityBalance: '画質／速度バランス',
  aeLock: 'AEロック',
  awbLock: 'AWBロック',
  iso: 'ISO感度（未対応）',
  shutterSpeedUs: 'シャッター速度μs（未対応）',
  axisExposureMode: '露出モード',
  axisWhiteBalanceMode: 'ホワイトバランスモード',
  axisExposureValue: '露出値',
  axisBrightness: '明るさ',
  axisContrast: 'コントラスト',
  axisColorLevel: '色の濃さ',
  axisSharpness: 'シャープネス',
  axisMaxGain: '最大ゲイン',
  axisMaxExposureTimeUs: '最大露出時間（μs）',
  axisRedBalance: '赤バランス',
  axisBlueBalance: '青バランス',
  axisResolution: '解像度',
  axisCompression: '圧縮率',
  axisCamera: 'カメラ番号',
};

export function captureSettingLabel(key: string): string {
  return CAPTURE_SETTING_LABELS[key] ?? key;
}

export const CAPTURE_MODE_LABELS: Record<string, string> = {
  photo: '静止画（高解像度）',
  snapshot: 'プレビュー（高速・低解像度）',
};

export const FLASH_LABELS: Record<string, string> = {
  off: 'オフ',
  on: 'オン',
  auto: '自動',
};

export const PHOTO_QUALITY_BALANCE_LABELS: Record<string, string> = {
  speed: '速度優先',
  balanced: 'バランス',
  quality: '画質優先',
};

export const AXIS_EXPOSURE_MODE_LABELS: Record<string, string> = {
  auto: '自動',
  hold: 'ホールド（固定）',
  flickerfree50: 'フリッカーフリー50Hz',
  flickerfree60: 'フリッカーフリー60Hz',
};

export const AXIS_WHITE_BALANCE_MODE_LABELS: Record<string, string> = {
  auto: '自動',
  auto_indoor: '自動（屋内）',
  auto_outdoor: '自動（屋外）',
  hold: 'ホールド（固定）',
  manual: '手動',
  fixed_outdoor1: '固定（屋外1）',
  fixed_outdoor2: '固定（屋外2）',
  fixed_indoor: '固定（屋内）',
  fixed_fluor1: '固定（蛍光灯1）',
  fixed_fluor2: '固定（蛍光灯2）',
};

export const AUTH_MODE_LABELS: Record<string, string> = {
  none: 'なし',
  basic: 'Basic認証',
  digest: 'Digest認証',
};

// Semantic enum option values across the catalog (inspection /
// preprocess / communication params). Values not listed here are
// shown raw: OpenCV constants, channel letters (R/G/B/H/S/V),
// numbers ('4'/'8'), OK/NG, HTTP methods, PLC series/frames.
const ENUM_OPTION_LABELS: Record<string, string> = {
  auto: '自動',
  fixed: '固定',
  photo: '静止画（高解像度）',
  snapshot: 'プレビュー（高速・低解像度）',
  'vertical-right-to-left': '縦線（右→左）',
  'vertical-left-to-right': '縦線（左→右）',
  'horizontal-top-to-bottom': '横線（上→下）',
  'horizontal-bottom-to-top': '横線（下→上）',
  'roi-enter': 'ROI進入（システムROI内）',
  'roi-line': 'ROI線通過（直線/フリーライン・両方向）',
  'roi-line-left-to-right': 'ROI線通過（線の向き左→右）',
  'roi-line-right-to-left': 'ROI線通過（線の向き右→左）',
  active: '追跡中のすべて',
  crossed: 'ライン通過のみ',
  // capture settings enum values (flash / photoQualityBalance / Axis modes)
  off: 'オフ',
  on: 'オン',
  speed: '速度優先',
  balanced: 'バランス',
  quality: '画質優先',
  hold: 'ホールド（固定）',
  manual: '手動',
  flickerfree50: 'フリッカーフリー50Hz',
  flickerfree60: 'フリッカーフリー60Hz',
  auto_indoor: '自動（屋内）',
  auto_outdoor: '自動（屋外）',
  fixed_outdoor1: '固定（屋外1）',
  fixed_outdoor2: '固定（屋外2）',
  fixed_indoor: '固定（屋内）',
  fixed_fluor1: '固定（蛍光灯1）',
  fixed_fluor2: '固定（蛍光灯2）',
  dark: '暗い側',
  light: '明るい側',
  none: 'なし',
  laplacian: 'ラプラシアン',
  largest: '最大のみ',
  first: '先頭のみ',
  all: 'すべて',
  darken: 'マスク外を暗転',
  jpg: 'JPEG',
  png: 'PNG',
  'bounding-rect': '最小水平矩形',
  'min-area-rect': '最小回転矩形',
  'enclosing-circle': '最小外接円',
  'inscribed-rect': '最大内接矩形',
  'inscribed-rotated-rect': '最大内接回転矩形',
  'inscribed-circle': '最大内接円',
  x: '幅方向（x）',
  y: '高さ方向（y）',
  'dark-to-light': '暗→明',
  'light-to-dark': '明→暗',
  'center-dark': '中央が暗い',
  'center-light': '中央が明るい',
  orb: 'ORB特徴点',
  ncc: 'NCCテンプレート相関',
  shape: '形状マッチング（勾配方向）',
  and: 'AND（すべて）',
  or: 'OR（いずれか）',
  nand: 'NAND',
  nor: 'NOR',
  majority: '多数決',
  union: '結合',
  intersection: '交差',
  difference: '差分',
  complement: '反転',
  connection: '分割（連結成分）',
  'fill-holes': '穴埋め',
  dilation: '膨張',
  erosion: '収縮',
  opening: 'オープニング',
  closing: 'クロージング',
  'ng-next': 'NGで次へ進む',
  abort: 'ジョブを中止',
  read: '読み取り',
  write: '書き込み',
  mean: '単純平均',
  weighted: '加重平均',
  generic: '汎用（generic）',
  true: '有効',
  false: '無効',
  pixel: 'ピクセル指定',
  percent: '％指定',
};

export const STOP_ON_LABELS: Record<string, string> = {
  none: '中断しない（上限まで）',
  ok: 'OKで終了（リトライ用）',
  ng: 'NGで中断',
};

export function stopOnLabel(value: string): string {
  return STOP_ON_LABELS[value] ?? value;
}

export function enumOptionLabel(value: string): string {
  return ENUM_OPTION_LABELS[value] ?? value;
}

/** Block kind / inspection type label for job cards, from the catalog. */
export function unitKindLabel(kind: string, inspectionType?: string): string {
  const def = findUnitType(kind, inspectionType);
  if (def) return def.label;
  return inspectionType ? `${kind} / ${inspectionType}` : kind;
}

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
  dark: '暗い側',
  light: '明るい側',
  none: 'なし',
  laplacian: 'ラプラシアン',
  largest: '最大のみ',
  all: 'すべて',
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
};

export function enumOptionLabel(value: string): string {
  return ENUM_OPTION_LABELS[value] ?? value;
}

/** Block kind / inspection type label for job cards, from the catalog. */
export function unitKindLabel(kind: string, inspectionType?: string): string {
  const def = findUnitType(kind, inspectionType);
  if (def) return def.label;
  return inspectionType ? `${kind} / ${inspectionType}` : kind;
}

import type { Roi } from './types';

// Position correction (推測実装・判断待ち, Vision Edition 位置補正準拠):
// a similarity transform (translation + rotation + uniform scale) estimated
// from a master/template image is applied to ROI coordinates defined in
// master coordinates, so inspection ROIs follow the workpiece.
// Failure reasons are distinguished so the operator can tell why it failed.
export interface SimilarityTransform {
  dx: number; // translation of the reference point, px
  dy: number;
  angleDeg: number; // clockwise positive in image coordinates
  scale: number;
  referenceX: number; // reference point in master coordinates
  referenceY: number;
  centerX: number; // reference point in the actual image
  centerY: number;
  score: number;
}

export type PositionCorrectionFailure =
  | '基準未検出' // reference not found / score below threshold
  | '座標不足' // not enough correspondences
  | '点配置不良' // degenerate point layout
  | '変換異常' // angle/scale outside allowed range
  | 'ROI画像外' // corrected ROI falls outside the image
  | '基準矛盾' // inconsistent reference (e.g. template size mismatch)
  | '入力値無効'; // invalid parameters

export function applySimilarity(
  t: SimilarityTransform,
  x: number,
  y: number,
): { x: number; y: number } {
  const rad = (t.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const lx = (x - t.referenceX) * t.scale;
  const ly = (y - t.referenceY) * t.scale;
  return {
    x: t.centerX + lx * cos - ly * sin,
    y: t.centerY + lx * sin + ly * cos,
  };
}

/** Transform an ROI from master coordinates into actual-image coordinates. */
export function transformRoi(roi: Roi, t: SimilarityTransform): Roi {
  const center = applySimilarity(t, roi.x + roi.width / 2, roi.y + roi.height / 2);
  const width = roi.width * t.scale;
  const height = roi.height * t.scale;
  const out: Roi = {
    ...roi,
    x: center.x - width / 2,
    y: center.y - height / 2,
    width,
    height,
    angle: (roi.angle ?? 0) + t.angleDeg,
  };
  if (roi.points) out.points = roi.points.map((pt) => applySimilarity(t, pt.x, pt.y));
  if (roi.lineWidth) out.lineWidth = roi.lineWidth * t.scale;
  // Anchor ROIs are size-relative, not master-coordinate; correction does
  // not apply to them (they already follow the image size).
  if (roi.anchor && roi.anchor !== 'arbitrary') return roi;
  return out;
}

export function roiOutsideImage(roi: Roi, imageWidth: number, imageHeight: number): boolean {
  if (!imageWidth || !imageHeight) return false;
  return roi.x + roi.width < 0 || roi.y + roi.height < 0 || roi.x > imageWidth || roi.y > imageHeight;
}

export interface CorrectionLimits {
  minScore?: number;
  maxAngleDeg?: number;
  minScale?: number;
  maxScale?: number;
}

/** Classify a raw matcher result into a transform or a named failure. */
export function classifyCorrection(
  raw: { score?: number; centerX?: number; centerY?: number; angleDeg?: number; scale?: number; matches?: number; inliers?: number },
  reference: { x: number; y: number },
  limits: CorrectionLimits = {},
): { ok: true; transform: SimilarityTransform } | { ok: false; failure: PositionCorrectionFailure; detail: string } {
  const score = raw.score ?? 0;
  if (!Number.isFinite(score) || raw.centerX === undefined || raw.centerY === undefined ||
      !Number.isFinite(raw.centerX) || !Number.isFinite(raw.centerY)) {
    return { ok: false, failure: '入力値無効', detail: 'マッチャー出力に有限の中心座標・スコアがありません' };
  }
  if (raw.matches !== undefined && raw.matches < 4) {
    return { ok: false, failure: '座標不足', detail: `対応点が${raw.matches}点しかありません` };
  }
  if (raw.inliers !== undefined && raw.matches !== undefined && raw.matches >= 4 && raw.inliers < 4) {
    return { ok: false, failure: '点配置不良', detail: `インライアが${raw.inliers}点しかありません` };
  }
  const minScore = limits.minScore ?? 0.3;
  if (score < minScore) {
    return { ok: false, failure: '基準未検出', detail: `スコア${score.toFixed(3)}が下限${minScore}未満です` };
  }
  const angleDeg = raw.angleDeg ?? 0;
  const scale = raw.scale ?? 1;
  const maxAngle = limits.maxAngleDeg ?? 45;
  if (Math.abs(angleDeg) > maxAngle) {
    return { ok: false, failure: '変換異常', detail: `回転角${angleDeg.toFixed(1)}度が許容±${maxAngle}度を超えています` };
  }
  const minScale = limits.minScale ?? 0.5;
  const maxScale = limits.maxScale ?? 2;
  if (!(scale >= minScale && scale <= maxScale)) {
    return { ok: false, failure: '変換異常', detail: `スケール${scale.toFixed(3)}が許容${minScale}〜${maxScale}の外です` };
  }
  return {
    ok: true,
    transform: {
      dx: raw.centerX - reference.x,
      dy: raw.centerY - reference.y,
      angleDeg,
      scale,
      referenceX: reference.x,
      referenceY: reference.y,
      centerX: raw.centerX,
      centerY: raw.centerY,
      score,
    },
  };
}

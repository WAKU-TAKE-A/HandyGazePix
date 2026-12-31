// Pure crop-rect and filename helpers for the general-purpose `image-save` block.
// Works with full-frame, system ROIs, or any RetRoi-producing block (area, blob,
// geometry, mask-op, ocr, barcode, pose-mlkit, face, object-mlkit,
// onnx-detection, onnx-segmentation, track).
import { effectiveRegion } from './domain';
import { regionStats } from './region';
import type { Roi, RunLengthRegion } from './types';

export type ImageSaveTarget = 'all' | 'first' | 'largest';
export type ImageSaveMaskOutside = 'none' | 'darken';
export type ImageSaveFormat = 'jpg' | 'png';

export interface CropRectItem {
  x: number;
  y: number;
  width: number;
  height: number;
  area: number;
  roiName: string;
  region?: RunLengthRegion;
}

export interface CropRectOptions {
  target: ImageSaveTarget;
  padding: number;
  maxCount: number;
  domain?: RunLengthRegion;
}

export function sanitizePathSegment(raw: string, fallback = 'image'): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function buildSavedImageFileName(
  prefix: string,
  blockName: string,
  index: number,
  total: number,
  format: ImageSaveFormat,
  date = new Date(),
): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const base = sanitizePathSegment(prefix || blockName, 'image');
  const idx = total > 1 ? `_${pad(index + 1, 3)}` : '';
  const ext = format === 'png' ? 'png' : 'jpg';
  return `${stamp}_${base}${idx}.${ext}`;
}

/**
 * Compute clipped crop rectangles in frame pixel coordinates for the `image-save` block.
 * - When `rois` is empty, returns a single full-frame item.
 * - Otherwise converts each ROI via `effectiveRegion` + `regionStats`, skips empty
 *   regions, selects by `target` (`all` / `first` / `largest`), and applies `padding`.
 */
export function computeCropRects(
  rois: Roi[],
  frameWidth: number,
  frameHeight: number,
  opts: CropRectOptions,
): CropRectItem[] {
  const fw = Math.round(frameWidth);
  const fh = Math.round(frameHeight);
  if (fw <= 0 || fh <= 0) return [];
  if (!rois.length) {
    return [{ x: 0, y: 0, width: fw, height: fh, area: fw * fh, roiName: '全画面' }];
  }

  const padding = Math.max(0, Math.round(Number.isFinite(opts.padding) ? opts.padding : 0));
  const maxCount = Math.min(100, Math.max(1, Math.round(Number.isFinite(opts.maxCount) ? opts.maxCount : 10)));

  const candidates: CropRectItem[] = [];
  for (const roi of rois) {
    const region = effectiveRegion(roi, opts.domain, fw, fh);
    const st = regionStats(region);
    if (st.area <= 0 || st.width <= 0 || st.height <= 0) continue;
    const x0 = Math.max(0, Math.floor(st.x) - padding);
    const y0 = Math.max(0, Math.floor(st.y) - padding);
    const x1 = Math.min(fw, Math.ceil(st.x + st.width) + padding);
    const y1 = Math.min(fh, Math.ceil(st.y + st.height) + padding);
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < 1 || h < 1) continue;
    candidates.push({
      x: x0,
      y: y0,
      width: w,
      height: h,
      area: st.area,
      roiName: roi.name,
      region,
    });
  }

  if (!candidates.length) return [];
  if (opts.target === 'first') return [candidates[0]];
  if (opts.target === 'largest') {
    let best = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
      if (candidates[i].area > best.area) best = candidates[i];
    }
    return [best];
  }
  return candidates.slice(0, maxCount);
}

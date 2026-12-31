// Unified run-length RetRoi conversion for detection/segmentation blocks.
// Produces RunLengthRegion[] in captured-frame coordinates so ocr, barcode,
// pose-mlkit, face, object-mlkit, onnx-detection, and onnx-segmentation can connect
// directly to downstream roiBlockName and mask-op inputs.
import { emptyRegion, regionFromSortedRuns, roiToRegion } from './region';
import type { RunLengthRegion, Value } from './types';

export const ROI_PRODUCER_INSPECTION_TYPES = [
  'area',
  'blob',
  'geometry',
  'ocr',
  'barcode',
  'pose-mlkit',
  'face',
  'object-mlkit',
  'onnx-detection',
  'onnx-segmentation',
] as const;

export const DETECTION_ROI_INSPECTION_TYPES = [
  'ocr',
  'barcode',
  'pose-mlkit',
  'face',
  'object-mlkit',
  'onnx-detection',
  'onnx-segmentation',
] as const;

export function isRoiProducerUnit(unit: { kind: string; inspectionType?: string }): boolean {
  if (unit.kind === 'mask-op' || unit.kind === 'track') return true;
  if (unit.kind !== 'inspection') return false;
  return (ROI_PRODUCER_INSPECTION_TYPES as readonly string[]).includes(String(unit.inspectionType ?? ''));
}

export function isDetectionRoiInspectionType(inspectionType: string | undefined): boolean {
  return (DETECTION_ROI_INSPECTION_TYPES as readonly string[]).includes(String(inspectionType ?? ''));
}

/** Convert an axis-aligned rectangle (in frame px) to a clipped RunLengthRegion. */
export function rectToRunLengthRegion(
  x: number,
  y: number,
  width: number,
  height: number,
  frameWidth: number,
  frameHeight: number,
): RunLengthRegion {
  const fw = Math.max(0, Math.round(frameWidth));
  const fh = Math.max(0, Math.round(frameHeight));
  if (fw <= 0 || fh <= 0 || !Number.isFinite(x) || !Number.isFinite(y) || !(width > 0) || !(height > 0)) {
    return emptyRegion(fw, fh);
  }
  return roiToRegion(
    { id: '', name: '', shape: 'rect', x, y, width, height, maskMode: 'inside' },
    fw,
    fh,
  );
}

/**
 * Convert a binary mask grid (maskW x maskH) covering the crop rectangle
 * (offsetX, offsetY, sourceWidth, sourceHeight) into a RunLengthRegion in
 * frame coordinates (frameWidth x frameHeight). Runs are computed once per
 * occupied mask row and emitted directly in sorted order without sorting.
 */
export function maskGridToRunLengthRegion(
  maskBits: ArrayLike<number>,
  maskW: number,
  maskH: number,
  offsetX: number,
  offsetY: number,
  sourceWidth: number,
  sourceHeight: number,
  frameWidth: number,
  frameHeight: number,
): RunLengthRegion {
  const fw = Math.max(0, Math.round(frameWidth));
  const fh = Math.max(0, Math.round(frameHeight));
  if (fw <= 0 || fh <= 0 || maskW <= 0 || maskH <= 0 || !(sourceWidth > 0) || !(sourceHeight > 0)) {
    return emptyRegion(fw, fh);
  }
  const yStart = Math.max(0, Math.floor(offsetY));
  const yEnd = Math.min(fh, Math.ceil(offsetY + sourceHeight));
  if (yEnd <= yStart) return emptyRegion(fw, fh);

  let cap = 3 * 256;
  let buf = new Int32Array(cap);
  let len = 0;

  let cachedMy = -1;
  let rowRuns: number[] = [];

  for (let y = yStart; y < yEnd; y++) {
    const rawMy = Math.floor(((y - offsetY) * maskH) / sourceHeight);
    const my = rawMy < 0 ? 0 : rawMy >= maskH ? maskH - 1 : rawMy;
    if (my !== cachedMy) {
      cachedMy = my;
      rowRuns = [];
      const rowBase = my * maskW;
      let mx = 0;
      while (mx < maskW) {
        if (!maskBits[rowBase + mx]) {
          mx++;
          continue;
        }
        const mx0 = mx;
        while (mx < maskW && maskBits[rowBase + mx]) mx++;
        const fx0 = Math.max(0, Math.floor(offsetX + (mx0 * sourceWidth) / maskW));
        const fx1 = Math.min(fw, Math.ceil(offsetX + (mx * sourceWidth) / maskW));
        if (fx1 > fx0) {
          const last = rowRuns.length - 2;
          if (last >= 0 && fx0 <= rowRuns[last + 1]) {
            if (fx1 > rowRuns[last + 1]) rowRuns[last + 1] = fx1;
          } else {
            rowRuns.push(fx0, fx1);
          }
        }
      }
    }
    for (let i = 0; i < rowRuns.length; i += 2) {
      if (len + 3 > cap) {
        const grown = new Int32Array(cap * 2);
        grown.set(buf);
        buf = grown;
        cap *= 2;
      }
      buf[len++] = y;
      buf[len++] = rowRuns[i];
      buf[len++] = rowRuns[i + 1];
    }
  }

  return regionFromSortedRuns(fw, fh, buf.slice(0, len));
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function isRow(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Fallback region builder from structured detection/segmentation outputs. */
export function regionsFromDetectionResult(
  inspectionType: string,
  result: Record<string, Value>,
  frameWidth: number,
  frameHeight: number,
): RunLengthRegion[] {
  const fw = Math.max(0, Math.round(frameWidth));
  const fh = Math.max(0, Math.round(frameHeight));
  if (fw <= 0 || fh <= 0) return [];

  if (inspectionType === 'barcode' && Array.isArray(result.codes)) {
    return (result.codes as unknown[])
      .filter(isRow)
      .filter((c) => num(c.width) > 0 && num(c.height) > 0)
      .map((c) => rectToRunLengthRegion(num(c.x), num(c.y), num(c.width), num(c.height), fw, fh));
  }

  if (inspectionType === 'ocr' && Array.isArray(result.blocks)) {
    return (result.blocks as unknown[])
      .filter(isRow)
      .filter((b) => num(b.width) > 0 && num(b.height) > 0)
      .map((b) => rectToRunLengthRegion(num(b.x), num(b.y), num(b.width), num(b.height), fw, fh));
  }

  if (inspectionType === 'face' && Array.isArray(result.faces)) {
    return (result.faces as unknown[])
      .filter(isRow)
      .map((f) => rectToRunLengthRegion(num(f.x), num(f.y), num(f.width), num(f.height), fw, fh));
  }

  if ((inspectionType === 'object-mlkit' || inspectionType === 'onnx-detection') && Array.isArray(result.detections)) {
    return (result.detections as unknown[])
      .filter(isRow)
      .map((d) => rectToRunLengthRegion(num(d.x), num(d.y), num(d.width), num(d.height), fw, fh));
  }

  if (inspectionType === 'pose-mlkit' && Array.isArray(result.landmarks)) {
    const all = (result.landmarks as unknown[]).filter(isRow);
    if (!all.length) return [];
    const confident = all.filter((lm) => num(lm.likelihood) >= 0.3);
    const pts = confident.length ? confident : all;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const lm of pts) {
      const x = num(lm.x);
      const y = num(lm.y);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX)) return [];
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    const padX = Math.max(4, w * 0.08);
    const padY = Math.max(4, h * 0.08);
    return [rectToRunLengthRegion(minX - padX, minY - padY, w + padX * 2, h + padY * 2, fw, fh)];
  }

  if (inspectionType === 'onnx-segmentation' && Array.isArray(result.segments)) {
    const regions: RunLengthRegion[] = [];
    for (const seg of (result.segments as unknown[]).filter(isRow)) {
      const w = num(seg.width);
      const h = num(seg.height);
      if (w > 0 && h > 0) {
        regions.push(rectToRunLengthRegion(num(seg.x), num(seg.y), w, h, fw, fh));
      }
    }
    return regions;
  }

  return [];
}

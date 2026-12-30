// Masked inspections see the measurement ROI ∩ domain as a mask
// (2026-12-24 user decision, all blocks audited): the
// ROI base is a mask (run-length region); system ROI shapes in JSON are
// just a compact way to specify it. Outside the mask is a non-processing
// area. The image handed to ML Kit is cropped to the mask's bounding
// rectangle (effective for processing) with the mask outside darkened,
// and result coordinates are translated back to captured-image pixels.
//
// This module is the pure part: the input plan (bounds / restriction)
// and the result translation + mask filtering, shared by ML Kit, ONNX
// and ORB / shape matching. The native crop/darken lives in
// platform/opencvInspect (prepareMaskedInput); no image-scale array
// is processed in JS here. Exact-mask inspections (gray / blob / NCC /
// analog meter / ...) do not need the darken approximation: they
// aggregate over mask pixels only in OpenCV.
import type { FlowUnit, FrameRef, RunLengthRegion, Value } from './types';
import { domainFromGroups, effectiveRegion, hasEnabledSteps } from './domain';
import { regionContains, regionIntersection, regionStats } from './region';

export const MLKIT_TYPES = ['ocr', 'barcode', 'object-mlkit', 'pose-mlkit', 'face'];

export interface MaskInputPlan {
  /** Measurement ROI ∩ domain as a run-length mask (frame coordinates). */
  region: RunLengthRegion;
  /** Bounding rectangle of the mask, clipped to the frame. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
  /** True when the mask is narrower than the full frame. */
  restricted: boolean;
  /** True when active preprocess steps must be applied to the input. */
  hasPreprocess: boolean;
  /** True when the raw frame file must not be handed over as-is:
   * either the mask restricts, or preprocess steps apply. */
  needsProcessing: boolean;
  /** Mask pixel count (area of ROI ∩ domain). */
  area: number;
}
/** Back-compat alias (ML Kit was the first consumer). */
export type MlkitInputPlan = MaskInputPlan;

/** Plan the masked input for one block execution. The engine runs the
 * block once per measurement ROI with unit.rois = [roi], so multiple
 * ROIs naturally get separate inputs and separate outputs. No ROI (or a
 * full-frame ROI) with no domain restriction and no preprocess steps
 * needs no processing: the captured file goes to ML Kit unchanged. */
export function planMaskInput(unit: FlowUnit, frame: FrameRef): MaskInputPlan {
  const roi = unit.rois?.[0];
  const groups = unit.preprocessGroups ?? [];
  const activeGroups = groups.filter((g) => hasEnabledSteps(g.steps));
  const legacySteps = (unit.preprocess ?? []).filter((s) => s.enabled !== false);
  // Domain the input image carries: derived from the preprocess groups,
  // intersected with the frame domain the engine computed from them.
  const domain = domainFromGroups(
    activeGroups.length ? activeGroups : legacySteps.length ? [{ steps: legacySteps }] : [],
    frame.width,
    frame.height,
    frame.domain,
  );
  const region = effectiveRegion(roi, domain, frame.width, frame.height);
  const stats = regionStats(region);
  if (stats.area === 0) {
    throw new Error(`計測ROI「${roi?.name ?? ''}」とドメイン（前処理ROI）の交差が空です`);
  }
  const bounds = {
    x0: Math.max(0, stats.x),
    y0: Math.max(0, stats.y),
    x1: Math.min(frame.width, stats.x + stats.width),
    y1: Math.min(frame.height, stats.y + stats.height),
  };
  const restricted = stats.area < frame.width * frame.height;
  const hasPreprocess = activeGroups.length > 0 || legacySteps.length > 0;
  return { region, bounds, restricted, hasPreprocess, needsProcessing: restricted || hasPreprocess, area: stats.area };
}

type Row = Record<string, unknown>;

const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A rectangle result belongs to the mask when its center is inside it.
 * Rectangles ML Kit could not provide (width/height 0, e.g. a barcode
 * without a bounding box) cannot be located, so they are kept as-is. */
export function centerInMask(row: Row, region: RunLengthRegion): boolean {
  const w = num(row.width);
  const h = num(row.height);
  if (w <= 0 || h <= 0) return true;
  const cx = Math.floor(num(row.x) + w / 2);
  const cy = Math.floor(num(row.y) + h / 2);
  return regionContains(region, cx, cy);
}

function shiftRows(rows: unknown, offsetX: number, offsetY: number): Row[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter(isRow).map((row) => {
    const w = num(row.width);
    const h = num(row.height);
    // Unlocated rectangles (0x0) keep their 0,0: shifting would invent
    // a position at the crop origin.
    if (w <= 0 && h <= 0 && 'width' in row) return { ...row };
    return { ...row, x: num(row.x) + offsetX, y: num(row.y) + offsetY };
  });
}

/** Translate an ML Kit result from crop coordinates back to
 * captured-image pixels and drop rectangle results whose center lies
 * outside the mask (the darkened non-processing area must not produce
 * detections; this enforces it even if ML Kit still fires there).
 * Counts and summary fields (text / values / labels) are rebuilt from
 * the surviving rows so they never mention dropped results. Pose
 * landmarks are only translated: they belong to one body, and dropping
 * individual landmarks would break the skeleton. */
export function localizeMlkitResult(
  type: string,
  raw: Record<string, Value>,
  plan: MlkitInputPlan,
  offsetX: number,
  offsetY: number,
): Record<string, Value> {
  const out: Record<string, Value> = { ...raw };
  const keep = (rows: Row[]): Row[] =>
    plan.restricted ? rows.filter((row) => centerInMask(row, plan.region)) : rows;
  if (type === 'ocr') {
    const blocks = keep(shiftRows(raw.blocks, offsetX, offsetY));
    out.blocks = blocks as unknown as Value;
    out.count = blocks.length;
    // Keep ML Kit's own text when nothing was dropped; rebuild only
    // when the mask removed blocks, so text never mentions them.
    if (Array.isArray(raw.blocks) && blocks.length !== raw.blocks.length) {
      out.text = blocks.map((b) => String(b.text ?? '')).join('\n');
    }
  } else if (type === 'barcode') {
    const codes = keep(shiftRows(raw.codes, offsetX, offsetY));
    out.codes = codes as unknown as Value;
    out.count = codes.length;
    out.values = codes.map((c) => String(c.value ?? ''));
  } else if (type === 'object-mlkit') {
    const detections = keep(shiftRows(raw.detections, offsetX, offsetY));
    out.detections = detections as unknown as Value;
    out.count = detections.length;
    out.labels = detections.map((d) => String(d.label ?? ''));
  } else if (type === 'face') {
    const faces = keep(shiftRows(raw.faces, offsetX, offsetY)).map((face) => {
      const next: Row = { ...face };
      if (Array.isArray(face.landmarks)) {
        next.landmarks = (face.landmarks as unknown[])
          .filter(isRow)
          .map((lm) => ({ ...lm, x: num(lm.x) + offsetX, y: num(lm.y) + offsetY }));
      }
      if (Array.isArray(face.contours)) {
        next.contours = (face.contours as unknown[])
          .filter(isRow)
          .map((c) => ({
            ...c,
            points: Array.isArray(c.points)
              ? (c.points as unknown[])
                  .filter(isRow)
                  .map((p) => ({ ...p, x: num(p.x) + offsetX, y: num(p.y) + offsetY }))
              : [],
          }));
      }
      return next;
    });
    out.faces = faces as unknown as Value;
    out.count = faces.length;
  } else if (type === 'pose-mlkit') {
    out.landmarks = shiftRows(raw.landmarks, offsetX, offsetY) as unknown as Value;
  }
  return out;
}

/** Back-compat alias. */
export const planMlkitInput = planMaskInput;

/** Point (e.g. a matching centre) inside the plan mask. An
 * unrestricted plan contains every point. */
export function pointInPlanMask(plan: MaskInputPlan, x: number, y: number): boolean {
  if (!plan.restricted) return true;
  return regionContains(plan.region, Math.floor(x), Math.floor(y));
}

/** ONNX result mask filtering. Detection rows whose centre lies
 * outside ROI ∩ domain are dropped (the darkened non-processing area
 * must not produce detections) and count/best are rebuilt.
 * Segmentation rows whose centroid lies outside are dropped and
 * maskAreaRatio is rescaled from the crop rectangle to the mask area
 * (the ratio's denominator is the measured region, not its bounding
 * box); for the generic contract the segment score IS that ratio, so
 * it is rescaled the same way when score === maskAreaRatio.
 * Classification has no location: the mask applies to the input only. */
export function filterOnnxResult(
  type: string,
  raw: Record<string, Value>,
  plan: MaskInputPlan,
): Record<string, Value> {
  if (!plan.restricted) return raw;
  const out: Record<string, Value> = { ...raw };
  if (type === 'onnx-detection' && Array.isArray(raw.detections)) {
    const detections = (raw.detections as unknown as Row[]).filter(
      (row) => isRow(row) && centerInMask(row, plan.region),
    );
    out.detections = detections as unknown as Value;
    out.count = detections.length;
    out.bestScore = num(detections[0]?.score);
    out.bestLabel = String(detections[0]?.label ?? '');
  } else if (type === 'onnx-segmentation' && Array.isArray(raw.segments)) {
    const cropArea = Math.max(
      1,
      (plan.bounds.x1 - plan.bounds.x0) * (plan.bounds.y1 - plan.bounds.y0),
    );
    const scale = plan.area > 0 ? cropArea / plan.area : 1;
    const rawRegions = (raw as Record<string, unknown>).__regions as RunLengthRegion[] | undefined;
    const keptRegions: RunLengthRegion[] = [];
    const rawSegments = raw.segments as unknown as Row[];
    const segments: Row[] = [];
    for (let i = 0; i < rawSegments.length; i++) {
      const row = rawSegments[i];
      if (!isRow(row)) continue;
      if (!regionContains(plan.region, Math.floor(num(row.centroidX)), Math.floor(num(row.centroidY)))) continue;
      const ratio = Math.min(1, num(row.maskAreaRatio) * scale);
      const next: Row = { ...row, maskAreaRatio: ratio };
      if (num(row.score) === num(row.maskAreaRatio)) next.score = ratio;
      segments.push(next);
      if (rawRegions && rawRegions[i]) {
        const reg = rawRegions[i];
        keptRegions.push(
          reg.width === plan.region.width && reg.height === plan.region.height
            ? regionIntersection(reg, plan.region)
            : reg,
        );
      }
    }
    out.segments = segments as unknown as Value;
    out.count = segments.length;
    out.bestLabel = String(segments[0]?.label ?? '');
    out.bestScore = num(segments[0]?.score);
    out.maskAreaRatio = num(segments[0]?.maskAreaRatio);
    out.centroidX = num(segments[0]?.centroidX);
    out.centroidY = num(segments[0]?.centroidY);
    if (rawRegions) {
      (out as Record<string, unknown>).__regions = keptRegions;
    }
  }
  return out;
}

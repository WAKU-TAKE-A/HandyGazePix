// ML Kit inspections (OCR / barcode / object / face / pose) see the
// measurement ROI ∩ domain as a mask (2026-12-24 user decision): the
// ROI base is a mask (run-length region); system ROI shapes in JSON are
// just a compact way to specify it. Outside the mask is a non-processing
// area. The image handed to ML Kit is cropped to the mask's bounding
// rectangle (effective for processing) with the mask outside darkened,
// and result coordinates are translated back to captured-image pixels.
//
// This module is the pure part: the input plan (bounds / restriction)
// and the result translation + mask filtering. The native crop/darken
// lives in platform/opencvInspect (prepareMlkitInput); no image-scale
// array is processed in JS here.
import type { FlowUnit, FrameRef, RunLengthRegion, Value } from './types';
import { domainFromGroups, effectiveRegion, hasEnabledSteps } from './domain';
import { regionContains, regionStats } from './region';

export const MLKIT_TYPES = ['ocr', 'barcode', 'object-mlkit', 'pose-mlkit', 'face'];

export interface MlkitInputPlan {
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
}

/** Plan the ML Kit input for one block execution. The engine runs the
 * block once per measurement ROI with unit.rois = [roi], so multiple
 * ROIs naturally get separate inputs and separate outputs. No ROI (or a
 * full-frame ROI) with no domain restriction and no preprocess steps
 * needs no processing: the captured file goes to ML Kit unchanged. */
export function planMlkitInput(unit: FlowUnit, frame: FrameRef): MlkitInputPlan {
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
  return { region, bounds, restricted, hasPreprocess, needsProcessing: restricted || hasPreprocess };
}

type Row = Record<string, unknown>;

const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A rectangle result belongs to the mask when its center is inside it.
 * Rectangles ML Kit could not provide (width/height 0, e.g. a barcode
 * without a bounding box) cannot be located, so they are kept as-is. */
function centerInMask(row: Row, region: RunLengthRegion): boolean {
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
    const faces = keep(shiftRows(raw.faces, offsetX, offsetY));
    out.faces = faces as unknown as Value;
    out.count = faces.length;
  } else if (type === 'pose-mlkit') {
    out.landmarks = shiftRows(raw.landmarks, offsetX, offsetY) as unknown as Value;
  }
  return out;
}

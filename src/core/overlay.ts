// Overlay generation: every block's result is turned into drawing
// items in captured-image pixel coordinates (OverlayItem) by this one
// place, from the block's outputs + resolved ROIs + produced regions.
// The run tab and the log redraw the items over the image; no block
// writes display code. Items are plain JSON data and are stored in
// the run log, so a saved run can be redrawn without the baked image.
//
// Caps keep thousands of blobs / hundreds of detections from breaking
// display or bloating the log: region fills only for the first
// maxMasks regions (runs capped per region), further regions become
// bounding rects up to maxBlobs, and total items cap at maxItems.
// Whatever was dropped is counted in `truncated`, never silently.
import { regionStats } from './region';
import { profileEdgeSegment } from './profile';
import type { FlowUnit, Judgement, OverlayItem, Roi, RunLengthRegion, Value } from './types';

export interface OverlayLimits {
  maxMasks: number;
  maxRunsPerMask: number;
  maxBlobs: number;
  maxItems: number;
}
export const DEFAULT_OVERLAY_LIMITS: OverlayLimits = {
  maxMasks: 20,
  maxRunsPerMask: 3000,
  maxBlobs: 500,
  maxItems: 500,
};
export function overlayLimitsFromRunLog(
  runLog?: { overlayMaxMasks: number; overlayMaxRunsPerMask: number; overlayMaxBlobs: number },
): OverlayLimits {
  if (!runLog) return DEFAULT_OVERLAY_LIMITS;
  return {
    maxMasks: runLog.overlayMaxMasks,
    maxRunsPerMask: runLog.overlayMaxRunsPerMask,
    maxBlobs: runLog.overlayMaxBlobs,
    maxItems: Math.max(500, runLog.overlayMaxBlobs),
  };
}

const COLOR_OK = '#00c853';
const COLOR_NG = '#ff1744';
const COLOR_ROI = '#ffd600';
const COLOR_INFO = '#00b0ff';

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const fmt = (v: number): string =>
  Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);

// ML Kit pose landmark indices (BlazePose 33) worth connecting.
const POSE_LINKS: [number, number][] = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31],
  [24, 26], [26, 28], [28, 30], [30, 32], [28, 32],
  [15, 17], [15, 19], [15, 21], [17, 19],
  [16, 18], [16, 20], [16, 22], [18, 20],
];

export interface OverlayInput {
  unit: FlowUnit;
  outputs: Record<string, Value>;
  judgement: Judgement;
  rois?: Roi[];
  regions?: RunLengthRegion[];
  frameWidth: number;
  frameHeight: number;
  limits?: OverlayLimits;
}

export function buildOverlay(input: OverlayInput): { items: OverlayItem[]; truncated: number } {
  const { unit, outputs, judgement } = input;
  const limits = input.limits ?? DEFAULT_OVERLAY_LIMITS;
  const rois = input.rois ?? [];
  const main = judgement === 'OK' ? COLOR_OK : COLOR_NG;
  const items: OverlayItem[] = [];
  let truncated = 0;
  const seen = new Set<string>();
  const push = (item: OverlayItem) => {
    // Multi-ROI blocks repeat whole-image outputs (ML Kit) once per
    // ROI; identical drawings are kept once.
    const key = JSON.stringify(item);
    if (seen.has(key)) return;
    seen.add(key);
    if (items.length >= limits.maxItems) { truncated++; return; }
    items.push(item);
  };
  // Outputs of one ROI: prefixed keys when several ROIs, plain keys
  // when a single ROI (engine naming). Falls back to plain keys.
  const pick = (roi: Roi | undefined, key: string): unknown => {
    if (roi && rois.length > 1) {
      const v = outputs[`${roi.name}.${key}`];
      if (v !== undefined) return v;
    }
    return outputs[key];
  };
  const roiFrame = (roi: Roi, label?: string) => {
    if (roi.shape === 'circle' || roi.shape === 'annulus') {
      push({ kind: 'circle', x: roi.x + roi.width / 2, y: roi.y + roi.height / 2, radius: Math.min(roi.width, roi.height) / 2, label: label ?? roi.name, color: COLOR_ROI });
    } else if ((roi.shape === 'line' || roi.shape === 'polyline') && roi.points && roi.points.length >= 2) {
      // Open line: one segment per point pair, label on the first.
      for (let i = 1; i < roi.points.length; i++) {
        push({ kind: 'line', x1: roi.points[i - 1].x, y1: roi.points[i - 1].y, x2: roi.points[i].x, y2: roi.points[i].y, label: i === 1 ? (label ?? roi.name) : undefined, color: COLOR_ROI });
      }
    } else if (roi.shape === 'region' && roi.region) {
      const st = regionStats(roi.region);
      push(regionItem(roi.region, limits, label ?? roi.name, COLOR_ROI, st));
    } else {
      push({ kind: 'rect', x: roi.x, y: roi.y, width: roi.width, height: roi.height, ...(roi.angle ? { angle: roi.angle } : {}), label: label ?? roi.name, color: COLOR_ROI });
    }
  };
  const rectsFrom = (list: unknown, labelOf: (d: any) => string | undefined) => {
    if (!Array.isArray(list)) return;
    for (const d of list as any[]) {
      const x = num(d?.x), y = num(d?.y), w = num(d?.width), h = num(d?.height);
      if (x === null || y === null || !w || !h) { truncated++; continue; }
      push({ kind: 'rect', x, y, width: w, height: h, label: labelOf(d), color: main });
    }
  };
  const detLabel = (d: any): string | undefined => {
    const label = typeof d?.label === 'string' && d.label ? d.label : '';
    const score = num(d?.score);
    if (!label && score === null) return undefined;
    return score === null ? label : `${label || '物体'} ${fmt(Math.round(score * 100) / 100)}`;
  };

  const type = unit.inspectionType ?? '';
  if (unit.kind === 'preprocess') {
    // The preprocess ROI is the result image's domain: show its frame.
    for (const roi of rois) roiFrame(roi, `${roi.name}（ドメイン）`);
    return { items, truncated };
  }
  if (unit.kind === 'position-correction') {
    for (const roi of rois) roiFrame(roi);
    const cx = num(outputs.centerX), cy = num(outputs.centerY);
    if (cx !== null && cy !== null) {
      push({ kind: 'point', x: cx, y: cy, label: `dx=${fmt(num(outputs.dx) ?? 0)} dy=${fmt(num(outputs.dy) ?? 0)} θ=${fmt(num(outputs.angle) ?? 0)}°`, color: main });
    }
    return { items, truncated };
  }
  if (unit.kind === 'image-save') {
    rois.forEach((roi, i) => roiFrame(roi, `保存 #${i + 1}`));
    return { items, truncated };
  }
  if (unit.kind === 'track') {
    for (const roi of rois) roiFrame(roi, roi.name);
    const crossLine = String(unit.params?.crossLine ?? 'none');
    const linePos = num(unit.params?.linePosition) ?? 0.5;
    if (crossLine.startsWith('vertical') && input.frameWidth && input.frameHeight) {
      const lx = input.frameWidth * linePos;
      push({ kind: 'line', x1: lx, y1: 0, x2: lx, y2: input.frameHeight, color: '#ff9800' });
    } else if (crossLine.startsWith('horizontal') && input.frameWidth && input.frameHeight) {
      const ly = input.frameHeight * linePos;
      push({ kind: 'line', x1: 0, y1: ly, x2: input.frameWidth, y2: ly, color: '#ff9800' });
    }
    const tracks = Array.isArray(outputs.tracks) ? (outputs.tracks as any[]) : [];
    for (const t of tracks) {
      if (!t || typeof t !== 'object') continue;
      const w = num(t.width), h = num(t.height);
      if (!w || !h) continue;
      const lbl = t.crossedFrame ? `#${t.id} 通過` : `#${t.id}`;
      push({ kind: 'rect', x: num(t.x) ?? 0, y: num(t.y) ?? 0, width: w, height: h, label: lbl, color: t.crossedFrame ? '#ff5722' : main });
    }
    return { items, truncated };
  }
  if (unit.kind === 'mask-op' || (unit.kind === 'inspection' && (type === 'blob' || type === 'area'))) {
    for (const roi of rois) roiFrame(roi);
    const regions = input.regions ?? [];
    const descriptors = (outputs.RetRoi ?? []) as any[];
    regions.forEach((region, i) => {
      if (i >= limits.maxBlobs && type === 'blob') { truncated++; return; }
      const st = regionStats(region);
      if (st.area === 0) return; // empty extraction: nothing to draw
      const file = typeof descriptors[i]?.file === 'string' && descriptors[i].file ? descriptors[i].file : undefined;
      if (i < limits.maxMasks) {
        push(regionItem(region, limits, type === 'area' ? `面積 ${st.area}` : `#${i + 1} 面積 ${st.area}`, main, st, file));
      } else {
        push({ kind: 'rect', x: st.x, y: st.y, width: Math.max(1, st.width), height: Math.max(1, st.height), color: main });
      }
    });
    return { items, truncated };
  }
  if (unit.kind !== 'inspection') return { items, truncated };

  // Inspection blocks: ROI frame first, then the type's own drawings.
  const roiList: (Roi | undefined)[] = rois.length ? rois : [undefined];
  for (const roi of roiList) {
    if (roi) {
      const mean = num(pick(roi, 'mean'));
      roiFrame(roi, type === 'gray' && mean !== null
        ? `${roi.name} mean=${fmt(mean)}` : roi.name);
    }
    switch (type) {
      case 'object-mlkit':
      case 'onnx-detection':
        rectsFrom(pick(roi, 'detections'), detLabel);
        break;
      case 'face': {
        const faces = pick(roi, 'faces');
        rectsFrom(faces, (f) => {
          const sm = num(f?.smilingProbability);
          return sm !== null ? `顔 笑顔${Math.round(sm * 100)}%` : '顔';
        });
        if (Array.isArray(faces)) {
          const CLOSED_FACE_CONTOURS = new Set(['face', 'leftEye', 'rightEye']);
          for (const f of faces as any[]) {
            if (Array.isArray(f?.landmarks)) {
              for (const lm of f.landmarks) {
                const x = num(lm?.x), y = num(lm?.y);
                if (x !== null && y !== null) push({ kind: 'point', x, y, color: main });
              }
            }
            if (Array.isArray(f?.contours)) {
              for (const c of f.contours) {
                const pts = Array.isArray(c?.points) ? c.points : [];
                if (pts.length < 2) continue;
                for (let i = 1; i < pts.length; i++) {
                  const x1 = num(pts[i - 1]?.x), y1 = num(pts[i - 1]?.y);
                  const x2 = num(pts[i]?.x), y2 = num(pts[i]?.y);
                  if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
                    push({ kind: 'line', x1, y1, x2, y2, color: main });
                  }
                }
                if (CLOSED_FACE_CONTOURS.has(String(c?.name ?? '')) && pts.length >= 3) {
                  const x1 = num(pts[pts.length - 1]?.x), y1 = num(pts[pts.length - 1]?.y);
                  const x2 = num(pts[0]?.x), y2 = num(pts[0]?.y);
                  if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
                    push({ kind: 'line', x1, y1, x2, y2, color: main });
                  }
                }
              }
            }
          }
        }
        break;
      }
      case 'barcode':
        rectsFrom(pick(roi, 'codes'), (d) => (typeof d?.value === 'string' && d.value ? d.value : undefined));
        break;
      case 'ocr':
        rectsFrom(pick(roi, 'blocks'), (d) => (typeof d?.text === 'string' ? d.text.split('\n')[0] : undefined));
        break;
      case 'pose-mlkit': {
        const landmarks = pick(roi, 'landmarks');
        if (Array.isArray(landmarks)) {
          const byType = new Map<number, { x: number; y: number }>();
          for (const lm of landmarks as any[]) {
            const x = num(lm?.x), y = num(lm?.y);
            if (x === null || y === null) continue;
            if (typeof lm?.type === 'number') byType.set(lm.type, { x, y });
            push({ kind: 'point', x, y, color: main });
          }
          for (const [a, b] of POSE_LINKS) {
            const pa = byType.get(a), pb = byType.get(b);
            if (pa && pb) push({ kind: 'line', x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y, color: main });
          }
        }
        break;
      }
      case 'geometry': {
        const produced = pick(roi, 'rois');
        if (Array.isArray(produced)) {
          for (const r of produced as any[]) {
            const x = num(r?.x), y = num(r?.y), w = num(r?.width), h = num(r?.height);
            if (x === null || y === null || w === null || h === null) continue;
            if (r.shape === 'circle') {
              push({ kind: 'circle', x: x + w / 2, y: y + h / 2, radius: Math.min(w, h) / 2, color: main });
            } else {
              const ang = num(r.angle); push({ kind: 'rect', x, y, width: w, height: h, ...(ang ? { angle: ang } : {}), color: main });
            }
          }
        }
        break;
      }
      case 'matching-ncc':
      case 'shape-matching':
      case 'feature-matching': {
        const x = num(pick(roi, 'x')), y = num(pick(roi, 'y')), score = num(pick(roi, 'score'));
        if (x !== null && y !== null) {
          push({ kind: 'point', x, y, label: score === null ? undefined : `score=${fmt(score)}`, color: main });
        }
        break;
      }
      case 'profile': {
        const edge = num(pick(roi, 'edgePosition'));
        if (edge !== null && roi) {
          // edgePosition is a local coordinate (rectangle axis or
          // distance along the line); convert back to image space.
          const seg = profileEdgeSegment(roi, unit.params?.direction === 'y' ? 'y' : 'x', edge);
          if (seg) push({ kind: 'line', ...seg, label: `edge=${fmt(edge)}`, color: main });
        }
        break;
      }
      case 'analog-meter': {
        const value = num(pick(roi, 'value')), angle = num(pick(roi, 'angleDeg'));
        const cx = num(unit.params?.centerX) ?? (roi ? roi.x + roi.width / 2 : null);
        const cy = num(unit.params?.centerY) ?? (roi ? roi.y + roi.height / 2 : null);
        const radius = num(unit.params?.radius) ?? (roi ? Math.min(roi.width, roi.height) / 2 : null);
        if (cx !== null && cy !== null && radius) {
          // Dial circle + value. No needle line: the angleDeg
          // convention is not yet verified on a real meter, and a
          // wrongly rotated needle would mislead.
          push({ kind: 'circle', x: cx, y: cy, radius, label: value === null ? undefined : fmt(value), color: main });
          push({ kind: 'point', x: cx, y: cy, label: angle === null ? undefined : `${fmt(angle)}°`, color: main });
        }
        break;
      }
      case 'onnx-segmentation': {
        const segments = pick(roi, 'segments');
        if (Array.isArray(segments)) {
          for (const s of segments as any[]) {
            const x = num(s?.x), y = num(s?.y), w = num(s?.width), h = num(s?.height);
            if (x !== null && y !== null && w && h) {
              push({ kind: 'rect', x, y, width: w, height: h, label: detLabel(s), color: main });
            }
            const cx = num(s?.centroidX), cy = num(s?.centroidY);
            if (cx !== null && cy !== null) push({ kind: 'point', x: cx, y: cy, label: detLabel(s), color: main });
          }
        }
        break;
      }
      case 'onnx-classification': {
        const label = pick(roi, 'label'), score = num(pick(roi, 'score'));
        if (roi && typeof label === 'string' && label) {
          push({ kind: 'text', x: roi.x, y: roi.y, text: score === null ? label : `${label} ${fmt(score)}`, color: main });
        }
        break;
      }
      default:
        // gray: the ROI frame above is the drawing.
        break;
    }
  }
  return { items, truncated };
}

function regionItem(
  region: RunLengthRegion,
  limits: OverlayLimits,
  label: string,
  color: string,
  st: ReturnType<typeof regionStats>,
  file?: string,
): OverlayItem {
  const maxNumbers = limits.maxRunsPerMask * 3;
  const count = Math.min(region.runs.length, maxNumbers);
  const runs = new Array<number>(count);
  for (let i = 0; i < count; i++) runs[i] = region.runs[i];
  return {
    kind: 'region',
    x: st.x, y: st.y,
    width: Math.max(1, st.width), height: Math.max(1, st.height),
    area: st.area, runs, ...(file ? { file } : {}), label, color,
  };
}

/** Coalesce flat [y,x0,x1) runs into display rects: consecutive rows
 * with the same span merge into one taller rect. Bounded by maxRects
 * so a huge region cannot create thousands of views. */
export function coalesceRuns(
  runs: number[] | undefined,
  maxRects: number,
): { x: number; y: number; width: number; height: number }[] {
  if (!runs || runs.length < 3 || maxRects <= 0) return [];
  const out: { x: number; y: number; width: number; height: number }[] = [];
  const open = new Map<string, { x: number; y: number; width: number; height: number; lastY: number }>();
  for (let i = 0; i + 2 < runs.length; i += 3) {
    const y = runs[i], x0 = runs[i + 1], x1 = runs[i + 2];
    if (x1 <= x0) continue;
    const key = `${x0}:${x1}`;
    const cur = open.get(key);
    if (cur && cur.lastY === y - 1) {
      cur.height++;
      cur.lastY = y;
    } else {
      if (out.length + open.size >= maxRects && !cur) {
        // Budget spent: keep merging existing columns, add no new ones.
        continue;
      }
      const rect = { x: x0, y, width: x1 - x0, height: 1, lastY: y };
      open.set(key, rect);
      out.push(rect);
      if (out.length >= maxRects) break;
    }
  }
  return out.map(({ x, y, width, height }) => ({ x, y, width, height }));
}

/** Scalar text summaries of array outputs, added by the engine so CSV
 * (scalar columns only) and judgement expressions can use them:
 * labels -> labelsText, values -> valuesText,
 * detections -> detectionsText ("label:score;..."). The array outputs
 * themselves stay as they are for expressions like
 * 物体検出001.detections[0].label / len(物体検出001.detections). */
export function withScalarSummaries(outputs: Record<string, Value>): Record<string, Value> {
  const out = { ...outputs };
  for (const [key, v] of Object.entries(outputs)) {
    if (!Array.isArray(v)) continue;
    const base = key.split('.').pop() ?? key;
    const prefix = key.slice(0, key.length - base.length);
    if (base === 'labels' && !(prefix + 'labelsText' in out)) {
      out[prefix + 'labelsText'] = (v as unknown[]).map(String).filter(Boolean).join(',');
    } else if (base === 'values' && !(prefix + 'valuesText' in out)) {
      out[prefix + 'valuesText'] = (v as unknown[]).map(String).join(',');
    } else if (base === 'detections' && !(prefix + 'detectionsText' in out)) {
      out[prefix + 'detectionsText'] = (v as any[])
        .map((d) => `${typeof d?.label === 'string' && d.label ? d.label : '(無名)'}:${fmt(num(d?.score) ?? 0)}`)
        .join(';');
    }
  }
  return out;
}

/** Short human-readable lines for the result sheet: scalars first,
 * then array counts with a few entries. Never dumps thousands of
 * values; the full outputs stay in the log. */
export function formatOutputsSummary(outputs: Record<string, Value>, maxLines = 12): string[] {
  const lines: string[] = [];
  const skip = new Set(['判定', 'judgementReasons']);
  const entries = Object.entries(outputs).filter(([k]) => !skip.has(k));
  const scalar = entries.filter(([, v]) => v === null || ['number', 'string', 'boolean'].includes(typeof v));
  const arrays = entries.filter(([, v]) => Array.isArray(v));
  for (const [k, v] of scalar) {
    if (lines.length >= maxLines) break;
    lines.push(`${k}: ${typeof v === 'number' ? fmt(v) : String(v)}`);
  }
  for (const [k, v] of arrays) {
    if (lines.length >= maxLines) break;
    const arr = v as unknown[];
    const base = k.split('.').pop() ?? k;
    if (base === 'RetRoi' || base === 'rois') {
      lines.push(`${k}: ${arr.length}件`);
    } else if (arr.length && typeof arr[0] === 'object' && arr[0] !== null) {
      const head = (arr.slice(0, 3) as any[]).map((d) =>
        typeof d?.label === 'string' ? `${d.label || '(無名)'}(${fmt(num(d.score) ?? 0)})`
          : typeof d?.value === 'string' ? d.value
            : typeof d?.area === 'number' ? `面積${d.area}`
              : typeof d?.name === 'string' ? d.name : '…').join(', ');
      lines.push(`${k}: ${arr.length}件${head ? ` [${head}${arr.length > 3 ? ', …' : ''}]` : ''}`);
    } else {
      const head = arr.slice(0, 5).map((x) => (typeof x === 'number' ? fmt(x) : String(x))).join(', ');
      lines.push(`${k}: ${arr.length}件${head ? ` [${head}${arr.length > 5 ? ', …' : ''}]` : ''}`);
    }
  }
  const reasons = outputs.judgementReasons;
  if (Array.isArray(reasons)) for (const r of reasons as unknown[]) lines.push(`判定理由: ${String(r)}`);
  if (entries.length > lines.length && lines.length >= maxLines) lines.push('…（他はログ参照）');
  return lines;
}

export { COLOR_INFO, COLOR_NG, COLOR_OK, COLOR_ROI };

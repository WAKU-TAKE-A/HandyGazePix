// Profile inspection semantics, shared by the JS simulation path, the
// native OpenCV path, the validator and the overlay so all four agree.
//
// A profile is a 1-D projection, so the ROI shape must define a
// projection axis. Only these shapes qualify:
//   rect                : project onto the width axis (direction 'x')
//                         or height axis ('y'). pos is the local
//                         coordinate, origin at the top-left corner.
//   rotated-rect        : no direction choice. The projection axis
//                         is the angle direction = the rectangle's
//                         width axis only; rotate the angle by 90
//                         degrees for a height-direction profile.
//   line / polyline     : sample along the (open) line; pos is the
//                         cumulative distance from the first point and
//                         each position averages across the line width.
//                         direction has no meaning here.
// Every other shape (circle, annulus, polygon, free, region, and any
// outside-mask ROI) has no well-defined projection axis and is a
// reasoned error, never silently projected onto the image axes.
import type { Roi } from './types';

export const ROI_SHAPE_LABELS: Record<Roi['shape'], string> = {
  rect: '矩形',
  'rotated-rect': '回転矩形',
  circle: '円',
  polygon: '多角形',
  annulus: '円環',
  free: 'フリーハンド',
  line: '直線',
  polyline: 'フリーライン',
  region: 'region（ファイル参照）',
};

export const PROFILE_ROI_SHAPES: Roi['shape'][] = ['rect', 'rotated-rect', 'line', 'polyline'];

/** Reason the ROI cannot be profiled, or null when it can. An absent
 * ROI means the full frame (a rectangle) and is allowed here; the
 * engine/validator require an ROI separately. */
export function profileRoiError(roi?: Roi): string | null {
  if (!roi) return null;
  if (roi.maskMode === 'outside') {
    return `プロファイル検査: ROI「${roi.name}」はマスク外側のため投影軸が定義できません。矩形・回転矩形・直線・フリーラインの内側ROIを使ってください`;
  }
  if (!PROFILE_ROI_SHAPES.includes(roi.shape)) {
    return `プロファイル検査: ROI「${roi.name}」の形状（${ROI_SHAPE_LABELS[roi.shape] ?? roi.shape}）では投影軸が定義できません。矩形・回転矩形・直線・フリーラインを使ってください`;
  }
  if ((roi.shape === 'line' || roi.shape === 'polyline') && (roi.points?.length ?? 0) < 2) {
    return `プロファイル検査: ROI「${roi.name}」は点が2つ未満のため線として使えません`;
  }
  return null;
}

export interface ProfilePoint { pos: number; value: number }
export interface ProfileSummary {
  points: ProfilePoint[];
  edgePosition: number;
  edgeWidth: number;
  peak: number;
  valley: number;
  mean: number;
  min: number;
  max: number;
}

/** Smooth (moving average) and summarize raw profile points. One
 * implementation for both execution paths so edgePosition etc. mean
 * the same thing. The edge is the steepest step; a plateau of equal
 * steps (smoothed ramp) reports its midpoint. */
export function summarizeProfile(rawPoints: ProfilePoint[], smoothingWidth = 1): ProfileSummary {
  const width = Math.max(1, Math.round(smoothingWidth));
  const points = width <= 1
    ? rawPoints
    : rawPoints.map((pt, i) => {
        const half = Math.floor(width / 2);
        let sum = 0;
        let n = 0;
        for (let j = Math.max(0, i - half); j <= Math.min(rawPoints.length - 1, i + half); j++) {
          sum += rawPoints[j].value;
          n++;
        }
        return { pos: pt.pos, value: sum / n };
      });
  let maxDiff = 0;
  let firstPeak = 0;
  for (let i = 1; i < points.length; i++) {
    const d = Math.abs(points[i].value - points[i - 1].value);
    if (d > maxDiff) { maxDiff = d; firstPeak = i; }
  }
  let edgePosition = points[0]?.pos ?? 0;
  if (maxDiff > 0 && firstPeak > 0) {
    let startPeak = firstPeak;
    while (startPeak > 1 && Math.abs(points[startPeak - 1].value - points[startPeak - 2].value) >= maxDiff - 1e-6) {
      startPeak--;
    }
    let endPeak = firstPeak;
    while (endPeak + 1 < points.length && Math.abs(points[endPeak + 1].value - points[endPeak].value) >= maxDiff - 1e-6) {
      endPeak++;
    }
    edgePosition = Math.round((points[startPeak].pos + points[endPeak].pos) / 2);
  }
  const vals = points.map((p) => p.value);
  return {
    points,
    edgePosition,
    edgeWidth: maxDiff ? Math.abs((Math.max(...vals) - Math.min(...vals)) / maxDiff) : 0,
    peak: vals.length ? Math.max(...vals) : 0,
    valley: vals.length ? Math.min(...vals) : 0,
    mean: vals.reduce((a, c) => a + c, 0) / Math.max(1, vals.length),
    min: vals.length ? Math.min(...vals) : 0,
    max: vals.length ? Math.max(...vals) : 0,
  };
}

/** Cumulative segment lengths of an open polyline: lengths[i] is the
 * distance from points[0] to points[i]. */
export function polylineLengths(points: { x: number; y: number }[]): number[] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  return lengths;
}

/** Point (and unit direction) at cumulative distance s along a polyline. */
export function pointAtDistance(
  points: { x: number; y: number }[],
  s: number,
): { x: number; y: number; dx: number; dy: number } | null {
  if (points.length < 2) return null;
  const lengths = polylineLengths(points);
  const total = lengths[lengths.length - 1];
  const target = Math.max(0, Math.min(total, s));
  for (let i = 1; i < points.length; i++) {
    if (target <= lengths[i] || i === points.length - 1) {
      const segLen = lengths[i] - lengths[i - 1] || 1;
      const t = (target - lengths[i - 1]) / segLen;
      const dx = (points[i].x - points[i - 1].x) / segLen;
      const dy = (points[i].y - points[i - 1].y) / segLen;
      return {
        x: points[i - 1].x + (points[i].x - points[i - 1].x) * t,
        y: points[i - 1].y + (points[i].y - points[i - 1].y) * t,
        dx, dy,
      };
    }
  }
  return null;
}

/** Edge line segment in image coordinates for a local edgePosition:
 * rect/rotated-rect convert the local coordinate back through the
 * rectangle orientation; line/polyline draw across the line width at
 * that distance along the line. */
export function profileEdgeSegment(
  roi: Roi,
  direction: 'x' | 'y',
  edge: number,
): { x1: number; y1: number; x2: number; y2: number } | null {
  if (roi.shape === 'line' || roi.shape === 'polyline') {
    const at = pointAtDistance(roi.points ?? [], edge);
    if (!at) return null;
    const half = (roi.lineWidth ?? 8) / 2;
    return {
      x1: at.x - at.dy * half, y1: at.y + at.dx * half,
      x2: at.x + at.dy * half, y2: at.y - at.dx * half,
    };
  }
  if (roi.shape !== 'rect' && roi.shape !== 'rotated-rect') return null;
  const angle = roi.shape === 'rotated-rect' ? (roi.angle ?? 0) : 0;
  const rad = (angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = roi.x + roi.width / 2;
  const cy = roi.y + roi.height / 2;
  // Local (u,v) with origin at the rectangle's top-left corner.
  const toImage = (u: number, v: number) => {
    const lx = u - roi.width / 2;
    const ly = v - roi.height / 2;
    return { x: cx + lx * cos - ly * sin, y: cy + lx * sin + ly * cos };
  };
  // direction applies to rect only; rotated-rect always profiles
  // along its width axis, so its edge line runs across the height.
  const alongHeight = roi.shape === 'rect' && direction === 'y';
  const a = alongHeight ? toImage(0, edge) : toImage(edge, 0);
  const b = alongHeight ? toImage(roi.width, edge) : toImage(edge, roi.height);
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

// ---------------------------------------------------------------------------
// Profile graph data for the result sheet (run tab and log redraw use
// the same saved outputs). Decimation is display-only: judgement and
// stored data always keep every point.

export interface ProfileGraph {
  /** ROI name for multi-ROI outputs, '' for the plain profile output. */
  label: string;
  /** Decimated series for drawing (min/max per bucket, so peaks and
   * valleys survive thinning). */
  series: ProfilePoint[];
  /** Original point count before decimation. */
  pointCount: number;
  posMin: number;
  posMax: number;
  /** Edge position as a 0..1 fraction of the pos range, null if the
   * block has no edgePosition output. */
  edgeFraction: number | null;
  edgePosition: number | null;
  peak: ProfilePoint | null;
  valley: ProfilePoint | null;
}

export function decimateProfile(points: ProfilePoint[], maxPoints = 240): ProfilePoint[] {
  if (points.length <= maxPoints) return points.slice();
  const buckets = Math.max(1, Math.floor(maxPoints / 2));
  const out: ProfilePoint[] = [];
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * points.length) / buckets);
    const end = Math.floor(((b + 1) * points.length) / buckets);
    if (end <= start) continue;
    let min = points[start];
    let max = points[start];
    for (let i = start; i < end; i++) {
      if (points[i].value < min.value) min = points[i];
      if (points[i].value > max.value) max = points[i];
    }
    // Emit in pos order so the polyline does not zig-zag backwards.
    if (min === max) out.push(min);
    else if (min.pos < max.pos) out.push(min, max);
    else out.push(max, min);
  }
  if (out[0] !== points[0]) out.unshift(points[0]);
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

/** Extract drawable profile graphs from a block's outputs: the plain
 * `profile` array plus per-ROI `<ROI名>.profile` arrays. Returns []
 * for non-profile blocks / old logs without profile data. */
export function profileGraphsFromOutputs(
  outputs: Record<string, unknown>,
  maxPoints = 240,
): ProfileGraph[] {
  const graphs: ProfileGraph[] = [];
  const seen = new Set<string>();
  for (const key of Object.keys(outputs)) {
    if (key !== 'profile' && !key.endsWith('.profile')) continue;
    const label = key === 'profile' ? '' : key.slice(0, -'.profile'.length);
    const raw = outputs[key];
    if (!Array.isArray(raw) || raw.length === 0) continue;
    const points: ProfilePoint[] = [];
    for (const p of raw as any[]) {
      if (typeof p?.pos === 'number' && typeof p?.value === 'number'
        && Number.isFinite(p.pos) && Number.isFinite(p.value)) {
        points.push({ pos: p.pos, value: p.value });
      }
    }
    if (!points.length) continue;
    points.sort((a, b) => a.pos - b.pos);
    // Multi-ROI blocks also carry the plain keys of a single ROI;
    // identical series are drawn once.
    const signature = `${points.length}:${points[0].pos}:${points[points.length - 1].pos}:${points[0].value}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    const posMin = points[0].pos;
    const posMax = points[points.length - 1].pos;
    const edgeRaw = label ? outputs[`${label}.edgePosition`] : outputs.edgePosition;
    const edgePosition = typeof edgeRaw === 'number' && Number.isFinite(edgeRaw) ? edgeRaw : null;
    let peak = points[0];
    let valley = points[0];
    for (const p of points) {
      if (p.value > peak.value) peak = p;
      if (p.value < valley.value) valley = p;
    }
    graphs.push({
      label,
      series: decimateProfile(points, maxPoints),
      pointCount: points.length,
      posMin,
      posMax,
      edgeFraction: edgePosition !== null && posMax > posMin
        ? Math.max(0, Math.min(1, (edgePosition - posMin) / (posMax - posMin)))
        : null,
      edgePosition,
      peak,
      valley,
    });
  }
  return graphs;
}

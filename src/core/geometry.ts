// Geometry from contour point data (IJTools OCV_BoundingRect /
// OCV_MinAreaRect / OCV_MinEnclosingCircle equivalents, plus inscribed
// shapes). Input is already-reduced data (contour points / distance
// values), so computing here follows the library-first principle:
// image-scale work (threshold, contours, distance transform) stays in
// OpenCV; only point data is processed in JS.
// Decisions (判断待ち 2026-12-19): fast-opencv has no minEnclosingCircle,
// so the enclosing circle is computed from contour points (Welzl-style
// incremental algorithm). Inscribed circle = distance-transform maximum.
// Inscribed rectangle = largest axis-aligned rectangle inside the contour
// polygon (exact for the polygon via y-band histogram); inscribed rotated
// rectangle tries hull-edge angles and keeps the largest.
export interface Pt { x: number; y: number }
export interface RectGeom { x: number; y: number; width: number; height: number; centerX: number; centerY: number; angle: number; area: number }
export interface CircleGeom { centerX: number; centerY: number; radius: number; area: number }

export function convexHull(points: Pt[]): Pt[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length <= 1) return pts;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop(); upper.pop();
  return [...lower, ...upper];
}

export function boundingRect(points: Pt[]): RectGeom {
  const xs = points.map((p) => p.x); const ys = points.map((p) => p.y);
  const x = Math.min(...xs); const y = Math.min(...ys);
  const width = Math.max(...xs) - x + 1; const height = Math.max(...ys) - y + 1;
  return { x, y, width, height, centerX: x + width / 2, centerY: y + height / 2, angle: 0, area: width * height };
}

/** Minimum-area rotated rectangle via rotating calipers on the hull. */
export function minAreaRect(points: Pt[]): RectGeom {
  const hull = convexHull(points);
  if (hull.length === 1) return { x: hull[0].x, y: hull[0].y, width: 1, height: 1, centerX: hull[0].x, centerY: hull[0].y, angle: 0, area: 1 };
  let best: RectGeom | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]; const b = hull[(i + 1) % hull.length];
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const cos = Math.cos(-angle); const sin = Math.sin(-angle);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of hull) {
      const rx = p.x * cos - p.y * sin; const ry = p.x * sin + p.y * cos;
      minX = Math.min(minX, rx); maxX = Math.max(maxX, rx);
      minY = Math.min(minY, ry); maxY = Math.max(maxY, ry);
    }
    const width = maxX - minX + 1; const height = maxY - minY + 1;
    const area = width * height;
    if (!best || area < best.area) {
      const cxr = (minX + maxX) / 2; const cyr = (minY + maxY) / 2;
      const ca = Math.cos(angle); const sa = Math.sin(angle);
      const centerX = cxr * ca - cyr * sa; const centerY = cxr * sa + cyr * ca;
      let deg = (angle * 180) / Math.PI;
      while (deg < -90) deg += 180;
      while (deg >= 90) deg -= 180;
      best = { x: centerX - width / 2, y: centerY - height / 2, width, height, centerX, centerY, angle: deg, area };
    }
  }
  return best!;
}

function circleFrom2(a: Pt, b: Pt): CircleGeom {
  const centerX = (a.x + b.x) / 2; const centerY = (a.y + b.y) / 2;
  const radius = Math.hypot(a.x - b.x, a.y - b.y) / 2;
  return { centerX, centerY, radius, area: Math.PI * radius * radius };
}
function circleFrom3(a: Pt, b: Pt, c: Pt): CircleGeom | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const ux = ((a.x ** 2 + a.y ** 2) * (b.y - c.y) + (b.x ** 2 + b.y ** 2) * (c.y - a.y) + (c.x ** 2 + c.y ** 2) * (a.y - b.y)) / d;
  const uy = ((a.x ** 2 + a.y ** 2) * (c.x - b.x) + (b.x ** 2 + b.y ** 2) * (a.x - c.x) + (c.x ** 2 + c.y ** 2) * (b.x - a.x)) / d;
  const radius = Math.hypot(a.x - ux, a.y - uy);
  return { centerX: ux, centerY: uy, radius, area: Math.PI * radius * radius };
}
const inside = (c: CircleGeom, p: Pt) => Math.hypot(p.x - c.centerX, p.y - c.centerY) <= c.radius + 1e-9;

/** Minimum enclosing circle (incremental Welzl). */
export function minEnclosingCircle(points: Pt[]): CircleGeom {
  const hull = convexHull(points);
  let circle: CircleGeom = { centerX: hull[0]?.x ?? 0, centerY: hull[0]?.y ?? 0, radius: 0, area: 0 };
  for (let i = 0; i < hull.length; i++) {
    if (inside(circle, hull[i])) continue;
    circle = { centerX: hull[i].x, centerY: hull[i].y, radius: 0, area: 0 };
    for (let j = 0; j < i; j++) {
      if (inside(circle, hull[j])) continue;
      circle = circleFrom2(hull[i], hull[j]);
      for (let k = 0; k < j; k++) {
        if (inside(circle, hull[k])) continue;
        circle = circleFrom3(hull[i], hull[j], hull[k]) ?? circleFrom2(hull[i], hull[j]);
      }
    }
  }
  return circle;
}

/** Largest inscribed circle from distance-transform values (data). */
export function inscribedCircleFromDistance(
  dist: ArrayLike<number>, width: number, height: number, offsetX = 0, offsetY = 0,
  mask?: (x: number, y: number) => boolean,
): CircleGeom {
  let best = 0; let bx = 0; let by = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (mask && !mask(x, y)) continue;
    const v = dist[y * width + x];
    if (v > best) { best = v; bx = x; by = y; }
  }
  return { centerX: bx + offsetX, centerY: by + offsetY, radius: best, area: Math.PI * best * best };
}

function simplifyPolygon(points: Pt[], eps: number): Pt[] {
  if (points.length <= 8) return points;
  const distToSeg = (p: Pt, a: Pt, b: Pt): number => {
    const dx = b.x - a.x; const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  };
  const rdp = (pts: Pt[], start: number, end: number, out: Pt[]) => {
    let maxDist = 0; let idx = start;
    for (let i = start + 1; i < end; i++) {
      const d = distToSeg(pts[i], pts[start], pts[end]);
      if (d > maxDist) { maxDist = d; idx = i; }
    }
    if (maxDist > eps && idx > start && idx < end) {
      rdp(pts, start, idx, out);
      out.push(pts[idx]);
      rdp(pts, idx, end, out);
    }
  };
  const out: Pt[] = [points[0]];
  rdp(points, 0, points.length - 1, out);
  out.push(points[points.length - 1]);
  return out.length >= 3 ? out : points;
}

function normalizeRectAngle(deg: number): number {
  let d = deg;
  while (d < -90) d += 180;
  while (d >= 90) d -= 180;
  return d;
}

/** Largest axis-aligned rectangle inside the contour polygon.
 * Simplifies dense staircase contours and caps candidate Y values so
 * rotated-edge polygons stay fast in JS. */
export function inscribedRect(polyIn: Pt[]): RectGeom {
  const poly = polyIn.length > 32 ? simplifyPolygon(polyIn, 1.5) : polyIn;
  const crossSection = (y: number): [number, number][] => {
    const xs: number[] = [];
    for (let e = 0; e < poly.length; e++) {
      const a = poly[e]; const b = poly[(e + 1) % poly.length];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    xs.sort((a, b) => a - b);
    const out: [number, number][] = [];
    for (let k = 0; k + 1 < xs.length; k += 2) out.push([xs[k], xs[k + 1]]);
    return out;
  };
  const ys = [...new Set(poly.map((p) => p.y))].sort((a, b) => a - b);
  let candY: number[];
  if (ys.length <= 20) {
    candY = [...new Set([...ys, ...ys.flatMap((y, i) => ys.slice(i + 1).map((z) => (y + z) / 2))])].sort((a, b) => a - b);
  } else {
    const step = Math.max(1, Math.ceil(ys.length / 24));
    candY = ys.filter((_, i) => i % step === 0 || i === ys.length - 1);
  }
  let best: RectGeom = { x: 0, y: 0, width: 0, height: 0, centerX: 0, centerY: 0, angle: 0, area: 0 };
  for (let ti = 0; ti < candY.length; ti++) {
    for (let bi = ti + 1; bi < candY.length; bi++) {
      const top = candY[ti]; const bottom = candY[bi];
      const height = bottom - top;
      if (height <= 0) continue;
      const sampleYs = [top + height * 1e-6, bottom - height * 1e-6, ...ys.filter((y) => y > top && y < bottom)];
      let common: [number, number][] | null = null;
      for (const y of sampleYs) {
        const iv = crossSection(y);
        if (!common) common = iv;
        else {
          const next: [number, number][] = [];
          for (const [a0, a1] of common) for (const [b0, b1] of iv) {
            const lo = Math.max(a0, b0); const hi = Math.min(a1, b1);
            if (hi > lo) next.push([lo, hi]);
          }
          common = next;
        }
        if (!common.length) break;
      }
      for (const [x0, x1] of common ?? []) {
        const width = x1 - x0;
        const area = width * height;
        if (area > best.area) best = { x: x0, y: top, width, height, centerX: x0 + width / 2, centerY: top + height / 2, angle: 0, area };
      }
    }
  }
  return best;
}

/** Largest inscribed rotated rectangle; candidate angles from simplified hull edges. */
export function inscribedRotatedRect(points: Pt[]): RectGeom {
  const simplified = points.length > 32 ? simplifyPolygon(points, 1.5) : points;
  const hull = convexHull(simplified);
  let best: RectGeom | null = null;
  const seenDeg = new Set<number>([0]);
  const angles: number[] = [0];
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]; const b = hull[(i + 1) % hull.length];
    const rad = Math.atan2(b.y - a.y, b.x - a.x);
    const bin = Math.round(normalizeRectAngle((rad * 180) / Math.PI) * 2); // 0.5 deg bins
    if (!seenDeg.has(bin)) {
      seenDeg.add(bin);
      angles.push(rad);
    }
  }
  for (const angle of angles) {
    const cos = Math.cos(-angle); const sin = Math.sin(-angle);
    const rotated = simplified.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }));
    const r = inscribedRect(rotated);
    if (!best || r.area > best.area) {
      const ca = Math.cos(angle); const sa = Math.sin(angle);
      const centerX = r.centerX * ca - r.centerY * sa;
      const centerY = r.centerX * sa + r.centerY * ca;
      best = { ...r, x: centerX - r.width / 2, y: centerY - r.height / 2, centerX, centerY, angle: normalizeRectAngle((angle * 180) / Math.PI) };
    }
  }
  return best!;
}

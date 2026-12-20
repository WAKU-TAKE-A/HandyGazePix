// Run-length region (HALCON region-like ROI), 2026-12-20.
//
// A region is the extracted-area form of an ROI: system ROIs drawn by a
// person (rect / circle / polygon ...) stay in setting JSON, while a
// region produced by extraction (area / blob blocks, and later ROI
// operations) is run-length data saved to a file; JSON carries only the
// file reference plus summary numbers (see RegionDescriptor in types.ts).
//
// Internal form (delegated decision, 判断待ち): flat Int32Array of run
// triples [y, x0, x1) with x1 exclusive, sorted by (y, x0), overlapping
// or adjacent runs merged, plus a sparse row index (rowYs[k] = y of the
// k-th occupied row, rowStarts[k] = first run index of that row,
// rowStarts[rowYs.length] = run count). Operations scan occupied rows
// only, never the full frame height, so many small components stay
// cheap. Pixels are never expanded except when a mask is explicitly
// requested for OpenCV / display.
import type { RegionDescriptor, RunLengthRegion } from './types';

export type { RunLengthRegion };

function finish(width: number, height: number, triples: number[]): RunLengthRegion {
  const runs = Int32Array.from(triples);
  const n = runs.length / 3;
  const rowYs: number[] = [];
  const rowStarts: number[] = [];
  for (let r = 0; r < n; r++) {
    if (r === 0 || runs[r * 3] !== runs[(r - 1) * 3]) {
      rowYs.push(runs[r * 3]);
      rowStarts.push(r);
    }
  }
  rowStarts.push(n);
  return { width, height, runs, rowYs: Int32Array.from(rowYs), rowStarts: Int32Array.from(rowStarts) };
}

/** Index k into rowYs for row y, or -1 when the row has no runs. */
function rowIndex(region: RunLengthRegion, y: number): number {
  let lo = 0;
  let hi = region.rowYs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (region.rowYs[mid] < y) lo = mid + 1;
    else if (region.rowYs[mid] > y) hi = mid - 1;
    else return mid;
  }
  return -1;
}

/** Normalize arbitrary [y,x0,x1) triples: clip to the frame, drop empty
 * runs, sort by (y,x0), merge overlapping/adjacent runs on the same row. */
export function makeRegion(
  width: number,
  height: number,
  triples: ArrayLike<number>,
): RunLengthRegion {
  const list: [number, number, number][] = [];
  for (let i = 0; i + 2 < triples.length; i += 3) {
    const y = triples[i];
    const x0 = Math.max(0, triples[i + 1]);
    const x1 = Math.min(width, triples[i + 2]);
    if (y >= 0 && y < height && x1 > x0) list.push([y, x0, x1]);
  }
  list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: number[] = [];
  for (const [y, x0, x1] of list) {
    const last = out.length - 3;
    if (last >= 0 && out[last] === y && x0 <= out[last + 2]) {
      if (x1 > out[last + 2]) out[last + 2] = x1;
    } else {
      out.push(y, x0, x1);
    }
  }
  return finish(width, height, out);
}

export function emptyRegion(width: number, height: number): RunLengthRegion {
  return finish(width, height, []);
}

/** Run-length encode a binary mask (non-zero = foreground). The mask is
 * maskWidth x maskHeight; (offsetX, offsetY) places it in a frame of
 * frameWidth x frameHeight (defaults: the mask itself is the frame). */
export function regionFromMask(
  mask: ArrayLike<number>,
  maskWidth: number,
  maskHeight: number,
  offsetX = 0,
  offsetY = 0,
  frameWidth = offsetX + maskWidth,
  frameHeight = offsetY + maskHeight,
): RunLengthRegion {
  const out: number[] = [];
  for (let y = 0; y < maskHeight; y++) {
    const row = y * maskWidth;
    let x = 0;
    while (x < maskWidth) {
      if (!mask[row + x]) { x++; continue; }
      const x0 = x;
      while (x < maskWidth && mask[row + x]) x++;
      out.push(y + offsetY, x0 + offsetX, x + offsetX);
    }
  }
  return makeRegion(frameWidth, frameHeight, out);
}

/** Expand to a 0/255 mask of the region's frame size (for OpenCV/display). */
export function regionToMask(region: RunLengthRegion): Uint8Array {
  const mask = new Uint8Array(region.width * region.height);
  const { runs } = region;
  for (let i = 0; i < runs.length; i += 3) {
    mask.fill(255, runs[i] * region.width + runs[i + 1], runs[i] * region.width + runs[i + 2]);
  }
  return mask;
}

export function regionContains(region: RunLengthRegion, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= region.width || y >= region.height) return false;
  const k = rowIndex(region, y);
  if (k < 0) return false;
  const start = region.rowStarts[k];
  const end = region.rowStarts[k + 1];
  let lo = start;
  let hi = end - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const x0 = region.runs[mid * 3 + 1];
    const x1 = region.runs[mid * 3 + 2];
    if (x < x0) hi = mid - 1;
    else if (x >= x1) lo = mid + 1;
    else return true;
  }
  return false;
}

export interface RegionStats {
  area: number;
  x: number; y: number; width: number; height: number;
  centroidX: number; centroidY: number;
  runCount: number;
}

/** Area / bounding box / centroid from runs only (arithmetic series per
 * run; no pixel expansion). Empty region: all zeros. */
export function regionStats(region: RunLengthRegion): RegionStats {
  const { runs } = region;
  let area = 0;
  let sumX = 0;
  let sumY = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < runs.length; i += 3) {
    const y = runs[i], x0 = runs[i + 1], x1 = runs[i + 2];
    const len = x1 - x0;
    area += len;
    sumX += (len * (x0 + x1 - 1)) / 2;
    sumY += len * y;
    if (x0 < minX) minX = x0;
    if (x1 - 1 > maxX) maxX = x1 - 1;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!area) return { area: 0, x: 0, y: 0, width: 0, height: 0, centroidX: 0, centroidY: 0, runCount: 0 };
  return {
    area,
    x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1,
    centroidX: sumX / area, centroidY: sumY / area,
    runCount: runs.length / 3,
  };
}

/** Exposed-side perimeter (4-neighbour boundary length) from runs:
 * top/bottom exposure by overlap with the neighbouring rows, plus the
 * two vertical sides of every run. */
export function regionPerimeter(region: RunLengthRegion): number {
  const { runs, rowYs, rowStarts } = region;
  let perimeter = 0;
  const overlap = (a0: number, a1: number, b0: number, b1: number) =>
    Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  for (let k = 0; k < rowYs.length; k++) {
    const y = rowYs[k];
    const topK = k > 0 && rowYs[k - 1] === y - 1 ? k - 1 : -1;
    const bottomK = k + 1 < rowYs.length && rowYs[k + 1] === y + 1 ? k + 1 : -1;
    for (let r = rowStarts[k]; r < rowStarts[k + 1]; r++) {
      const x0 = runs[r * 3 + 1], x1 = runs[r * 3 + 2];
      perimeter += 2; // left + right sides
      let topCovered = 0;
      let bottomCovered = 0;
      if (topK >= 0) for (let q = rowStarts[topK]; q < rowStarts[topK + 1]; q++) topCovered += overlap(x0, x1, runs[q * 3 + 1], runs[q * 3 + 2]);
      if (bottomK >= 0) for (let q = rowStarts[bottomK]; q < rowStarts[bottomK + 1]; q++) bottomCovered += overlap(x0, x1, runs[q * 3 + 1], runs[q * 3 + 2]);
      perimeter += (x1 - x0 - topCovered) + (x1 - x0 - bottomCovered);
    }
  }
  return perimeter;
}

/** Second central moments from runs (exact sums), for orientation angle. */
export function regionMoments(region: RunLengthRegion): { mu20: number; mu02: number; mu11: number } {
  const s = regionStats(region);
  if (!s.area) return { mu20: 0, mu02: 0, mu11: 0 };
  const { runs } = region;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < runs.length; i += 3) {
    const y = runs[i], x0 = runs[i + 1], x1 = runs[i + 2];
    const len = x1 - x0;
    // sum of x and x^2 over [x0, x1)
    const sumX = (len * (x0 + x1 - 1)) / 2;
    const sq = (n: number) => (n * (n + 1) * (2 * n + 1)) / 6; // sum 0..n
    const sumX2 = sq(x1 - 1) - sq(x0 - 1);
    sxx += sumX2;
    syy += len * y * y;
    sxy += y * sumX;
  }
  return {
    mu20: sxx / s.area - s.centroidX ** 2,
    mu02: syy / s.area - s.centroidY ** 2,
    mu11: sxy / s.area - s.centroidX * s.centroidY,
  };
}

function assertSameFrame(a: RunLengthRegion, b: RunLengthRegion, op: string): void {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`region演算 ${op}: 画像サイズが違います（${a.width}x${a.height} と ${b.width}x${b.height}）`);
  }
}

/** Merge scan over occupied rows only, shared by union / intersection /
 * difference. Rows present in neither region are never visited. */
function combine(
  a: RunLengthRegion,
  b: RunLengthRegion,
  op: 'union' | 'intersection' | 'difference',
): RunLengthRegion {
  assertSameFrame(a, b, op);
  const out: number[] = [];
  let ka = 0;
  let kb = 0;
  while (ka < a.rowYs.length || kb < b.rowYs.length) {
    const ya = ka < a.rowYs.length ? a.rowYs[ka] : Infinity;
    const yb = kb < b.rowYs.length ? b.rowYs[kb] : Infinity;
    const y = Math.min(ya, yb);
    const hasA = ya === y;
    const hasB = yb === y;
    let i = hasA ? a.rowStarts[ka] : 0;
    let j = hasB ? b.rowStarts[kb] : 0;
    const iEnd = hasA ? a.rowStarts[ka + 1] : 0;
    const jEnd = hasB ? b.rowStarts[kb + 1] : 0;
    const emit = (x0: number, x1: number) => {
      if (x1 <= x0) return;
      const last = out.length - 3;
      if (last >= 0 && out[last] === y && x0 <= out[last + 2]) {
        if (x1 > out[last + 2]) out[last + 2] = x1;
      } else out.push(y, x0, x1);
    };
    if (op === 'union') {
      while (i < iEnd || j < jEnd) {
        const takeA = j >= jEnd || (i < iEnd && a.runs[i * 3 + 1] <= b.runs[j * 3 + 1]);
        if (takeA) { emit(a.runs[i * 3 + 1], a.runs[i * 3 + 2]); i++; }
        else { emit(b.runs[j * 3 + 1], b.runs[j * 3 + 2]); j++; }
      }
    } else if (op === 'intersection') {
      while (i < iEnd && j < jEnd) {
        const x0 = Math.max(a.runs[i * 3 + 1], b.runs[j * 3 + 1]);
        const x1 = Math.min(a.runs[i * 3 + 2], b.runs[j * 3 + 2]);
        emit(x0, x1);
        if (a.runs[i * 3 + 2] <= b.runs[j * 3 + 2]) i++; else j++;
      }
    } else {
      // difference: a minus b
      while (i < iEnd) {
        let x0 = a.runs[i * 3 + 1];
        const x1 = a.runs[i * 3 + 2];
        while (j < jEnd && b.runs[j * 3 + 2] <= x0) j++;
        let k = j;
        while (k < jEnd && b.runs[k * 3 + 1] < x1) {
          emit(x0, Math.min(b.runs[k * 3 + 1], x1));
          x0 = Math.max(x0, b.runs[k * 3 + 2]);
          if (x0 >= x1) break;
          k++;
        }
        emit(x0, x1);
        i++;
      }
    }
    if (hasA) ka++;
    if (hasB) kb++;
  }
  return finish(a.width, a.height, out);
}

export const regionUnion = (a: RunLengthRegion, b: RunLengthRegion) => combine(a, b, 'union');
export const regionIntersection = (a: RunLengthRegion, b: RunLengthRegion) => combine(a, b, 'intersection');
export const regionDifference = (a: RunLengthRegion, b: RunLengthRegion) => combine(a, b, 'difference');

/** Union of many regions in one pass: collect every run once, then
 * sort/merge (makeRegion). Repeated pairwise union copies the
 * accumulated runs per component and goes quadratic in component count;
 * area extraction over thousands of components must use this instead.
 * Result is identical to folding regionUnion. */
export function regionUnionAll(
  regions: RunLengthRegion[],
  width: number,
  height: number,
): RunLengthRegion {
  let total = 0;
  for (const r of regions) {
    if (r.width !== width || r.height !== height) {
      throw new Error(`region演算 unionAll: 画像サイズが違います（${width}x${height} と ${r.width}x${r.height}）`);
    }
    total += r.runs.length;
  }
  const triples = new Int32Array(total);
  let pos = 0;
  for (const r of regions) { triples.set(r.runs, pos); pos += r.runs.length; }
  return makeRegion(width, height, triples);
}

export function regionComplement(a: RunLengthRegion): RunLengthRegion {
  const out: number[] = [];
  let k = 0;
  for (let y = 0; y < a.height; y++) {
    let x = 0;
    const has = k < a.rowYs.length && a.rowYs[k] === y;
    for (let r = has ? a.rowStarts[k] : 0; has && r < a.rowStarts[k + 1]; r++) {
      if (a.runs[r * 3 + 1] > x) out.push(y, x, a.runs[r * 3 + 1]);
      x = Math.max(x, a.runs[r * 3 + 2]);
    }
    if (x < a.width) out.push(y, x, a.width);
    if (has) k++;
  }
  return finish(a.width, a.height, out);
}

/** Connected components (connection) over runs: two runs on adjacent rows
 * connect when their x intervals overlap (4-connectivity) or overlap
 * expanded by one pixel (8-connectivity). Union-find over runs; each
 * component comes back as its own region, in scan order of first run. */
export function regionConnection(
  region: RunLengthRegion,
  connectivity: 4 | 8 = 8,
): RunLengthRegion[] {
  const n = region.runs.length / 3;
  if (!n) return [];
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    while (parent[i] !== root) { const next = parent[i]; parent[i] = root; i = next; }
    return root;
  };
  const slack = connectivity === 8 ? 1 : 0;
  for (let k = 1; k < region.rowYs.length; k++) {
    if (region.rowYs[k] !== region.rowYs[k - 1] + 1) continue;
    let j = region.rowStarts[k - 1];
    const jEnd = region.rowStarts[k];
    for (let i = region.rowStarts[k]; i < region.rowStarts[k + 1]; i++) {
      const x0 = region.runs[i * 3 + 1] - slack;
      const x1 = region.runs[i * 3 + 2] + slack;
      while (j < jEnd && region.runs[j * 3 + 2] <= x0) j++;
      for (let k = j; k < jEnd && region.runs[k * 3 + 1] < x1; k++) {
        const ri = find(i);
        const rk = find(k);
        if (ri !== rk) parent[Math.max(ri, rk)] = Math.min(ri, rk);
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const g = groups.get(root);
    if (g) g.push(i); else groups.set(root, [i]);
  }
  return [...groups.values()].map((indices) => {
    const triples: number[] = [];
    for (const i of indices) triples.push(region.runs[i * 3], region.runs[i * 3 + 1], region.runs[i * 3 + 2]);
    return finish(region.width, region.height, triples);
  });
}

/** Hole count: background components (4-connected) inside the bounding
 * box that do not touch the box border. */
export function regionHoles(region: RunLengthRegion): number {
  const s = regionStats(region);
  if (!s.area) return 0;
  const bg = regionDifference(
    makeRegion(region.width, region.height, Array.from({ length: s.height }, (_, i) => [s.y + i, s.x, s.x + s.width]).flat()),
    region,
  );
  let holes = 0;
  for (const comp of regionConnection(bg, 4)) {
    const cs = regionStats(comp);
    const touches = cs.x <= s.x || cs.y <= s.y || cs.x + cs.width >= s.x + s.width || cs.y + cs.height >= s.y + s.height;
    if (!touches) holes++;
  }
  return holes;
}

// ---------------------------------------------------------------------------
// File format (推測・判断待ち): 'HGR1' magic, u32 version, u32 width,
// u32 height, u32 runCount, then runCount x (i32 y, i32 x0, i32 x1),
// all little-endian. JSON never carries the runs; it carries the file
// reference (RegionDescriptor.file / system ROI regionFile).
// ---------------------------------------------------------------------------
export const REGION_FILE_FORMAT = 'hgp-region-v1';
const MAGIC = [0x48, 0x47, 0x52, 0x31]; // HGR1

export function serializeRegion(region: RunLengthRegion): Uint8Array {
  const n = region.runs.length / 3;
  const bytes = new Uint8Array(20 + n * 12);
  const view = new DataView(bytes.buffer);
  bytes.set(MAGIC, 0);
  view.setUint32(4, 1, true);
  view.setUint32(8, region.width, true);
  view.setUint32(12, region.height, true);
  view.setUint32(16, n, true);
  for (let i = 0; i < region.runs.length; i++) view.setInt32(20 + i * 4, region.runs[i], true);
  return bytes;
}

export function deserializeRegion(bytes: Uint8Array): RunLengthRegion {
  if (bytes.length < 20 || MAGIC.some((m, i) => bytes[i] !== m)) {
    throw new Error('regionファイル形式が不正です（HGR1ではありません）');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== 1) throw new Error(`regionファイルの版数が未対応です: ${version}`);
  const width = view.getUint32(8, true);
  const height = view.getUint32(12, true);
  const n = view.getUint32(16, true);
  if (bytes.length < 20 + n * 12) throw new Error('regionファイルが途中で切れています');
  const triples = new Int32Array(n * 3);
  for (let i = 0; i < n * 3; i++) triples[i] = view.getInt32(20 + i * 4, true);
  return makeRegion(width, height, triples);
}

/** JSON-side descriptor of a produced region: name RetRoi[index], summary
 * numbers, and the saved file reference. The runs themselves stay in the
 * file (and in memory for downstream blocks of the same run). */
export function regionDescriptor(
  region: RunLengthRegion,
  index: number,
  file = '',
): RegionDescriptor {
  const s = regionStats(region);
  return {
    name: `RetRoi[${index}]`,
    kind: 'runlength',
    format: REGION_FILE_FORMAT,
    file,
    area: s.area,
    x: s.x, y: s.y, width: s.width, height: s.height,
    centroidX: s.centroidX, centroidY: s.centroidY,
    runCount: s.runCount,
    frameWidth: region.width,
    frameHeight: region.height,
  };
}

/** Translate runs by (dx,dy) into a new frame size (crop offset handling). */
export function regionTranslate(
  region: RunLengthRegion,
  dx: number,
  dy: number,
  width = region.width + dx,
  height = region.height + dy,
): RunLengthRegion {
  const triples: number[] = [];
  for (let i = 0; i < region.runs.length; i += 3) {
    triples.push(region.runs[i] + dy, region.runs[i + 1] + dx, region.runs[i + 2] + dx);
  }
  return makeRegion(width, height, triples);
}

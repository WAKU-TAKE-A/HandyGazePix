// Run-length region (run-length ROI), 2026-12-20.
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
import type { RegionDescriptor, Roi, RunLengthRegion } from './types';

export type { RunLengthRegion };

function finish(width: number, height: number, triples: number[]): RunLengthRegion {
  return finishRuns(width, height, Int32Array.from(triples));
}

/** Build a region from runs already sorted by (y, x0), merged and clipped
 * to the frame (no re-sort, no re-merge). Callers must guarantee that. */
export function regionFromSortedRuns(
  width: number,
  height: number,
  runs: Int32Array,
): RunLengthRegion {
  return finishRuns(width, height, runs);
}

function finishRuns(width: number, height: number, runs: Int32Array): RunLengthRegion {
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
  // Write triples straight into a growable typed array; runs come out
  // sorted and maximal, so no makeRegion re-sort is needed. Only an
  // offset/frame that would clip falls back to makeRegion.
  let cap = 3 * 1024;
  let buf = new Int32Array(cap);
  let len = 0;
  for (let y = 0; y < maskHeight; y++) {
    const row = y * maskWidth;
    let x = 0;
    while (x < maskWidth) {
      if (!mask[row + x]) { x++; continue; }
      const x0 = x;
      while (x < maskWidth && mask[row + x]) x++;
      if (len + 3 > cap) {
        const grown = new Int32Array(cap * 2);
        grown.set(buf);
        buf = grown;
        cap *= 2;
      }
      buf[len++] = y + offsetY;
      buf[len++] = x0 + offsetX;
      buf[len++] = x + offsetX;
    }
  }
  const runs = buf.slice(0, len);
  const clips = offsetX < 0 || offsetY < 0
    || offsetX + maskWidth > frameWidth || offsetY + maskHeight > frameHeight;
  return clips ? makeRegion(frameWidth, frameHeight, runs) : finishRuns(frameWidth, frameHeight, runs);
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
export function regionMoments(region: RunLengthRegion, known?: RegionStats): { mu20: number; mu02: number; mu11: number } {
  const s = known ?? regionStats(region);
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


// ---------------------------------------------------------------------------
// Run-length connected-component labeling core (run-length
// library): TmpLabeling scans each run against the previous row's runs
// only, takes the smallest provisional label among the overlapping ones
// (interval expanded by rngX: 0 = 4-connectivity, 1 = 8-connectivity),
// and records the other labels as Neighbor pairs. Two fixes over the
// original: the per-run memset of the matched-label buffer is omitted
// (only the matched count is ever read), and ReLabeling's Neighbor
// resolution is a union-find transitive closure (the original single
// pass miscounted merging components by one in measured cases).
// ---------------------------------------------------------------------------
export interface LabeledRegionRuns {
  /** Final component label per run, 0..count-1 in first-run scan order. */
  labels: Int32Array;
  count: number;
  /** Per-component area / bounding box / centroid, one pass over runs. */
  stats: RegionStats[];
  /** Per-component second central moments, same pass. */
  moments: { mu20: number; mu02: number; mu11: number }[];
}

export function labelRegionRuns(
  region: RunLengthRegion,
  connectivity: 4 | 8 = 8,
): LabeledRegionRuns {
  const { runs, rowYs, rowStarts } = region;
  const n = runs.length / 3;
  if (!n) return { labels: new Int32Array(0), count: 0, stats: [], moments: [] };
  const slack = connectivity === 8 ? 1 : 0;
  const provisional = new Int32Array(n);
  // Neighbor pairs (minLabel, otherLabel), growable typed array.
  let pairCap = 2 * 256;
  let pairs = new Int32Array(pairCap);
  let pairLen = 0;
  // Matched previous-row labels for the current run; reused, never
  // zero-filled wholesale (the label-table zero-fill fix).
  let matchCap = 64;
  let matched = new Int32Array(matchCap);
  let labelCount = 0;
  for (let k = 0; k < rowYs.length; k++) {
    const hasPrev = k > 0 && rowYs[k] === rowYs[k - 1] + 1;
    let prevPtr = hasPrev ? rowStarts[k - 1] : 0;
    const prevEnd = hasPrev ? rowStarts[k] : 0;
    for (let i = rowStarts[k]; i < rowStarts[k + 1]; i++) {
      const x0 = runs[i * 3 + 1];
      const x1 = runs[i * 3 + 2];
      let matchCount = 0;
      let minLabel = Infinity;
      if (hasPrev) {
        while (prevPtr < prevEnd && runs[prevPtr * 3 + 2] <= x0 - slack) prevPtr++;
        for (let q = prevPtr; q < prevEnd && runs[q * 3 + 1] < x1 + slack; q++) {
          if (matchCount === matchCap) {
            const grown = new Int32Array(matchCap * 2);
            grown.set(matched);
            matched = grown;
            matchCap *= 2;
          }
          const lab = provisional[q];
          matched[matchCount++] = lab;
          if (lab < minLabel) minLabel = lab;
        }
      }
      if (!matchCount) {
        provisional[i] = labelCount++;
      } else {
        provisional[i] = minLabel;
        for (let m = 0; m < matchCount; m++) {
          if (matched[m] === minLabel) continue;
          if (pairLen + 2 > pairCap) {
            const grown = new Int32Array(pairCap * 2);
            grown.set(pairs);
            pairs = grown;
            pairCap *= 2;
          }
          pairs[pairLen++] = minLabel;
          pairs[pairLen++] = matched[m];
        }
      }
    }
  }
  // ReLabeling: union-find over provisional labels (transitive closure).
  const parent = new Int32Array(labelCount);
  for (let i = 0; i < labelCount; i++) parent[i] = i;
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root];
    while (parent[i] !== root) { const next = parent[i]; parent[i] = root; i = next; }
    return root;
  };
  for (let p = 0; p < pairLen; p += 2) {
    const ra = find(pairs[p]);
    const rb = find(pairs[p + 1]);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
  // Compact final labels in first-run scan order (component order kept).
  const compact = new Int32Array(labelCount).fill(-1);
  const labels = new Int32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const root = find(provisional[i]);
    if (compact[root] < 0) compact[root] = count++;
    labels[i] = compact[root];
  }
  // One pass over labeled runs: area / bbox / centroid / moments.
  const area = new Int32Array(count);
  const runCount = new Int32Array(count);
  const minX = new Int32Array(count).fill(region.width);
  const minY = new Int32Array(count).fill(region.height);
  const maxX = new Int32Array(count).fill(-1);
  const maxY = new Int32Array(count).fill(-1);
  const sumX = new Float64Array(count);
  const sumY = new Float64Array(count);
  const sxx = new Float64Array(count);
  const syy = new Float64Array(count);
  const sxy = new Float64Array(count);
  const sq = (v: number) => (v * (v + 1) * (2 * v + 1)) / 6; // sum 0..v
  for (let i = 0; i < n; i++) {
    const c = labels[i];
    const y = runs[i * 3], x0 = runs[i * 3 + 1], x1 = runs[i * 3 + 2];
    const len = x1 - x0;
    const runSumX = (len * (x0 + x1 - 1)) / 2;
    area[c] += len;
    runCount[c]++;
    sumX[c] += runSumX;
    sumY[c] += len * y;
    sxx[c] += sq(x1 - 1) - sq(x0 - 1);
    syy[c] += len * y * y;
    sxy[c] += y * runSumX;
    if (x0 < minX[c]) minX[c] = x0;
    if (x1 - 1 > maxX[c]) maxX[c] = x1 - 1;
    if (y < minY[c]) minY[c] = y;
    if (y > maxY[c]) maxY[c] = y;
  }
  const stats: RegionStats[] = new Array(count);
  const moments: LabeledRegionRuns['moments'] = new Array(count);
  for (let c = 0; c < count; c++) {
    const centroidX = sumX[c] / area[c];
    const centroidY = sumY[c] / area[c];
    stats[c] = {
      area: area[c],
      x: minX[c], y: minY[c],
      width: maxX[c] - minX[c] + 1, height: maxY[c] - minY[c] + 1,
      centroidX, centroidY,
      runCount: runCount[c],
    };
    moments[c] = {
      mu20: sxx[c] / area[c] - centroidX ** 2,
      mu02: syy[c] / area[c] - centroidY ** 2,
      mu11: sxy[c] / area[c] - centroidX * centroidY,
    };
  }
  return { labels, count, stats, moments };
}

/** Materialize component regions for the kept labels only (all labels
 * when keep is omitted), in label order. Counting sort of run indices
 * by label; runs stay in scan order inside each component. */
export function materializeComponents(
  region: RunLengthRegion,
  labeled: LabeledRegionRuns,
  keep?: boolean[],
): RunLengthRegion[] {
  const { labels, count, stats } = labeled;
  const offsets = new Int32Array(count + 1);
  for (let c = 0; c < count; c++) {
    offsets[c + 1] = offsets[c] + (!keep || keep[c] ? stats[c].runCount : 0);
  }
  const order = new Int32Array(offsets[count]);
  const cursor = Int32Array.from(offsets.subarray(0, count));
  for (let i = 0; i < labels.length; i++) {
    const c = labels[i];
    if (!keep || keep[c]) order[cursor[c]++] = i;
  }
  const out: RunLengthRegion[] = [];
  for (let c = 0; c < count; c++) {
    if (keep && !keep[c]) continue;
    const triples = new Int32Array(stats[c].runCount * 3);
    for (let j = offsets[c]; j < offsets[c + 1]; j++) {
      const i = order[j];
      const o = (j - offsets[c]) * 3;
      triples[o] = region.runs[i * 3];
      triples[o + 1] = region.runs[i * 3 + 1];
      triples[o + 2] = region.runs[i * 3 + 2];
    }
    out.push(finishRuns(region.width, region.height, triples));
  }
  return out;
}

/** The union-state region of the kept components: their runs in scan
 * order (already sorted and merged, components are disjoint). */
export function filterRegionRuns(
  region: RunLengthRegion,
  labeled: LabeledRegionRuns,
  keep: boolean[],
): RunLengthRegion {
  let total = 0;
  for (let c = 0; c < labeled.count; c++) if (keep[c]) total += labeled.stats[c].runCount;
  const triples = new Int32Array(total * 3);
  let pos = 0;
  for (let i = 0; i < labeled.labels.length; i++) {
    if (!keep[labeled.labels[i]]) continue;
    triples[pos++] = region.runs[i * 3];
    triples[pos++] = region.runs[i * 3 + 1];
    triples[pos++] = region.runs[i * 3 + 2];
  }
  return finishRuns(region.width, region.height, triples);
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

/** Connected components (connection) over runs, via the run-length
 * labeling core above. Each component comes back as its own region, in
 * scan order of first run. */
export function regionConnection(
  region: RunLengthRegion,
  connectivity: 4 | 8 = 8,
): RunLengthRegion[] {
  const labeled = labelRegionRuns(region, connectivity);
  const comps = materializeComponents(region, labeled);
  return comps
    .map((r, i) => ({ r, area: labeled.stats[i].area }))
    .sort((a, b) => b.area - a.area)
    .map((x) => x.r);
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
  for (const cs of labelRegionRuns(bg, 4).stats) {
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

function pointInPolygonLocal(x: number, y: number, pts: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    const hit = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function pointInRoiLocal(x: number, y: number, roi: Roi): boolean {
  const cx = roi.x + roi.width / 2;
  const cy = roi.y + roi.height / 2;
  let inside = false;
  if (roi.shape === 'rect') {
    inside = x >= roi.x && x < roi.x + roi.width && y >= roi.y && y < roi.y + roi.height;
  } else if (roi.shape === 'rotated-rect') {
    const a = (-(roi.angle ?? 0) * Math.PI) / 180;
    const rx = (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a) + cx;
    const ry = (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a) + cy;
    inside = rx >= roi.x && rx < roi.x + roi.width && ry >= roi.y && ry < roi.y + roi.height;
  } else if (roi.shape === 'circle' || roi.shape === 'annulus') {
    const rx = roi.width / 2 || 1;
    const ry = roi.height / 2 || 1;
    const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
    inside = roi.shape === 'circle' ? d <= 1 : d <= 1 && d >= (roi.innerRadius ?? 0.5) ** 2;
  } else if ((roi.shape === 'polygon' || roi.shape === 'free') && roi.points?.length) {
    inside = pointInPolygonLocal(x, y, roi.points);
  } else if ((roi.shape === 'line' || roi.shape === 'polyline') && roi.points && roi.points.length >= 2) {
    // Open line band: distance to the nearest segment <= lineWidth/2.
    const half = (roi.lineWidth ?? 8) / 2;
    for (let i = 1; i < roi.points.length && !inside; i++) {
      const p1 = roi.points[i - 1];
      const p2 = roi.points[i];
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - p1.x) * dx + (y - p1.y) * dy) / len2));
      const px = p1.x + t * dx;
      const py = p1.y + t * dy;
      inside = (x - px) ** 2 + (y - py) ** 2 <= half * half;
    }
  }
  return roi.maskMode === 'outside' ? !inside : inside;
}

/** Convert any ROI (system shape or run-length region) into a RunLengthRegion
 * aligned to the given image size (width x height). */
export function roiToRegion(roi: Roi, width: number, height: number): RunLengthRegion {
  if (width <= 0 || height <= 0) return emptyRegion(Math.max(0, width), Math.max(0, height));
  if (roi.shape === 'region' && roi.region) {
    const base = roi.region.width === width && roi.region.height === height
      ? roi.region
      : regionTranslate(roi.region, 0, 0, width, height);
    return roi.maskMode === 'outside' ? regionComplement(base) : base;
  }
  if (roi.shape === 'rect' && !roi.angle) {
    const x0 = Math.max(0, Math.floor(roi.x));
    const y0 = Math.max(0, Math.floor(roi.y));
    const x1 = Math.min(width, Math.ceil(roi.x + roi.width));
    const y1 = Math.min(height, Math.ceil(roi.y + roi.height));
    const triples: number[] = [];
    if (x1 > x0 && y1 > y0) {
      for (let y = y0; y < y1; y++) triples.push(y, x0, x1);
    }
    const r = makeRegion(width, height, triples);
    return roi.maskMode === 'outside' ? regionComplement(r) : r;
  }
  if (roi.shape === 'circle' || roi.shape === 'annulus') {
    const rx = roi.width / 2;
    const ry = roi.height / 2;
    const cx = roi.x + rx;
    const cy = roi.y + ry;
    const inner = roi.shape === 'annulus' ? (roi.innerRadius ?? 0.5) : 0;
    const triples: number[] = [];
    if (rx > 0 && ry > 0) {
      const yMin = Math.max(0, Math.floor(cy - ry));
      const yMax = Math.min(height - 1, Math.ceil(cy + ry));
      for (let y = yMin; y <= yMax; y++) {
        const ny = (y - cy) / ry;
        if (Math.abs(ny) > 1) continue;
        const dx = rx * Math.sqrt(Math.max(0, 1 - ny * ny));
        let ox0 = Math.max(0, Math.floor(cx - dx));
        let ox1 = Math.min(width, Math.ceil(cx + dx) + 1);
        while (ox0 < ox1 && Math.hypot((ox0 - cx) / rx, ny) > 1) ox0++;
        while (ox1 > ox0 && Math.hypot((ox1 - 1 - cx) / rx, ny) > 1) ox1--;
        if (ox1 <= ox0) continue;
        if (roi.shape === 'annulus' && inner > 0 && Math.abs(ny) < inner) {
          const idx = rx * Math.sqrt(Math.max(0, inner * inner - ny * ny));
          let ix0 = Math.max(ox0, Math.floor(cx - idx));
          let ix1 = Math.min(ox1, Math.ceil(cx + idx) + 1);
          while (ix0 < ix1 && Math.hypot((ix0 - cx) / rx, ny) >= inner) ix0++;
          while (ix1 > ix0 && Math.hypot((ix1 - 1 - cx) / rx, ny) >= inner) ix1--;
          if (ix0 > ox0) triples.push(y, ox0, Math.min(ox1, ix0));
          if (ix1 < ox1) triples.push(y, Math.max(ox0, ix1), ox1);
        } else {
          triples.push(y, ox0, ox1);
        }
      }
    }
    const r = makeRegion(width, height, triples);
    return roi.maskMode === 'outside' ? regionComplement(r) : r;
  }
  if (roi.shape === 'rotated-rect') {
    const hw = roi.width / 2;
    const hh = roi.height / 2;
    const cx = roi.x + hw;
    const cy = roi.y + hh;
    const rad = (-(roi.angle ?? 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const expand = Math.hypot(hw, hh) + 1;
    const yMin = Math.max(0, Math.floor(cy - expand));
    const yMax = Math.min(height - 1, Math.ceil(cy + expand));
    const insideAt = (x: number, dy: number) => {
      const dx = x - cx;
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      return Math.abs(lx) <= hw && Math.abs(ly) <= hh;
    };
    const triples: number[] = [];
    for (let y = yMin; y <= yMax; y++) {
      const dy = y - cy;
      let lo = -Infinity;
      let hi = Infinity;
      const apply = (a: number, b: number, limit: number) => {
        if (Math.abs(a) < 1e-12) {
          if (Math.abs(b) > limit + 1e-9) { lo = 1; hi = 0; }
          return;
        }
        const t1 = (-limit - b) / a;
        const t2 = (limit - b) / a;
        lo = Math.max(lo, Math.min(t1, t2));
        hi = Math.min(hi, Math.max(t1, t2));
      };
      apply(cos, -dy * sin, hw);
      apply(sin, dy * cos, hh);
      if (lo > hi) continue;
      let x0 = Math.max(0, Math.floor(cx + lo));
      let x1 = Math.min(width, Math.ceil(cx + hi) + 1);
      while (x0 < x1 && !insideAt(x0, dy)) x0++;
      while (x1 > x0 && !insideAt(x1 - 1, dy)) x1--;
      if (x1 > x0) triples.push(y, x0, x1);
    }
    const r = makeRegion(width, height, triples);
    return roi.maskMode === 'outside' ? regionComplement(r) : r;
  }
  if (roi.shape === 'polygon' || roi.shape === 'free') {
    const pts = roi.points ?? [];
    const triples: number[] = [];
    if (pts.length >= 3) {
      let minY = Infinity;
      let maxY = -Infinity;
      for (const pt of pts) {
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }
      const yMin = Math.max(0, Math.floor(minY));
      const yMax = Math.min(height - 1, Math.ceil(maxY));
      for (let y = yMin; y <= yMax; y++) {
        const xs: number[] = [];
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
          if ((yi > y) !== (yj > y)) {
            xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
          }
        }
        if (xs.length < 2) continue;
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const x0 = Math.max(0, Math.ceil(xs[k]));
          const x1 = Math.min(width, Math.ceil(xs[k + 1]));
          if (x1 > x0) triples.push(y, x0, x1);
        }
      }
    }
    const r = makeRegion(width, height, triples);
    return roi.maskMode === 'outside' ? regionComplement(r) : r;
  }
  const triples: number[] = [];
  // Line / polyline scan bounds come from the points plus half the
  // line width; x/y/width/height alone would miss the band when the
  // line is axis-aligned (zero width or height).
  const lineBand = (roi.shape === 'line' || roi.shape === 'polyline') && roi.points?.length
    ? (() => {
        const half = (roi.lineWidth ?? 8) / 2 + 1;
        const xs = roi.points!.map((pt) => pt.x);
        const ys = roi.points!.map((pt) => pt.y);
        return {
          x0: Math.min(...xs) - half, x1: Math.max(...xs) + half,
          y0: Math.min(...ys) - half, y1: Math.max(...ys) + half,
        };
      })()
    : null;
  const xStart = roi.maskMode === 'outside' ? 0 : Math.max(0, Math.floor(lineBand ? lineBand.x0 : roi.x - roi.width));
  const xEnd = roi.maskMode === 'outside' ? width : Math.min(width, Math.ceil(lineBand ? lineBand.x1 : roi.x + roi.width * 2));
  const yStart = roi.maskMode === 'outside' ? 0 : Math.max(0, Math.floor(lineBand ? lineBand.y0 : roi.y - roi.height));
  const yEnd = roi.maskMode === 'outside' ? height : Math.min(height, Math.ceil(lineBand ? lineBand.y1 : roi.y + roi.height * 2));
  for (let y = yStart; y < yEnd; y++) {
    let runStart = -1;
    for (let x = xStart; x < xEnd; x++) {
      const hit = pointInRoiLocal(x, y, roi);
      if (hit && runStart < 0) runStart = x;
      else if (!hit && runStart >= 0) { triples.push(y, runStart, x); runStart = -1; }
    }
    if (runStart >= 0) triples.push(y, runStart, xEnd);
  }
  return makeRegion(width, height, triples);
}

export interface RegionSimilarity {
  dx: number;
  dy: number;
  angleDeg: number;
  scale: number;
  referenceX: number;
  referenceY: number;
  centerX: number;
  centerY: number;
}

/** Apply a similarity transform (translation + rotation + scale) to a
 * RunLengthRegion by inverse mapping output pixels back to source runs. */
export function regionTransform(
  region: RunLengthRegion,
  t: RegionSimilarity,
  outWidth: number,
  outHeight: number,
): RunLengthRegion {
  if (!region.runs.length || outWidth <= 0 || outHeight <= 0) {
    return emptyRegion(Math.max(0, outWidth), Math.max(0, outHeight));
  }
  if (Math.abs(t.angleDeg) < 1e-6 && Math.abs(t.scale - 1) < 1e-6) {
    return regionTranslate(region, Math.round(t.dx), Math.round(t.dy), outWidth, outHeight);
  }
  const st = regionStats(region);
  const rad = (t.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const fwd = (x: number, y: number) => {
    const lx = (x - t.referenceX) * t.scale;
    const ly = (y - t.referenceY) * t.scale;
    return { x: t.centerX + lx * cos - ly * sin, y: t.centerY + lx * sin + ly * cos };
  };
  const corners = [
    fwd(st.x, st.y),
    fwd(st.x + st.width, st.y),
    fwd(st.x, st.y + st.height),
    fwd(st.x + st.width, st.y + st.height),
  ];
  const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.x))) - 1);
  const maxX = Math.min(outWidth, Math.ceil(Math.max(...corners.map((c) => c.x))) + 1);
  const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c.y))) - 1);
  const maxY = Math.min(outHeight, Math.ceil(Math.max(...corners.map((c) => c.y))) + 1);
  if (maxX <= minX || maxY <= minY) return emptyRegion(outWidth, outHeight);

  const invScale = t.scale > 1e-9 ? 1 / t.scale : 1;
  const triples: number[] = [];
  for (let oy = minY; oy < maxY; oy++) {
    const dy = oy - t.centerY;
    let runStart = -1;
    for (let ox = minX; ox < maxX; ox++) {
      const dx = ox - t.centerX;
      const ix = Math.round((dx * cos + dy * sin) * invScale + t.referenceX);
      const iy = Math.round((-dx * sin + dy * cos) * invScale + t.referenceY);
      const hit = regionContains(region, ix, iy);
      if (hit && runStart < 0) runStart = ox;
      else if (!hit && runStart >= 0) { triples.push(oy, runStart, ox); runStart = -1; }
    }
    if (runStart >= 0) triples.push(oy, runStart, maxX);
  }
  return makeRegion(outWidth, outHeight, triples);
}

/** Fill interior background holes (4-connected background components that do
 * not touch the image border). */
export function regionFillHoles(region: RunLengthRegion): RunLengthRegion {
  if (!region.runs.length || region.width <= 2 || region.height <= 2) return region;
  const { width, height } = region;
  const comp = regionComplement(region);
  const bgParts = regionConnection(comp, 4);
  const holes: RunLengthRegion[] = [];
  for (const part of bgParts) {
    let touchesBorder = false;
    for (let i = 0; i < part.runs.length; i += 3) {
      const y = part.runs[i];
      const x0 = part.runs[i + 1];
      const x1 = part.runs[i + 2];
      if (y === 0 || y === height - 1 || x0 === 0 || x1 === width) {
        touchesBorder = true;
        break;
      }
    }
    if (!touchesBorder) holes.push(part);
  }
  if (!holes.length) return region;
  return regionUnionAll([region, ...holes], width, height);
}

/** Morphological dilation with a square structuring element of half-size
 * `radius` (kernel side = 2*radius + 1). */
export function regionDilation(region: RunLengthRegion, radius: number): RunLengthRegion {
  const r = Math.max(0, Math.round(radius));
  if (r === 0 || !region.runs.length) return region;
  const { width, height, runs } = region;
  const byRow = new Map<number, number[]>();
  for (let i = 0; i < runs.length; i += 3) {
    const y = runs[i];
    const ex0 = Math.max(0, runs[i + 1] - r);
    const ex1 = Math.min(width, runs[i + 2] + r);
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    for (let ny = y0; ny <= y1; ny++) {
      let arr = byRow.get(ny);
      if (!arr) { arr = []; byRow.set(ny, arr); }
      arr.push(ex0, ex1);
    }
  }
  const ys = [...byRow.keys()].sort((a, b) => a - b);
  const triples: number[] = [];
  for (const y of ys) {
    const arr = byRow.get(y)!;
    const intervals: [number, number][] = [];
    for (let i = 0; i < arr.length; i += 2) intervals.push([arr[i], arr[i + 1]]);
    intervals.sort((a, b) => a[0] - b[0]);
    let cur0 = intervals[0][0];
    let cur1 = intervals[0][1];
    for (let i = 1; i < intervals.length; i++) {
      const [a, b] = intervals[i];
      if (a <= cur1) { if (b > cur1) cur1 = b; }
      else { triples.push(y, cur0, cur1); cur0 = a; cur1 = b; }
    }
    triples.push(y, cur0, cur1);
  }
  return makeRegion(width, height, triples);
}

/** Morphological erosion with a square structuring element of half-size
 * `radius` (matches border-replicated complement duality). */
export function regionErosion(region: RunLengthRegion, radius: number): RunLengthRegion {
  const r = Math.max(0, Math.round(radius));
  if (r === 0 || !region.runs.length) return region;
  return regionComplement(regionDilation(regionComplement(region), r));
}

export function regionOpening(region: RunLengthRegion, radius: number): RunLengthRegion {
  return regionDilation(regionErosion(region, radius), radius);
}

export function regionClosing(region: RunLengthRegion, radius: number): RunLengthRegion {
  return regionErosion(regionDilation(region, radius), radius);
}

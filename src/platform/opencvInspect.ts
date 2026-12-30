import type { FlowUnit, FrameRef, Roi, Value } from '../core/types';
import { geometryFromComponents, pointInRoi, roiBounds } from '../core/image';
import { assertColorInput, channelsFromSteps, computeResizeSize, hasResizeStep } from '../core/domain';
import { planMaskInput, type MaskInputPlan } from '../core/mlkitMask';
import { polylineLengths, profileRoiError, summarizeProfile, type ProfilePoint } from '../core/profile';
import { filterRegionRuns, labelRegionRuns, materializeComponents, regionFromMask, regionHoles, regionPerimeter, regionStats, roiToRegion } from '../core/region';
import type { RunLengthRegion } from '../core/types';
import { breadcrumb, logDebug } from './logger';
import { imageHeaderFromBase64 } from '../core/imageHeader';

// Image inspection runs in OpenCV (native), not in JS pixel loops.
// The captured JPEG is decoded by OpenCV at full resolution; only the
// measured numbers come back to JS. JS raster code remains as the
// simulation / fallback path.
const COLOR_BGR2GRAY = 6;
const COLOR_BGR2HSV = 40;
const TM_SQDIFF_NORMED = 1;
const TM_CCORR_NORMED = 3;
const TM_CCOEFF_NORMED = 5;
const WARP_POLAR_LINEAR = 0;
const INTER_LINEAR = 1;
const THRESH_BINARY = 0;
const THRESH_BINARY_INV = 1;
const THRESH_TYPES: Record<string, number> = {
  THRESH_BINARY: 0, THRESH_BINARY_INV: 1, THRESH_TRUNC: 2, THRESH_TOZERO: 3,
  THRESH_TOZERO_INV: 4, THRESH_OTSU: 8, THRESH_OTSU_INV: 8 | 1, THRESH_TRIANGLE: 16,
};
const BORDER_TYPES: Record<string, number> = {
  BORDER_CONSTANT: 0, BORDER_REPLICATE: 1, BORDER_REFLECT: 2,
  BORDER_REFLECT101: 4, BORDER_ISOLATED: 16,
};
const borderTypeOf = (p: Record<string, unknown>) =>
  BORDER_TYPES[String(p.borderType ?? 'BORDER_REFLECT')] ?? 2;
const oddKsize = (v: unknown, fallback: number) => {
  const k = Math.max(1, Math.round(Number(v ?? fallback)));
  return k % 2 === 0 ? k + 1 : k;
};
const MORPH_OPERATIONS: Record<string, number> = {
  MORPH_ERODE: 0, MORPH_DILATE: 1, MORPH_OPEN: 2, MORPH_CLOSE: 3,
  MORPH_GRADIENT: 4, MORPH_TOPHAT: 5, MORPH_BLACKHAT: 6,
};
const MORPH_SHAPES: Record<string, number> = { MORPH_RECT: 0, MORPH_CROSS: 1, MORPH_ELLIPSE: 2 };
const RETR_CCOMP = 2;
const CHAIN_APPROX_SIMPLE = 2;
const CV_8UC1 = 0;
const CV_8UC3 = 16;
const CV_64FC1 = 6; // integral image sum type (values exceed int32 on full frames)

type Base64CacheEntry = {
  size: number;
  mtime: number;
  data: string;
  meta: { cols: number; rows: number; channels: 1 | 3 } | null;
};
const BASE64_CACHE_MAX = 4;
const base64Cache = new Map<string, Base64CacheEntry>();

async function frameBase64(uri: string): Promise<string> {
  const FileSystem = require('expo-file-system/legacy');
  let size = -1;
  let mtime = -1;
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info?.exists) {
      size = Number(info.size ?? -1);
      mtime = Number(info.modificationTime ?? -1);
    }
  } catch { /* ignore stat errors and read directly */ }
  const hit = base64Cache.get(uri);
  if (hit && (size < 0 || (hit.size === size && hit.mtime === mtime))) {
    // Refresh LRU position.
    base64Cache.delete(uri);
    base64Cache.set(uri, hit);
    return hit.data;
  }
  const data = await FileSystem.readAsStringAsync(uri, { encoding: 'base64' });
  base64Cache.delete(uri);
  base64Cache.set(uri, { size, mtime, data, meta: null });
  if (base64Cache.size > BASE64_CACHE_MAX) {
    const oldest = base64Cache.keys().next().value;
    if (oldest !== undefined) base64Cache.delete(oldest);
  }
  return data;
}

// Dimensions/channels from the image header. toJSValue(mat) would
// JPEG-encode the full frame into a base64 string just to read
// cols/rows/type (fast-opencv C++ convertToJSI) — per inspection
// block, on a full-resolution capture. Fall back to it only when the
// header is unrecognized, and say so in the log.
function matMetaFromBase64(cv: any, mat: any, base64: string): { cols: number; rows: number; channels: 1 | 3 } | null {
  const header = imageHeaderFromBase64(base64);
  if (header) return { cols: header.width, rows: header.height, channels: header.channels };
  logDebug('warn', 'native', 'image_header_unrecognized_fallback_tojsvalue');
  const meta = typeof cv.toJSValue === 'function' ? cv.toJSValue(mat) : null;
  if (!meta) return null;
  return {
    cols: Number(meta.cols ?? 0),
    rows: Number(meta.rows ?? 0),
    channels: typeof meta.type === 'number' && ((meta.type >> 3) & 511) + 1 === 1 ? 1 : 3,
  };
}

// Run-scoped OpenCV Mat cache: keeps decoded raw frames and preprocessed
// result Mats alive across blocks within a single job run (including
// run-log overlay previews) so we don't re-decode base64 or re-run
// preprocess groups for every block.
type DecodedMatEntry = { mat: any; width: number; height: number; channels: 1 | 3 };
type PreprocessedMatEntry = { mat: any; domainMask: any | null; channels: 1 | 3; width: number; height: number };
const RUN_DECODED_MAX = 2;
const RUN_PREPROCESS_MAX = 4;
let runScopeDepth = 0;
let runScopeCv: any = null;
const runDecodedCache = new Map<string, DecodedMatEntry>();
const runPreprocessCache = new Map<string, PreprocessedMatEntry>();

function isMatIdReferenced(id: string): boolean {
  for (const e of runDecodedCache.values()) {
    if (e.mat?.id === id) return true;
  }
  for (const e of runPreprocessCache.values()) {
    if (e.mat?.id === id || e.domainMask?.id === id) return true;
  }
  return false;
}

function cachedMatIds(): string[] {
  const ids = new Set<string>();
  for (const e of runDecodedCache.values()) {
    if (e.mat?.id) ids.add(e.mat.id);
  }
  for (const e of runPreprocessCache.values()) {
    if (e.mat?.id) ids.add(e.mat.id);
    if (e.domainMask?.id) ids.add(e.domainMask.id);
  }
  return [...ids];
}

export function beginOpenCVRunScope(): void {
  runScopeDepth += 1;
}

export function endOpenCVRunScope(): void {
  runScopeDepth = Math.max(0, runScopeDepth - 1);
  if (runScopeDepth === 0) {
    const cv = runScopeCv;
    runDecodedCache.clear();
    runPreprocessCache.clear();
    runScopeCv = null;
    cv?.clearBuffers?.();
  }
}

function releaseTempBuffers(cv: any): void {
  if (runScopeDepth > 0) {
    const keep = cachedMatIds();
    if (keep.length > 0 && typeof cv.clearBuffers === 'function') {
      cv.clearBuffers(keep);
      return;
    }
  }
  cv.clearBuffers?.();
}

function preprocessCacheKey(uri: string, groups: any[]): string | null {
  for (const g of groups ?? []) {
    for (const r of g?.rois ?? []) {
      if (r?.shape === 'region' && (r.region?.runs?.length ?? 0) > 512) {
        return null;
      }
    }
  }
  return `${uri}\0${JSON.stringify(groups ?? [])}`;
}

async function getDecodedFrameMat(
  cv: any,
  uri: string,
  fallbackW: number,
  fallbackH: number,
): Promise<{ entry: DecodedMatEntry; base64Ms: number; decodeMs: number; cacheHit: boolean }> {
  if (runScopeDepth > 0) {
    runScopeCv = cv;
    const hit = runDecodedCache.get(uri);
    if (hit) {
      runDecodedCache.delete(uri);
      runDecodedCache.set(uri, hit);
      return { entry: hit, base64Ms: 0, decodeMs: 0, cacheHit: true };
    }
  }
  const base64Started = Date.now();
  const base64 = await frameBase64(uri);
  const base64Ms = Date.now() - base64Started;
  const decodeStarted = Date.now();
  const mat = cv.base64ToMat(base64);
  const decodeMs = Date.now() - decodeStarted;
  const matMeta = matMetaFromBase64(cv, mat, base64);
  const entry: DecodedMatEntry = {
    mat,
    width: (matMeta?.cols ?? 0) > 0 ? matMeta!.cols : fallbackW,
    height: (matMeta?.rows ?? 0) > 0 ? matMeta!.rows : fallbackH,
    channels: matMeta?.channels ?? 3,
  };
  if (runScopeDepth > 0) {
    runDecodedCache.set(uri, entry);
    if (runDecodedCache.size > RUN_DECODED_MAX) {
      const oldestKey = runDecodedCache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = runDecodedCache.get(oldestKey)!;
        runDecodedCache.delete(oldestKey);
        if (oldest.mat?.id && !isMatIdReferenced(oldest.mat.id)) {
          cv.releaseBuffers?.([oldest.mat.id]);
        }
      }
    }
  }
  return { entry, base64Ms, decodeMs, cacheHit: false };
}

async function getPreprocessedMat(
  cv: any,
  uri: string,
  groups: any[],
  fallbackW: number,
  fallbackH: number,
): Promise<{ applied: PreprocessedMatEntry; base64Ms: number; decodeMs: number; cacheHit: boolean }> {
  const hasEnabled = (groups ?? []).some((g: any) => (g?.steps ?? []).some((st: any) => st?.enabled !== false));
  const key = runScopeDepth > 0 && hasEnabled ? preprocessCacheKey(uri, groups) : null;
  if (key) {
    runScopeCv = cv;
    const hit = runPreprocessCache.get(key);
    if (hit) {
      runPreprocessCache.delete(key);
      runPreprocessCache.set(key, hit);
      return { applied: hit, base64Ms: 0, decodeMs: 0, cacheHit: true };
    }
  }
  const decoded = await getDecodedFrameMat(cv, uri, fallbackW, fallbackH);
  if (!hasEnabled) {
    return {
      applied: {
        mat: decoded.entry.mat,
        domainMask: null,
        channels: decoded.entry.channels,
        width: decoded.entry.width,
        height: decoded.entry.height,
      },
      base64Ms: decoded.base64Ms,
      decodeMs: decoded.decodeMs,
      cacheHit: decoded.cacheHit,
    };
  }
  const applied = applyGroups(
    cv,
    decoded.entry.mat,
    groups,
    decoded.entry.width,
    decoded.entry.height,
    decoded.entry.channels,
  );
  if (key) {
    runPreprocessCache.set(key, applied);
    if (runPreprocessCache.size > RUN_PREPROCESS_MAX) {
      const oldestKey = runPreprocessCache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = runPreprocessCache.get(oldestKey)!;
        runPreprocessCache.delete(oldestKey);
        const toRelease: string[] = [];
        if (oldest.mat?.id && !isMatIdReferenced(oldest.mat.id)) toRelease.push(oldest.mat.id);
        if (oldest.domainMask?.id && !isMatIdReferenced(oldest.domainMask.id)) toRelease.push(oldest.domainMask.id);
        if (toRelease.length > 0) cv.releaseBuffers?.(toRelease);
      }
    }
  }
  return { applied, base64Ms: decoded.base64Ms, decodeMs: decoded.decodeMs, cacheHit: false };
}

function createZeroMask(cv: any, width: number, height: number): any {
  const mat = cv.createObject('mat', height, width, CV_8UC1);
  if (width > 0 && height > 0) {
    cv.invoke(
      'rectangle',
      mat,
      cv.createObject('point', 0, 0),
      cv.createObject('point', width - 1, height - 1),
      cv.createObject('scalar', 0),
      -1,
      8,
    );
  }
  return mat;
}

// The mask's single source of truth is the run-length region from
// roiToRegion (core/region.ts): integer pixel coordinates go into the
// shape equation as-is (circle/annulus: d = ((x-cx)/rx)^2 + ((y-cy)/ry)^2,
// inside iff d <= 1, annulus also d >= innerRadius^2), the same definition
// pointInRoi and every other path use. Circle/annulus therefore go through
// roiToRegion -> maskFromRegion below like every other non-rect shape; do
// not reintroduce an OpenCV ellipse-drawing branch here — it rounds the
// centre/radii to integers and its boundary differs by 1px from the region
// definition (2026-12-30). The rect branch stays only because its
// floor/ceil bounds are exactly roiToRegion's rect definition, and the
// region branch fills existing runs; both produce the identical mask.
function buildMask(cv: any, width: number, height: number, roi: Roi, offsetX: number, offsetY: number): any {
  if (roi.shape === 'rect') {
    const mat = createZeroMask(cv, width, height);
    const x0 = Math.max(0, Math.floor(roi.x - offsetX));
    const y0 = Math.max(0, Math.floor(roi.y - offsetY));
    const x1 = Math.min(width, Math.ceil(roi.x + roi.width - offsetX));
    const y1 = Math.min(height, Math.ceil(roi.y + roi.height - offsetY));
    if (x1 > x0 && y1 > y0) {
      cv.invoke(
        'rectangle',
        mat,
        cv.createObject('point', x0, y0),
        cv.createObject('point', x1 - 1, y1 - 1),
        cv.createObject('scalar', 255),
        -1,
        8,
      );
    }
    if (roi.maskMode === 'outside') cv.invoke('bitwise_not', mat, mat);
    return mat;
  }
  if (roi.shape === 'region' && roi.region) {
    // Produced region ROI: fill its runs directly (data, not pixel tests).
    const buf = new Uint8Array(width * height);
    const runs = roi.region.runs;
    if (roi.maskMode === 'outside') buf.fill(255);
    const fillVal = roi.maskMode === 'outside' ? 0 : 255;
    for (let i = 0; i < runs.length; i += 3) {
      const y = runs[i] - offsetY;
      if (y < 0 || y >= height) continue;
      const x0 = Math.max(0, runs[i + 1] - offsetX);
      const x1 = Math.min(width, runs[i + 2] - offsetX);
      if (x1 > x0) buf.fill(fillVal, y * width + x0, y * width + x1);
    }
    return cv.bufferToMat('uint8', height, width, 1, buf);
  }
  const reg = roiToRegion(roi, offsetX + width, offsetY + height);
  return maskFromRegion(cv, reg, width, height, offsetX, offsetY);
}

// ---------------------------------------------------------------------------
// Domain-carrying images, native side. A preprocess ROI restricts the
// domain of the result image: outside the domain is invalid/blank (neither
// 0 nor the raw image), measurement runs only over domain ∩ measurement
// ROI, and a 1-channel result is never converted back to color. The domain
// is carried here as a 1-channel mask Mat (255 = valid); `null` means the
// full frame is valid, so unrestricted paths pay no mask cost. Channel
// count is tracked logically alongside the Mat (channelsFromSteps), not
// probed from the Mat: toJSValue(mat) would JPEG-encode the whole frame.
// ---------------------------------------------------------------------------

/** Mask Mat from a run-length region, filled run by run (data, no pixel
 * tests). Coordinates are shifted by the offset and clipped. */
function maskFromRegion(
  cv: any,
  region: RunLengthRegion,
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0,
): any {
  const buf = new Uint8Array(width * height);
  const runs = region.runs;
  for (let i = 0; i < runs.length; i += 3) {
    const y = runs[i] - offsetY;
    if (y < 0 || y >= height) continue;
    const x0 = Math.max(0, runs[i + 1] - offsetX);
    const x1 = Math.min(width, runs[i + 2] - offsetX);
    if (x1 > x0) buf.fill(255, y * width + x0, y * width + x1);
  }
  return cv.bufferToMat('uint8', height, width, 1, buf);
}

const countMask = (cv: any, mask: any): number => cv.invoke('countNonZero', mask).value as number;

/** Intersection of two masks; null = unrestricted (identity). */
function andMask(cv: any, a: any | null, b: any | null): any | null {
  if (!a) return b;
  if (!b) return a;
  const dst = cv.createObject('mat', 0, 0, CV_8UC1);
  cv.invoke('bitwise_and', a, b, dst);
  return dst;
}

/** A mask covering the whole image is the same as no restriction. */
function normalizeMask(cv: any, mask: any | null, width: number, height: number): any | null {
  if (!mask) return null;
  return countMask(cv, mask) >= width * height ? null : mask;
}

function cropMat(cv: any, mat: any, x0: number, y0: number, width: number, height: number): any {
  const dst = cv.createObject('mat', 0, 0, CV_8UC1);
  cv.invoke('crop', mat, dst, cv.createObject('rect', x0, y0, width, height));
  return dst;
}

// Masked histogram for auto-threshold (Otsu / Triangle). This OpenCV
// binding exposes no calcHist, so the histogram is built natively bin by
// bin: invalid pixels are zeroed once (bitwise_and with the valid mask),
// then each bin 1..255 is counted with inRange + countNonZero. Bin 0 is
// the valid-pixel total minus the counted bins, so valid black pixels are
// not confused with invalid ones. Only bins inside the valid min/max are
// scanned. This is exact (no subsampling, no JS pixel loop) but costs up
// to ~2 native scans per occupied bin value, so it runs only when the
// valid region is actually narrower than the image being thresholded;
// otherwise OpenCV's own Otsu/Triangle threshold is used unchanged.
function maskedHistogram(cv: any, gray: any, validMask: any): number[] {
  const total = countMask(cv, validMask);
  if (total === 0) {
    throw new Error('自動2値化の有効領域（ドメイン∩ROI）が空です');
  }
  const hist = new Array(256).fill(0);
  const minMax = cv.invoke('minMaxLoc', gray, validMask);
  const lo = Math.max(0, Math.ceil(minMax.minVal));
  const hi = Math.min(255, Math.floor(minMax.maxVal));
  if (lo >= hi) {
    hist[lo] = total;
    return hist;
  }
  const masked = cv.createObject('mat', 0, 0, CV_8UC1);
  cv.invoke('bitwise_and', gray, validMask, masked);
  const bin = cv.createObject('mat', 0, 0, CV_8UC1);
  let counted = 0;
  for (let v = Math.max(1, lo); v <= hi; v++) {
    cv.invoke('inRange', masked, cv.createObject('scalar', v), cv.createObject('scalar', v), bin);
    const c = countMask(cv, bin);
    hist[v] = c;
    counted += c;
  }
  hist[0] = total - counted;
  return hist;
}

/** Otsu threshold from a 256-bin histogram. Same formula as the
 * simulation path (core/image otsuThreshold) so both paths agree. */
function otsuFromHist(hist: number[]): number {
  let total = 0;
  let sum = 0;
  for (let i = 0; i < 256; i++) { total += hist[i]; sum += i * hist[i]; }
  let sumB = 0;
  let wB = 0;
  let best = -1;
  let threshold = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) { best = between; threshold = i; }
  }
  return threshold;
}

/** Triangle threshold from a 256-bin histogram. Same algorithm as the
 * simulation path (core/image triangleThreshold). */
function triangleFromHist(hist: number[]): number {
  let lo = 0;
  while (lo < 255 && hist[lo] === 0) lo++;
  let hi = 255;
  while (hi > 0 && hist[hi] === 0) hi--;
  if (lo >= hi) return lo;
  let peak = lo;
  for (let i = lo; i <= hi; i++) if (hist[i] > hist[peak]) peak = i;
  const flip = peak - lo < hi - peak;
  const at = (i: number) => hist[flip ? 255 - i : i];
  const p = flip ? 255 - peak : peak;
  const end = (flip ? 255 - hi : lo) - 1;
  let best = -1;
  let threshold = p;
  for (let i = Math.max(0, end); i <= p; i++) {
    const dist = Math.abs(at(p) * (i - end) - (p - end) * at(i));
    if (dist > best) { best = dist; threshold = i; }
  }
  return flip ? 255 - threshold : threshold;
}

const SUPPORTED_PREPROCESS = new Set([
  'blur',
  'median',
  'threshold',
  'auto-threshold',
  'invert',
  'contrast',
  'edge',
  'smoothed-difference',
  'color-extract',
  'morphology',
  'bilateral',
  'range-threshold',
  'min-filter',
  'max-filter',
  'grayscale',
  'channel-extract',
  'resize',
]);

// Mono conversion in OpenCV. BGR channel indices: B=0, G=1, R=2.
// Difference modes carry a 128 offset so sign survives in uint8.
function toGray(cv: any, mat: any): any {
  const dst = cv.createObject('mat', 0, 0, CV_8UC1);
  try { cv.invoke('cvtColor', mat, dst, COLOR_BGR2GRAY); return dst; }
  catch { return mat; } // already single-channel
}
function meanGray(cv: any, mat: any): any {
  try {
    const parts = [0, 1, 2].map((idx) => {
      const dst = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('extractChannel', mat, dst, idx);
      return dst;
    });
    const tmp = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('addWeighted', parts[0], 1 / 3, parts[1], 1 / 3, 0, tmp);
    const dst = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('addWeighted', tmp, 1, parts[2], 1 / 3, 0, dst);
    return dst;
  } catch { return mat; } // already single-channel
}
function monoConvert(cv: any, mat: any, mode: string): any {
  const channel = (idx: number) => {
    const dst = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('extractChannel', mat, dst, idx);
    return dst;
  };
  const diff = (a: any, b: any) => {
    const dst = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('addWeighted', a, 0.5, b, -0.5, 128, dst);
    return dst;
  };
  switch (mode) {
    case 'r': return channel(2);
    case 'g': return channel(1);
    case 'b': return channel(0);
    case 'r-g': return diff(channel(2), channel(1));
    case 'g-b': return diff(channel(1), channel(0));
    case 'b-r': return diff(channel(0), channel(2));
    case '2r-g': {
      const dst = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('addWeighted', channel(2), 2 / 3, channel(1), -1 / 3, 85, dst);
      return dst;
    }
    default: return meanGray(cv, mat);
  }
}

/** Apply one group's steps to a Mat (full frame or ROI crop).
 * `channelsIn` is the logical channel count of matIn; the result carries
 * its own count and a 1-channel result stays 1-channel (never converted
 * back to color). `validMask` (same size as matIn, null = all valid) is
 * the domain ∩ group ROI in matIn coordinates; it only affects
 * auto-threshold histograms, which must see valid pixels only. The domain
 * itself does not change inside a group. */
function applySteps(
  cv: any,
  matIn: any,
  steps: any[],
  channelsIn: 1 | 3,
  validMask: any | null,
  widthIn = 0,
  heightIn = 0,
): { mat: any; channels: 1 | 3; width: number; height: number; validMask: any | null } {
  let mat = matIn;
  let channels = channelsIn;
  let curW = widthIn;
  let curH = heightIn;
  let curValidMask = validMask;
  // Outside the valid region (domain ∩ group ROI) is invalid/blank:
  // zero it before every step so neighbourhood steps (blur / median /
  // morphology / bilateral / edge / min-max filter / smoothed
  // difference) never read raw invalid pixels into valid ones, and a
  // step that writes outside (invert etc.) cannot leak back in at the
  // next step. Blank is value-independent (0); the simulation path
  // blanks the same way. Auto-threshold histograms additionally use
  // the valid mask directly (exact, see maskedHistogram).
  let invalidMask: any | null = null;
  if (curValidMask) {
    invalidMask = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('bitwise_not', curValidMask, invalidMask);
  }
  for (const step of steps ?? []) {
    if (step.enabled === false) continue;
    if (invalidMask) {
      cv.invoke('setTo', mat, cv.createObject('scalar', 0, 0, 0), invalidMask);
    }
    const p = step.params ?? {};
    // Color-dependent steps on a 1-channel image are a reasoned error,
    // never a silent reinterpretation of the gray value as a color.
    // Judged by the tracked channel count: extractChannel alone would
    // happily return channel 0 of a gray image as "R".
    if (channels === 1) {
      if (step.type === 'color-extract') assertColorInput(channels, '色抽出');
      else if (step.type === 'channel-extract') assertColorInput(channels, 'チャンネル抽出');
      else if (step.type === 'grayscale') {
        const method = String(p.method ?? 'mean');
        if (method !== 'mean' && method !== 'weighted') {
          assertColorInput(channels, `グレースケール変換（${method}）`);
        }
      }
    }
    const dst = cv.createObject('mat', 0, 0, CV_8UC3);
    switch (step.type) {
      case 'blur': {
        cv.invoke(
          'GaussianBlur', mat, dst,
          cv.createObject('size', oddKsize(p.ksize_x, 3), oddKsize(p.ksize_y, 3)),
          Math.max(0, Number(p.sigma_x ?? 0)),
          Math.max(0, Number(p.sigma_y ?? 0)),
          borderTypeOf(p),
        );
        break;
      }
      case 'median': {
        const k = oddKsize(p.ksize, 3);
        // medianBlur with ksize > 5 is single-channel only in OpenCV, so
        // a color input is grayscaled first and the result is 1-channel
        // (tracked below; color does not come back).
        cv.invoke('medianBlur', k > 5 && channels === 3 ? meanGray(cv, mat) : mat, dst, k);
        break;
      }
      case 'morphology': {
        const op = MORPH_OPERATIONS[String(p.operation ?? 'MORPH_ERODE')] ?? 0;
        const shape = MORPH_SHAPES[String(p.shape ?? 'MORPH_RECT')] ?? 0;
        const kx = Math.max(1, Math.round(Number(p.ksize_x ?? 3)));
        const ky = Math.max(1, Math.round(Number(p.ksize_y ?? 3)));
        const kernel = cv.invoke('getStructuringElement', shape, cv.createObject('size', kx, ky));
        const iterations = Math.max(1, Math.round(Number(p.iterations ?? 1)));
        cv.invoke('morphologyEx', mat, dst, op, kernel, cv.createObject('point', -1, -1), iterations);
        break;
      }
      case 'bilateral': {
        cv.invoke(
          'bilateralFilter', mat, dst,
          Math.max(0, Math.round(Number(p.diameter ?? 5))),
          Math.max(0, Number(p.sigmaColor ?? 15)),
          Math.max(0, Number(p.sigmaSpace ?? 8)),
          borderTypeOf(p),
        );
        break;
      }
      case 'threshold':
      case 'auto-threshold': {
        const gray = channels === 1 ? mat : meanGray(cv, mat);
        // Auto methods (Otsu / Triangle) decide the threshold from a
        // histogram, which must cover valid pixels only. With no valid
        // mask the whole image is valid and OpenCV's own auto threshold
        // is exact; with a mask the threshold is computed from the
        // masked histogram and then applied as a fixed threshold.
        let base: number;
        let auto: number; // 0 = fixed, 8 = THRESH_OTSU, 16 = THRESH_TRIANGLE
        let fixedThresh = Number(p.thresh ?? 125);
        if (step.type === 'threshold') {
          const tType = THRESH_TYPES[String(p.type ?? 'THRESH_BINARY')] ?? THRESH_BINARY;
          auto = tType & (8 | 16);
          base = tType & ~(8 | 16);
        } else {
          base = String(p.type ?? 'THRESH_BINARY') === 'THRESH_BINARY_INV' ? THRESH_BINARY_INV : THRESH_BINARY;
          auto = String(p.method ?? 'OTSU') === 'TRIANGLE' ? 16 : 8;
          fixedThresh = 0;
        }
        if (auto && curValidMask) {
          const hist = maskedHistogram(cv, gray, curValidMask);
          const t = auto === 16 ? triangleFromHist(hist) : otsuFromHist(hist);
          cv.invoke('threshold', gray, dst, t, Number(p.maxval ?? 255), base);
        } else {
          cv.invoke('threshold', gray, dst, fixedThresh, Number(p.maxval ?? 255), base + auto);
        }
        break;
      }
      case 'invert':
        cv.invoke('bitwise_not', mat, dst);
        break;
      case 'contrast':
        cv.invoke('convertScaleAbs', mat, dst, Number(p.factor ?? 1.2), Number(p.beta ?? 0));
        break;
      case 'edge': {
        const gray = channels === 1 ? mat : meanGray(cv, mat);
        cv.invoke('Canny', gray, dst, Number(p.threshold1 ?? 0), Number(p.threshold2 ?? 0));
        break;
      }
      case 'smoothed-difference': {
        // OCUtil_BluredImageDiff: small blur - large blur + offset.
        const small = cv.createObject('mat', 0, 0, CV_8UC3);
        const large = cv.createObject('mat', 0, 0, CV_8UC3);
        cv.invoke('GaussianBlur', mat, small, cv.createObject('size', oddKsize(p.small_ksize_x, 3), oddKsize(p.small_ksize_y, 3)), 0, 0, borderTypeOf(p));
        cv.invoke('GaussianBlur', mat, large, cv.createObject('size', oddKsize(p.large_ksize_x, 31), oddKsize(p.large_ksize_y, 31)), 0, 0, borderTypeOf(p));
        cv.invoke('addWeighted', small, 1, large, -1, Number(p.offset ?? 128), dst);
        break;
      }
      case 'color-extract': {
        // Hue-centred extraction in HSV. hue is degrees 0-360,
        // hueTolerance is the half-width in degrees (default 15).
        const hsv = cv.createObject('mat', 0, 0, CV_8UC3);
        try { cv.invoke('cvtColor', mat, hsv, COLOR_BGR2HSV); }
        catch { throw new Error('色抽出にはカラー画像が必要です（グレースケール入力）'); }
        const hueDeg = ((Number(p.hue ?? 0) % 360) + 360) % 360;
        const tolDeg = Math.max(1, Number(p.hueTolerance ?? 15));
        const satMin = Number(p.saturationMin ?? 50);
        const valMin = Number(p.valueMin ?? 50);
        const hCenter = hueDeg / 2; // OpenCV hue unit: 0-179
        const hTol = tolDeg / 2;
        const ranges: [number, number][] = [];
        const lo = hCenter - hTol;
        const hi = hCenter + hTol;
        if (lo < 0) ranges.push([0, hi], [lo + 180, 179]);
        else if (hi > 179) ranges.push([lo, 179], [0, hi - 180]);
        else ranges.push([lo, hi]);
        let acc: any = null;
        for (const [rLo, rHi] of ranges) {
          const part = cv.createObject('mat', 0, 0, CV_8UC1);
          cv.invoke(
            'inRange',
            hsv,
            cv.createObject('scalar', rLo, satMin, valMin),
            cv.createObject('scalar', rHi, 255, 255),
            part,
          );
          if (!acc) acc = part;
          else {
            const merged = cv.createObject('mat', 0, 0, CV_8UC1);
            cv.invoke('bitwise_or', acc, part, merged);
            acc = merged;
          }
        }
        // dst receives the single-channel mask (255 = extracted colour).
        cv.invoke('copyTo', acc, dst, acc);
        break;
      }
      case 'range-threshold': {
        const gray = channels === 1 ? mat : meanGray(cv, mat);
        const mask = cv.createObject('mat', 0, 0, CV_8UC1);
        cv.invoke('inRange', gray, cv.createObject('scalar', Number(p.min ?? 0)), cv.createObject('scalar', Number(p.max ?? 128)), mask);
        const outside = cv.createObject('mat', 0, 0, CV_8UC1);
        cv.invoke('bitwise_not', mask, outside);
        cv.invoke('bitwise_and', mask, mask, dst);
        cv.invoke('setTo', dst, cv.createObject('scalar', Number(p.outsideValue ?? 0)), outside);
        cv.invoke('setTo', dst, cv.createObject('scalar', Number(p.insideValue ?? 255)), mask);
        break;
      }
      case 'min-filter':
      case 'max-filter': {
        const kx = Math.max(1, Math.round(Number(p.ksize_x ?? 3)));
        const ky = Math.max(1, Math.round(Number(p.ksize_y ?? 3)));
        const kernel = cv.invoke('getStructuringElement', 0, cv.createObject('size', kx, ky));
        const iterations = Math.max(1, Math.round(Number(p.iterations ?? 1)));
        cv.invoke(step.type === 'min-filter' ? 'erode' : 'dilate', mat, dst, kernel, cv.createObject('point', -1, -1), iterations, 1, cv.createObject('scalar', 0)); // BORDER_REPLICATE=1
        break;
      }
      case 'grayscale': {
        const method = String(p.method ?? 'mean');
        let gray: any;
        if (method === 'mean') gray = meanGray(cv, mat);
        else if (method === 'weighted') gray = toGray(cv, mat);
        else if (['R', 'G', 'B', 'H', 'S', 'V'].includes(method)) {
          let src = mat; let idx = method === 'R' ? 2 : method === 'G' ? 1 : 0;
          if (['H', 'S', 'V'].includes(method)) {
            const hsv = cv.createObject('mat', 0, 0, CV_8UC3);
            try { cv.invoke('cvtColor', mat, hsv, COLOR_BGR2HSV); }
            catch { throw new Error('HSV抽出にはカラー画像が必要です（グレースケール入力）'); }
            src = hsv; idx = method === 'H' ? 0 : method === 'S' ? 1 : 2;
          }
          gray = cv.createObject('mat', 0, 0, CV_8UC1);
          // The tracked channel count already rejected 1-channel input;
          // this catch covers a raw grayscale file whose logical count
          // still says color.
          try { cv.invoke('extractChannel', src, gray, idx); }
          catch { throw new Error(`グレースケール変換（${method}）にはカラー画像が必要です（グレースケール入力）`); }
        } else {
          const pairs: Record<string, [number, number]> = { 'R-G': [2, 1], 'G-B': [1, 0], 'B-R': [0, 2] };
          const [a, b] = pairs[method] ?? [2, 1];
          const ca = cv.createObject('mat', 0, 0, CV_8UC1);
          const cb = cv.createObject('mat', 0, 0, CV_8UC1);
          try {
            cv.invoke('extractChannel', mat, ca, a);
            cv.invoke('extractChannel', mat, cb, b);
          } catch { throw new Error(`グレースケール変換（${method}）にはカラー画像が必要です（グレースケール入力）`); }
          gray = cv.createObject('mat', 0, 0, CV_8UC1);
          cv.invoke('addWeighted', ca, 1, cb, -1, Number(p.offset ?? 128), gray);
        }
        cv.invoke('copyTo', gray, dst, gray);
        break;
      }
      case 'channel-extract': {
        const ch = String(p.channel ?? 'R');
        let src = mat;
        let idx = 2;
        if (ch === 'R') idx = 2; else if (ch === 'G') idx = 1; else if (ch === 'B') idx = 0;
        else {
          const hsv = cv.createObject('mat', 0, 0, CV_8UC3);
          try { cv.invoke('cvtColor', mat, hsv, COLOR_BGR2HSV); }
          catch { throw new Error('HSV抽出にはカラー画像が必要です（グレースケール入力）'); }
          src = hsv;
          idx = ch === 'H' ? 0 : ch === 'S' ? 1 : 2;
        }
        try { cv.invoke('extractChannel', src, dst, idx); }
        catch { throw new Error(`チャンネル抽出（${ch}）にはカラー画像が必要です（グレースケール入力）`); }
        break;
      }
      case 'resize': {
        const { width: outW, height: outH } = computeResizeSize(curW, curH, p);
        const interp = outW < curW || outH < curH ? 3 : 1; // INTER_AREA=3 (downscale), INTER_LINEAR=1 (upscale)
        cv.invoke('resize', mat, dst, cv.createObject('size', outW, outH), 0, 0, interp);
        if (curValidMask) {
          const nextMask = cv.createObject('mat', 0, 0, CV_8UC1);
          cv.invoke('resize', curValidMask, nextMask, cv.createObject('size', outW, outH), 0, 0, 0); // INTER_NEAREST=0
          curValidMask = nextMask;
          invalidMask = cv.createObject('mat', 0, 0, CV_8UC1);
          cv.invoke('bitwise_not', curValidMask, invalidMask);
        }
        curW = outW;
        curH = outH;
        break;
      }
      default:
        throw new Error(`未対応の前処理です: ${step.type}`);
    }
    mat = dst;
    channels = channelsFromSteps([step as any], channels);
  }

  return { mat, channels, width: curW, height: curH, validMask: curValidMask };
}


function buildRoiMask(cv: any, width: number, height: number, roi: Roi): any {
  return buildMask(cv, width, height, roi, 0, 0);
}

/** Apply preprocess groups on the full frame, carrying the domain.
 *
 * A group without ROIs applies its steps to the full frame and does not
 * restrict the domain. A group with ROIs (and at least one enabled step)
 * applies its steps inside each ROI — steps run on the ROI bounding crop,
 * so global steps see the ROI only — and intersects the domain with
 * union(ROIs): outside that union the result image is invalid/blank, not
 * the raw image. The domain only ever narrows across groups. A group
 * whose steps are all disabled restricts nothing (nothing was processed,
 * so nothing becomes blank).
 *
 * When a group's steps change the channel count (grayscale, threshold,
 * ...), the whole frame is converted to the new count before the ROI
 * result is written back; the result is never converted back to color.
 * Color outside the domain is lost in that conversion, which is sound:
 * the domain only narrows, so lost color can never re-enter the valid
 * region. Pixel values outside the domain are unspecified.
 *
 * `initialChannels` is the channel count of matIn (the raw frame). The
 * domain starts unrestricted here and is derived from the groups; a
 * caller holding a frame domain intersects it with the returned mask. */
function applyGroups(
  cv: any,
  matIn: any,
  groups: any[],
  width: number,
  height: number,
  initialChannels: 1 | 3 = 3,
): { mat: any; domainMask: any | null; channels: 1 | 3; width: number; height: number } {
  let mat = matIn;
  let channels = initialChannels;
  let domainMask: any | null = null;
  let curW = width;
  let curH = height;
  for (const group of groups ?? []) {
    const steps = group.steps ?? [];
    if (!steps.some((st: any) => st.enabled !== false)) continue;
    if (!group.rois?.length) {
      const applied = applySteps(cv, mat, steps, channels, domainMask, curW, curH);
      mat = applied.mat;
      channels = applied.channels;
      domainMask = applied.validMask;
      curW = applied.width;
      curH = applied.height;
      continue;
    }
    if (hasResizeStep(steps)) {
      throw new Error('リサイズは前処理ROIを指定した状態では使えません（画像全体に適用してください）');
    }
    // Never mutate the caller's cached raw frame Mat in place.
    if (mat === matIn) mat = cv.invoke('clone', mat);
    const rois = group.rois as Roi[];
    const groupStartChannels = channels;
    const snapshot = rois.length > 1 ? cv.invoke('clone', mat) : null;
    let unionMask: any | null = null;
    for (const roi of rois) {
      const roiMaskFull = buildRoiMask(cv, curW, curH, roi);
      if (!unionMask) unionMask = roiMaskFull;
      else {
        const merged = cv.createObject('mat', 0, 0, CV_8UC1);
        cv.invoke('bitwise_or', unionMask, roiMaskFull, merged);
        unionMask = merged;
      }
      const b = roiBounds({ width: curW, height: curH }, roi);
      if (b.x1 <= b.x0 || b.y1 <= b.y0) continue;
      const cropW = b.x1 - b.x0;
      const cropH = b.y1 - b.y0;
      const fromSnapshot = snapshot !== null && channels !== groupStartChannels;
      const cropped = cropMat(cv, fromSnapshot ? snapshot : mat, b.x0, b.y0, cropW, cropH);
      const roiMaskCrop = roi.shape === 'rect' && roi.maskMode === 'inside'
        ? null
        : buildMask(cv, cropW, cropH, roi, b.x0, b.y0);
      const domainCrop = domainMask ? cropMat(cv, domainMask, b.x0, b.y0, cropW, cropH) : null;
      const validMask = normalizeMask(cv, andMask(cv, domainCrop, roiMaskCrop), cropW, cropH);
      const processed = applySteps(
        cv, cropped, steps,
        fromSnapshot ? groupStartChannels : channels,
        validMask,
        cropW,
        cropH,
      );
      if (processed.channels !== channels) {
        if (channels === 3 && processed.channels === 1) {
          mat = meanGray(cv, mat);
          channels = 1;
        } else {
          throw new Error('前処理でチャンネル数が増えることはありません（内部エラー）');
        }
      }
      const full = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('copyMakeBorder', processed.mat, full, b.y0, curH - b.y1, b.x0, curW - b.x1, 0, cv.createObject('scalar', 0, 0, 0));
      const writeMask = andMask(cv, roiMaskFull, domainMask) as any;
      cv.invoke('copyTo', full, mat, writeMask);
    }
    domainMask = normalizeMask(cv, andMask(cv, domainMask, unionMask), curW, curH);
  }
  return { mat, domainMask, channels, width: curW, height: curH };
}

const groupsOf = (unit: FlowUnit): any[] =>
  unit.preprocessGroups ?? (unit.preprocess?.length ? [{ steps: unit.preprocess }] : []);

export async function inspectWithOpenCV(
  unit: FlowUnit,
  frame: FrameRef,
  mod: any,
): Promise<Record<string, Value> | null> {
  const type = unit.inspectionType ?? '';
  if (!['gray', 'area', 'blob', 'profile', 'matching-ncc', 'analog-meter', 'geometry'].includes(type)) return null;
  if (!frame.uri) return null;
  if ((unit.preprocess ?? []).some((s) => s.enabled !== false && !SUPPORTED_PREPROCESS.has(s.type))) return null;
  const cv = mod?.OpenCV;
  if (!cv) return null;

  const started = Date.now();
  if (type === 'analog-meter') {
    try {
      const result = await inspectAnalogMeter(cv, unit, frame);
      logDebug('info', 'native', 'opencv_inspect:analog-meter', { ms: Date.now() - started });
      return result;
    } finally {
      releaseTempBuffers(cv);
    }
  }
  try {
  const roi = unit.rois?.[0];
  const groups = groupsOf(unit);
  const { applied, base64Ms, decodeMs } = await getPreprocessedMat(cv, frame.uri, groups, frame.width, frame.height);
  let mat = applied.mat;
  const effectiveFrame: FrameRef = applied.width !== frame.width || applied.height !== frame.height
    ? { ...frame, width: applied.width, height: applied.height }
    : frame;
  const b = roiBounds(effectiveFrame, roi);
  const width = b.x1 - b.x0;
  const height = b.y1 - b.y0;
  if (width <= 0 || height <= 0) {
    throw new Error(`計測ROI「${roi?.name ?? ''}」が画像範囲外です（交差が空）`);
  }
  let domainMask = applied.domainMask;
  if (frame.domain) {
    // The frame domain is the same restriction the groups derive (the
    // engine computed it from them); intersecting honours it even when
    // this call received no groups.
    domainMask = normalizeMask(
      cv,
      andMask(cv, domainMask, maskFromRegion(cv, frame.domain, effectiveFrame.width, effectiveFrame.height)),
      effectiveFrame.width,
      effectiveFrame.height,
    );
  }
  const hasActiveGroups = groups.some((g: any) => (g.steps ?? []).some((st: any) => st.enabled !== false));
  const channels: 1 | 3 = hasActiveGroups ? applied.channels : (frame.channels ?? applied.channels);
  const domainCrop = domainMask ? cropMat(cv, domainMask, b.x0, b.y0, width, height) : null;
  if (width < effectiveFrame.width || height < effectiveFrame.height) {
    mat = cropMat(cv, mat, b.x0, b.y0, width, height);
  }
  // Measurement mask = measurement ROI ∩ domain, in crop coordinates.
  // null = the whole crop rectangle is measured.
  const needsRoiMask = roi && (roi.shape !== 'rect' || roi.maskMode === 'outside');
  const roiMask = needsRoiMask ? buildMask(cv, width, height, roi, b.x0, b.y0) : null;
  const mask = normalizeMask(cv, andMask(cv, roiMask, domainCrop), width, height);
  if (mask && countMask(cv, mask) === 0) {
    throw new Error(`計測ROI「${roi?.name ?? ''}」とドメイン（前処理ROI）の交差が空です`);
  }

  // Measurement gray: channel mean for color, the image itself for
  // 1-channel (a grayscale result is never converted back to color).
  const grayMat = channels === 1 ? mat : monoConvert(cv, mat, 'gray');

  let result: Record<string, Value>;
  if (type === 'gray') {
    const meanGray = cv.toJSValue(mask ? cv.invoke('mean', grayMat, mask) : cv.invoke('mean', grayMat));
    const minMax = mask ? cv.invoke('minMaxLoc', grayMat, mask) : cv.invoke('minMaxLoc', grayMat);
    const count = mask ? countMask(cv, mask) : width * height;
    const clamp255 = (v: number) => Math.min(255, Math.max(0, v));
    const mean = clamp255(meanGray.a);
    // Mat is BGR. On a 1-channel image R=G=B=gray, so the per-channel
    // means are the gray mean itself.
    let meanR = mean;
    let meanG = mean;
    let meanB = mean;
    if (channels === 3) {
      const meanColor = cv.toJSValue(mask ? cv.invoke('mean', mat, mask) : cv.invoke('mean', mat));
      meanB = clamp255(meanColor.a);
      meanG = clamp255(meanColor.b ?? meanColor.a);
      meanR = clamp255(meanColor.c ?? meanColor.a);
    }
    result = {
      count,
      mean,
      min: minMax.minVal,
      max: minMax.maxVal,
      meanB,
      meanG,
      meanR,
    };
  } else if (type === 'blob' || type === 'area') {
    // Extraction: threshold in OpenCV, then run-length encode the binary
    // mask and take connected components (connectivity param, default 8)
    // as regions (RetRoi[i]) via the run-length labeling core.
    // Image-scale work stays in OpenCV; JS handles runs (data) only.
    // The binary/gray buffers come back once; region extraction from
    // runs replaces the old connectedComponents + contour matching.
    const thresholdValue = Number(unit.params?.threshold ?? 128);
    const invert = unit.params?.invert !== false; // default: dark foreground
    const minArea = Math.max(1, Math.round(Number(unit.params?.minArea ?? (type === 'blob' ? 3 : 1))));
    const maxArea = type === 'blob' ? Math.max(0, Math.round(Number(unit.params?.maxArea ?? 0))) : 0;
    const connectivity = String(unit.params?.connectivity ?? '8') === '4' ? 4 : 8;
    breadcrumb('native', `${type}:threshold`);
    let binary = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('threshold', grayMat, binary, thresholdValue, 255, invert ? THRESH_BINARY_INV : THRESH_BINARY);
    if (mask) {
      const masked = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('bitwise_and', binary, mask, masked);
      binary = masked; // outside the valid region (domain ∩ ROI) must be background, not left as-is
    }
    breadcrumb('native', `${type}:runlength`);
    const binaryBuf = cv.matToBuffer(binary, 'uint8').buffer as Uint8Array;
    const whole = regionFromMask(binaryBuf, width, height, b.x0, b.y0, effectiveFrame.width, effectiveFrame.height);
    // Label runs once (run-length labeling core); statistics come from that
    // same pass, and only kept components are materialized as regions.
    const labeled = labelRegionRuns(whole, connectivity);
    const keep = labeled.stats.map((st) => st.area >= minArea && !(maxArea > 0 && st.area > maxArea));
    const anyKept = keep.some(Boolean);
    const graySums = new Float64Array(labeled.count);
    // Skip full-frame grayBuf copy when there are no kept runs or when
    // unfiltered area can use OpenCV's native masked mean directly.
    let areaMeanDirect: number | null = null;
    if (whole.runs.length > 0 && anyKept) {
      if (type === 'area' && minArea <= 1 && maxArea <= 0) {
        const m = cv.toJSValue(cv.invoke('mean', grayMat, binary));
        areaMeanDirect = Math.min(255, Math.max(0, Number(m?.a ?? 0)));
      } else {
        // Note: react-native-fast-opencv 0.4.8 crashes (SIGSEGV in TypedArray<Float64Array>::updateUnsafe)
        // when calling cv.matToBuffer(sumMat, 'float64') on Pixel 6a / Android 17.
        // Sum uint8 grayBuf only for runs belonging to kept components.
        const grayBuf = cv.matToBuffer(grayMat, 'uint8').buffer as Uint8Array;
        for (let i = 0; i < labeled.labels.length; i++) {
          const cid = labeled.labels[i];
          if (!keep[cid]) continue;
          const ly = whole.runs[i * 3] - b.y0;
          const x0 = whole.runs[i * 3 + 1];
          const x1 = whole.runs[i * 3 + 2];
          const rowBase = ly * width - b.x0;
          let sum = 0;
          for (let x = x0; x < x1; x++) sum += grayBuf[rowBase + x];
          graySums[cid] += sum;
        }
      }
    }
    const keptRegions = materializeComponents(whole, labeled, keep);
    type Comp = {
      region: RunLengthRegion;
      area: number;
      meanGray: number;
      stats: (typeof labeled.stats)[number];
      moments: (typeof labeled.moments)[number];
    };
    const comps: Comp[] = [];
    let ri = 0;
    for (let c = 0; c < labeled.count; c++) {
      if (!keep[c]) continue;
      const st = labeled.stats[c];
      comps.push({
        region: keptRegions[ri++],
        area: st.area,
        meanGray: areaMeanDirect !== null ? areaMeanDirect : (st.area ? graySums[c] / st.area : 0),
        stats: st,
        moments: labeled.moments[c],
      });
    }
    comps.sort((a, c) => c.area - a.area);
    breadcrumb('native', `${type}:components_done`, { n: comps.length });
    if (type === 'area') {
      // Union state: disconnected parts stay ONE region, even when empty.
      const union = filterRegionRuns(whole, labeled, keep);
      const st = regionStats(union);
      const meanGray = st.area ? comps.reduce((a, c) => a + c.meanGray * c.area, 0) / st.area : 0;
      result = {
        area: st.area,
        count: comps.length,
        centroidX: st.centroidX,
        centroidY: st.centroidY,
        x: st.x, y: st.y, width: st.width, height: st.height,
        meanGray,
        __regions: [union],
      } as unknown as Record<string, Value>;
    } else {
      const blobRows = comps.map((c) => {
        const st = c.stats;
        const perimeter = regionPerimeter(c.region);
        const m = c.moments;
        return {
          area: st.area,
          perimeter,
          centroidX: st.centroidX,
          centroidY: st.centroidY,
          x: st.x, y: st.y, width: st.width, height: st.height,
          circularity: perimeter ? (4 * Math.PI * st.area) / (perimeter * perimeter) : 0,
          aspectRatio: st.width / Math.max(1, st.height),
          angle: (0.5 * Math.atan2(2 * m.mu11, m.mu20 - m.mu02) * 180) / Math.PI,
          holes: regionHoles(c.region),
          meanGray: c.meanGray,
        };
      });
      result = {
        count: comps.length,
        area: blobRows[0]?.area ?? 0,
        areas: blobRows.map((r) => r.area),
        centroidX: blobRows[0]?.centroidX ?? 0,
        centroidY: blobRows[0]?.centroidY ?? 0,
        blobs: blobRows,
        __regions: comps.map((c) => c.region),
      } as unknown as Record<string, Value>;
    }
  } else if (type === 'geometry') {
    // Auto-binarization rule (判断待ち): auto=Otsu, fixed=threshold;
    // edgeMode=laplacian: Laplacian -> abs -> Otsu. Foreground polarity
    // is explicit. Image-scale work in OpenCV; contour point data only
    // comes back to JS for geometry computation.
    const shape = String(unit.params?.shape ?? 'bounding-rect');
    const dark = String(unit.params?.foreground ?? 'dark') !== 'light';
    let field = grayMat;
    if (String(unit.params?.edgeMode ?? 'none') === 'laplacian') {
      // Blank outside the mask (domain ∩ ROI) first: the Laplacian at
      // a valid pixel must not read invalid raw neighbours.
      let lapInput = grayMat;
      if (mask) {
        lapInput = cv.createObject('mat', 0, 0, CV_8UC1);
        cv.invoke('bitwise_and', grayMat, mask, lapInput);
      }
      const CV_16S = 3;
      const lap = cv.createObject('mat', 0, 0, CV_16S);
      cv.invoke('Laplacian', lapInput, lap, CV_16S, 3, 1, 0, 4); // BORDER_DEFAULT=4
      const absLap = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('convertScaleAbs', lap, absLap, 1, 0);
      field = absLap;
    }
    let binary = cv.createObject('mat', 0, 0, CV_8UC1);
    if (String(unit.params?.thresholdMode ?? 'auto') === 'fixed') {
      cv.invoke('threshold', field, binary, Number(unit.params?.threshold ?? 128), 255, dark ? THRESH_BINARY_INV : THRESH_BINARY);
    } else if (mask) {
      // Otsu histogram over the valid region (domain ∩ ROI) only;
      // invalid pixels must not move the threshold.
      const t = otsuFromHist(maskedHistogram(cv, field, mask));
      cv.invoke('threshold', field, binary, t, 255, dark ? THRESH_BINARY_INV : THRESH_BINARY);
    } else {
      cv.invoke('threshold', field, binary, 0, 255, (dark ? THRESH_BINARY_INV : THRESH_BINARY) | 8); // THRESH_OTSU
    }
    if (mask) {
      const masked = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('bitwise_and', binary, mask, masked);
      binary = masked; // outside the valid region must be background, not left as-is
    }
    const labels = cv.createObject('mat', 0, 0, CV_8UC1);
    const stats = cv.createObject('mat', 0, 0, CV_8UC1);
    const centroids = cv.createObject('mat', 0, 0, CV_8UC1);
    const n = cv.invoke('connectedComponentsWithStats', binary, labels, stats, centroids).value;
    const statsBuf = cv.matToBuffer(stats, 'int32');
    const contours = cv.createObject('point_vector_vector');
    const hierarchy = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('findContoursWithHierarchy', binary, contours, hierarchy, RETR_CCOMP, CHAIN_APPROX_SIMPLE);
    const contourPoints = (cv.toJSValue(contours)?.array ?? []) as { x: number; y: number }[][];
    const hierBuf = cv.matToBuffer(hierarchy, 'int32').buffer as Int32Array;
    const outer = contourPoints.filter((_, ci) => hierBuf[ci * 4 + 3] === -1);
    const minArea = Math.max(1, Math.round(Number(unit.params?.minArea ?? 10)));
    type Comp = {
      points: { x: number; y: number }[];
      area: number;
      inscribedCircle?: { centerX: number; centerY: number; radius: number; area: number };
    };
    const components: Comp[] = [];
    // Distance transform stays inside OpenCV Mat for inscribed-circle;
    // per-component crop + inRange + minMaxLoc avoids transferring full
    // Float32/Int32 buffers back to JS.
    let distMat: any = null;
    if (shape === 'inscribed-circle') {
      distMat = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('distanceTransform', binary, distMat, 2, 5); // DIST_L2=2, mask 5
    }
    for (let i = 1; i < n; i++) {
      const bx = statsBuf.buffer[i * 5];
      const by = statsBuf.buffer[i * 5 + 1];
      const bw = statsBuf.buffer[i * 5 + 2];
      const bh = statsBuf.buffer[i * 5 + 3];
      const area = statsBuf.buffer[i * 5 + 4];
      if (area < minArea) continue;
      const cx = bx + bw / 2;
      const cy = by + bh / 2;
      // Nearest outer contour by centroid of its points.
      let bestPts: { x: number; y: number }[] | null = null;
      let bestDist = Infinity;
      for (const pts of outer) {
        if (!pts.length) continue;
        const px = pts.reduce((a, q) => a + q.x, 0) / pts.length;
        const py = pts.reduce((a, q) => a + q.y, 0) / pts.length;
        const d = (px - cx) ** 2 + (py - cy) ** 2;
        if (d < bestDist) { bestDist = d; bestPts = pts; }
      }
      if (!bestPts) continue;
      const points = bestPts.map((q) => ({ x: q.x + b.x0, y: q.y + b.y0 }));
      let inscribedCircle: Comp['inscribedCircle'];
      if (distMat && bw > 0 && bh > 0) {
        const distCrop = cropMat(cv, distMat, bx, by, bw, bh);
        const labelCrop = cropMat(cv, labels, bx, by, bw, bh);
        const compMask = cv.createObject('mat', 0, 0, CV_8UC1);
        cv.invoke('inRange', labelCrop, cv.createObject('scalar', i), cv.createObject('scalar', i), compMask);
        const mm = cv.invoke('minMaxLoc', distCrop, compMask);
        const radius = Math.max(0, Number(mm.maxVal ?? 0));
        inscribedCircle = {
          centerX: Number(mm.maxX ?? 0) + bx + b.x0,
          centerY: Number(mm.maxY ?? 0) + by + b.y0,
          radius,
          area: Math.PI * radius * radius,
        };
      }
      components.push({ points, area, inscribedCircle });
    }
    components.sort((a, c) => c.area - a.area);
    const selected = String(unit.params?.target ?? 'largest') === 'all' ? components : components.slice(0, 1);
    result = geometryFromComponents(selected, shape, unit.name) as Record<string, Value>;
  } else if (type === 'matching-ncc') {
    // NCC template matching (not shape matching). No template -> null
    // (engine then raises the native-only reasoned error).
    // Mask (domain ∩ measurement ROI) applies exactly: outside the
    // mask is blanked (0, value-independent) before matching, and a
    // candidate position is valid only when the template centre lies
    // inside the mask — a match in the non-processing area (e.g. the
    // corner of a circle ROI's bounding box, or outside the domain)
    // is never selected. This replaces the old "domain narrower than
    // the ROI rectangle is an error" rule: it computes instead.
    const templateUri = String(unit.params?.templateUri ?? '');
    if (!templateUri) return null;
    const templateBase64 = await frameBase64(templateUri);
    const templateMat = cv.base64ToMat(templateBase64);
    let templ = templateMat;
    try {
      templ = monoConvert(cv, templateMat, 'gray');
    } catch {
      // Template already single-channel.
    }
    const templMeta = matMetaFromBase64(cv, templ, templateBase64);
    const templW = Number(templMeta?.cols ?? 0);
    const templH = Number(templMeta?.rows ?? 0);
    if (templW > 0 && templH > 0 && (templW > width || templH > height)) {
      throw new Error(
        `NCCマッチング: テンプレート（${templW}x${templH}）が計測ROI外接矩形（${width}x${height}）より大きいため探索できません`,
      );
    }
    let searchMat = grayMat;
    if (mask) {
      searchMat = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('bitwise_and', grayMat, mask, searchMat);
    }
    const matchResult = cv.createObject('mat', 0, 0, CV_8UC1);
    const emptyMask = cv.createObject('mat', 0, 0, CV_8UC1);
    const methodName = String(unit.params?.method ?? 'TM_CCORR_NORMED');
    const method =
      methodName === 'TM_CCOEFF_NORMED' ? TM_CCOEFF_NORMED : methodName === 'TM_SQDIFF_NORMED' ? TM_SQDIFF_NORMED : TM_CCORR_NORMED;
    cv.invoke('matchTemplate', searchMat, templ, matchResult, method, emptyMask);
    // Candidate mask in match-result coordinates: candidate (x, y) is
    // valid iff the template centre (x + templW/2, y + templH/2) is in
    // the mask, i.e. the mask cropped by that offset. Without template
    // dimensions (metadata unavailable) the centre test cannot be
    // built; the blanking above still applies and positions are
    // unrestricted — recorded in the mask audit as a residual.
    let candidateMask: any = null;
    if (mask && templW > 0 && templH > 0) {
      const cxOff = Math.floor(templW / 2);
      const cyOff = Math.floor(templH / 2);
      const candW = width - templW + 1;
      const candH = height - templH + 1;
      if (candW > 0 && candH > 0) {
        candidateMask = cropMat(cv, mask, cxOff, cyOff, candW, candH);
        if (countMask(cv, candidateMask) === 0) {
          throw new Error('NCCマッチング: テンプレート中心がマスク（計測ROI∩ドメイン）内に入る探索位置がありません');
        }
      }
    }
    const minMax = candidateMask
      ? cv.invoke('minMaxLoc', matchResult, candidateMask)
      : cv.invoke('minMaxLoc', matchResult);
    // SQDIFF family: minimum is the best match; others: maximum.
    const useMin = methodName === 'TM_SQDIFF_NORMED';
    result = {
      score: useMin ? minMax.minVal : minMax.maxVal,
      x: (useMin ? minMax.minX : minMax.maxX) + b.x0,
      y: (useMin ? minMax.minY : minMax.maxY) + b.y0,
    };
  } else {
    // profile: projection onto the ROI's own axis (see core/profile.ts).
    // rect projects along its width (direction 'x') or height ('y');
    // rotated-rect has no direction choice: it is cut out with
    // warpAffine into rectangle-local coordinates and always
    // projects along its width axis (the angle direction); line /
    // polyline are cut out segment by segment along the line. pos is
    // the local coordinate (rectangle top-left origin, or cumulative
    // distance from the line's first point). Other shapes are a
    // reasoned error. reduce has no mask, so each mean is sum/count:
    // invalid pixels (outside domain ∩ ROI) are zeroed for the sum and
    // the mask itself is reduced for the count. Sums use CV_32S.
    const shapeError = profileRoiError(roi);
    if (shapeError) throw new Error(shapeError);
    const direction = unit.params?.direction === 'y' ? 'y' : 'x';
    const CV_32SC1 = 4;
    let maskedGray = grayMat;
    if (mask) {
      const masked = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('bitwise_and', grayMat, mask, masked);
      maskedGray = masked;
    }
    // Reduce a (possibly warped) gray+mask pair to profile points.
    // posOffset shifts positions into the shared local coordinate.
    const reduceToPoints = (
      gray: any, validMask: any, dim: 0 | 1, posOffset: number, fallbackCount: number,
    ): ProfilePoint[] => {
      const sumMat = cv.createObject('mat', 0, 0, CV_32SC1);
      cv.invoke('reduce', gray, sumMat, dim, 0, CV_32SC1); // REDUCE_SUM = 0
      const sums = cv.matToBuffer(sumMat, 'int32').buffer as Int32Array;
      let counts: ArrayLike<number>;
      if (validMask) {
        const countMat = cv.createObject('mat', 0, 0, CV_32SC1);
        cv.invoke('reduce', validMask, countMat, dim, 0, CV_32SC1);
        const maskSums = cv.matToBuffer(countMat, 'int32').buffer as Int32Array;
        counts = Array.from(maskSums, (v) => v / 255);
      } else {
        counts = new Array(sums.length).fill(fallbackCount);
      }
      const pts: ProfilePoint[] = [];
      for (let i = 0; i < sums.length; i++) {
        if (counts[i] > 0) pts.push({ pos: i + posOffset, value: sums[i] / counts[i] });
      }
      return pts;
    };
    // Warp crop coordinates (x,y) -> local (u,v) with the 2x3 matrix
    // [a b tx; c d ty], then reduce. The mask warps with the same
    // matrix so domain-invalid pixels stay out of both sum and count.
    const warpToPoints = (
      m: [number, number, number, number, number, number],
      outW: number, outH: number, dim: 0 | 1, posOffset: number,
    ): ProfilePoint[] => {
      const matM = cv.bufferToMat('float32', 2, 3, 1, new Float32Array(m));
      const warpedGray = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('warpAffine', maskedGray, warpedGray, matM, cv.createObject('size', outW, outH));
      let warpedMask: any = null;
      if (mask) {
        warpedMask = cv.createObject('mat', 0, 0, CV_8UC1);
        cv.invoke('warpAffine', mask, warpedMask, matM, cv.createObject('size', outW, outH));
      }
      return reduceToPoints(warpedGray, warpedMask, dim, posOffset, dim === 0 ? outH : outW);
    };

    let rawPoints: ProfilePoint[] = [];
    if (!roi || roi.shape === 'rect') {
      // Crop already starts at the rectangle corner; pos is local.
      const dim = direction === 'x' ? 0 : 1;
      const offset = direction === 'x' ? b.x0 - (roi?.x ?? 0) : b.y0 - (roi?.y ?? 0);
      rawPoints = reduceToPoints(maskedGray, mask, dim, offset, direction === 'x' ? height : width);
    } else if (roi.shape === 'rotated-rect') {
      const rad = ((roi.angle ?? 0) * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const cx = roi.x + roi.width / 2;
      const cy = roi.y + roi.height / 2;
      // u = cos*(x-cx) + sin*(y-cy) + w/2, v = -sin*(x-cx) + cos*(y-cy) + h/2
      // with image x = crop x + b.x0, y = crop y + b.y0.
      const m: [number, number, number, number, number, number] = [
        cos, sin, cos * (b.x0 - cx) + sin * (b.y0 - cy) + roi.width / 2,
        -sin, cos, -sin * (b.x0 - cx) + cos * (b.y0 - cy) + roi.height / 2,
      ];
      rawPoints = warpToPoints(
        m, Math.max(1, Math.round(roi.width)), Math.max(1, Math.round(roi.height)),
        0, 0,
      );
    } else {
      // line / polyline: one warp per segment into (along, across)
      // coordinates; pos = cumulative distance from the first point.
      // direction is meaningless here and ignored.
      const pts = roi.points ?? [];
      const lengths = polylineLengths(pts);
      const lineWidth = Math.max(1, Math.round(roi.lineWidth ?? 8));
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const c = pts[i];
        const segLen = lengths[i] - lengths[i - 1];
        if (segLen < 1) continue;
        const ux = (c.x - a.x) / segLen;
        const uy = (c.y - a.y) / segLen;
        // u along the segment from a, v across it (centred on the line).
        const m: [number, number, number, number, number, number] = [
          ux, uy, ux * (b.x0 - a.x) + uy * (b.y0 - a.y),
          -uy, ux, -uy * (b.x0 - a.x) + ux * (b.y0 - a.y) + lineWidth / 2,
        ];
        rawPoints.push(...warpToPoints(m, Math.round(segLen), lineWidth, 0, lengths[i - 1]));
      }
      rawPoints.sort((p1, p2) => p1.pos - p2.pos);
    }
    if (!rawPoints.length) {
      throw new Error(`計測ROI「${roi?.name ?? ''}」とドメイン（前処理ROI）の交差が空です`);
    }
    const summary = summarizeProfile(rawPoints, Number(unit.params?.smoothingWidth ?? 1));
    result = {
      edgePosition: summary.edgePosition,
      edgeWidth: summary.edgeWidth,
      peak: summary.peak,
      valley: summary.valley,
      mean: summary.mean,
      min: summary.min,
      max: summary.max,
      profile: summary.points as unknown as Value,
    };
  }
  logDebug('info', 'native', `opencv_inspect:${type}`, {
    region: `${width}x${height}`,
    ms: Date.now() - started,
    base64Ms,
    decodeMs,
  });
  return result;
  } finally {
    releaseTempBuffers(cv);
  }
}

// ---------------------------------------------------------------------------
// Analog meter reading.
//
// Angle convention (used consistently for every angle parameter/output):
//   0 deg = +x direction (3 o'clock), positive = clockwise in image
//   coordinates (y axis points down), so 90 deg = 6 o'clock,
//   180 deg = 9 o'clock, 270 deg = 12 o'clock.
//   sweepAngleDeg is signed: positive sweeps clockwise, negative
//   counter-clockwise.
//   maxAngleDeg is the rotation from minAngleDeg to the maximum-value
//   position, signed the same way as sweepAngleDeg; if omitted,
//   sweepAngleDeg is used.
// Image-scale work (mono conversion, warpPolar, radial averaging) runs in
// OpenCV; only the resulting 1-D angular profile is processed in JS.
// ---------------------------------------------------------------------------
async function inspectAnalogMeter(
  cv: any,
  unit: FlowUnit,
  frame: FrameRef,
): Promise<Record<string, Value> | null> {
  if (!frame.uri) return null;
  const p = unit.params ?? {};
  const num = (key: string, fallback: number) => {
    const v = Number(p[key]);
    return Number.isFinite(v) ? v : fallback;
  };
  const roi = unit.rois?.[0];
  const roiIsCircle = roi && (roi.shape === 'annulus' || roi.shape === 'circle');
  const centerX = num('centerX', roiIsCircle ? roi.x + roi.width / 2 : frame.width / 2);
  const centerY = num('centerY', roiIsCircle ? roi.y + roi.height / 2 : frame.height / 2);
  const radius = Math.max(
    8,
    num('radius', roiIsCircle ? Math.min(roi.width, roi.height) / 2 : Math.min(frame.width, frame.height) / 2),
  );
  const innerRatio = Math.min(
    0.95,
    Math.max(0, num('innerRadiusRatio', roi?.shape === 'annulus' ? roi.innerRadius ?? 0.5 : 0.5)),
  );
  const minAngleDeg = num('minAngleDeg', 135);
  const minValue = num('minValue', 0);
  const maxValue = num('maxValue', 100);
  const sweepAngleDeg = num('sweepAngleDeg', num('maxAngleDeg', 270));
  const maxAngleDeg = num('maxAngleDeg', sweepAngleDeg);
  const startAngleDeg = num('startAngleDeg', minAngleDeg);
  const edgeDirection = String(p.edgeDirection ?? 'all');
  const edgeThreshold = num('edgeThreshold', 10);
  const filterWidthDeg = Math.max(0, num('filterWidth', 1));
  const needleWidthMinDeg = Math.max(0, num('needleWidthMinDeg', 0.5));
  const needleWidthMaxDeg = Math.max(needleWidthMinDeg, num('needleWidthMaxDeg', 10));
  const centerCorrectionDeg = num('centerCorrectionDeg', 0);
  const monoConversion = 'gray';

  const { applied } = await getPreprocessedMat(cv, frame.uri, groupsOf(unit), frame.width, frame.height);
  const mat = applied.mat;
  const outW = applied.width;
  const outH = applied.height;
  let domainMask = applied.domainMask;
  if (frame.domain) {
    domainMask = normalizeMask(
      cv,
      andMask(cv, domainMask, maskFromRegion(cv, frame.domain, outW, outH)),
      outW,
      outH,
    );
  }
  const roiMask = roi ? buildRoiMask(cv, outW, outH, roi) : null;
  const measureMask = normalizeMask(
    cv,
    andMask(cv, roiMask, domainMask),
    outW,
    outH,
  );
  if (measureMask && countMask(cv, measureMask) === 0) {
    throw new Error(`計測ROI「${roi?.name ?? ''}」とドメイン（前処理ROI）の交差が空です`);
  }

  const mono = applied.channels === 1 ? mat : monoConvert(cv, mat, monoConversion);

  // Unwrap the annulus: rows = angle (0 deg at top row, increasing
  // clockwise), cols = radius. Angular resolution follows arc length.
  const stepsPerDeg = Math.min(10, Math.max(1, Math.round((2 * Math.PI * radius) / 360)));
  const rows = 360 * stepsPerDeg;
  const polar = cv.createObject('mat', 0, 0, CV_8UC1);
  cv.invoke(
    'warpPolar',
    mono,
    polar,
    cv.createObject('size', Math.round(radius), rows),
    cv.createObject('point2f', centerX, centerY),
    radius,
    INTER_LINEAR + WARP_POLAR_LINEAR,
  );
  const innerPx = Math.floor(radius * innerRatio);
  const bandW = Math.max(1, Math.round(radius) - innerPx);
  const band = cv.createObject('mat', 0, 0, CV_8UC1);
  cv.invoke(
    'crop',
    polar,
    band,
    cv.createObject('rect', innerPx, 0, bandW, rows),
  );
  // Per-angle profile. With a mask, warp the mask the same way
  // (nearest neighbour: mask values stay 0/255) and take the masked
  // mean sum/count per row, so invalid pixels neither contribute nor
  // dilute. Rows whose band is entirely outside the mask are invalid
  // angles: they are filled from the nearest valid row below so they
  // create no spurious needle edge.
  const CV_32SC1 = 4;
  let profileBuf: ArrayLike<number>;
  let validRow: boolean[] | null = null;
  if (measureMask) {
    const polarMask = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke(
      'warpPolar',
      measureMask,
      polarMask,
      cv.createObject('size', Math.round(radius), rows),
      cv.createObject('point2f', centerX, centerY),
      radius,
      0, // INTER_NEAREST + WARP_POLAR_LINEAR
    );
    const bandMask = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke(
      'crop',
      polarMask,
      bandMask,
      cv.createObject('rect', innerPx, 0, bandW, rows),
    );
    const maskedBand = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('bitwise_and', band, bandMask, maskedBand);
    const sumMat = cv.createObject('mat', 0, 0, CV_32SC1);
    cv.invoke('reduce', maskedBand, sumMat, 1, 0, CV_32SC1); // REDUCE_SUM
    const sums = cv.matToBuffer(sumMat, 'int32').buffer as Int32Array;
    const countMat = cv.createObject('mat', 0, 0, CV_32SC1);
    cv.invoke('reduce', bandMask, countMat, 1, 0, CV_32SC1);
    const maskSums = cv.matToBuffer(countMat, 'int32').buffer as Int32Array;
    const means = new Float64Array(rows);
    validRow = new Array(rows).fill(false);
    for (let i = 0; i < rows; i++) {
      const count = maskSums[i] / 255;
      if (count > 0) {
        means[i] = sums[i] / count;
        validRow[i] = true;
      }
    }
    if (!validRow.some(Boolean)) {
      throw new Error('アナログメーター: 円環バンドとマスク（計測ROI∩ドメイン）の交差が空です');
    }
    // Fill invalid rows from the nearest valid row (circular).
    for (let i = 0; i < rows; i++) {
      if (validRow[i]) continue;
      for (let d = 1; d < rows; d++) {
        if (validRow[(i + d) % rows]) { means[i] = means[(i + d) % rows]; break; }
        if (validRow[(i - d + rows) % rows]) { means[i] = means[(i - d + rows) % rows]; break; }
      }
    }
    profileBuf = means;
  } else {
    const reduced = cv.createObject('mat', 0, 0, CV_8UC1);
    cv.invoke('reduce', band, reduced, 1, 1, -1); // per-row (per-angle) mean, dtype = same
    profileBuf = cv.matToBuffer(reduced, 'uint8').buffer as Uint8Array;
  }

  // 1-D angular profile padded past both ends so needles at 0% / 100% still
  // expose both rising and falling edges inside the search window.
  const sweepSign = sweepAngleDeg < 0 ? -1 : 1;
  const sweepSteps = Math.max(2, Math.round(Math.abs(sweepAngleDeg) * stepsPerDeg));
  const padSteps = Math.max(2, Math.ceil((needleWidthMaxDeg + filterWidthDeg) * stepsPerDeg));
  const totalLen = sweepSteps + 1 + padSteps * 2;
  const values = new Float64Array(totalLen);
  for (let i = 0; i < totalLen; i++) {
    const angle = startAngleDeg + (sweepSign * (i - padSteps)) / stepsPerDeg;
    const row = ((Math.round(angle * stepsPerDeg) % rows) + rows) % rows;
    values[i] = profileBuf[row];
  }
  // Smoothing filter (filter width in degrees).
  const filterSteps = Math.round(filterWidthDeg * stepsPerDeg);
  let smoothed = values;
  if (filterSteps > 0) {
    smoothed = new Float64Array(values.length);
    const half = Math.floor(filterSteps / 2);
    for (let i = 0; i < values.length; i++) {
      let sum = 0;
      let n = 0;
      for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
        sum += values[j];
        n++;
      }
      smoothed[i] = sum / n;
    }
  }
  const deriv = new Float64Array(smoothed.length - 1);
  for (let i = 0; i < deriv.length; i++) deriv[i] = smoothed[i + 1] - smoothed[i];

  const minCenter = padSteps - 0.5 * stepsPerDeg;
  const maxCenter = padSteps + sweepSteps + 0.5 * stepsPerDeg;
  let bestIndex = -1;
  let bestStrength = 0;
  if (edgeDirection === 'center-dark' || edgeDirection === 'center-light') {
    const minSteps = Math.max(1, Math.round(needleWidthMinDeg * stepsPerDeg));
    const maxSteps = Math.max(minSteps, Math.round(needleWidthMaxDeg * stepsPerDeg));
    const dark = edgeDirection === 'center-dark';
    for (let i = 0; i < deriv.length; i++) {
      const first = dark ? -deriv[i] : deriv[i];
      if (first <= 0) continue;
      for (let w = minSteps; w <= maxSteps && i + w < deriv.length; w++) {
        const center = i + w / 2;
        if (center < minCenter || center > maxCenter) continue;
        const second = dark ? deriv[i + w] : -deriv[i + w];
        const strength = Math.min(first, second);
        if (strength > bestStrength) {
          bestStrength = strength;
          bestIndex = center;
        }
      }
    }
  } else {
    for (let i = 0; i < deriv.length; i++) {
      const center = i + 0.5;
      if (center < minCenter || center > maxCenter) continue;
      const strength =
        edgeDirection === 'dark-to-light'
          ? deriv[i]
          : edgeDirection === 'light-to-dark'
            ? -deriv[i]
            : Math.abs(deriv[i]);
      if (strength > bestStrength) {
        bestStrength = strength;
        bestIndex = center;
      }
    }
  }

  if (bestIndex < 0 || bestStrength < edgeThreshold) {
    return { value: 0, angleDeg: 0, edgeStrength: bestStrength, count: 0 };
  }
  const relIndex = Math.min(sweepSteps, Math.max(0, bestIndex - padSteps));
  const needleAngleDeg =
    startAngleDeg + (sweepSign * relIndex) / stepsPerDeg + centerCorrectionDeg;
  // Angular travel from the minimum position, measured along the sweep.
  const travel = (((needleAngleDeg - minAngleDeg) * sweepSign) % 360 + 360) % 360;
  const totalTravel = Math.abs(maxAngleDeg) || Math.abs(sweepAngleDeg);
  const t = totalTravel > 0 ? travel / totalTravel : 0;
  const value = minValue + t * (maxValue - minValue);
  const normalizedAngle = ((needleAngleDeg % 360) + 360) % 360;
  return { value, angleDeg: normalizedAngle, edgeStrength: bestStrength, count: 1 };
}

// Apply preprocess steps to an image file and return a file URI for
// preview / log images / ONNX input.
// fast-opencv 0.4.8 has no matToBase64; its image output is saveMatToFile
// (verified in the installed package's UtilsFunctions and C++ host object).
//
// The domain (derived from the groups, intersected with opts.domain when
// the caller holds a frame domain) is shown by darkening everything
// outside it to 25% brightness, so the invalid region is visible as
// invalid instead of looking like raw image. This darkening is a display
// conversion only: it is applied after all steps, never feeds back into
// measurement, and a 1-channel result is saved as a 1-channel JPEG as-is.
export async function preprocessPreview(
  uri: string,
  stepsOrGroups: any[],
  mod: any,
  size?: { width: number; height: number },
  opts?: { domain?: RunLengthRegion; mask?: RunLengthRegion; format?: 'jpeg' | 'png' },
): Promise<string> {
  const cv = mod?.OpenCV;
  if (!cv) throw new Error('OpenCVを読み込めませんでした');
  if (typeof cv.saveMatToFile !== 'function') {
    throw new Error('このOpenCV版は画像出力を公開していません');
  }
  const groups = (stepsOrGroups ?? []).map((g: any) =>
    g && Array.isArray(g.steps) ? g : { steps: [g] });
  try {
    const { applied } = await getPreprocessedMat(cv, uri, groups, size?.width ?? 0, size?.height ?? 0);
    const frameSize = size?.width && size?.height
      ? size
      : applied.width > 0 && applied.height > 0
        ? { width: applied.width, height: applied.height }
        : opts?.domain
          ? { width: opts.domain.width, height: opts.domain.height }
          : undefined;
    let mat: any = applied.mat;
    let domainMask: any | null = applied.domainMask;
    if (opts?.domain && frameSize) {
      domainMask = normalizeMask(
        cv,
        andMask(cv, domainMask, maskFromRegion(cv, opts.domain, frameSize.width, frameSize.height)),
        frameSize.width,
        frameSize.height,
      );
    }
    if (opts?.mask && frameSize) {
      // Caller-supplied measurement mask (ROI ∩ domain, e.g. ONNX
      // input): darken outside it the same way, so non-processing-area
      // pixels never enter the model at full brightness.
      domainMask = normalizeMask(
        cv,
        andMask(cv, domainMask, maskFromRegion(cv, opts.mask, frameSize.width, frameSize.height)),
        frameSize.width,
        frameSize.height,
      );
    }
    if (domainMask) {
      // Display conversion only (see above): outside the domain at 25%
      // brightness, inside untouched.
      const darkened = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('convertScaleAbs', mat, darkened, 0.25, 0);
      cv.invoke('copyTo', mat, darkened, domainMask);
      mat = darkened;
    }
    const FileSystem = require('expo-file-system/legacy');
    const dir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
    if (!dir) throw new Error('プレビュー画像の保存先がありません');
    // Unique name each time so the Image component does not show a cached copy.
    // Default JPEG (preview display, ONNX input, preprocess log image: one
    // lossy stage, unchanged). Callers that re-encode the result themselves
    // (the run-log overlay: Bitmap -> JPEG) pass format:'png' so the base
    // image is lossless and JPEG happens exactly once, at the end
    // (2026-12-30). The intermediate file lives in the cache directory;
    // the PNG caller deletes it after use.
    // fast-opencv saveMatToFile accepts 'png' (type and C++ imwrite path
    // verified in the installed 0.4.8 package); its compression argument
    // means quality for JPEG but 1 - level/9 for PNG, converted as
    // level = int((1 - compression) * 9) with truncation. PNG is
    // lossless at every level, so the level only trades encode time
    // against intermediate file size; 0.88 gives (1-0.88)*9 = 1.08 -> 1,
    // the fastest level that still compresses (0.89 would truncate to
    // level 0). The sole PNG caller deletes the intermediate after use,
    // so the larger temporary file does not accumulate (2026-12-30).
    const format = opts?.format ?? 'jpeg';
    const path = `${dir}preprocess-preview-${Date.now()}.${format === 'png' ? 'png' : 'jpg'}`;
    cv.saveMatToFile(mat, path.replace(/^file:\/\//, ''), format, format === 'png' ? 0.88 : 0.92);
    return path;
  } finally {
    releaseTempBuffers(cv);
  }
}

// Masked input preparation (2026-12-24 user decision): the measurement
// ROI ∩ domain is a mask; outside it is a non-processing area. The image
// handed to the detector (ML Kit / ORB / shape matching) is the
// preprocessed frame cropped to the mask's
// bounding rectangle, with the mask outside darkened to 25% brightness
// (the same display conversion as the domain darkening above — not
// black, so darkened text is not read as a black blob). 25% is a
// deliberate compromise, kept after review (2026-12-30, docs/invariants.md
// section 6): blacking out (0) would put a maximum-gradient artificial
// edge on the mask boundary, which gradient-direction shape matching and
// ORB would pick up as a feature; 25% cuts that boundary gradient to a
// quarter while still marking the area as non-processing, and results
// whose centre falls outside the mask are excluded downstream. Handing
// the mask itself to the native feature extraction would be the root fix,
// but that is a native-API concept change (decision pending), not done
// here. Preprocess steps
// apply to the input exactly as they do to OpenCV inspections;
// previously ML Kit / ORB / shape matching received the raw captured
// file and neither the ROI, the domain, nor preprocess had any
// effect. When nothing restricts and no steps
// apply, the captured file is handed over unchanged. If processing is
// needed but OpenCV is unavailable, that is a reasoned error — never a
// silent full-frame fallback.
export async function prepareOnnxInputRgb(
  unit: FlowUnit,
  frame: FrameRef,
  plan: MaskInputPlan,
  targetWidth: number,
  targetHeight: number,
  mod: any,
): Promise<Uint8Array | null> {
  if (!frame.uri) return null;
  if ((unit.preprocess ?? []).some((s) => s.enabled !== false && !SUPPORTED_PREPROCESS.has(s.type))) {
    return null;
  }
  const cv = mod?.OpenCV;
  if (!cv) return null;
  try {
    const groups = groupsOf(unit);
    const { applied } = await getPreprocessedMat(cv, frame.uri, groups, frame.width, frame.height);
    let mat = applied.mat;
    const outW = applied.width;
    const outH = applied.height;
    const { x0, y0 } = plan.bounds;
    const cropW = Math.min(plan.bounds.x1, outW) - x0;
    const cropH = Math.min(plan.bounds.y1, outH) - y0;
    if (cropW <= 0 || cropH <= 0) {
      throw new Error(`計測ROI「${unit.rois?.[0]?.name ?? ''}」が画像範囲外です（交差が空）`);
    }
    if (cropW < outW || cropH < outH) {
      mat = cropMat(cv, mat, x0, y0, cropW, cropH);
    }
    if (plan.restricted) {
      const mask = normalizeMask(
        cv,
        maskFromRegion(cv, plan.region, cropW, cropH, x0, y0),
        cropW,
        cropH,
      );
      if (mask) {
        const darkened = cv.createObject('mat', 0, 0, CV_8UC1);
        // 25% darkening, not black: rationale in the masked-input comment above prepareOnnxInputRgb / invariants.md section 6.
        cv.invoke('convertScaleAbs', mat, darkened, 0.25, 0);
        cv.invoke('copyTo', mat, darkened, mask);
        mat = darkened;
      }
    }
    let resized = mat;
    if (cropW !== targetWidth || cropH !== targetHeight) {
      resized = cv.createObject('mat', 0, 0, applied.channels === 1 ? CV_8UC1 : CV_8UC3);
      const interp = targetWidth < cropW || targetHeight < cropH ? 3 : 1; // INTER_AREA / INTER_LINEAR
      cv.invoke('resize', mat, resized, cv.createObject('size', targetWidth, targetHeight), 0, 0, interp);
    }
    const rgbMat = cv.createObject('mat', 0, 0, CV_8UC3);
    // COLOR_BGR2RGB = 4, COLOR_GRAY2RGB = 8
    cv.invoke('cvtColor', resized, rgbMat, applied.channels === 1 ? 8 : 4);
    const view = cv.matToBuffer(rgbMat, 'uint8').buffer as Uint8Array;
    return new Uint8Array(view);
  } finally {
    releaseTempBuffers(cv);
  }
}

export async function prepareMaskedGrayBuffer(
  unit: FlowUnit,
  frame: FrameRef,
  mod: any,
): Promise<{ gray: Uint8Array; width: number; height: number; offsetX: number; offsetY: number; plan: MaskInputPlan }> {
  const plan = planMaskInput(unit, frame);
  const unsupported = (unit.preprocess ?? []).filter(
    (s) => s.enabled !== false && !SUPPORTED_PREPROCESS.has(s.type),
  );
  if (unsupported.length) {
    throw new Error(
      `検査の前処理ステップ「${unsupported[0].type}」はネイティブ経路で未対応のため、入力画像に適用できません`,
    );
  }
  const cv = mod?.OpenCV;
  if (!cv) {
    throw new Error('検査のROIマスク／前処理適用にはOpenCVが必要ですが、読み込めませんでした');
  }
  try {
    const groups = groupsOf(unit);
    const { applied } = await getPreprocessedMat(cv, frame.uri!, groups, frame.width, frame.height);
    let mat = applied.mat;
    const outW = applied.width;
    const outH = applied.height;
    const { x0, y0 } = plan.bounds;
    const cropW = Math.min(plan.bounds.x1, outW) - x0;
    const cropH = Math.min(plan.bounds.y1, outH) - y0;
    if (cropW <= 0 || cropH <= 0) {
      throw new Error(`計測ROI「${unit.rois?.[0]?.name ?? ''}」が画像範囲外です（交差が空）`);
    }
    if (cropW < outW || cropH < outH) {
      mat = cropMat(cv, mat, x0, y0, cropW, cropH);
    }
    if (plan.restricted) {
      const mask = normalizeMask(
        cv,
        maskFromRegion(cv, plan.region, cropW, cropH, x0, y0),
        cropW,
        cropH,
      );
      if (mask) {
        const darkened = cv.createObject('mat', 0, 0, CV_8UC1);
        // 25% darkening, not black: rationale in the masked-input comment above prepareOnnxInputRgb / invariants.md section 6.
        cv.invoke('convertScaleAbs', mat, darkened, 0.25, 0);
        cv.invoke('copyTo', mat, darkened, mask);
        mat = darkened;
      }
    }
    let grayMat = mat;
    if (applied.channels === 3) {
      grayMat = cv.createObject('mat', 0, 0, CV_8UC1);
      cv.invoke('cvtColor', mat, grayMat, COLOR_BGR2GRAY);
    }
    const view = cv.matToBuffer(grayMat, 'uint8').buffer as Uint8Array;
    return { gray: new Uint8Array(view), width: cropW, height: cropH, offsetX: x0, offsetY: y0, plan };
  } finally {
    releaseTempBuffers(cv);
  }
}

export async function prepareMaskedInput(
  unit: FlowUnit,
  frame: FrameRef,
  mod: any,
): Promise<{ uri: string; offsetX: number; offsetY: number; plan: MaskInputPlan }> {
  const plan = planMaskInput(unit, frame);
  if (!plan.needsProcessing) {
    return { uri: frame.uri!, offsetX: 0, offsetY: 0, plan };
  }
  const unsupported = (unit.preprocess ?? []).filter(
    (s) => s.enabled !== false && !SUPPORTED_PREPROCESS.has(s.type),
  );
  if (unsupported.length) {
    throw new Error(
      `検査の前処理ステップ「${unsupported[0].type}」はネイティブ経路で未対応のため、入力画像に適用できません`,
    );
  }
  const cv = mod?.OpenCV;
  if (!cv || typeof cv.saveMatToFile !== 'function') {
    throw new Error('検査のROIマスク／前処理適用にはOpenCVが必要ですが、読み込めませんでした');
  }
  try {
    const groups = groupsOf(unit);
    const { applied } = await getPreprocessedMat(cv, frame.uri!, groups, frame.width, frame.height);
    let mat = applied.mat;
    const outW = applied.width;
    const outH = applied.height;
    const { x0, y0 } = plan.bounds;
    const cropW = Math.min(plan.bounds.x1, outW) - x0;
    const cropH = Math.min(plan.bounds.y1, outH) - y0;
    if (cropW <= 0 || cropH <= 0) {
      throw new Error(`計測ROI「${unit.rois?.[0]?.name ?? ''}」が画像範囲外です（交差が空）`);
    }
    if (cropW < outW || cropH < outH) {
      mat = cropMat(cv, mat, x0, y0, cropW, cropH);
    }
    if (plan.restricted) {
      // Darken the non-processing area inside the crop: mask from the
      // run-length region, shifted into crop coordinates.
      const mask = normalizeMask(
        cv,
        maskFromRegion(cv, plan.region, cropW, cropH, x0, y0),
        cropW,
        cropH,
      );
      if (mask) {
        const darkened = cv.createObject('mat', 0, 0, CV_8UC1);
        // 25% darkening, not black: rationale in the masked-input comment above prepareOnnxInputRgb / invariants.md section 6.
        cv.invoke('convertScaleAbs', mat, darkened, 0.25, 0);
        cv.invoke('copyTo', mat, darkened, mask);
        mat = darkened;
      }
    }
    const FileSystem = require('expo-file-system/legacy');
    const dir = FileSystem.cacheDirectory ?? FileSystem.documentDirectory;
    if (!dir) throw new Error('検査入力画像の保存先がありません');
    const path = `${dir}masked-input-${Date.now()}-${Math.floor(Math.random() * 1e6)}.jpg`;
    cv.saveMatToFile(mat, path.replace(/^file:\/\//, ''), 'jpeg', 0.95);
    return { uri: path, offsetX: x0, offsetY: y0, plan };
  } finally {
    releaseTempBuffers(cv);
  }
}

/** Back-compat alias (ML Kit was the first consumer). */
export const prepareMlkitInput = prepareMaskedInput;

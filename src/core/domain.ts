// Domain-carrying images (2026-12-23 user decision): a preprocess ROI is
// a domain restriction of the result image. Outside the domain is
// invalid/blank — neither 0 nor the raw image — and measurement is
// computed only over domain ∩ measurement ROI. Grayscale/binarization
// results stay 1-channel; color never comes back.
//
// The image itself propagates as "frame + preprocess groups", so the
// domain and channel count are deterministic pure functions of the
// group list. This module is that computation, shared by the engine,
// the JS simulation path, and the native path (via FrameRef).
import type { PreprocessGroup, PreprocessStep, Roi, RunLengthRegion } from './types';
import { makeRegion, regionIntersection, regionStats, regionUnionAll, roiToRegion } from './region';

/** Step types whose result is a 1-channel image. Once 1, always 1:
 * later steps never restore color. */
const GRAY_STEP_TYPES = new Set([
  'grayscale',
  'threshold',
  'auto-threshold',
  'edge',
  'channel-extract',
  'color-extract',
  'range-threshold',
]);

export function hasEnabledSteps(steps: PreprocessStep[]): boolean {
  return steps.some((s) => s.enabled !== false);
}

export function hasResizeStep(steps: PreprocessStep[]): boolean {
  return steps.some((s) => s.enabled !== false && s.type === 'resize');
}

export function validateResizeParams(params: Record<string, unknown> | undefined): string | null {
  const mode = String(params?.mode ?? 'percent');
  if (mode === 'pixel') {
    const hasW = params?.width !== undefined && params?.width !== null && params?.width !== '';
    const hasH = params?.height !== undefined && params?.height !== null && params?.height !== '';
    if (!hasW && !hasH) {
      return 'リサイズ（ピクセル指定）は幅または高さのどちらかを指定してください（未設定）';
    }
    if (hasW) {
      const w = params!.width;
      if (typeof w !== 'number' || !Number.isInteger(w) || w < 1 || w > 16384) {
        return `リサイズの幅（px）は1〜16384の整数でなければなりません（現在: ${String(w)}）`;
      }
    }
    if (hasH) {
      const h = params!.height;
      if (typeof h !== 'number' || !Number.isInteger(h) || h < 1 || h > 16384) {
        return `リサイズの高さ（px）は1〜16384の整数でなければなりません（現在: ${String(h)}）`;
      }
    }
    return null;
  }
  if (mode === 'percent') {
    const hasW = params?.widthPercent !== undefined && params?.widthPercent !== null && params?.widthPercent !== '';
    const hasH = params?.heightPercent !== undefined && params?.heightPercent !== null && params?.heightPercent !== '';
    if (!hasW && !hasH) {
      return 'リサイズ（％指定）は幅％または高さ％のどちらかを指定してください（未設定）';
    }
    if (hasW) {
      const wp = params!.widthPercent;
      if (typeof wp !== 'number' || !Number.isFinite(wp) || wp < 1 || wp > 1000) {
        return `リサイズの幅（%）は1〜1000の数値でなければなりません（現在: ${String(wp)}）`;
      }
    }
    if (hasH) {
      const hp = params!.heightPercent;
      if (typeof hp !== 'number' || !Number.isFinite(hp) || hp < 1 || hp > 1000) {
        return `リサイズの高さ（%）は1〜1000の数値でなければなりません（現在: ${String(hp)}）`;
      }
    }
    return null;
  }
  return `リサイズの指定方式は pixel / percent のいずれかでなければなりません（現在: ${mode}）`;
}

export function computeResizeSize(
  srcW: number,
  srcH: number,
  params: Record<string, unknown> | undefined,
): { width: number; height: number } {
  const err = validateResizeParams(params);
  if (err) throw new Error(err);
  if (!(srcW > 0) || !(srcH > 0)) {
    throw new Error(`リサイズ元画像のサイズが不正です（${srcW}x${srcH}）`);
  }
  const mode = String(params?.mode ?? 'percent');
  if (mode === 'pixel') {
    const hasW = params?.width !== undefined && params?.width !== null && params?.width !== '';
    const hasH = params?.height !== undefined && params?.height !== null && params?.height !== '';
    const w = hasW ? Number(params!.width) : undefined;
    const h = hasH ? Number(params!.height) : undefined;
    if (w !== undefined && h !== undefined) {
      return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
    }
    if (w !== undefined) {
      return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(srcH * (w / srcW))) };
    }
    return { width: Math.max(1, Math.round(srcW * (h! / srcH))), height: Math.max(1, Math.round(h!)) };
  }
  const hasW = params?.widthPercent !== undefined && params?.widthPercent !== null && params?.widthPercent !== '';
  const hasH = params?.heightPercent !== undefined && params?.heightPercent !== null && params?.heightPercent !== '';
  const wp = hasW ? Number(params!.widthPercent) : Number(params!.heightPercent);
  const hp = hasH ? Number(params!.heightPercent) : Number(params!.widthPercent);
  return {
    width: Math.max(1, Math.round(srcW * (wp / 100))),
    height: Math.max(1, Math.round(srcH * (hp / 100))),
  };
}

export function scaleRegion(region: RunLengthRegion, newW: number, newH: number): RunLengthRegion {
  const oldW = region.width;
  const oldH = region.height;
  if (oldW === newW && oldH === newH) return region;
  if (!(oldW > 0) || !(oldH > 0) || !(newW > 0) || !(newH > 0)) {
    return makeRegion(Math.max(0, newW), Math.max(0, newH), []);
  }
  const byRow = new Map<number, [number, number][]>();
  for (let i = 0; i < region.runs.length; i += 3) {
    const ry = region.runs[i];
    const x0 = region.runs[i + 1];
    const x1 = region.runs[i + 2];
    const list = byRow.get(ry);
    if (list) list.push([x0, x1]);
    else byRow.set(ry, [[x0, x1]]);
  }
  const triples: number[] = [];
  for (let y = 0; y < newH; y++) {
    const sy = Math.min(oldH - 1, Math.floor(((y + 0.5) * oldH) / newH));
    const srcRuns = byRow.get(sy);
    if (!srcRuns?.length) continue;
    const mapped: [number, number][] = [];
    for (const [x0, x1] of srcRuns) {
      const nx0 = Math.max(0, Math.min(newW, Math.floor((x0 * newW) / oldW)));
      const nx1 = Math.max(0, Math.min(newW, Math.ceil((x1 * newW) / oldW)));
      if (nx1 > nx0) mapped.push([nx0, nx1]);
    }
    if (!mapped.length) continue;
    mapped.sort((a, b) => a[0] - b[0]);
    let [cx0, cx1] = mapped[0];
    for (let k = 1; k < mapped.length; k++) {
      const [nx0, nx1] = mapped[k];
      if (nx0 <= cx1) cx1 = Math.max(cx1, nx1);
      else {
        triples.push(y, cx0, cx1);
        cx0 = nx0;
        cx1 = nx1;
      }
    }
    triples.push(y, cx0, cx1);
  }
  return makeRegion(newW, newH, triples);
}

export function dimensionsFromGroups(
  groups: PreprocessGroup[],
  initialWidth: number,
  initialHeight: number,
): { width: number; height: number } {
  let width = initialWidth;
  let height = initialHeight;
  for (const group of groups) {
    for (const step of group.steps ?? []) {
      if (step.enabled === false || step.type !== 'resize') continue;
      const next = computeResizeSize(width, height, step.params);
      width = next.width;
      height = next.height;
    }
  }
  return { width, height };
}

/** Full-frame region (every pixel valid). */
export function fullFrameRegion(width: number, height: number): RunLengthRegion {
  const triples: number[] = [];
  if (width > 0) for (let y = 0; y < height; y++) triples.push(y, 0, width);
  return makeRegion(Math.max(0, width), Math.max(0, height), triples);
}

/** Domain after applying the groups in order, starting from `initial`
 * (undefined = full frame valid). Each group that has ROIs and at
 * least one enabled step intersects the domain with union(ROIs); a
 * group with no ROIs, or with only disabled steps, does not restrict
 * (nothing was processed, so nothing becomes blank). The domain only
 * ever narrows: a later wider ROI never revives invalid pixels.
 * Returns `initial` itself (possibly undefined) when nothing ever
 * restricted the domain. */
export function domainFromGroups(
  groups: PreprocessGroup[],
  width: number,
  height: number,
  initial?: RunLengthRegion,
): RunLengthRegion | undefined {
  let domain = initial;
  let curW = width;
  let curH = height;
  for (const group of groups) {
    if (group.rois?.length && hasEnabledSteps(group.steps)) {
      if (hasResizeStep(group.steps)) {
        throw new Error('リサイズは前処理ROIを指定した状態では使えません（画像全体に適用してください）');
      }
      const union = regionUnionAll(
        group.rois.map((roi) => roiToRegion(roi, curW, curH)),
        curW,
        curH,
      );
      domain = domain ? regionIntersection(domain, union) : union;
    }
    for (const step of group.steps ?? []) {
      if (step.enabled === false || step.type !== 'resize') continue;
      const next = computeResizeSize(curW, curH, step.params);
      if (domain) domain = scaleRegion(domain, next.width, next.height);
      curW = next.width;
      curH = next.height;
    }
  }
  return domain;
}

/** Channel count after the steps, starting from `initial` (default 3).
 * Grayscale / threshold / auto-threshold / edge / channel-extract /
 * color-extract / range-threshold make it 1; nothing makes it 3 again. */
export function channelsFromSteps(steps: PreprocessStep[], initial: 1 | 3 = 3): 1 | 3 {
  if (initial === 1) return 1;
  const gray = steps.some((s) => {
    if (s.enabled === false) return false;
    if (GRAY_STEP_TYPES.has(s.type)) return true;
    // OpenCV medianBlur is single-channel only for ksize > 5, so a large
    // median grayscales first (both native and simulation paths).
    if (s.type === 'median') {
      const k = Math.max(1, Math.round(Number(s.params?.ksize ?? 3)));
      return (k % 2 === 0 ? k + 1 : k) > 5;
    }
    return false;
  });
  return gray ? 1 : 3;
}

export function channelsFromGroups(groups: PreprocessGroup[], initial: 1 | 3 = 3): 1 | 3 {
  let channels = initial;
  for (const group of groups) channels = channelsFromSteps(group.steps, channels);
  return channels;
}

/** The region a measurement actually sees: roi ∩ domain. An unspecified
 * ROI means the domain itself (full frame when there is no domain).
 * An empty result (area 0) is the caller's reasoned-error case, never
 * silently widened back to the ROI or the full frame. */
export function effectiveRegion(
  roi: Roi | undefined,
  domain: RunLengthRegion | undefined,
  width: number,
  height: number,
): RunLengthRegion {
  if (!roi) return domain ?? fullFrameRegion(width, height);
  const region = roiToRegion(roi, width, height);
  return domain ? regionIntersection(region, domain) : region;
}

/** Domain pixel count; an unrestricted domain is the full frame. */
export function domainArea(domain: RunLengthRegion | undefined, width: number, height: number): number {
  return domain ? regionStats(domain).area : width * height;
}

/** Color-dependent processing on a 1-channel image is a reasoned error,
 * never a silent reinterpretation of the gray value as a color. */
export function assertColorInput(channels: 1 | 3, what: string): void {
  if (channels === 1) {
    throw new Error(`${what}にはカラー画像が必要です（グレースケール入力）`);
  }
}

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
  for (const group of groups) {
    if (!group.rois?.length || !hasEnabledSteps(group.steps)) continue;
    const union = regionUnionAll(
      group.rois.map((roi) => roiToRegion(roi, width, height)),
      width,
      height,
    );
    domain = domain ? regionIntersection(domain, union) : union;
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

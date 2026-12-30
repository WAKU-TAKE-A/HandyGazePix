import type { CaptureUnit, FlowUnit, ImageSource, Job, SourceKind, SystemDef } from './types';
import { jobRefsOfUnit } from './jobRefs';

// Name-first reference resolution for capture conditions and image
// sources (2026-12-26 device bug: a capture block whose
// captureUnitName was changed to a file-reading condition in the GUI
// still captured from the back camera, because captureUnitId kept
// pointing at the old condition and the lookup was
// `find(c => c.name === name || c.id === id)` -- whichever definition
// came first in the list won).
//
// The rule, everywhere: when a name is present it is the reference and
// only a name match resolves it; a stale id next to it is never used
// as a silent fallback. The id is consulted only when there is no
// name (legacy JSON). An unresolvable reference returns a reason the
// caller shows, instead of quietly capturing from something else.

// Optional fields spelled out so narrowing also works under the
// non-strict tsconfig the unit tests compile core with.
export type RefResolution<T> =
  | { ok: true; value: T; via: 'name' | 'id'; reason?: undefined }
  | { ok: false; reason: string; value?: undefined; via?: undefined };

function present(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Generic name-first resolution over definitions carrying id + name. */
export function resolveByNameOrId<T extends { id: string; name: string }>(
  items: readonly T[],
  name: string | undefined,
  id: string | undefined,
  noun: string,
): RefResolution<T> {
  if (present(name)) {
    const found = items.find((item) => item.name === name);
    if (found) return { ok: true, value: found, via: 'name' };
    return {
      ok: false,
      reason:
        `${noun}「${name}」がありません` +
        (present(id)
          ? `（併記されたID ${id} は古い参照の可能性があるため使っていません。${noun}を選び直してください）`
          : ''),
    };
  }
  if (present(id)) {
    const found = items.find((item) => item.id === id);
    if (found) return { ok: true, value: found, via: 'id' };
    return { ok: false, reason: `${noun}（ID: ${id}）がありません` };
  }
  return { ok: false, reason: `${noun}が指定されていません` };
}

/** Capture block -> system capture condition (captureUnitName first). */
export function resolveCaptureUnit(
  captureUnits: readonly CaptureUnit[],
  ref: { captureUnitName?: string; captureUnitId?: string },
): RefResolution<CaptureUnit> {
  return resolveByNameOrId(captureUnits, ref.captureUnitName, ref.captureUnitId, '撮像条件');
}

/** Capture condition -> image source (sourceName first). */
export function resolveImageSource(
  sources: readonly ImageSource[],
  ref: { sourceName?: string; sourceId?: string },
): RefResolution<ImageSource> {
  return resolveByNameOrId(sources, ref.sourceName, ref.sourceId, '画像ソース');
}

/** Source kinds that need the live camera preview to capture. */
export const CAMERA_SOURCE_KINDS: readonly SourceKind[] = ['phone-back', 'phone-front', 'usb-uvc'];

export function isCameraSourceKind(kind: SourceKind): boolean {
  return CAMERA_SOURCE_KINDS.includes(kind);
}

export interface CapturePreviewEntry {
  /** Capture block name in the job. */
  blockName: string;
  /** Job the block lives in (differs for job-call targets). */
  jobName: string;
  captureUnit?: CaptureUnit;
  source?: ImageSource;
  /** This entry captures through the live camera preview. */
  needsCamera: boolean;
  /** Set when the capture condition or its source does not resolve. */
  unresolvedReason?: string;
}

export interface RunPreviewPlan {
  /** Mount the camera preview: some capture block needs it. */
  needsCameraPreview: boolean;
  /** Some capture reference does not resolve (shown, never guessed). */
  hasUnresolved: boolean;
  entries: CapturePreviewEntry[];
}

/**
 * Decide whether the run tab needs the camera preview for this job
 * (2026-12-26: a file-reading job still showed the camera). Every
 * capture block is resolved name-first, including blocks inside
 * switch cases and repeat bodies and, when `jobs` is given, inside
 * job-call targets (cycle-guarded). Phone front/back or USB UVC
 * anywhere means the preview is needed; file / folder / network
 * camera only means it is not mounted at all. An unresolvable
 * reference is reported as unresolved, not treated as a camera.
 */
export function planRunPreview(job: Job, system: SystemDef, jobs?: readonly Job[]): RunPreviewPlan {
  const entries: CapturePreviewEntry[] = [];
  const visitedJobs = new Set<string>();

  const walkJob = (current: Job) => {
    if (visitedJobs.has(current.id)) return;
    visitedJobs.add(current.id);
    const walkUnits = (units: readonly FlowUnit[] | undefined) => {
      for (const unit of units ?? []) {
        if (unit.kind === 'capture') {
          const cap = resolveCaptureUnit(system.captureUnits ?? [], unit);
          if (!cap.ok) {
            entries.push({
              blockName: unit.name,
              jobName: current.name,
              needsCamera: false,
              unresolvedReason: cap.reason,
            });
          } else {
            const source = resolveImageSource(system.sources ?? [], cap.value);
            if (!source.ok) {
              entries.push({
                blockName: unit.name,
                jobName: current.name,
                captureUnit: cap.value,
                needsCamera: false,
                unresolvedReason: `撮像条件「${cap.value.name}」の${source.reason}`,
              });
            } else {
              entries.push({
                blockName: unit.name,
                jobName: current.name,
                captureUnit: cap.value,
                source: source.value,
                needsCamera: isCameraSourceKind(source.value.kind),
              });
            }
          }
        }
        if (jobs) {
          for (const ref of jobRefsOfUnit(unit)) {
            const target = resolveByNameOrId(jobs, ref.jobName, ref.jobId, 'ジョブ');
            if (target.ok) walkJob(target.value);
            else {
              entries.push({
                blockName: unit.name,
                jobName: current.name,
                needsCamera: false,
                unresolvedReason: `ジョブ呼出先が解決できません: ${target.reason}`,
              });
            }
          }
        }
        for (const kase of unit.cases ?? []) {
          if (!(typeof kase.jobName === 'string' && kase.jobName.trim())) walkUnits(kase.units);
        }
        if (!(unit.kind === 'repeat' && typeof unit.params?.jobName === 'string' && unit.params.jobName.trim())) {
          walkUnits(unit.body);
        }
      }
    };
    walkUnits(current.units);
  };
  walkJob(job);

  return {
    needsCameraPreview: entries.some((entry) => entry.needsCamera),
    hasUnresolved: entries.some((entry) => entry.unresolvedReason !== undefined),
    entries,
  };
}

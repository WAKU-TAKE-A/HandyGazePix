import type { FlowUnit, FrameRef, PreprocessGroup, Roi, RunLengthRegion, RunResult, UnitResult } from '../core/types';
import { copyFile, deletePath, ensureDir, getExternalFilesDir, listDir, renderOverlayImage, writeTextFile } from '../../modules/hgp-vision';
import { loadNativeModule } from './nativeAdapters';
import { preprocessPreview } from './opencvInspect';
import { shouldKeepSavedImages } from '../core/log';
import { logDebug } from './logger';

export interface RunLogLimits {
  overlayMaxMasks: number;
  overlayMaxRunsPerMask: number;
  overlayMaxBlobs: number;
}

export const DEFAULT_RUN_LOG_LIMITS: RunLogLimits = {
  overlayMaxMasks: 20,
  overlayMaxRunsPerMask: 3000,
  overlayMaxBlobs: 500,
};

export interface RunLogSession {
  dir: string;
  dirPath: string;
  jobName: string;
  files: string[];
  limits: RunLogLimits;
  imageSave: string;
}

export interface UnitLogInfo {
  stepIndex: number;
  unit: FlowUnit;
  result: UnitResult;
  frame?: FrameRef;
  rois?: Roi[];
  outputRegions?: RunLengthRegion[];
  preprocessGroups?: PreprocessGroup[];
  runId: string;
  jobName: string;
}

const MAX_KEEP_DIRS = 30;
let prunedThisProcess = false;

let fsCache: any = null;
function fs(): any {
  if (!fsCache) fsCache = require('expo-file-system/legacy');
  return fsCache;
}

function sanitizeName(name: string): string {
  const cleaned = String(name ?? 'item')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'item';
}

function timestampFolderName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function extFromUri(uri?: string): string {
  if (!uri) return 'jpg';
  const clean = uri.split('?')[0];
  const m = clean.match(/\.([A-Za-z0-9]{1,5})$/);
  return m ? m[1].toLowerCase() : 'jpg';
}

function stripScheme(uri: string): string {
  return uri.replace(/^file:\/\//, '');
}

function compactOutputs(outputs: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(outputs)) {
    if (k.endsWith('blobs') && Array.isArray(v)) {
      out[`${k}Total`] = v.length;
      out[k] = v.slice(0, 200);
    } else if ((k.endsWith('RetRoi') || k.endsWith('rois')) && Array.isArray(v)) {
      out[`${k}Total`] = v.length;
      out[k] = v.slice(0, 100);
    } else if (k.endsWith('areas') && Array.isArray(v)) {
      out[`${k}Total`] = v.length;
      out[k] = v.slice(0, 200);
    } else if (/(detections|codes|faces|landmarks|blocks|segments|labels|values)$/.test(k) && Array.isArray(v)) {
      out[`${k}Total`] = v.length;
      out[k] = v.slice(0, 200);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function pruneOldRunDirs(baseDirPath: string): void {
  try {
    const names = listDir(baseDirPath);
    if (names.length <= MAX_KEEP_DIRS) return;
    const sorted = [...names].sort();
    const removeCount = sorted.length - MAX_KEEP_DIRS;
    for (let i = 0; i < removeCount; i++) {
      try {
        deletePath(`${baseDirPath}/${sorted[i]}`);
      } catch {
        // ignore individual delete errors
      }
    }
  } catch {
    // ignore pruning errors
  }
}

export async function createRunLogSession(jobName: string, limits?: Partial<RunLogLimits>, imageSave = 'all'): Promise<RunLogSession> {
  const extDir = getExternalFilesDir();
  const baseDirPath = (extDir ? `${stripScheme(extDir)}/run_logs` : `${stripScheme(fs().documentDirectory)}run_logs`).replace(/\/+$/, '');
  ensureDir(baseDirPath);
  // Pruning scans the whole run_logs directory; doing it in front of
  // every shutter press is per-run setup with no capture benefit.
  // Once per app process is enough (next launch prunes again).
  if (!prunedThisProcess) {
    prunedThisProcess = true;
    pruneOldRunDirs(baseDirPath);
  }

  const folderName = `${timestampFolderName()}_${sanitizeName(jobName)}`;
  const dirPath = `${baseDirPath}/${folderName}`;
  ensureDir(dirPath);
  return {
    dir: `file://${dirPath}/`,
    dirPath,
    jobName,
    files: [],
    imageSave,
    limits: {
      overlayMaxMasks: limits?.overlayMaxMasks ?? DEFAULT_RUN_LOG_LIMITS.overlayMaxMasks,
      overlayMaxRunsPerMask: limits?.overlayMaxRunsPerMask ?? DEFAULT_RUN_LOG_LIMITS.overlayMaxRunsPerMask,
      overlayMaxBlobs: limits?.overlayMaxBlobs ?? DEFAULT_RUN_LOG_LIMITS.overlayMaxBlobs,
    },
  };
}

async function saveOverlayImage(
  destPathNoScheme: string,
  info: UnitLogInfo,
  limits: RunLogLimits,
): Promise<boolean> {
  const frame = info.frame;
  if (!frame?.uri) return false;

  const srcUri = await (async () => {
    // Overlay base image goes through preprocessPreview so the domain
    // darkening (invalid region at 25% brightness, display conversion
    // only) is reflected in the log image. The frame domain is passed
    // along so it applies even when this unit carries no groups.
    // format:'png' keeps this intermediate lossless: renderOverlayImage
    // decodes it (BitmapFactory) and writes the final JPEG, so the log
    // image goes through exactly one JPEG stage instead of two
    // (2026-12-30). The PNG intermediate is deleted below once
    // renderOverlayImage has consumed it, so it does not accumulate in
    // the cache directory.
    if (info.preprocessGroups?.length || frame.domain) {
      try {
        return await preprocessPreview(
          frame.uri!,
          info.preprocessGroups ?? [],
          loadNativeModule('opencv'),
          { width: frame.width, height: frame.height },
          { domain: frame.domain, format: 'png' },
        );
      } catch (e) {
        logDebug('warn', 'storage', 'overlay_preview_failed_raw_fallback', { unit: info.unit.name, error: e });
        return frame.uri!;
      }
    }
    return frame.uri!;
  })();

  const maskRegions = (info.outputRegions ?? []).slice(0, limits.overlayMaxMasks);
  const masks = maskRegions.map((reg) => {
    const maxTriples = limits.overlayMaxRunsPerMask;
    const count = Math.min(reg.runs.length, maxTriples * 3);
    const arr = new Array<number>(count);
    for (let i = 0; i < count; i++) arr[i] = reg.runs[i];
    return { runs: arr };
  });

  const rois = (info.rois ?? []).map((r) => ({
    x: r.x,
    y: r.y,
    width: r.width,
    height: r.height,
  }));

  const rawBlobs = info.result.outputs?.blobs;
  const blobs = Array.isArray(rawBlobs)
    ? rawBlobs
        .slice(0, limits.overlayMaxBlobs)
        .filter((b: any) => b && typeof b.x === 'number' && typeof b.y === 'number')
        .map((b: any) => ({
          x: Number(b.x),
          y: Number(b.y),
          width: Math.max(1, Number(b.width ?? 1)),
          height: Math.max(1, Number(b.height ?? 1)),
        }))
    : [];

  try {
    return renderOverlayImage(srcUri, destPathNoScheme, JSON.stringify({ masks, rois, blobs }));
  } finally {
    // Delete the temporary PNG intermediate. When preprocessing was not
    // applied (or failed and fell back), srcUri is the frame itself and
    // must not be deleted; only a distinct intermediate file is ours.
    if (srcUri !== frame.uri) {
      try { deletePath(srcUri); } catch { /* cache cleanup is best-effort */ }
    }
  }
}

export async function saveUnitLog(session: RunLogSession, info: UnitLogInfo): Promise<void> {
  const prefix = `${String(info.stepIndex).padStart(4, '0')}-${sanitizeName(info.unit.name)}`;
  const ms = Math.max(0, Date.parse(info.result.finishedAt) - Date.parse(info.result.startedAt));
  const resultFile = `${prefix}_result.json`;
  const payload = {
    stepIndex: info.stepIndex,
    unitId: info.unit.id,
    unitName: info.unit.name,
    kind: info.unit.kind,
    inspectionType: info.unit.inspectionType,
    judgement: info.result.judgement,
    ms,
    startedAt: info.result.startedAt,
    finishedAt: info.result.finishedAt,
    error: info.result.error,
    rois: (info.rois ?? []).map((r) => ({
      name: r.name,
      shape: r.shape,
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
    })),
    outputs: compactOutputs(info.result.outputs as Record<string, unknown>),
    // Overlay as data (not only the baked _overlay.jpg): redrawn over
    // the captured image by the run tab / log tab. Items and region
    // runs are already capped by the engine's overlay limits.
    overlay: info.result.overlay,
    overlayFrame: info.result.overlayFrame,
    overlayTruncated: info.result.overlayTruncated,
  };
  writeTextFile(`${session.dirPath}/${resultFile}`, JSON.stringify(payload, null, 2));
  session.files.push(resultFile);

  const frame = info.frame;
  if (!frame?.uri) return;

  try {
    if (info.unit.kind === 'capture') {
      const ext = extFromUri(frame.uri);
      const imageFile = `${prefix}_image.${ext}`;
      copyFile(frame.uri, `${session.dirPath}/${imageFile}`);
      session.files.push(imageFile);
    } else if (info.unit.kind === 'preprocess') {
      const imageFile = `${prefix}_image.jpg`;
      try {
        // Domain darkening (invalid region at 25% brightness) is part of
        // the preview rendering; see preprocessPreview.
        const previewUri = await preprocessPreview(
          frame.uri,
          info.preprocessGroups ?? [],
          loadNativeModule('opencv'),
          { width: frame.width, height: frame.height },
          { domain: frame.domain },
        );
        copyFile(previewUri, `${session.dirPath}/${imageFile}`);
        session.files.push(imageFile);
      } catch (e) {
        logDebug('warn', 'storage', 'preprocess_preview_failed_raw_fallback', { unit: info.unit.name, error: e });
        const ext = extFromUri(frame.uri);
        const fallback = `${prefix}_image.${ext}`;
        copyFile(frame.uri, `${session.dirPath}/${fallback}`);
        session.files.push(fallback);
      }
    } else if (info.unit.kind === 'inspection' || info.unit.kind === 'position-correction' || info.unit.kind === 'mask-op') {
      const overlayFile = `${prefix}_overlay.jpg`;
      const saved = await saveOverlayImage(`${session.dirPath}/${overlayFile}`, info, session.limits).catch(() => false);
      if (saved) {
        session.files.push(overlayFile);
      } else {
        const ext = extFromUri(frame.uri);
        const fallback = `${prefix}_image.${ext}`;
        copyFile(frame.uri, `${session.dirPath}/${fallback}`);
        session.files.push(fallback);
      }
    }
  } catch (e) {
    logDebug('warn', 'storage', 'save_unit_log_image_failed', { unit: info.unit.name, error: e });
  }
}

export async function finalizeRunLog(session: RunLogSession, run: RunResult): Promise<string> {
  // imageSave (OK/NG/all/none): images are written per unit during the
  // run, then removed here when the final judgement does not match the
  // mode. result.json / summary stay regardless.
  if (!shouldKeepSavedImages(session.imageSave, run.judgement)) {
    const kept: string[] = [];
    for (const f of session.files) {
      if (/_image\.|_overlay\./.test(f)) {
        try { deletePath(`${session.dirPath}/${f}`); } catch { /* already gone */ }
      } else kept.push(f);
    }
    session.files = kept;
  }
  const totalMs = Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt));
  const summary = {
    runId: run.runId,
    jobId: run.jobId,
    jobName: run.jobName,
    judgement: run.judgement,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    totalMs,
    logDir: session.dirPath,
    files: session.files,
    units: run.units.map((u) => {
      const o = u.outputs as Record<string, unknown>;
      return {
        unitName: u.unitName,
        judgement: u.judgement,
        ms: Math.max(0, Date.parse(u.finishedAt) - Date.parse(u.startedAt)),
        error: u.error,
        count: o.count,
        area: o.area,
        mean: o.mean,
        score: o.score,
      };
    }),
  };
  writeTextFile(`${session.dirPath}/0000_summary.json`, JSON.stringify(summary, null, 2));
  session.files.unshift('0000_summary.json');
  return session.dirPath;
}

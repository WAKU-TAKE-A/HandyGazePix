import type { FolderEntry } from '../core/folder';
import type { Job, RunLengthRegion, RunResult, SystemDef } from '../core/types';
import { deserializeRegion, serializeRegion } from '../core/region';
import { loadNativeModule } from './nativeAdapters';
import { logDebug } from './logger';
import { parseDefinitions } from '../core/definitions';

// expo-file-system/legacy and expo-sqlite are required lazily on first use,
// not at app startup.
let fsCache: any = null;
function fs(): any {
  if (!fsCache) fsCache = require('expo-file-system/legacy');
  return fsCache;
}

const root = () => `${fs().documentDirectory}vision-inspection/`;

async function ensure() {
  await fs()
    .makeDirectoryAsync(root(), { intermediates: true })
    .catch(() => {});
}

export async function saveDefinitions(system: SystemDef, jobs: Job[]) {
  await ensure();
  await fs().writeAsStringAsync(`${root()}definitions.json`, JSON.stringify({ version: 1, system, jobs }, null, 2));
}

export type LoadDefinitionsResult =
  | { status: 'ok'; system: SystemDef; jobs: Job[] }
  | { status: 'missing' }
  | { status: 'corrupt'; error: string; backupUri?: string };

/** Load definitions without ever conflating "no file yet" (first
 * launch, defaults may be saved) with "file exists but is broken"
 * (must not be overwritten with defaults: the caller stops saving
 * and shows the error). A corrupt file is copied aside first so the
 * original bytes survive whatever the user does next. */
export async function loadDefinitions(): Promise<LoadDefinitionsResult> {
  const uri = `${root()}definitions.json`;
  let text: string;
  try {
    text = await fs().readAsStringAsync(uri);
  } catch (e) {
    if (String((e as Error)?.message ?? e).includes('ENOENT')) {
      logDebug('info', 'storage', 'definitions_not_found_first_launch');
      return { status: 'missing' };
    }
    const error = `定義ファイルを読み込めませんでした: ${String((e as Error)?.message ?? e)}`;
    logDebug('error', 'storage', 'load_definitions_failed', { error });
    return { status: 'corrupt', error };
  }
  const parsed = parseDefinitions(text);
  if (parsed.status === 'ok') return parsed;
  let backupUri: string | undefined;
  try {
    backupUri = `${root()}definitions.corrupt-${Date.now()}.json`;
    await fs().copyAsync({ from: uri, to: backupUri });
  } catch {
    backupUri = undefined;
  }
  logDebug('error', 'storage', 'definitions_corrupt', { error: parsed.error, backupUri: backupUri ?? null });
  return { status: 'corrupt', error: parsed.error, backupUri };
}

let dbPromise: Promise<any> | null = null;
async function db(): Promise<any> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const SQLite = loadNativeModule('sqlite');
      if (!SQLite) throw new Error('expo-sqliteを読み込めませんでした');
      const d = await SQLite.openDatabaseAsync('vision-inspection.db');
      await d.execAsync(
        `CREATE TABLE IF NOT EXISTS runs(run_id TEXT PRIMARY KEY,job_id TEXT,job_name TEXT,judgement TEXT,started_at TEXT,finished_at TEXT,simulation INTEGER,json TEXT);CREATE TABLE IF NOT EXISTS outputs(run_id TEXT,unit_name TEXT,output_name TEXT,value TEXT);CREATE TABLE IF NOT EXISTS details(run_id TEXT,unit_name TEXT,output_name TEXT,json TEXT);CREATE INDEX IF NOT EXISTS idx_runs_job_started ON runs(job_id,started_at);CREATE TABLE IF NOT EXISTS consumed(source_id TEXT,path TEXT,size INTEGER,modified INTEGER,PRIMARY KEY(source_id,path,size,modified));CREATE TABLE IF NOT EXISTS variables(name TEXT PRIMARY KEY,json TEXT,updated_at TEXT);`,
      );
      logDebug('info', 'storage', 'sqlite_open_ok');
      return d;
    })();
  }
  return dbPromise;
}

export async function saveRun(run: RunResult) {
  const d = await db();
  await d.runAsync(
    'INSERT OR REPLACE INTO runs VALUES(?,?,?,?,?,?,?,?)',
    run.runId,
    run.jobId,
    run.jobName,
    run.judgement,
    run.startedAt,
    run.finishedAt,
    run.simulation ? 1 : 0,
    JSON.stringify(run),
  );
}

export async function loadRuns(): Promise<RunResult[]> {
  try {
    const d = await db();
    const rows = await d.getAllAsync('SELECT json FROM runs ORDER BY started_at DESC LIMIT 10000');
    return rows.map((r: any) => JSON.parse(r.json));
  } catch (e) {
    logDebug('warn', 'storage', 'load_runs_failed', { error: e });
    return [];
  }
}

export async function writeTextFile(name: string, content: string) {
  await ensure();
  const uri = `${root()}${name}`;
  await fs().writeAsStringAsync(uri, content);
  return uri;
}

/** Let the user pick a folder (SAF) and write the file there so it is
 * visible outside the app-private directory. Returns the SAF uri, or
 * null when the user cancels. */
/** Folder selection dialog (Android SAF). Returns the granted directory
 * URI, or null when the user cancels / SAF is unavailable. */
export async function pickDirectoryUri(): Promise<string | null> {
  const saf = fs().StorageAccessFramework;
  if (!saf?.requestDirectoryPermissionsAsync) return null;
  const perm = await saf.requestDirectoryPermissionsAsync();
  if (!perm.granted) return null;
  logDebug('info', 'storage', 'pick_directory', { uri: perm.directoryUri });
  return perm.directoryUri;
}

export async function exportTextFile(name: string, content: string, mimeType = 'text/plain'): Promise<string | null> {
  const saf = fs().StorageAccessFramework;
  if (!saf?.requestDirectoryPermissionsAsync) return null;
  const perm = await saf.requestDirectoryPermissionsAsync();
  if (!perm.granted) return null;
  const uri = await saf.createFileAsync(perm.directoryUri, name, mimeType);
  await fs().writeAsStringAsync(uri, content);
  logDebug('info', 'storage', 'export_file', { name, uri });
  return uri;
}

/** Copy an image into app storage so a master image survives cache cleanup. */
export async function copyToMasterStorage(uri: string, id: string): Promise<string> {
  await ensure();
  const dir = `${root()}masters/`;
  await fs().makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
  const ext = uri.split('.').pop()?.split('?')[0]?.slice(0, 5) || 'jpg';
  const dest = `${dir}${id}.${ext}`;
  await fs().copyAsync({ from: uri, to: dest });
  return dest;
}

export async function clearRuns(jobId?: string) {
  const d = await db();
  if (jobId) {
    await d.runAsync('DELETE FROM outputs WHERE run_id IN (SELECT run_id FROM runs WHERE job_id=?)', jobId);
    await d.runAsync('DELETE FROM details WHERE run_id IN (SELECT run_id FROM runs WHERE job_id=?)', jobId);
    await d.runAsync('DELETE FROM runs WHERE job_id=?', jobId);
  } else {
    await d.runAsync('DELETE FROM outputs'); await d.runAsync('DELETE FROM details'); await d.runAsync('DELETE FROM runs');
  }
}

export async function runStats(jobId: string) {
  const d = await db();
  const rows = await d.getAllAsync('SELECT judgement, COUNT(*) AS n FROM runs WHERE job_id=? GROUP BY judgement', jobId);
  const by: Record<string, number> = {};
  for (const r of rows) by[r.judgement] = r.n;
  return { total: Object.values(by).reduce((a, b) => a + b, 0), ok: by.OK ?? 0, ng: by.NG ?? 0, busy: by.BUSY ?? 0 };
}
// Card display must not carry full output arrays: a blob run with thousands
// of components stores thousands of areas/RetRoi descriptors per unit, and
// parsing/rendering 10 such runs froze the log tab (2026-12-22). Full data
// stays in the DB for CSV export (allRunsForJob).
function summarizeForCard(run: RunResult): RunResult {
  const trim = (v: any): any => {
    if (Array.isArray(v)) return v.length > 20 ? [...v.slice(0, 20).map(trim), `…他${v.length - 20}件`] : v.map(trim);
    if (v && typeof v === 'object') {
      const out: any = {};
      for (const [k, x] of Object.entries(v)) out[k] = trim(x);
      return out;
    }
    return v;
  };
  // Overlay items are kept (capped) so the log tab can redraw them;
  // region runs are already capped at creation time. Old logs have
  // no overlay field and display as text only.
  return {
    ...run,
    units: run.units.map(u => ({
      ...u,
      outputs: trim(u.outputs),
      overlay: u.overlay ? u.overlay.slice(0, 500) : undefined,
    })),
  };
}
export async function latestRuns(jobId: string, filter: 'ALL'|'OK'|'NG', limit = 10): Promise<RunResult[]> {
  const d = await db();
  const rows = filter === 'ALL'
    ? await d.getAllAsync('SELECT json FROM runs WHERE job_id=? ORDER BY started_at DESC LIMIT ?', jobId, limit)
    : await d.getAllAsync('SELECT json FROM runs WHERE job_id=? AND judgement=? ORDER BY started_at DESC LIMIT ?', jobId, filter, limit);
  return rows.map((r: any) => summarizeForCard(JSON.parse(r.json)));
}
export async function allRunsForJob(jobId: string): Promise<RunResult[]> {
  const d = await db();
  const rows = await d.getAllAsync('SELECT json FROM runs WHERE job_id=? ORDER BY started_at ASC', jobId);
  return rows.map((r: any) => JSON.parse(r.json));
}

// Folder-source consumed records. Identity is (path, size, modified) per
// core/folder.ts: a replaced file at the same path is a new entry.
export async function loadConsumed(sourceId: string): Promise<FolderEntry[]> {
  const d = await db();
  const rows = await d.getAllAsync('SELECT path,size,modified FROM consumed WHERE source_id=?', sourceId);
  return rows.map((r: any) => ({ path: String(r.path), size: Number(r.size), modified: Number(r.modified) }));
}

export async function markConsumed(sourceId: string, entry: FolderEntry): Promise<void> {
  const d = await db();
  await d.runAsync(
    'INSERT OR IGNORE INTO consumed(source_id,path,size,modified) VALUES(?,?,?,?)',
    sourceId,
    entry.path,
    entry.size,
    entry.modified,
  );
}

export async function resetConsumed(sourceId: string): Promise<void> {
  const d = await db();
  await d.runAsync('DELETE FROM consumed WHERE source_id=?', sourceId);
  logDebug('info', 'storage', 'consumed_reset', { sourceId });
}

// Produced run-length regions (RetRoi[i]) are saved as binary files under
// regions/<runId>/; output JSON carries only the returned file reference.
// Retention is undecided (判断待ち): files accumulate per run for now.
function bytesToBase64(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
    out += chars[a >> 2] + chars[((a & 3) << 4) | (b >> 4)] +
      (i + 1 < bytes.length ? chars[((b & 15) << 2) | (c >> 6)] : '=') +
      (i + 2 < bytes.length ? chars[c & 63] : '=');
  }
  return out;
}
function base64ToBytes(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const rev = new Map([...chars].map((c, i) => [c, i]));
  const clean = b64.replace(/=+$/, '');
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let acc = 0, bits = 0, pos = 0;
  for (const c of clean) {
    acc = (acc << 6) | (rev.get(c) ?? 0);
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes[pos++] = (acc >> bits) & 0xff; }
  }
  return bytes;
}
const safeName = (name: string) => name.replace(/[^A-Za-z0-9_\u3040-\u30ff\u3400-\u9fff-]/g, '_');

// Directory creation is once per run, not once per region file:
// thousands of components would otherwise mean thousands of mkdir calls
// and thousands of debug-log lines per run.
const regionDirReady = new Map<string, Promise<string>>();
function regionDir(runId: string): Promise<string> {
  const key = safeName(runId || 'run');
  let ready = regionDirReady.get(key);
  if (!ready) {
    ready = (async () => {
      await ensure();
      const dir = `${root()}regions/${key}/`;
      await fs().makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
      return dir;
    })();
    regionDirReady.set(key, ready);
  }
  return ready;
}

async function writeRegionFile(dir: string, blockName: string, index: number, region: RunLengthRegion): Promise<string> {
  const uri = `${dir}${safeName(blockName)}-RetRoi${index}.hgr`;
  await fs().writeAsStringAsync(uri, bytesToBase64(serializeRegion(region)), {
    encoding: fs().EncodingType.Base64,
  });
  return uri;
}

export async function saveRegionFile(info: {
  runId: string; jobName: string; blockName: string; index: number; region: RunLengthRegion;
}): Promise<string> {
  const dir = await regionDir(info.runId);
  return writeRegionFile(dir, info.blockName, info.index, info.region);
}

/** Save every produced region of one block: directory once, writes with
 * bounded parallelism (8), one summary log line. Returns file
 * references in index order; one file per RetRoi[i], as before. */
export async function saveRegionFiles(info: {
  runId: string; jobName: string; blockName: string; regions: RunLengthRegion[];
}): Promise<string[]> {
  const dir = await regionDir(info.runId);
  const files: string[] = new Array(info.regions.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(8, info.regions.length) }, async () => {
    while (next < info.regions.length) {
      const i = next++;
      files[i] = await writeRegionFile(dir, info.blockName, i, info.regions[i]);
    }
  });
  await Promise.all(workers);
  logDebug('info', 'storage', 'regions_saved', { block: info.blockName, count: info.regions.length, dir });
  return files;
}

export async function loadRegionFile(file: string): Promise<RunLengthRegion> {
  const b64 = await fs().readAsStringAsync(file, { encoding: 'base64' });
  return deserializeRegion(base64ToBytes(b64));
}

// Persistent variables (persist:true). Values survive app restarts in
// SQLite; a run starts from the saved value instead of the definition's
// initial, and a non-simulation run writes the final values back.
// Simulation runs expand the saved value but never write back.
export async function loadPersistentVariables(): Promise<Record<string, unknown>> {
  try {
    const d = await db();
    const rows = await d.getAllAsync('SELECT name,json FROM variables');
    const out: Record<string, unknown> = {};
    for (const r of rows) {
      try { out[String(r.name)] = JSON.parse(r.json); } catch { /* skip corrupt row */ }
    }
    return out;
  } catch (e) {
    logDebug('warn', 'storage', 'load_variables_failed', { error: e });
    return {};
  }
}

export async function savePersistentVariables(values: Record<string, unknown>): Promise<void> {
  const entries = Object.entries(values);
  if (!entries.length) return;
  const d = await db();
  const now = new Date().toISOString();
  for (const [name, value] of entries) {
    await d.runAsync(
      'INSERT OR REPLACE INTO variables VALUES(?,?,?)',
      name, JSON.stringify(value), now,
    );
  }
  logDebug('info', 'storage', 'variables_saved', { names: entries.map(([n]) => n) });
}

/** Model files (template source image / cropped template / picked model
 * file) live under models/, named by model id + role, so they survive
 * cache cleanup and are never confused with master images. */
function modelExt(uri: string): string {
  const m = uri.split('?')[0].match(/\.([A-Za-z0-9]{1,5})$/);
  return m ? m[1].toLowerCase() : 'jpg';
}

export async function modelStorageUri(id: string, role: 'source' | 'template' | 'file', ext: string): Promise<string> {
  await ensure();
  const dir = `${root()}models/`;
  await fs().makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
  return `${dir}${safeName(id)}-${role}.${ext.replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'jpg'}`;
}

/** Copy into model storage. Copying onto itself (re-editing a kept
 * source image) is a no-op returning the same uri. */
export async function copyToModelStorage(uri: string, id: string, role: 'source' | 'template' | 'file'): Promise<string> {
  const dest = await modelStorageUri(id, role, modelExt(uri));
  if (uri !== dest) await fs().copyAsync({ from: uri, to: dest });
  return dest;
}

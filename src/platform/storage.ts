import type { FolderEntry } from '../core/folder';
import type { Job, RunResult, SystemDef } from '../core/types';
import { loadNativeModule } from './nativeAdapters';
import { logDebug } from './logger';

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

export async function loadDefinitions(): Promise<{ system: SystemDef; jobs: Job[] } | null> {
  try {
    const s = await fs().readAsStringAsync(`${root()}definitions.json`);
    return JSON.parse(s);
  } catch (e) {
    // First launch has no definitions file yet; that is normal, not a warning.
    if (String((e as Error)?.message ?? e).includes('ENOENT')) logDebug('info', 'storage', 'definitions_not_found_first_launch');
    else logDebug('warn', 'storage', 'load_definitions_failed', { error: e });
    return null;
  }
}

let dbPromise: Promise<any> | null = null;
async function db(): Promise<any> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const SQLite = loadNativeModule('sqlite');
      if (!SQLite) throw new Error('expo-sqliteを読み込めませんでした');
      const d = await SQLite.openDatabaseAsync('vision-inspection.db');
      await d.execAsync(
        `CREATE TABLE IF NOT EXISTS runs(run_id TEXT PRIMARY KEY,job_id TEXT,job_name TEXT,judgement TEXT,started_at TEXT,finished_at TEXT,simulation INTEGER,json TEXT);CREATE TABLE IF NOT EXISTS outputs(run_id TEXT,unit_name TEXT,output_name TEXT,value TEXT);CREATE TABLE IF NOT EXISTS details(run_id TEXT,unit_name TEXT,output_name TEXT,json TEXT);CREATE INDEX IF NOT EXISTS idx_runs_job_started ON runs(job_id,started_at);CREATE TABLE IF NOT EXISTS consumed(source_id TEXT,path TEXT,size INTEGER,modified INTEGER,PRIMARY KEY(source_id,path,size,modified));`,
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
export async function latestRuns(jobId: string, filter: 'ALL'|'OK'|'NG', limit = 10): Promise<RunResult[]> {
  const d = await db();
  const rows = filter === 'ALL'
    ? await d.getAllAsync('SELECT json FROM runs WHERE job_id=? ORDER BY started_at DESC LIMIT ?', jobId, limit)
    : await d.getAllAsync('SELECT json FROM runs WHERE job_id=? AND judgement=? ORDER BY started_at DESC LIMIT ?', jobId, filter, limit);
  return rows.map((r: any) => JSON.parse(r.json));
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

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { uid } from './defaults';
import { formatLocalIso } from './debugLog';

// Schema migration rule (推測実装・判断待ち):
// - v1 -> v2: preprocess unified into preprocess blocks (inspection-side
//   preprocess moved to a new block), capture-condition preprocess removed,
//   image sources gained snapshot/auth/folder fields (all optional).
//   Migration is one-way and applied on load/import by migrateLegacyNames /
//   migrateInlineRois in defaults.ts (inline unit.rois -> system ROIs +
//   roiRefs, gROI001 -> ROI001); unknown future versions are rejected.
// - Exports always write the current version. Credentials are never
//   exported: only credentialRef (a SecureStore key name) travels.
export const SCHEMA_VERSION = 2;

export interface ExportPackage {
  format: 'handygazepix';
  schemaVersion: number;
  kind: 'job' | 'units' | 'system' | 'bundle';
  exportedAt?: string;
  payload: unknown;
  assets?: Record<string, string>;
  // Legacy fields from pre-schema exports; read-only compatibility.
  version?: number;
}

export function makePackage(kind: ExportPackage['kind'], payload: unknown, assets?: Record<string, string>): ExportPackage {
  return { format: 'handygazepix', schemaVersion: SCHEMA_VERSION, kind, exportedAt: formatLocalIso(new Date()), payload, assets };
}

export function exportPackage(pkg: ExportPackage): Uint8Array {
  const clean = JSON.parse(
    JSON.stringify(pkg, (k, v) => (k !== 'credentialRef' && k !== 'usernameRef' && /password|credential|token/i.test(k) ? undefined : v)),
  );
  if (!pkg.assets || Object.keys(pkg.assets).length === 0) return strToU8(JSON.stringify(clean, null, 2));
  const files: Record<string, Uint8Array> = {
    'manifest.json': strToU8(JSON.stringify({ ...clean, assets: undefined }, null, 2)),
  };
  for (const [name, data] of Object.entries(pkg.assets)) files[`assets/${name}`] = strToU8(data);
  return zipSync(files);
}

export function importPackage(bytes: Uint8Array): ExportPackage {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const files = unzipSync(bytes);
    const manifest = JSON.parse(strFromU8(files['manifest.json']));
    const assets: Record<string, string> = {};
    for (const [name, data] of Object.entries(files)) {
      if (name.startsWith('assets/')) assets[name.slice(7)] = strFromU8(data);
    }
    return { ...manifest, assets };
  }
  return JSON.parse(strFromU8(bytes));
}

// Reassign every id in an imported payload and rewrite references to those
// ids (captureUnitId, sourceId, params.jobId) so the imported copy is
// independent from the original. Name references are left untouched.
export function reassignIds<T>(value: T): T {
  const map = new Map<string, string>();
  const collect = (v: any): void => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        if (k === 'id' && typeof val === 'string' && !map.has(val)) map.set(val, uid('imported'));
        collect(val);
      }
    }
  };
  collect(value);
  const walk = (v: any): any => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o: any = {};
      for (const [k, val] of Object.entries(v)) {
        if ((k === 'id' || k === 'captureUnitId' || k === 'sourceId' || k === 'jobId') && typeof val === 'string' && map.has(val)) {
          o[k] = map.get(val);
        } else o[k] = walk(val);
      }
      return o;
    }
    return v;
  };
  return walk(value);
}

// Give an imported job a non-colliding name ("外観検査", "外観検査_2", ...).
export function uniqueJobName(name: string, existing: string[]): string {
  if (!existing.includes(name)) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name}_${i}`;
    if (!existing.includes(candidate)) return candidate;
  }
}

// Append imported units to a job, renaming on name collision with the
// existing units (and within the appended set) and rewriting references
// to renamed units: structured reference fields and expression
// identifiers (judgementExpression / switch conditions / repeat until /
// arithmetic right-hand sides). Used by both the GUI import and the
// ADB bridge so neither path can create duplicate unit names.
export function appendUnits<T extends { name: string; units: any[] }>(job: T, appended: any[]): { job: T; units: any[]; renameMap: Map<string, string> } {
  const existingNames = new Set<string>();
  const collectNames = (units: any[]) => {
    for (const u of units ?? []) {
      existingNames.add(u.name);
      for (const c of u.cases ?? []) collectNames(c.units);
      collectNames(u.body ?? []);
    }
  };
  collectNames(job.units);
  const renameMap = new Map<string, string>();
  const dedup = (units: any[]): any[] => (units ?? []).map((u) => {
    let name = u.name;
    if (existingNames.has(name)) {
      let n = 2;
      while (existingNames.has(`${u.name}_${n}`)) n++;
      name = `${u.name}_${n}`;
      if (!renameMap.has(u.name)) renameMap.set(u.name, name);
    }
    existingNames.add(name);
    return { ...u, name, body: u.body ? dedup(u.body) : u.body, cases: u.cases?.map((c: any) => ({ ...c, units: dedup(c.units) })) };
  });
  const renamed = (ref: unknown) => (typeof ref === 'string' && renameMap.has(ref) ? renameMap.get(ref) : ref);
  const fixExpr = (expr: unknown): unknown => {
    if (typeof expr !== 'string' || renameMap.size === 0) return expr;
    // Rewrite identifier chains outside string literals.
    return expr.split(/("[^"]*"|'[^']*')/).map((part, i) => {
      if (i % 2 === 1) return part;
      return part.replace(/[A-Za-z_ぁ-んァ-ヶ一-龯々ー][\wぁ-んァ-ヶ一-龯々ー]*/g, (id) => renameMap.get(id) ?? id);
    }).join('');
  };
  const fixRefs = (units: any[]): any[] => (units ?? []).map((u) => ({
    ...u,
    captureBlockName: renamed(u.captureBlockName),
    roiBlockName: renamed(u.roiBlockName),
    maskInput1: renamed(u.maskInput1),
    maskInput2: renamed(u.maskInput2),
    targetBlockNames: u.targetBlockNames?.map((n: string) => renamed(n)),
    judgementExpression: fixExpr(u.judgementExpression),
    params: u.params ? {
      ...u.params,
      ...(typeof u.params.until === 'string' ? { until: fixExpr(u.params.until) } : {}),
      ...(typeof u.params.expression === 'string' ? { expression: fixExpr(u.params.expression) } : {}),
    } : u.params,
    body: u.body ? fixRefs(u.body) : u.body,
    cases: u.cases?.map((c: any) => ({ ...c, condition: fixExpr(c.condition), transitions: c.transitions?.map((t: any) => ({ ...t, condition: fixExpr(t.condition) })), units: fixRefs(c.units) })),
  }));
  const units = fixRefs(dedup(appended));
  return { job: { ...job, units: [...job.units, ...units] }, units, renameMap };
}

// --- System definition merge with per-definition overwrite choice ---
// Importing a system (or bundle) no longer silently replaces every
// definition: definitions that exist only in the incoming system are
// added, definitions only in the current system are kept, and name
// collisions are overwritten only when the user checks them.
export const SYSTEM_COLLECTIONS = [
  { key: 'sources', label: '画像ソース' },
  { key: 'captureUnits', label: '撮像条件' },
  { key: 'rois', label: 'ROI' },
  { key: 'preprocessDefs', label: '前処理定義' },
  { key: 'models', label: 'モデル' },
  { key: 'masterImages', label: 'マスター画像' },
  { key: 'variables', label: 'システム変数' },
] as const;

export interface SystemCollision { key: string; label: string }

export function findSystemCollisions(current: any, incoming: any): SystemCollision[] {
  const out: SystemCollision[] = [];
  for (const { key, label } of SYSTEM_COLLECTIONS) {
    const currentNames = new Set((current?.[key] ?? []).map((d: any) => d.name));
    for (const def of incoming?.[key] ?? []) {
      if (currentNames.has(def.name)) out.push({ key: `${key}:${def.name}`, label: `${label}「${def.name}」` });
    }
  }
  return out;
}

export function mergeSystemDefinitions(current: any, incoming: any, overwrite: Set<string>): any {
  const merged: any = { ...current };
  for (const { key } of SYSTEM_COLLECTIONS) {
    const result = [...(current?.[key] ?? [])];
    for (const def of incoming?.[key] ?? []) {
      const index = result.findIndex((d: any) => d.name === def.name);
      if (index < 0) result.push(def);
      else if (overwrite.has(`${key}:${def.name}`)) result[index] = def;
    }
    merged[key] = result;
  }
  return merged;
}

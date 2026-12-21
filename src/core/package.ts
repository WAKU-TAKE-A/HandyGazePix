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
  kind: 'job' | 'units' | 'system';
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

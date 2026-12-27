import type { FlowUnit, Job, ModelDef, ModelKind, Roi, SystemDef, TemplateRect, TemplateSource } from './types';
import { MODEL_PARAM_DEFS } from './unitCatalog';

// System-level model definitions (2026-12-24 user decision). Matching
// templates and ONNX models used to be raw URIs in block params
// (templateUri / modelUri); they are now system definitions referenced
// by name (unit.modelName), like ROI / preprocess definitions. Model
// params hold only what generates the model; search/judgement params
// stay on the block. Legacy URIs migrate on load/import, never silently.

export const MODEL_KINDS: ModelKind[] = ['shape-template', 'ncc-template', 'orb-template', 'onnx'];

/** Model kind a block needs, or null when the block uses no model.
 * Position correction depends on its method. */
export function requiredModelKind(unit: Pick<FlowUnit, 'kind' | 'inspectionType' | 'params'>): ModelKind | null {
  if (unit.kind === 'inspection') {
    switch (unit.inspectionType) {
      case 'shape-matching': return 'shape-template';
      case 'matching-ncc': return 'ncc-template';
      case 'feature-matching': return 'orb-template';
      case 'onnx-detection':
      case 'onnx-classification':
      case 'onnx-segmentation': return 'onnx';
      default: return null;
    }
  }
  if (unit.kind === 'position-correction') {
    const method = String(unit.params?.method ?? 'orb');
    return method === 'ncc' ? 'ncc-template' : method === 'shape' ? 'shape-template' : 'orb-template';
  }
  return null;
}

/** Param keys that belong to the model definition for a kind. */
export function modelParamKeys(kind: ModelKind): string[] {
  return (MODEL_PARAM_DEFS[kind] ?? []).map((d) => d.key);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** Cache key for derived model data (shape gradient features, ORB
 * descriptors, ONNX session): a hash of kind + file + model params.
 * The name is deliberately excluded so renaming a model keeps the
 * cache; changing the file or any generation param changes the key.
 * The native side additionally keys on the file size/mtime, so a
 * replaced file at the same path invalidates there too. */
export function modelCacheKey(model: Pick<ModelDef, 'kind' | 'file' | 'params'>): string {
  const text = stableStringify({ kind: model.kind, file: model.file, params: model.params ?? {} });
  // FNV-1a 32-bit, twice with different seeds for a 64-bit-ish key.
  const hash = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return `model-${hash(0x811c9dc5)}${hash(0x01000193)}`;
}

/** Native shape-match options from block + model params.
 * scoreThreshold is deliberately 0: the native default (0.7) was a
 * hidden second judgement -- a match below 0.7 came back as an
 * error / not-found even when the block judgement allowed it, and
 * the actual best score was lost. Judgement lives in exactly one
 * place, the block's judgement list / expression (the template
 * block starts at score >= 0.7), so the native side always returns
 * its best candidate and its score. */
export function shapeMatchOptions(params: Record<string, unknown> | undefined) {
  const p = params ?? {};
  return {
    cacheKey: typeof p.__modelCacheKey === 'string' ? p.__modelCacheKey : undefined,
    angleStartDeg: Number(p.angleStartDeg ?? -30),
    angleEndDeg: Number(p.angleEndDeg ?? 30),
    angleStepDeg: Number(p.angleStepDeg ?? 2),
    scaleMin: Number(p.scaleMin ?? 0.9),
    scaleMax: Number(p.scaleMax ?? 1.1),
    scaleStep: Number(p.scaleStep ?? 0.1),
    gradientThreshold: Number(p.gradientThreshold ?? 30),
    maxFeatures: Number(p.maxFeatures ?? 300),
    scoreThreshold: 0,
  };
}

export interface ModelConversion { jobName: string; unitName: string; modelName: string; kind: ModelKind; }

const KIND_NAME_BASE: Record<ModelKind, string> = {
  'shape-template': '形状テンプレート',
  'ncc-template': 'NCCテンプレート',
  'orb-template': 'ORBテンプレート',
  'onnx': 'ONNXモデル',
};

/** Legacy params.templateUri / params.modelUri -> system model
 * definition + unit.modelName. Model-generation params found on the
 * block (gradientThreshold, maxFeatures, ONNX contract/input size/
 * normalization/labels) move to the model definition. Identical
 * kind+file+params reuse one definition. Empty URIs are dropped
 * (the block then has no model and validation reports it).
 * Recursive: switch cases and repeat bodies included. Inputs are not
 * mutated, so import can prepare a candidate and cancel. */
export function migrateModelUris(system: SystemDef, jobs: Job[]): { system: SystemDef; jobs: Job[]; converted: ModelConversion[] } {
  const models: ModelDef[] = (system.models ?? []).map((m) => ({ ...m, params: { ...(m.params ?? {}) } }));
  const converted: ModelConversion[] = [];
  const bySignature = new Map<string, ModelDef>();
  for (const m of models) bySignature.set(stableStringify({ kind: m.kind, file: m.file, params: m.params }), m);
  const freeName = (kind: ModelKind) => {
    const taken = new Set(models.map((m) => m.name));
    let n = 1;
    while (taken.has(`${KIND_NAME_BASE[kind]}${String(n).padStart(3, '0')}`)) n++;
    return `${KIND_NAME_BASE[kind]}${String(n).padStart(3, '0')}`;
  };
  const ensureModel = (kind: ModelKind, file: string, params: Record<string, number | string | boolean>): ModelDef => {
    const signature = stableStringify({ kind, file, params });
    const existing = bySignature.get(signature);
    if (existing) return existing;
    const model: ModelDef = { id: `model-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`, name: freeName(kind), kind, file, params };
    models.push(model);
    bySignature.set(signature, model);
    return model;
  };
  const walk = (units: any[], jobName: string): any[] => units.map((u0) => {
    const u: any = { ...u0 };
    if (u.body) u.body = walk(u.body, jobName);
    if (u.cases) u.cases = u.cases.map((c: any) => ({ ...c, units: walk(c.units ?? [], jobName) }));
    const kind = requiredModelKind(u);
    if (kind && u.params && typeof u.params === 'object') {
      const params = { ...u.params };
      const uriKey = kind === 'onnx' ? 'modelUri' : 'templateUri';
      const uri = typeof params[uriKey] === 'string' ? params[uriKey].trim() : '';
      if (uriKey in params) delete params[uriKey];
      // Model-generation params on the block move to the definition
      // when a legacy URI is converted; without a URI they stay put
      // and the validator flags them as legacy keys.
      if (uri && !u.modelName) {
        const modelParams: Record<string, number | string | boolean> = {};
        for (const key of modelParamKeys(kind)) {
          if (params[key] !== undefined) {
            modelParams[key] = params[key];
            delete params[key];
          }
        }
        // ONNX classification used a 224 default input size on the
        // block; keep that when the legacy job relied on the default.
        if (kind === 'onnx' && u.inspectionType === 'onnx-classification') {
          if (modelParams.inputWidth === undefined) modelParams.inputWidth = 224;
          if (modelParams.inputHeight === undefined) modelParams.inputHeight = 224;
          if (modelParams.contract === undefined) modelParams.contract = 'generic';
        }
        if (kind === 'onnx' && u.inspectionType === 'onnx-segmentation' && modelParams.contract === undefined) {
          modelParams.contract = 'rf-detr-seg';
        }
        const model = ensureModel(kind, uri, modelParams);
        u.modelName = model.name;
        converted.push({ jobName, unitName: u.name, modelName: model.name, kind });
      }
      u.params = params;
    }
    return u;
  });
  return {
    system: { ...system, models },
    jobs: jobs.map((job) => ({ ...job, units: walk(job.units as any[], job.name) })),
    converted,
  };
}

/** Resolve a block's model reference against the system definitions.
 * Returns the model, or an error message (never a silent fallback). */
export function resolveModel(system: SystemDef, unit: FlowUnit): { model: ModelDef } | { error: string } {
  const kind = requiredModelKind(unit);
  if (!kind) return { error: `ブロック「${unit.name}」はモデルを使いません` };
  if (!unit.modelName) return { error: `ブロック「${unit.name}」にモデル（modelName）が未設定です。モデルタブで定義して選択してください` };
  const model = (system.models ?? []).find((m) => m.name === unit.modelName);
  if (!model) return { error: `モデル「${unit.modelName}」がシステムにありません` };
  if (model.kind !== kind) {
    return { error: `モデル「${unit.modelName}」の種別（${model.kind}）がブロック「${unit.name}」に必要な種別（${kind}）と一致しません` };
  }
  if (!model.file) return { error: `モデル「${unit.modelName}」にファイルが未設定です` };
  return { model };
}

/** Internal runtime form: model params + file injected into the unit
 * copy handed to the native inspectors (templateUri / modelUri and
 * the model-generation params). Setting JSON never carries these;
 * the block keeps only modelName plus its search/judgement params. */
export function withResolvedModel(unit: FlowUnit, model: ModelDef): FlowUnit {
  const uriKey = model.kind === 'onnx' ? 'modelUri' : 'templateUri';
  return {
    ...unit,
    params: {
      ...(model.params ?? {}),
      ...(unit.params ?? {}),
      [uriKey]: model.file,
      __modelCacheKey: modelCacheKey(model),
    },
  };
}

// --- Template creation from an image + range (2026-12-24) ---
// A template model is made by importing an image (file or capture) and
// setting a rectangular range on it with the ROI editor's drawing
// operation. The range and the kept source image live on the model
// definition (templateSource); nothing is registered as a system ROI
// or a master image. Confirming crops the range natively into
// ModelDef.file. ONNX models have no range (file selection only).


export const TEMPLATE_KINDS: ModelKind[] = ['shape-template', 'ncc-template', 'orb-template'];
export function isTemplateKind(kind: ModelKind): boolean {
  return TEMPLATE_KINDS.includes(kind);
}

/** Smallest template side, image px. Matches the ROI editor's minimum
 * drawn size; below this a template carries no usable pattern. */
export const TEMPLATE_MIN_SIZE = 4;

/** Normalize a drawn range to the integer pixel rectangle that will be
 * cropped: clamp into the image, floor the origin, ceil the far edge
 * (the crop covers every pixel the drawn range touches). Throws with a
 * reason instead of silently producing an empty/tiny template. */
export function normalizeTemplateRect(
  rect: { x: number; y: number; width: number; height: number },
  imageWidth: number,
  imageHeight: number,
): TemplateRect {
  if (![rect.x, rect.y, rect.width, rect.height, imageWidth, imageHeight].every(Number.isFinite)) {
    throw new Error('テンプレート範囲に数値でない値があります');
  }
  if (!(imageWidth > 0) || !(imageHeight > 0)) {
    throw new Error(`元画像サイズが不正です（${imageWidth}×${imageHeight}）`);
  }
  const x0 = Math.max(0, Math.floor(Math.min(rect.x, rect.x + rect.width)));
  const y0 = Math.max(0, Math.floor(Math.min(rect.y, rect.y + rect.height)));
  const x1 = Math.min(imageWidth, Math.ceil(Math.max(rect.x, rect.x + rect.width)));
  const y1 = Math.min(imageHeight, Math.ceil(Math.max(rect.y, rect.y + rect.height)));
  const width = x1 - x0;
  const height = y1 - y0;
  if (width < TEMPLATE_MIN_SIZE || height < TEMPLATE_MIN_SIZE) {
    throw new Error(`テンプレート範囲が小さすぎます（${width}×${height}px、最小${TEMPLATE_MIN_SIZE}×${TEMPLATE_MIN_SIZE}px）。範囲を大きく描いてください`);
  }
  return { x: x0, y: y0, width, height };
}

/** The range editor works on one rect Roi (same drawing operation as a
 * system ROI); this converts it to the stored template rectangle.
 * Non-rect shapes are rejected explicitly, never approximated. */
export function templateRectFromRoi(roi: Roi, imageWidth: number, imageHeight: number): TemplateRect {
  if (roi.shape !== 'rect') {
    throw new Error(`テンプレート範囲は矩形のみです（${roi.shape}は使えません）。角度探索はブロック側の探索パラメータで行います`);
  }
  return normalizeTemplateRect(roi, imageWidth, imageHeight);
}

/** Initial editor rect for re-editing a kept template source. The Roi
 * is a transient editor value only; it is never saved as a system ROI. */
export function roiFromTemplateRect(rect: TemplateRect, name: string): Roi {
  return {
    id: 'template-range', name, shape: 'rect',
    x: rect.x, y: rect.y, width: rect.width, height: rect.height,
    maskMode: 'inside',
  };
}

/** Model definition after a confirmed crop: file = cropped template,
 * templateSource = kept source image + range (for re-editing). */
export function withTemplateCrop(
  model: ModelDef,
  croppedFile: string,
  source: Omit<TemplateSource, 'rect'> & { rect: TemplateRect },
): ModelDef {
  if (!isTemplateKind(model.kind)) {
    throw new Error(`モデル「${model.name}」（${model.kind}）は範囲設定の対象ではありません（ONNXはファイル選択のみ）`);
  }
  const rect = normalizeTemplateRect(source.rect, source.width, source.height);
  return { ...model, file: croppedFile, templateSource: { ...source, rect } };
}

/** Direct file selection replaces the template image as-is; any kept
 * source/range no longer describes it, so it is dropped explicitly
 * rather than left stale. */
export function withDirectModelFile(model: ModelDef, file: string): ModelDef {
  const next: ModelDef = { ...model, file };
  delete next.templateSource;
  return next;
}

/** Structural errors of a templateSource value (validator + UI share
 * this). Empty array = usable. Provenance names are not checked
 * against existing definitions: they are records, not references. */
export function templateSourceErrors(model: Pick<ModelDef, 'kind' | 'templateSource'>): string[] {
  const src = model.templateSource;
  if (src === undefined) return [];
  const errors: string[] = [];
  if (!isTemplateKind(model.kind)) {
    errors.push(`templateSourceはテンプレート系モデル（${TEMPLATE_KINDS.join(' / ')}）でのみ使えます（ONNXはファイル選択のみ）`);
    return errors;
  }
  if (!src || typeof src !== 'object') return ['templateSourceはオブジェクトでなければなりません'];
  if (typeof src.file !== 'string' || !src.file) errors.push('templateSource.file（保持した元画像）が必要です');
  if (!Number.isInteger(src.width) || !(src.width > 0) || !Number.isInteger(src.height) || !(src.height > 0)) {
    errors.push('templateSource.width / heightは正の整数でなければなりません');
  }
  if (!['file', 'capture'].includes(src.origin)) errors.push(`templateSource.originはfile / captureです: ${String(src.origin)}`);
  const r = src.rect;
  if (!r || typeof r !== 'object') errors.push('templateSource.rect（元画像上の範囲）が必要です');
  else if (![r.x, r.y, r.width, r.height].every((v) => Number.isInteger(v))) {
    errors.push('templateSource.rectのx / y / width / heightは整数（元画像ピクセル）でなければなりません');
  } else {
    if (r.x < 0 || r.y < 0) errors.push('templateSource.rectのx / yは0以上でなければなりません');
    if (r.width < TEMPLATE_MIN_SIZE || r.height < TEMPLATE_MIN_SIZE) {
      errors.push(`templateSource.rectは最小${TEMPLATE_MIN_SIZE}×${TEMPLATE_MIN_SIZE}pxです（現在${r.width}×${r.height}）`);
    }
    if (Number.isInteger(src.width) && Number.isInteger(src.height) &&
        (r.x + r.width > src.width || r.y + r.height > src.height)) {
      errors.push(`templateSource.rect（${r.x},${r.y} ${r.width}×${r.height}）が元画像（${src.width}×${src.height}）の外にはみ出しています`);
    }
  }
  return errors;
}

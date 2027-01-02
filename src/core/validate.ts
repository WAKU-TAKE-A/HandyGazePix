import { ExpressionEvaluator } from './expression';
import type { FlowUnit, Job, SourceKind, SystemDef } from './types';
import { LEGACY_JUDGEMENT_PARAMS, MODEL_PARAM_DEFS, PREPROCESS_TYPES, findUnitType, type ParamDef } from './unitCatalog';
import { MODEL_KINDS, modelParamKeys, requiredModelKind, templateSourceErrors } from './models';
import { ONNX_CONTRACTS, type OnnxInspectionType } from './onnx';
import { profileRoiError } from './profile';
import { resolveByNameOrId, resolveCaptureUnit, resolveImageSource } from './captureRefs';
import { findJobCallCycle, jobRefsOfUnit } from './jobRefs';
import { validateCaptureSettings } from './captureSettings';
import { hasResizeStep, validateResizeParams } from './domain';
import { collectExecutedUnits } from './unitTree';
import { isRoiProducerUnit } from './detectionRegions';

// Import validation rules (decided 2026-12-17):
// - unknown keys: warning, still imported
// - type/range violations and broken references: error, import stops
// - unit names: unique within one job, half-width alphanumerics / Japanese /
//   underscore only; duplicates across jobs are fine, job-call chains are
//   checked for collisions.
export interface ValidationIssue {
  level: 'error' | 'warning';
  path: string;
  message: string;
  code?: string;
}
export interface ValidationResult {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  needsReassign: ValidationIssue[];
}
export interface ValidationContext {
  system?: SystemDef | null;
  jobs?: Job[];
}

export const NAME_PATTERN = /^[A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー]+$/;

export function isValidName(name: unknown): name is string {
  return typeof name === 'string' && NAME_PATTERN.test(name);
}

export function collectUnits(units: FlowUnit[] | undefined): FlowUnit[] {
  const out: FlowUnit[] = [];
  for (const u of units ?? []) {
    out.push(u);
    for (const c of u.cases ?? []) out.push(...collectUnits(c.units));
    if (u.body) out.push(...collectUnits(u.body));
  }
  return out;
}

/** Names of units that can execute (job-chain collision checks must
 * not count dead children of a job-specified repeat / switch case). */
export function collectUnitNames(job: Job): Set<string> {
  return new Set(collectExecutedUnits(job.units).map((u) => u.name));
}

class Collector {
  errors: ValidationIssue[] = [];
  warnings: ValidationIssue[] = [];
  needsReassign: ValidationIssue[] = [];
  error(path: string, message: string, code?: string) {
    this.errors.push({ level: 'error', path, message, code });
  }
  warn(path: string, message: string, code?: string) {
    this.warnings.push({ level: 'warning', path, message, code });
  }
  reassign(path: string, message: string) {
    this.needsReassign.push({ level: 'warning', path, message, code: 'needs-reassign' });
  }
  result(): ValidationResult {
    return { errors: this.errors, warnings: this.warnings, needsReassign: this.needsReassign };
  }
}

function checkParams(c: Collector, path: string, params: Record<string, unknown> | undefined, defs: ParamDef[], allowLegacy: boolean, kind?: string) {
  if (params === undefined) return;
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    c.error(path, 'paramsはオブジェクトでなければなりません');
    return;
  }
  const known = new Map(defs.map((d) => [d.key, d]));
  for (const [key, value] of Object.entries(params)) {
    const def = known.get(key);
    if (!def) {
      if (allowLegacy && LEGACY_JUDGEMENT_PARAMS.includes(key)) {
        c.warn(`${path}.${key}`, '旧形式の判定パラメータです。judgementリストへの移行を推奨します', 'legacy-param');
      } else if (key === 'jobId' && (kind === 'job-call' || kind === 'repeat')) {
        // Warned specifically at the job-reference check below, where
        // it is known whether the id is effective (legacy job-call),
        // ignored next to a name, or never read at all (repeat).
      } else if (key === 'jobId') {
        c.warn(`${path}.${key}`, '旧形式の参照です。jobNameへの移行を推奨します', 'legacy-param');
      } else {
        c.warn(`${path}.${key}`, '未知のキーです（無視されます）', 'unknown-key');
      }
      continue;
    }
    const p = `${path}.${key}`;
    if (def.type === 'number' || def.type === 'integer') {
      if (typeof value !== 'number' || !Number.isFinite(value)) c.error(p, `${def.label}は数値でなければなりません`);
      else {
        if (def.type === 'integer' && !Number.isInteger(value)) c.error(p, `${def.label}は整数でなければなりません`);
        if (def.min !== undefined && value < def.min) c.error(p, `${def.label}は${def.min}以上でなければなりません（現在: ${value}）`);
        if (def.max !== undefined && value > def.max) c.error(p, `${def.label}は${def.max}以下でなければなりません（現在: ${value}）`);
      }
    } else if (def.type === 'string') {
      if (typeof value !== 'string') c.error(p, `${def.label}は文字列でなければなりません`);
    } else if (def.type === 'boolean') {
      if (typeof value !== 'boolean') c.error(p, `${def.label}は真偽値でなければなりません`);
    } else if (def.type === 'enum') {
      if (typeof value !== 'string' || !(def.options ?? []).includes(value)) {
        c.error(p, `${def.label}は ${(def.options ?? []).join(' / ')} のいずれかでなければなりません（現在: ${describeValue(value)}）`);
      }
    }
  }
}

const EXPR_FUNCTIONS = new Set(['abs', 'sqrt', 'min', 'max', 'round', 'floor', 'ceil', 'len', 'count', 'mean', 'sum', 'any', 'all', 'upper', 'lower', 'now', 'format']);
const EXPR_KEYWORDS = new Set(['true', 'false', 'OK', 'NG', 'and', 'or']);
// Unit names that would be shadowed by expression keywords.
export const RESERVED_UNIT_NAMES = EXPR_KEYWORDS;

function checkExpressionSyntax(c: Collector, path: string, expr: string) {
  try {
    // forceEvaluateAll: syntax on the short-circuited side still counts.
    new ExpressionEvaluator(() => 0, true).evaluate(expr);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/解釈できません|必要です|末尾が不正|途中で終わ|不正なトークン|未対応の関数|フィールド名/.test(msg)) {
      c.error(path, `式が不正です: ${msg}`);
    }
  }
}

/** Identifier chains in an expression, with string literals and number
 * literals (127.5, 1e3) removed first so their dots/exponents are not
 * mistaken for unit references. */
function expressionIdentifiers(expr: string): { chain: string; isCall: boolean }[] {
  const stripped = expr
    .replace(/"[^"]*"|'[^']*'/g, '""')
    // Number literals only where they cannot be part of an identifier
    // (濃淡検査001 must keep its digits).
    .replace(/(^|[^A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー.])([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/g, '$1 0');
  const out: { chain: string; isCall: boolean }[] = [];
  const re = /([A-Za-z_ぁ-んァ-ヶ一-龯々ー][\wぁ-んァ-ヶ一-龯々ー]*(?:\.[A-Za-z_ぁ-んァ-ヶ一-龯々ー][\wぁ-んァ-ヶ一-龯々ー]*)*)(\s*\()?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    // Skip field accesses following a bracketed index (e.g. RetRoi[0].centroidX).
    if (m.index > 0 && stripped[m.index - 1] === '.') continue;
    out.push({ chain: m[1], isCall: Boolean(m[2]) });
  }
  return out;
}

/** Syntax + reference check for one expression site. allowedFirst holds
 * the legal first segments of dotted references (unit names, job,
 * system, and for judgement expressions also ROI names / RetRoi);
 * allowedBare holds legal bare identifiers (judgement-expression output
 * names). Unknown references are import errors with a path. */
function checkExpression(c: Collector, path: string, expr: string, allowedFirst: Set<string>, allowedBare: Set<string> = new Set()) {
  checkExpressionSyntax(c, path, expr);
  for (const { chain, isCall } of expressionIdentifiers(expr)) {
    const first = chain.split('.')[0];
    if (EXPR_KEYWORDS.has(chain)) continue;
    if (isCall) {
      if (!EXPR_FUNCTIONS.has(first)) c.error(path, `未対応の関数です: ${first}`, 'broken-reference');
      continue;
    }
    if (chain.includes('.')) {
      if (!allowedFirst.has(first)) c.error(path, `式が存在しないユニット「${first}」を参照しています`, 'broken-reference');
    } else if (!allowedBare.has(chain)) {
      c.error(path, `式が存在しない名前「${chain}」を参照しています`, 'broken-reference');
    }
  }
}

function checkUnknownKeys(c: Collector, path: string, obj: any, known: string[]) {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (!known.includes(key)) c.warn(`${path}.${key}`, '未知のキーです（無視されます）', 'unknown-key');
  }
}

/** Human-readable actual value for error messages: a wrong-typed
 * reference field must say what it actually is, never collapse to
 * "[object Object]" or a comma-joined array. */
export function describeValue(value: unknown): string {
  if (typeof value === 'string') return `文字列「${value}」`;
  if (typeof value === 'number' || typeof value === 'boolean') return `${typeof value === 'number' ? '数値' : '真偽値'} ${String(value)}`;
  if (value === null) return 'null';
  if (Array.isArray(value)) return `配列（${value.length}件）`;
  if (value === undefined) return '未設定';
  return `オブジェクト（キー: ${Object.keys(value as object).join(', ') || 'なし'}）`;
}

function checkStringField(c: Collector, path: string, value: unknown, label: string): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'string') {
    c.error(path, `${label}は文字列でなければなりません（現在: ${describeValue(value)}）`);
    return false;
  }
  return true;
}

function checkStringArrayField(c: Collector, path: string, value: unknown, label: string): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) {
    c.error(path, `${label}は文字列の配列でなければなりません（現在: ${describeValue(value)}）`);
    return false;
  }
  let ok = true;
  value.forEach((item, i) => {
    if (typeof item !== 'string') {
      c.error(`${path}[${i}]`, `${label}の要素は文字列でなければなりません（現在: ${describeValue(item)}）`);
      ok = false;
    }
  });
  return ok;
}

const VARIABLE_SCOPES = ['job', 'system'];
const VARIABLE_TYPES = ['number', 'string', 'boolean', 'datetime'];

function checkVariables(c: Collector, path: string, variables: any, expectedScope: string) {
  if (variables === undefined) return;
  if (!Array.isArray(variables)) {
    c.error(path, `variablesは配列でなければなりません（現在: ${describeValue(variables)}）`);
    return;
  }
  const names = new Set<string>();
  variables.forEach((v: any, i: number) => {
    const vp = `${path}[${i}]`;
    if (!v || typeof v !== 'object') { c.error(vp, '変数はオブジェクトでなければなりません'); return; }
    checkUnknownKeys(c, vp, v, ['id', 'name', 'scope', 'type', 'initial', 'persist', 'keepPrevious']);
    if (!isValidName(v.name)) c.error(`${vp}.name`, `変数名は半角英数・日本語・アンダースコアのみ使えます（現在: ${describeValue(v.name)}）`);
    if (!VARIABLE_SCOPES.includes(v.scope)) c.error(`${vp}.scope`, `変数のscopeは job / system のいずれかでなければなりません（現在: ${describeValue(v.scope)}）`);
    else if (v.scope !== expectedScope) c.error(`${vp}.scope`, `${expectedScope === 'job' ? 'ジョブ' : 'システム'}変数のscopeは ${expectedScope} でなければなりません（現在: ${describeValue(v.scope)}）`);
    if (!VARIABLE_TYPES.includes(v.type)) c.error(`${vp}.type`, `変数のtypeは ${VARIABLE_TYPES.join(' / ')} のいずれかでなければなりません（現在: ${describeValue(v.type)}）`);
    if (!Array.isArray(v.initial)) c.error(`${vp}.initial`, `変数のinitialは配列でなければなりません（現在: ${describeValue(v.initial)}）`);
    if (v.persist !== undefined && typeof v.persist !== 'boolean') c.error(`${vp}.persist`, `persistは真偽値でなければなりません（現在: ${describeValue(v.persist)}）`);
    if (v.keepPrevious !== undefined && typeof v.keepPrevious !== 'boolean') c.error(`${vp}.keepPrevious`, `keepPreviousは真偽値でなければなりません（現在: ${describeValue(v.keepPrevious)}）`);
    const key = `${v.scope}.${v.name}`;
    if (names.has(key)) c.error(vp, `変数「${key}」が重複しています`, 'duplicate-name');
    names.add(key);
  });
}

function checkPreprocessStep(c: Collector, path: string, step: any) {
  checkUnknownKeys(c, path, step, ['id', 'type', 'enabled', 'params']);
  const pre = PREPROCESS_TYPES.find((t) => t.type === step.type);
  if (!pre) c.error(path, step.type === 'mean' ? '平均化フィルター（mean）は廃止されました。ぼかし（blur）を使ってください' : `未知の前処理です: ${String(step.type)}`);
  else {
    checkParams(c, `${path}.params`, step.params, pre.params, false);
    if (step.type === 'resize' && step.enabled !== false) {
      const resizeErr = validateResizeParams(step.params);
      if (resizeErr) c.error(`${path}.params`, resizeErr, 'unset');
    }
  }
}

export function validateJob(job: any, ctx: ValidationContext = {}): ValidationResult {
  const c = new Collector();
  if (!job || typeof job !== 'object') {
    c.error('job', 'ジョブはオブジェクトでなければなりません');
    return c.result();
  }
  checkUnknownKeys(c, 'job', job, ['id', 'name', 'version', 'units', 'variables', 'finalJudgementExpression', 'imageSave']);
  if (!isValidName(job.name)) c.error('job.name', `ジョブ名は半角英数・日本語・アンダースコアのみ使えます（現在: ${describeValue(job.name)}）`);
  // Job references resolve by name, so two jobs sharing a name make
  // every reference to that name ambiguous (the first match wins).
  if (job.id && ctx.jobs?.some((other: any) => other && other.id !== job.id && other.name === job.name)) {
    c.error('job.name', `ジョブ名「${job.name}」が他のジョブと重複しています。名前で参照するため一意にしてください`, 'duplicate-name');
  }
  if (!['OK', 'NG', 'all', 'none'].includes(job.imageSave)) {
    c.error('job.imageSave', `imageSaveは OK / NG / all / none のいずれかでなければなりません（現在: ${describeValue(job.imageSave)}）`);
  }
  checkStringField(c, 'job.finalJudgementExpression', job.finalJudgementExpression, '終了判定式');
  if (!Array.isArray(job.units)) {
    c.error('job.units', 'unitsは配列でなければなりません');
    return c.result();
  }
  const units = collectUnits(job.units as FlowUnit[]);
  const names = new Map<string, number>();
  for (const u of units) names.set(u.name, (names.get(u.name) ?? 0) + 1);
  for (const [name, count] of names) {
    if (count > 1) c.error('job.units', `ユニット名「${name}」がジョブ内で重複しています`, 'duplicate-name');
  }
  const unitNames = new Set(units.map((u) => u.name));
  const executedUnitNames = new Set(collectExecutedUnits(job.units as FlowUnit[]).map((u) => u.name));
  const declaredVars = new Set<string>([
    ...(ctx.system?.variables ?? []).map((v: any) => `${v.scope}.${v.name}`),
    ...(job.variables ?? []).map((v: any) => `${v.scope}.${v.name}`),
  ]);
  const exprFirst = new Set([...unitNames, 'job', 'system']);

  const walk = (list: any[], path: string, executed = true) => {
    list.forEach((unit, i) => {
      const p = `${path}[${i}]`;
      if (!unit || typeof unit !== 'object') {
        c.error(p, 'ユニットはオブジェクトでなければなりません');
        return;
      }
      checkUnknownKeys(c, p, unit, ['id', 'name', 'kind', 'saveLog', 'captureUnitId', 'captureUnitName', 'masterImageId', 'masterImageName', 'captureBlockName', 'targetBlockNames', 'maskInput1', 'maskInput2', 'maskBlockNames', 'judgement', 'judgementExpression', 'inspectionType', 'method', 'rois', 'roiRefs', 'roiBlockName', 'preprocess', 'preprocessRefName', 'modelName', 'preprocessGroups', 'params', 'cases', 'body']);
      // Reference fields must be strings: a wrong type used to
      // collapse into "[object Object]" in the resolution errors.
      for (const field of ['captureUnitId', 'captureUnitName', 'masterImageId', 'masterImageName', 'captureBlockName', 'maskInput1', 'maskInput2', 'roiBlockName', 'preprocessRefName', 'modelName', 'judgementExpression', 'inspectionType'] as const) {
        checkStringField(c, `${p}.${field}`, unit[field], field);
      }
      checkStringArrayField(c, `${p}.targetBlockNames`, unit.targetBlockNames, 'targetBlockNames');
      checkStringArrayField(c, `${p}.maskBlockNames`, unit.maskBlockNames, 'maskBlockNames');
      checkStringArrayField(c, `${p}.roiRefs`, unit.roiRefs, 'roiRefs');
      if (!isValidName(unit.name)) c.error(`${p}.name`, `ユニット名（${describeValue(unit.name)}）は半角英数・日本語・アンダースコアのみ使えます`);
      else if (RESERVED_UNIT_NAMES.has(unit.name)) c.error(`${p}.name`, `ユニット名「${unit.name}」は式の予約語のため使えません（true / false / OK / NG / and / or）`);
      const legacyAreaColor = unit.kind === 'inspection' && unit.inspectionType === 'area-color';
      if (legacyAreaColor) {
        c.warn(`${p}.inspectionType`, 'エリア＋色（area-color）は廃止されました。濃淡検査（gray）へ自動変換されます', 'legacy-inspection-type');
      }
      const def = findUnitType(unit.kind, legacyAreaColor ? 'gray' : unit.inspectionType);
      if (!def) {
        c.error(p, unit.kind === 'inspection'
          ? `未知のinspectionTypeです: ${String(unit.inspectionType)}`
          : `未知のkindです: ${String(unit.kind)}`);
      } else {
        checkParams(c, `${p}.params`, unit.params, def.params, unit.kind === 'inspection', unit.kind);
        if (def.implemented === 'unimplemented') c.warn(p, `${def.label}は未実装です`, 'unimplemented');
        else if (def.implemented === 'partial') c.warn(p, `${def.label}は部分実装です: ${def.note ?? ''}`, 'partial');
      }
      if (unit.method !== undefined && !['mlkit', 'rf-detr', 'yolox', 'opencv', 'js'].includes(unit.method)) {
        c.warn(`${p}.method`, `未知のmethodです: ${String(unit.method)}`, 'unknown-key');
      }
      for (const [j, step] of (unit.preprocess ?? []).entries()) {
        checkPreprocessStep(c, `${p}.preprocess[${j}]`, step);
      }
      if (unit.rois !== undefined) c.error(p, 'ブロック内ROI（rois）は廃止されました。システムROIとして定義し、roiRefsで参照してください（編集はROIタブのみ）');
      if (unit.judgement !== undefined) {
        if (!Array.isArray(unit.judgement)) c.error(`${p}.judgement`, 'judgementは配列でなければなりません');
        else {
          const outputKeys = new Set((def?.outputs ?? []).map((o) => o.key));
          unit.judgement.forEach((cond: any, j: number) => {
            const jp = `${p}.judgement[${j}]`;
            if (cond && typeof cond === 'object') checkUnknownKeys(c, jp, cond, ['output', 'min', 'max', 'equals', 'aggregate', 'roi']);
            if (!cond || typeof cond.output !== 'string') c.error(jp, `judgement条件には文字列のoutputが必要です（現在: ${describeValue(cond?.output)}）`);
            else if (def && outputKeys.size > 0 && !outputKeys.has(cond.output)) {
              // Multi-ROI outputs are addressed as ROI名.出力キー (and
              // RetRoi[i].出力キー for produced-region ROIs).
              const dot = cond.output.lastIndexOf('.');
              const head = dot > 0 ? cond.output.slice(0, dot) : '';
              const tail = dot > 0 ? cond.output.slice(dot + 1) : '';
              const roiHeads = new Set([...(unit.roiRefs ?? [])]);
              if (!(outputKeys.has(tail) && (roiHeads.has(head) || /^RetRoi\[[0-9]+\]$/.test(head)))) {
                c.error(`${jp}.output`, `出力「${cond.output}」はこの検査に存在しません（利用可能: ${[...outputKeys].join(', ')}、複数ROI時は ROI名.出力キー）`, 'broken-reference');
              }
            }
            if (cond?.aggregate !== undefined) c.error(`${jp}.aggregate`, 'aggregate（all/any/count等）は廃止されました。マスク演算を使ってください');
            if (cond?.roi !== undefined) c.error(`${jp}.roi`, '判定条件のroi指定は廃止されました');
            if (cond?.min !== undefined && typeof cond.min !== 'number') c.error(`${jp}.min`, 'minは数値でなければなりません');
            if (cond?.max !== undefined && typeof cond.max !== 'number') c.error(`${jp}.max`, 'maxは数値でなければなりません');
            if (typeof cond?.min === 'number' && typeof cond?.max === 'number' && cond.min > cond.max) c.error(jp, 'minがmaxより大きくなっています');
            if (cond?.equals !== undefined && cond?.min === undefined && cond?.max === undefined) {
              // equality condition is allowed on its own
            } else if (cond && cond.min === undefined && cond.max === undefined && cond.equals === undefined) {
              c.error(jp, 'judgement条件にはmin / max / equalsのいずれかが必要です');
            }
          });
        }
      }
      if (unit.roiBlockName !== undefined) {
        if (unit.roiBlockName === unit.name || !unitNames.has(unit.roiBlockName)) c.error(p, `ROI出力ブロック「${unit.roiBlockName}」がジョブ内にありません`, 'broken-reference');
        else {
          const idx = units.findIndex((u) => u.name === unit.name);
          const targetIdx = units.findIndex((u) => u.name === unit.roiBlockName);
          if (targetIdx >= idx) c.error(p, `ROI出力ブロック「${unit.roiBlockName}」は先行ブロックでなければなりません`, 'broken-reference');
          const target = units[targetIdx];
          if (target && !isRoiProducerUnit(target)) {
            c.error(p, `ROI出力ブロック「${unit.roiBlockName}」はマスクを出力しません（エリア抽出・ブロブ・最小矩形/円・検出/セグメンテーション・マスク演算のみ）`, 'broken-reference');
          }
        }
      }
      if (typeof unit.judgementExpression === 'string' && unit.judgementExpression) {
        const outputKeys = new Set((def?.outputs ?? []).map((o) => o.key));
        checkExpression(c, `${p}.judgementExpression`, unit.judgementExpression,
          new Set([...exprFirst, ...(unit.roiRefs ?? []), 'RetRoi']),
          new Set([...outputKeys, '判定', 'judgementReasons']));
      }
      if (unit.kind === 'track' && !unit.roiBlockName) {
        c.error(p, '追跡ブロックには入力ROI出力ブロック（roiBlockName）が必要です');
      }
      if (unit.kind === 'track') {
        const cl = String(unit.params?.crossLine ?? 'none');
        if ((cl === 'roi-enter' || cl.startsWith('roi-line')) && !(unit.roiRefs?.length)) {
          c.error(p, `追跡ブロックの判定「${cl}」にはシステムROI（roiRefs）が必要です`);
        }
      }
      if (unit.kind === 'inspection' || unit.kind === 'preprocess' || unit.kind === 'position-correction' || unit.kind === 'image-save') {
        if (!unit.captureBlockName) c.error(p, '撮像ブロック（captureBlockName）が必要です');
        else if (unit.captureBlockName === unit.name || !unitNames.has(unit.captureBlockName)) c.error(p, `撮像ブロック「${unit.captureBlockName}」がジョブ内にありません`, 'broken-reference');
        else {
          const target = units.find((u) => u.name === unit.captureBlockName);
          if (target && target.kind !== 'capture' && target.kind !== 'preprocess' && target.kind !== 'position-correction') {
            c.error(p, `撮像ブロック「${unit.captureBlockName}」は撮像／前処理／位置補正ブロックではありません（kind: ${target.kind}）`, 'broken-reference');
          } else {
            // Top-level order: the image block must run before the block that uses it.
            const top = job.units as FlowUnit[];
            const selfIdx = top.findIndex((u) => u.name === unit.name);
            const targetIdx = top.findIndex((u) => u.name === unit.captureBlockName);
            if (selfIdx >= 0 && targetIdx > selfIdx) c.error(p, `撮像ブロック「${unit.captureBlockName}」がこのブロックより後にあります`, 'broken-reference');
            // Indirect cycle through preprocess blocks (A -> B -> A).
            const seen = new Set<string>([unit.name]);
            let cur: FlowUnit | undefined = target;
            while (cur && cur.kind === 'preprocess' && cur.captureBlockName) {
              if (seen.has(cur.captureBlockName)) { c.error(p, `前処理ブロックの参照が循環しています: ${[...seen, cur.captureBlockName].join(' -> ')}`, 'broken-reference'); break; }
              seen.add(cur.name);
              cur = units.find((u) => u.name === cur!.captureBlockName);
            }
          }
        }
      }
      if (unit.kind === 'logic') {
        const targets = unit.targetBlockNames ?? [];
        if (!targets.length) c.error(p, 'AND/OR判定にはtargetBlockNamesが必要です');
        const top = job.units as FlowUnit[];
        const selfIdx = top.findIndex((u) => u.name === unit.name);
        for (const name of targets) {
          if (name === unit.name || !unitNames.has(name)) c.error(p, `対象ブロック「${name}」がジョブ内にありません`, 'broken-reference');
          else {
            const idx = top.findIndex((u) => u.name === name);
            if (selfIdx >= 0 && idx > selfIdx) c.error(p, `対象ブロック「${name}」がこのブロックより後にあります`, 'broken-reference');
          }
        }
        if (new Set(targets).size !== targets.length) c.error(p, '対象ブロックが重複しています');
      }
      if (unit.kind === 'capture') {
        // Name-first, same as runtime (core/captureRefs): a stale
        // captureUnitId next to a captureUnitName must not make a
        // broken name reference validate clean.
        if (!unit.captureUnitName && !unit.captureUnitId) c.error(p, '撮像ユニットにはcaptureUnitNameが必要です');
        else if (ctx.system) {
          const resolved = resolveCaptureUnit(ctx.system.captureUnits ?? [], unit);
          if (!resolved.ok) c.reassign(p, `${resolved.reason}。再割り当てが必要です`);
        }
      }
      if ((typeof unit.masterImageName === 'string' && unit.masterImageName) || (typeof unit.masterImageId === 'string' && unit.masterImageId)) {
        if (ctx.system) {
          // Name-first, same as runtime: a stale masterImageId next
          // to a masterImageName must not validate clean.
          const resolved = resolveByNameOrId(ctx.system.masterImages ?? [], unit.masterImageName, unit.masterImageId, 'マスター画像');
          if (!resolved.ok) c.reassign(p, `${resolved.reason}。再割り当てが必要です`);
        }
      }
      if ((unit as any).preprocess?.length) c.error(p, 'ブロック内の前処理ステップ（preprocess）は廃止されました。システム前処理として定義し、preprocessRefNameで参照してください');
      if (unit.kind === 'preprocess' && !unit.preprocessRefName) c.error(p, 'システム前処理（preprocessRefName）が未選択です。前処理タブで定義して選択してください');
      if (unit.preprocessRefName !== undefined) {
        if (unit.kind !== 'preprocess') c.error(p, 'preprocessRefNameは前処理ブロックでのみ使えます');
        else if (ctx.system) {
          const def = (ctx.system.preprocessDefs ?? []).find((d: any) => d.name === unit.preprocessRefName);
          if (!def) c.reassign(p, `システム前処理「${unit.preprocessRefName}」がシステムにありません。再割り当てが必要です`);
          else if ((unit.roiRefs?.length || unit.roiBlockName) && hasResizeStep(def.steps ?? [])) {
            c.error(p, 'リサイズを含む前処理に前処理ROIは指定できません（画像全体に適用してください）');
          }
        }
      }
      // Model reference (modelName): system model definition, kind must
      // match the block. Legacy templateUri/modelUri and model-generation
      // params on the block are warnings (import migrates them).
      const requiredKind = requiredModelKind(unit);
      if (unit.params && typeof unit.params === 'object') {
        for (const legacyKey of ['templateUri', 'modelUri']) {
          if (legacyKey in unit.params) c.warn(`${p}.params.${legacyKey}`, `旧形式の${legacyKey}です。システムモデル定義（modelName）へ自動変換されます`, 'legacy-model-uri');
        }
        if (requiredKind) {
          for (const key of modelParamKeys(requiredKind)) {
            if (key in unit.params) c.warn(`${p}.params.${key}`, `モデル生成パラメータ「${key}」はモデル定義側へ移りました（旧形式はインポート時に変換されます）`, 'legacy-model-param');
          }
        }
      }
      if (unit.modelName !== undefined && !requiredKind) {
        c.error(p, 'modelNameはモデルを使うブロック（形状/NCC/ORB/ONNX検査・位置補正）でのみ使えます');
      }
      if (requiredKind) {
        const legacyUri = unit.params?.templateUri || unit.params?.modelUri;
        if (!unit.modelName && !legacyUri) {
          // Position correction can still run from a master image.
          if (!(unit.kind === 'position-correction' && (unit.masterImageName || unit.masterImageId))) {
            c.error(p, `モデル（modelName）が未設定です。モデルタブで${requiredKind}を定義して選択してください`, 'broken-reference');
          }
        } else if (unit.modelName && ctx.system) {
          const model = (ctx.system.models ?? []).find((m: any) => m.name === unit.modelName);
          if (!model) c.reassign(p, `モデル「${unit.modelName}」がシステムにありません。再割り当てが必要です`);
          else if (model.kind !== requiredKind) c.error(p, `モデル「${unit.modelName}」の種別（${model.kind}）がブロックに必要な種別（${requiredKind}）と一致しません`, 'model-kind-mismatch');
          else if (requiredKind === 'onnx' && unit.inspectionType) {
            const contract = String(model.params?.contract ?? ONNX_CONTRACTS[unit.inspectionType as OnnxInspectionType]?.[0] ?? '');
            const allowed = ONNX_CONTRACTS[unit.inspectionType as OnnxInspectionType] ?? [];
            if (contract && !allowed.includes(contract)) c.error(p, `モデル「${unit.modelName}」の出力契約（${contract}）は${unit.inspectionType}では使えません（選択肢: ${allowed.join(' / ')}）`, 'model-kind-mismatch');
          }
        }
      }
      // ROI setting (roiRefs): image blocks only. Inspection measures inside
      // it (required); preprocess applies only inside it (unset = full
      // frame); position-correction searches inside it (unset = full frame).
      // Capture and non-image blocks have no region to act on, so an ROI
      // there would silently do nothing and is an error.
      const roiKinds = ['inspection', 'preprocess', 'position-correction', 'mask-op', 'track', 'image-save'];
      if ((unit.roiRefs?.length || unit.roiBlockName || unit.maskBlockNames?.length) && !roiKinds.includes(unit.kind)) {
        c.error(p, `ROI設定（roiRefs / roiBlockName / maskBlockNames）は検査・前処理・位置補正・マスク演算ブロックでのみ使えます（kind: ${unit.kind}）`);
      }
      if ((unit.maskInput1 !== undefined || unit.maskInput2 !== undefined) && unit.kind !== 'mask-op') {
        c.error(p, 'maskInput1 / maskInput2はマスク演算ブロック（mask-op）でのみ使えます');
      }
      if (unit.kind === 'mask-op') {
        const selfIdx = units.findIndex((u) => u.name === unit.name);
        const checkMaskInput = (field: 'maskInput1' | 'maskInput2', refName: string) => {
          const targetIdx = units.findIndex((u) => u.name === refName);
          const isBlock = targetIdx >= 0;
          const isSysRoi = Boolean(ctx.system?.rois.some((r: any) => r.name === refName));
          if (isBlock) {
            if (targetIdx >= selfIdx) c.error(`${p}.${field}`, `マスク入力「${refName}」は先行ブロックでなければなりません`, 'broken-reference');
            const target = units[targetIdx];
            if (target && !isRoiProducerUnit(target)) {
              c.error(`${p}.${field}`, `マスク入力ブロック「${refName}」はマスクを出力しません（エリア抽出・ブロブ・最小矩形/円・検出/セグメンテーション・マスク演算のみ）`, 'broken-reference');
            }
          } else if (ctx.system && !isSysRoi) {
            c.reassign(`${p}.${field}`, `マスク入力「${refName}」が先行マスクブロックにもシステムROIにもありません`);
          }
        };
        if (unit.maskInput1 !== undefined) checkMaskInput('maskInput1', unit.maskInput1);
        if (unit.maskInput2 !== undefined) checkMaskInput('maskInput2', unit.maskInput2);
        const op = String(unit.params?.operation ?? 'union');
        const legacyCount = (unit.roiBlockName ? 1 : 0) + (unit.maskBlockNames?.length ?? 0) + (unit.roiRefs?.length ?? 0);
        if (op === 'difference' && (!unit.maskInput1 || !unit.maskInput2) && legacyCount < 2) {
          c.error(p, '差分（difference）には第1入力（maskInput1）と第2入力（maskInput2）の両方が必要です');
        }
      }
      if (unit.kind === 'inspection' && !(unit.roiRefs?.length) && !unit.roiBlockName) {
        c.error(p, '検査ブロックにはシステムROI（roiRefs）が必要です。ROIタブで定義して選択してください');
      }
      if (unit.roiRefs !== undefined && !Array.isArray(unit.roiRefs)) c.error(`${p}.roiRefs`, 'roiRefsは配列でなければなりません');
      if (new Set(unit.roiRefs ?? []).size !== (unit.roiRefs ?? []).length) c.error(p, 'roiRefsが重複しています');
      if ((unit as any).preprocessGroups !== undefined) c.error(p, 'preprocessGroupsは内部実行形式です。設定JSONには書かず、roiRefsでシステムROIを参照してください');
      for (const ref of unit.roiRefs ?? []) {
        const roi = ctx.system?.rois.find((r: any) => r.name === ref);
        if (ctx.system && !roi) c.reassign(p, `システムROI「${ref}」がシステムにありません。再割り当てが必要です`);
        else if (roi?.masterImageId && unit.masterImageId && roi.masterImageId !== unit.masterImageId) c.error(p, `システムROI「${ref}」は別マスター画像用です`, 'master-mismatch');
      }
      if (unit.kind === 'inspection' && unit.inspectionType === 'profile') {
        // Profile needs a projection axis (rect / rotated-rect / line /
        // polyline). Catch it at import time when the ROI is known;
        // the engine re-checks at run time for roiBlockName regions.
        if (unit.roiBlockName) {
          c.error(p, 'プロファイル検査にはROI出力ブロック（region）を使えません。投影軸が定義できる矩形・回転矩形・直線・フリーラインのシステムROIをroiRefsで指定してください', 'profile-roi-shape');
        }
        for (const ref of unit.roiRefs ?? []) {
          const roi = ctx.system?.rois.find((r: any) => r.name === ref);
          if (roi) {
            const shapeError = profileRoiError(roi);
            if (shapeError) c.error(p, shapeError, 'profile-roi-shape');
          }
        }
      }
      const checkJobTarget = (targetPath: string, targetName: unknown, targetId: unknown) => {
        if (!ctx.jobs || (typeof targetName !== 'string' && typeof targetId !== 'string')) return;
        const resolved = resolveByNameOrId(ctx.jobs, typeof targetName === 'string' ? targetName : undefined, typeof targetId === 'string' ? targetId : undefined, 'ジョブ');
        const target = resolved.ok ? resolved.value : undefined;
        if (!target) c.reassign(targetPath, `呼出先が解決できません: ${resolved.ok ? '' : resolved.reason}。再割り当てが必要です`);
        else {
          const collision = [...collectUnitNames(target)].filter((n) => executedUnitNames.has(n));
          if (collision.length > 0) {
            c.error(targetPath, `ジョブ連鎖でユニット名が衝突します: ${collision.join(', ')}`, 'chain-collision');
          }
        }
      };
      if (unit.kind === 'job-call') {
        const targetName = unit.params?.jobName;
        const targetId = unit.params?.jobId;
        checkStringField(c, `${p}.params.jobName`, targetName, 'params.jobName');
        checkStringField(c, `${p}.params.jobId`, targetId, 'params.jobId');
        const hasName = typeof targetName === 'string' && targetName.trim() !== '';
        const hasId = typeof targetId === 'string' && targetId.trim() !== '';
        if (executed && hasId && !hasName) {
          c.warn(`${p}.params.jobId`, '呼出先がIDのみで指定されています（旧形式）。params.jobNameでジョブ名を指定してください', 'id-only-reference');
        } else if (executed && hasId && hasName) {
          c.warn(`${p}.params.jobId`, 'params.jobNameがあるためparams.jobIdは使われません（名前優先）。古いIDは削除してください', 'ineffective-setting');
        }
        if (!targetName && !targetId) {
          if (executed) c.error(p, 'ジョブ呼出にはparams.jobNameが必要です');
        } else if (executed) checkJobTarget(p, targetName, targetId);
      }
      if (unit.kind === 'setup-confirm') {
        const checks = typeof unit.params?.checks === 'string' ? unit.params.checks.split(/[,、\r\n]+/).map((x: string) => x.trim()).filter(Boolean) : [];
        if (!checks.length) c.warn(`${p}.params.checks`, '段取り確認の確認項目（checks）が空です。作業者選択だけの確認になります', 'empty-checks');
      }
      if (unit.kind === 'arithmetic') {
        checkStringField(c, `${p}.params.expression`, unit.params?.expression, 'params.expression');
        const lines = (typeof unit.params?.expression === 'string' ? unit.params.expression : '').split('\n').filter((l: string) => l.trim());
        if (!lines.length) c.error(`${p}.params.expression`, '四則演算の代入式が空です');
        lines.forEach((line: string, li: number) => {
          const lp = `${p}.params.expression[${li}]`;
          const m = line.match(/^\s*([\wぁ-んァ-ヶ一-龯々ー.]+)\s*=\s*(.+)$/);
          if (!m) { c.error(lp, `代入式が不正です: ${line}`); return; }
          if (!declaredVars.has(m[1])) c.error(lp, `代入先「${m[1]}」は宣言された変数ではありません（job.名前 / system.名前を変数として宣言してください）`, 'broken-reference');
          checkExpression(c, lp, m[2], exprFirst);
        });
      }
      if (unit.kind === 'repeat') {
        const repeatJobName = typeof unit.params?.jobName === 'string' ? unit.params.jobName.trim() : '';
        if (unit.params?.until !== undefined) {
          if (checkStringField(c, `${p}.params.until`, unit.params.until, 'params.until') && unit.params.until) {
            checkExpression(c, `${p}.params.until`, unit.params.until as string, exprFirst);
            // The repeat's own outputs are set only after the whole
            // repeat finishes, so until can never read them; body
            // block outputs (evaluated after each iteration) can.
            if (expressionIdentifiers(unit.params.until as string).some(({ chain }) => chain.split('.')[0] === unit.name)) {
              c.error(`${p}.params.until`, `終了条件式は繰り返しブロック自身（${unit.name}）の出力を参照できません。本体ブロックの出力を参照してください`, 'broken-reference');
            }
          }
        }
        if (unit.params?.jobName !== undefined && checkStringField(c, `${p}.params.jobName`, unit.params.jobName, 'params.jobName') && repeatJobName) {
          if ((unit.body?.length ?? 0) > 0) {
            c.warn(`${p}.body`, '実行ジョブ（params.jobName）が指定されているため、body内のブロックは実行されません', 'ignored-body');
          }
        }
        if (executed && !repeatJobName && (unit.params?.stopOn === 'ok' || unit.params?.stopOn === 'ng')) {
          c.warn(`${p}.params.stopOn`, '実行ジョブ（params.jobName）が未指定のため、中断条件（stopOn）は効きません。本体ブロックの実行では終了条件式（until）を使ってください', 'ineffective-setting');
        }
        if (executed && unit.params?.jobId !== undefined) {
          checkStringField(c, `${p}.params.jobId`, unit.params.jobId, 'params.jobId');
          c.warn(`${p}.params.jobId`, repeatJobName
            ? '繰り返しではparams.jobIdは使われません（実行ジョブはparams.jobNameで決まります）。削除してください'
            : '繰り返しではparams.jobIdだけでは実行ジョブになりません（本体ブロックが実行されます）。実行ジョブはparams.jobNameで指定してください', 'ineffective-setting');
        }
      }
      if (unit.kind === 'switch') {
        const cases = unit.cases ?? [];
        if (!cases.length) c.error(`${p}.cases`, '分岐ケース（cases）が空です');
        const defaults = cases.filter((kase: any) => !kase.condition);
        if (defaults.length > 1) c.error(`${p}.cases`, `defaultケース（条件なし）が${defaults.length}個あります。1個にしてください`);
        // State-only case fields would silently do nothing on a switch.
        for (const [j, kase] of cases.entries()) {
          for (const key of ['terminal', 'guidance', 'transitions', 'timeoutSeconds', 'timeoutNext', 'errorNext']) {
            if (kase?.[key] !== undefined) c.warn(`${p}.cases[${j}].${key}`, `${key}は状態遷移ブロック（state-machine）専用です。分岐（switch）では効きません`, 'ineffective-setting');
          }
        }
      }
      if (unit.kind === 'state-machine') {
        const cases = unit.cases ?? [];
        if (!cases.length) c.error(`${p}.cases`, '状態一覧（cases）が空です');
        const stateNames = new Set<string>();
        for (const [j, kase] of cases.entries()) {
          const kp = `${p}.cases[${j}]`;
          if (!isValidName(kase?.label)) c.error(`${kp}.label`, `状態名は半角英数・日本語・アンダースコアのみ使えます（現在: ${describeValue(kase?.label)}）`);
          else if (stateNames.has(kase.label)) c.error(kp, `状態名「${kase.label}」が重複しています`, 'duplicate-name');
          else stateNames.add(kase.label);
          if (kase?.condition !== undefined) c.warn(`${kp}.condition`, 'conditionは分岐（switch）専用です。状態遷移ではtransitionsのconditionを使ってください', 'ineffective-setting');
          if (kase?.terminal !== undefined && typeof kase.terminal !== 'boolean') c.error(`${kp}.terminal`, 'terminalは真偽値でなければなりません');
          checkStringField(c, `${kp}.guidance`, kase?.guidance, '手順提示文（guidance）');
          if (kase?.timeoutSeconds !== undefined && !(typeof kase.timeoutSeconds === 'number' && Number.isFinite(kase.timeoutSeconds) && kase.timeoutSeconds >= 0)) {
            c.error(`${kp}.timeoutSeconds`, '状態タイムアウト（timeoutSeconds）は0以上の数値でなければなりません');
          }
          if (kase?.timeoutNext !== undefined && !cases.some((x: any) => x?.label === kase.timeoutNext)) {
            c.error(`${kp}.timeoutNext`, `タイムアウト遷移先「${String(kase.timeoutNext)}」が状態一覧にありません`, 'broken-reference');
          }
          if (kase?.timeoutNext !== undefined && !(kase?.timeoutSeconds > 0)) {
            c.warn(`${kp}.timeoutNext`, '状態タイムアウト（timeoutSeconds）が未設定のためtimeoutNextは効きません', 'ineffective-setting');
          }
          if (kase?.timeoutSeconds > 0 && kase?.timeoutNext === undefined) {
            c.warn(`${kp}.timeoutSeconds`, 'タイムアウト遷移先（timeoutNext）が未設定です。超過するとNGで終了します', 'ineffective-setting');
          }
          if (kase?.errorNext !== undefined && !cases.some((x: any) => x?.label === kase.errorNext)) {
            c.error(`${kp}.errorNext`, `エラー遷移先「${String(kase.errorNext)}」が状態一覧にありません`, 'broken-reference');
          }
          if (kase?.transitions !== undefined && !Array.isArray(kase.transitions)) {
            c.error(`${kp}.transitions`, 'transitionsは配列でなければなりません');
          }
          const transitions = Array.isArray(kase?.transitions) ? kase.transitions : [];
          if (kase?.terminal && transitions.length) {
            c.warn(`${kp}.transitions`, '終了状態（terminal）では遷移（transitions）は評価されません', 'ineffective-setting');
          }
          transitions.forEach((t: any, ti: number) => {
            const tp = `${kp}.transitions[${ti}]`;
            if (!t || typeof t !== 'object') { c.error(tp, '遷移はオブジェクトでなければなりません'); return; }
            checkUnknownKeys(c, tp, t, ['condition', 'next']);
            if (typeof t.next !== 'string' || !cases.some((x: any) => x?.label === t.next)) {
              c.error(`${tp}.next`, `遷移先「${describeValue(t.next)}」が状態一覧にありません`, 'broken-reference');
            }
            checkStringField(c, `${tp}.condition`, t.condition, '遷移条件式');
            if (typeof t.condition === 'string' && t.condition.trim()) checkExpression(c, `${tp}.condition`, t.condition, exprFirst);
            if (!t.condition?.trim() && ti < transitions.length - 1) {
              c.warn(tp, '無条件遷移より後の遷移は評価されません', 'ineffective-setting');
            }
          });
        }
        // terminal absence is a warning, not an error: a continuous
        // monitoring cycle may legitimately run until the operator
        // ends it or it is cancelled (both NG), with no OK exit.
        if (cases.length && !cases.some((kase: any) => kase?.terminal)) {
          c.warn(`${p}.cases`, '終了状態（terminal=true）がありません。OKで終了する出口がありません（ボタン終了・キャンセルはNG）', 'no-terminal-state');
        }
        const stateVariable = unit.params?.stateVariable;
        if (typeof stateVariable !== 'string' || !/^system\.[A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー]+$/.test(stateVariable.trim())) {
          c.error(`${p}.params.stateVariable`, '状態変数（params.stateVariable）は system.名前 の形式で必須です');
        } else if (ctx.system) {
          const declared = (ctx.system.variables ?? []).find((v: any) => `${v.scope}.${v.name}` === stateVariable.trim());
          if (!declared) c.reassign(`${p}.params.stateVariable`, `状態変数「${stateVariable.trim()}」がシステム変数として宣言されていません。設定タブで追加してください`);
          else if (declared.type !== 'string') c.warn(`${p}.params.stateVariable`, `状態変数「${stateVariable.trim()}」の型が文字列（string）ではありません（現在: ${declared.type}）`, 'ineffective-setting');
        }
        const initialState = unit.params?.initialState;
        if (typeof initialState === 'string' && initialState.trim() && !stateNames.has(initialState.trim())) {
          c.error(`${p}.params.initialState`, `開始状態「${initialState.trim()}」が状態一覧にありません`, 'broken-reference');
        } else if (!(typeof initialState === 'string' && initialState.trim())) {
          c.warn(`${p}.params.initialState`, '開始状態（params.initialState）が未設定です。状態変数が空のとき実行時エラーになります', 'ineffective-setting');
        }
        if (unit.params?.pollIntervalMs !== undefined && unit.params?.continuous !== true) {
          c.warn(`${p}.params.pollIntervalMs`, '連続監視（continuous）が無効のため監視間隔（pollIntervalMs）は効きません', 'ineffective-setting');
        }
        // Reverse reachability: when a terminal state exists, every
        // state should be able to reach one. A state that cannot is
        // a trap (the flow enters and can never finish OK), and a
        // non-terminal state with no outgoing transition is a dead
        // end. Both are structural defects a graph check can see;
        // whether the flow returns where the operator expects is
        // intent, which no graph check can judge.
        {
          const terminals = cases.filter((kase: any) => kase?.terminal && isValidName(kase?.label)).map((kase: any) => kase.label);
          if (terminals.length) {
            const canFinish = new Set<string>(terminals);
            let grew = true;
            while (grew) {
              grew = false;
              for (const kase of cases) {
                if (!isValidName(kase?.label) || canFinish.has(kase.label)) continue;
                const nexts = [...(kase?.transitions ?? []).map((t: any) => t?.next), kase?.timeoutNext, kase?.errorNext];
                if (nexts.some((n: any) => typeof n === 'string' && canFinish.has(n))) { canFinish.add(kase.label); grew = true; }
              }
            }
            for (const [j, kase] of cases.entries()) {
              if (isValidName(kase?.label) && !canFinish.has(kase.label)) {
                c.warn(`${p}.cases[${j}]`, `状態「${kase.label}」からは終了状態へ到達できません（入るとOKで終われない袋小路です）`, 'no-path-to-terminal');
              }
            }
          }
          for (const [j, kase] of cases.entries()) {
            const outgoing = [...(kase?.transitions ?? []), kase?.timeoutNext, kase?.errorNext].filter(Boolean);
            if (isValidName(kase?.label) && !kase?.terminal && outgoing.length === 0) {
              c.warn(`${p}.cases[${j}]`, `状態「${kase.label}」は終了状態ではなく、遷移先もありません（行き止まりです）`, 'dead-end-state');
            }
          }
        }
        // Reachability from the initial state via declared transitions
        // (button goto is a UI affordance and deliberately excluded:
        // a state only reachable by hand is still a design smell).
        if (typeof initialState === 'string' && stateNames.has(initialState.trim())) {
          const reachable = new Set<string>([initialState.trim()]);
          const queue = [initialState.trim()];
          while (queue.length) {
            const curLabel = queue.pop();
            const cur = cases.find((x: any) => x?.label === curLabel);
            const nexts = [...(cur?.transitions ?? []).map((t: any) => t?.next), cur?.timeoutNext, cur?.errorNext];
            for (const n of nexts) if (typeof n === 'string' && stateNames.has(n) && !reachable.has(n)) { reachable.add(n); queue.push(n); }
          }
          for (const [j, kase] of cases.entries()) {
            if (isValidName(kase?.label) && !reachable.has(kase.label)) {
              c.warn(`${p}.cases[${j}]`, `状態「${kase.label}」は開始状態から到達できません（ボタンジャンプでのみ到達可能）`, 'unreachable-state');
            }
          }
        }
      }
      for (const [j, kase] of (unit.cases ?? []).entries()) {
        if (kase && typeof kase === 'object') checkUnknownKeys(c, `${p}.cases[${j}]`, kase, ['id', 'label', 'condition', 'jobName', 'jobId', 'units', 'terminal', 'guidance', 'transitions', 'timeoutSeconds', 'timeoutNext', 'errorNext']);
        checkStringField(c, `${p}.cases[${j}].condition`, kase?.condition, '分岐条件式');
        if (typeof kase?.condition === 'string' && kase.condition) checkExpression(c, `${p}.cases[${j}].condition`, kase.condition, exprFirst);
        const caseJobName = typeof kase?.jobName === 'string' ? kase.jobName.trim() : '';
        if (kase?.jobName !== undefined && checkStringField(c, `${p}.cases[${j}].jobName`, kase.jobName, '分岐ケースjobName') && caseJobName) {
          if ((kase.units?.length ?? 0) > 0) {
            c.warn(`${p}.cases[${j}].units`, '実行ジョブ（jobName）が指定されているため、units内のブロックは実行されません', 'ignored-units');
          }
        }
        if (executed && kase?.jobId !== undefined) {
          checkStringField(c, `${p}.cases[${j}].jobId`, kase.jobId, '分岐ケースjobId');
          c.warn(`${p}.cases[${j}].jobId`, caseJobName
            ? '分岐ケースではjobIdは使われません（実行ジョブはjobNameで決まります）。削除してください'
            : '分岐ケースではjobIdだけでは実行ジョブになりません（units内のブロックが実行されます）。実行ジョブはjobNameで指定してください', 'ineffective-setting');
        }
        walk(kase.units ?? [], `${p}.cases[${j}].units`, executed && !caseJobName);
      }
      // Centralized job-reference check for repeat and switch
      // (job-call handled above). Only references that can execute
      // count: a dead child's reference neither resolves nor collides.
      if (executed && unit.kind !== 'job-call') {
        for (const ref of jobRefsOfUnit(unit)) {
          checkJobTarget(`${p}${ref.pathSuffix}`, ref.jobName, ref.jobId);
        }
      }
      if (unit.body) {
        const bodyExecuted = executed && !(unit.kind === 'repeat' && typeof unit.params?.jobName === 'string' && unit.params.jobName.trim());
        walk(unit.body, `${p}.body`, bodyExecuted);
      }
    });
  };
  walk(job.units, 'job.units');

  if (typeof job.finalJudgementExpression === 'string' && job.finalJudgementExpression) {
    checkExpression(c, 'job.finalJudgementExpression', job.finalJudgementExpression, exprFirst);
  } else {
    c.warn('job.finalJudgementExpression', 'ジョブ全体の終了判定が未設定です');
  }
  checkVariables(c, 'job.variables', job.variables, 'job');
  if (ctx.jobs) {
    const cycle = findJobCallCycle(job, ctx.jobs);
    if (cycle) {
      c.error('job.units', `ジョブの再帰呼び出しは禁止されています: ${cycle.join(' → ')}`, 'job-recursion');
    }
  }
  return c.result();
}

export function validateSystem(system: any): ValidationResult {
  const c = new Collector();
  if (!system || typeof system !== 'object') {
    c.error('system', 'システムはオブジェクトでなければなりません');
    return c.result();
  }
  checkUnknownKeys(c, 'system', system, ['version', 'sources', 'captureUnits', 'rois', 'preprocessDefs', 'masterImages', 'models', 'variables', 'debugLog', 'runLog', 'resultPageSize', 'repeatRunCount']);
  const sourceKinds = ['phone-front', 'phone-back', 'usb-uvc', 'axis-vapix', 'onvif', 'image-file', 'folder'];
  const sourceNames = new Set<string>();
  for (const [i, s] of (system.sources ?? []).entries()) {
    checkUnknownKeys(c, `system.sources[${i}]`, s, ['id', 'name', 'kind', 'uri', 'deviceId', 'usernameRef', 'capabilities', 'snapshotUrl', 'authMode', 'username', 'credentialRef', 'timeoutMs', 'folderOrder', 'fileExtensions', 'moveAfterReadUri', 'password']);
    if (!isValidName(s.name)) c.error(`system.sources[${i}].name`, '画像ソース名は半角英数・日本語・アンダースコアのみ使えます');
    if (sourceNames.has(s.name)) c.error(`system.sources[${i}]`, `画像ソース名「${s.name}」が重複しています`, 'duplicate-name');
    sourceNames.add(s.name);
    if (!sourceKinds.includes(s.kind)) c.error(`system.sources[${i}].kind`, `未知の画像ソース種別です: ${String(s.kind)}`);
    if (s.password !== undefined) c.error(`system.sources[${i}].password`, 'パスワードを平文で設定JSONに入れないでください。credentialRef（SecureStore参照）を使ってください');
    if (s.authMode && !['none','basic','digest'].includes(s.authMode)) c.error(`system.sources[${i}].authMode`, `未知の認証方式です: ${String(s.authMode)}`);
    if ((s.kind === 'axis-vapix' || s.kind === 'onvif') && !s.uri && !s.snapshotUrl) c.error(`system.sources[${i}]`, 'ネットワークカメラにはuriまたはsnapshotUrlが必要です');
    if ((s.kind === 'image-file' || s.kind === 'folder') && !s.uri) c.error(`system.sources[${i}]`, '画像ファイル／フォルダにはuriが必要です');
    if (s.folderOrder && !['name','modified'].includes(s.folderOrder)) c.error(`system.sources[${i}].folderOrder`, 'folderOrderはname / modifiedです');
    if (s.timeoutMs !== undefined && !(typeof s.timeoutMs === 'number' && s.timeoutMs > 0)) c.error(`system.sources[${i}].timeoutMs`, 'timeoutMsは正の数でなければなりません');
  }
  const capNames = new Set<string>();
  for (const [i, cu] of (system.captureUnits ?? []).entries()) {
    checkUnknownKeys(c, `system.captureUnits[${i}]`, cu, ['id', 'name', 'sourceId', 'sourceName', 'focusMode', 'manualFocusDistanceCm', 'settings']);
    checkStringField(c, `system.captureUnits[${i}].sourceId`, cu.sourceId, 'sourceId');
    checkStringField(c, `system.captureUnits[${i}].sourceName`, cu.sourceName, 'sourceName');
    if (!isValidName(cu.name)) c.error(`system.captureUnits[${i}].name`, '撮像ユニット名は半角英数・日本語・アンダースコアのみ使えます');
    if (capNames.has(cu.name)) c.error(`system.captureUnits[${i}]`, `撮像ユニット名「${cu.name}」が重複しています`, 'duplicate-name');
    capNames.add(cu.name);
    const resolvedSource = resolveImageSource(system.sources ?? [], cu);
    if (!resolvedSource.ok) c.error(`system.captureUnits[${i}]`, `参照先の画像ソースが解決できません: ${resolvedSource.reason}`, 'broken-reference');
    // Capture settings are judged against the resolved source kind
    // (a key for another kind would silently do nothing). When the
    // source does not resolve -- or its kind is unknown, already an
    // error above -- only the value types can be checked.
    const settingsKind = resolvedSource.ok && sourceKinds.includes(resolvedSource.value.kind)
      ? (resolvedSource.value.kind as SourceKind)
      : undefined;
    for (const issue of validateCaptureSettings(settingsKind, cu.settings, `system.captureUnits[${i}].settings`)) {
      c.error(issue.path, issue.message);
    }
    if (!['tap', 'center', 'continuous', 'manual-distance'].includes(cu.focusMode)) {
      c.error(`system.captureUnits[${i}].focusMode`, `未知のフォーカス方式です: ${String(cu.focusMode)}`);
    }
  }
  const roiNames = new Set<string>();
  for (const [i, r] of (system.rois ?? []).entries()) {
    checkUnknownKeys(c, `system.rois[${i}]`, r, ['id', 'name', 'shape', 'regionFile', 'region', 'x', 'y', 'width', 'height', 'angle', 'points', 'lineWidth', 'innerRadius', 'maskMode', 'masterImageId', 'masterImageName', 'captureConditionName', 'anchor', 'canvasWidth', 'canvasHeight']);
    for (const field of ['x', 'y', 'width', 'height'] as const) {
      if (typeof r[field] !== 'number' || !Number.isFinite(r[field])) {
        c.error(`system.rois[${i}].${field}`, `ROIの${field}は有限の数値でなければなりません（現在: ${describeValue(r[field])}）`);
      }
    }
    for (const field of ['angle', 'lineWidth', 'innerRadius'] as const) {
      if (r[field] !== undefined && (typeof r[field] !== 'number' || !Number.isFinite(r[field]))) {
        c.error(`system.rois[${i}].${field}`, `ROIの${field}は有限の数値でなければなりません（現在: ${describeValue(r[field])}）`);
      }
    }
    checkStringField(c, `system.rois[${i}].masterImageName`, r.masterImageName, 'masterImageName');
    checkStringField(c, `system.rois[${i}].masterImageId`, r.masterImageId, 'masterImageId');
    if ((typeof r.masterImageName === 'string' && r.masterImageName) || (typeof r.masterImageId === 'string' && r.masterImageId)) {
      const resolvedMaster = resolveByNameOrId(system.masterImages ?? [], r.masterImageName, r.masterImageId, 'マスター画像');
      if (!resolvedMaster.ok) c.error(`system.rois[${i}]`, resolvedMaster.reason, 'broken-reference');
    }
    if (!isValidName(r.name)) c.error(`system.rois[${i}].name`, 'システムROI名は半角英数・日本語・アンダースコアのみ使えます');
    if (roiNames.has(r.name)) c.error(`system.rois[${i}]`, `システムROI名「${r.name}」が重複しています`, 'duplicate-name');
    roiNames.add(r.name);
    if (!['rect', 'rotated-rect', 'circle', 'polygon', 'annulus', 'free', 'line', 'polyline', 'region'].includes(r.shape)) c.error(`system.rois[${i}].shape`, `未知のROI形状です: ${String(r.shape)}`);
    if (!['inside', 'outside'].includes(r.maskMode)) c.error(`system.rois[${i}].maskMode`, 'maskModeはinside / outsideです');
    if (r.shape === 'line' || r.shape === 'polyline') {
      // Open line band: points define the shape; width/height are the
      // bounding box and may be zero on one axis (axis-aligned line).
      if (!Array.isArray(r.points) || r.points.length < 2) c.error(`system.rois[${i}].points`, `${r.shape === 'polyline' ? 'フリーライン' : '直線'}ROIにはpointsが2点以上必要です`);
      else if (r.points.some((pt: any) => typeof pt?.x !== 'number' || !Number.isFinite(pt.x) || typeof pt?.y !== 'number' || !Number.isFinite(pt.y))) c.error(`system.rois[${i}].points`, 'pointsの各点には数値のx / yが必要です');
      if (r.lineWidth !== undefined && !(r.lineWidth > 0)) c.error(`system.rois[${i}].lineWidth`, 'lineWidth（線の太さ）は正の数でなければなりません');
      if (!(r.width >= 0) || !(r.height >= 0)) c.error(`system.rois[${i}]`, 'ROIの幅・高さは0以上でなければなりません');
    } else if (!(r.width > 0) || !(r.height > 0)) c.error(`system.rois[${i}]`, 'ROIの幅・高さは正の数でなければなりません');
    for (const field of ['canvasWidth', 'canvasHeight'] as const) {
      if (r[field] !== undefined && (typeof r[field] !== 'number' || !Number.isFinite(r[field]) || !(r[field] > 0))) {
        c.error(`system.rois[${i}].${field}`, `ROIの${field}は正の有限数値でなければなりません（現在: ${describeValue(r[field])}）`);
      }
    }
    if (r.anchor && !['full','center','top-left','top-right','bottom-right','bottom-left','arbitrary'].includes(r.anchor)) c.error(`system.rois[${i}].anchor`, `未知の決め方です: ${String(r.anchor)}`);
    if (r.captureConditionName && !(system.captureUnits ?? []).some((cu: any) => cu.name === r.captureConditionName)) c.error(`system.rois[${i}]`, `撮像条件「${r.captureConditionName}」がありません`, 'broken-reference');
    if (r.shape === 'region' && !r.regionFile) c.error(`system.rois[${i}].regionFile`, 'region形状のシステムROIにはregionFile（保存済みランレングスファイルへの参照）が必要です');
    if (r.shape !== 'region' && r.regionFile) c.error(`system.rois[${i}].regionFile`, 'regionFileはregion形状でのみ使えます');
    if ((r as any).region !== undefined) c.error(`system.rois[${i}].region`, 'regionの実体は設定JSONに書きません。ファイル保存してregionFileで参照してください');
  }
  const masterNames = new Set<string>();
  for (const [i, m] of (system.masterImages ?? []).entries()) {
    checkUnknownKeys(c, `system.masterImages[${i}]`, m, ['id', 'name', 'uri', 'width', 'height', 'origin', 'sourceId', 'sourceName', 'captureConditionName', 'createdAt']);
    if (typeof m.uri !== 'string' || !m.uri) c.error(`system.masterImages[${i}].uri`, `マスター画像にはuriが必要です（現在: ${describeValue(m.uri)}）`);
    if (!isValidName(m.name)) c.error(`system.masterImages[${i}].name`, 'マスター画像名は半角英数・日本語・アンダースコアのみ使えます');
    if (masterNames.has(m.name)) c.error(`system.masterImages[${i}]`, `マスター画像名「${m.name}」が重複しています`, 'duplicate-name');
    masterNames.add(m.name);
    if (typeof m.width !== 'number' || !Number.isFinite(m.width) || !(m.width > 0) || typeof m.height !== 'number' || !Number.isFinite(m.height) || !(m.height > 0)) c.error(`system.masterImages[${i}]`, `マスター画像のサイズが不正です（現在: ${describeValue(m.width)}×${describeValue(m.height)}）`);
    if (!['capture', 'file'].includes(m.origin)) c.error(`system.masterImages[${i}].origin`, `未知の登録方法です: ${String(m.origin)}`);
  }
  const preNames = new Set<string>();
  for (const [i, d] of (system.preprocessDefs ?? []).entries()) {
    checkUnknownKeys(c, `system.preprocessDefs[${i}]`, d, ['id', 'name', 'steps']);
    if (!isValidName(d.name)) c.error(`system.preprocessDefs[${i}].name`, '前処理定義名は半角英数・日本語・アンダースコアのみ使えます');
    if (preNames.has(d.name)) c.error(`system.preprocessDefs[${i}]`, `前処理定義名「${d.name}」が重複しています`, 'duplicate-name');
    preNames.add(d.name);
    if (!Array.isArray(d.steps)) c.error(`system.preprocessDefs[${i}].steps`, 'stepsは配列でなければなりません');
    else for (const [j, step] of d.steps.entries()) {
      checkPreprocessStep(c, `system.preprocessDefs[${i}].steps[${j}]`, step);
      if (step.enabled !== undefined && typeof step.enabled !== 'boolean') c.error(`system.preprocessDefs[${i}].steps[${j}].enabled`, 'enabledは真偽値でなければなりません（省略時は有効）');
    }
  }
  const modelNames = new Set<string>();
  for (const [i, m] of (system.models ?? []).entries()) {
    if (!isValidName(m.name)) c.error(`system.models[${i}].name`, 'モデル名は半角英数・日本語・アンダースコアのみ使えます');
    if (modelNames.has(m.name)) c.error(`system.models[${i}]`, `モデル名「${m.name}」が重複しています`, 'duplicate-name');
    modelNames.add(m.name);
    if (!MODEL_KINDS.includes(m.kind)) c.error(`system.models[${i}].kind`, `未知のモデル種別です: ${String(m.kind)}（${MODEL_KINDS.join(' / ')}）`);
    if (typeof m.file !== 'string' || !m.file) c.error(`system.models[${i}].file`, 'モデルファイル（file）が必要です');
    else checkParams(c, `system.models[${i}].params`, m.params ?? {}, MODEL_PARAM_DEFS[m.kind] ?? [], false);
    checkUnknownKeys(c, `system.models[${i}]`, m, ['id', 'name', 'kind', 'file', 'params', 'templateSource']);
    // Template creation record (kept source image + range). Absent is
    // the direct-file form and stays valid; present must be complete
    // and inside the source image. Provenance names inside are records,
    // not references, so they are not checked for existence.
    if (m.templateSource !== undefined) {
      checkUnknownKeys(c, `system.models[${i}].templateSource`, m.templateSource, ['file', 'width', 'height', 'origin', 'rect', 'captureConditionName', 'sourceName', 'createdAt']);
      if (m.templateSource?.rect) checkUnknownKeys(c, `system.models[${i}].templateSource.rect`, m.templateSource.rect, ['x', 'y', 'width', 'height']);
      for (const message of templateSourceErrors(m)) c.error(`system.models[${i}].templateSource`, message);
    }
  }
  checkVariables(c, 'system.variables', system.variables, 'system');
  if (system.repeatRunCount !== undefined && (typeof system.repeatRunCount !== 'number' || !Number.isInteger(system.repeatRunCount) || system.repeatRunCount < 1 || system.repeatRunCount > 1000)) c.error('system.repeatRunCount', '1〜1000の整数でなければなりません');
  if (system.resultPageSize !== undefined && (typeof system.resultPageSize !== 'number' || !Number.isInteger(system.resultPageSize) || system.resultPageSize < 1 || system.resultPageSize > 500)) c.error('system.resultPageSize', '1〜500の整数でなければなりません');
  if (system.debugLog) checkUnknownKeys(c, 'system.debugLog', system.debugLog, ['maxFileKiB', 'generations']);
  if (system.runLog) checkUnknownKeys(c, 'system.runLog', system.runLog, ['overlayMaxMasks', 'overlayMaxRunsPerMask', 'overlayMaxBlobs']);
  if (system.debugLog) {
    const { maxFileKiB, generations } = system.debugLog;
    if (typeof maxFileKiB !== 'number' || maxFileKiB < 64 || maxFileKiB > 16384) c.error('system.debugLog.maxFileKiB', '64〜16384の範囲でなければなりません');
    if (typeof generations !== 'number' || generations < 1 || generations > 50) c.error('system.debugLog.generations', '1〜50の範囲でなければなりません');
  }
  if (system.runLog) {
    const { overlayMaxMasks, overlayMaxRunsPerMask, overlayMaxBlobs } = system.runLog;
    if (typeof overlayMaxMasks !== 'number' || overlayMaxMasks < 1 || overlayMaxMasks > 200) c.error('system.runLog.overlayMaxMasks', '1〜200の範囲でなければなりません');
    if (typeof overlayMaxRunsPerMask !== 'number' || overlayMaxRunsPerMask < 100 || overlayMaxRunsPerMask > 50000) c.error('system.runLog.overlayMaxRunsPerMask', '100〜50000の範囲でなければなりません');
    if (typeof overlayMaxBlobs !== 'number' || overlayMaxBlobs < 1 || overlayMaxBlobs > 5000) c.error('system.runLog.overlayMaxBlobs', '1〜5000の範囲でなければなりません');
  }
  return c.result();
}

export function validatePackage(pkg: any, ctx: ValidationContext = {}): ValidationResult {
  const c = new Collector();
  if (!pkg || typeof pkg !== 'object') {
    c.error('package', 'パッケージはオブジェクトでなければなりません');
    return c.result();
  }
  checkUnknownKeys(c, 'package', pkg, ['format', 'schemaVersion', 'kind', 'exportedAt', 'payload', 'assets', 'version']);
  if (pkg.format !== undefined && pkg.format !== 'handygazepix') c.error('package.format', `未知の形式です: ${String(pkg.format)}`);
  if (pkg.format === undefined) c.warn('package.format', 'formatがありません（旧形式として読みます）');
  const schemaVersion = pkg.schemaVersion ?? pkg.version;
  if (typeof schemaVersion !== 'number') c.warn('package.schemaVersion', 'スキーマ版数がありません');
  else if (schemaVersion > 2) c.error('package.schemaVersion', `未対応のスキーマ版数です: ${schemaVersion}`);
  const merge = (r: ValidationResult) => {
    c.errors.push(...r.errors);
    c.warnings.push(...r.warnings);
    c.needsReassign.push(...r.needsReassign);
  };
  if (pkg.kind === 'job') merge(validateJob(pkg.payload, ctx));
  else if (pkg.kind === 'system') {
    merge(validateSystem(pkg.payload));
    // Replacing the system can break references in existing jobs:
    // revalidate them against the new system and surface the fallout as
    // needs-reassign / warnings instead of silently keeping broken jobs.
    for (const existing of ctx.jobs ?? []) {
      const r = validateJob(existing, { system: pkg.payload, jobs: ctx.jobs });
      // Only reference breakage is surfaced; pre-existing plain warnings
      // (legacy params, blank final expression) are not the new
      // system's fault and would bury the signal.
      for (const issue of r.needsReassign) {
        c.needsReassign.push({ ...issue, message: `既存ジョブ「${existing.name}」: ${issue.message}` });
      }
      for (const issue of r.errors) {
        c.needsReassign.push({ level: 'warning', path: issue.path, code: 'needs-reassign', message: `既存ジョブ「${existing.name}」が新システムで不正になります: ${issue.message}` });
      }
    }
  }
  else if (pkg.kind === 'bundle') {
    // One file carrying both halves: payload {system, job}. The system
    // replaces the current one and the job is added, atomically.
    if (!pkg.payload || typeof pkg.payload !== 'object' || !pkg.payload.system || !pkg.payload.job) {
      c.error('package.payload', 'bundleパッケージのpayloadは {system, job} でなければなりません');
    } else {
      merge(validateSystem(pkg.payload.system));
      merge(validateJob(pkg.payload.job, { system: pkg.payload.system, jobs: ctx.jobs }));
      for (const existing of ctx.jobs ?? []) {
        if (existing.id === pkg.payload.job.id) continue;
        const r = validateJob(existing, { system: pkg.payload.system, jobs: ctx.jobs });
        for (const issue of r.needsReassign) {
          c.needsReassign.push({ ...issue, message: `既存ジョブ「${existing.name}」: ${issue.message}` });
        }
        for (const issue of r.errors) {
          c.needsReassign.push({ level: 'warning', path: issue.path, code: 'needs-reassign', message: `既存ジョブ「${existing.name}」が新システムで不正になります: ${issue.message}` });
        }
      }
    }
  }
  else if (pkg.kind === 'units') {
    if (!Array.isArray(pkg.payload)) c.error('package.payload', 'unitsパッケージのpayloadは配列でなければなりません');
    else merge(validateJob({ name: 'import', units: pkg.payload, finalJudgementExpression: 'true', imageSave: 'none', variables: [] }, ctx));
  } else c.error('package.kind', `未知のkindです: ${String(pkg.kind)}`);
  return c.result();
}

import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { AppButton as Button } from './AppButton';
import type { FlowUnit, JudgementCondition, ModelKind } from '../core/types';
import { requiredModelKind } from '../core/models';
import { MODEL_KIND_LABELS } from '../core/unitCatalog';
import { LEGACY_JUDGEMENT_PARAMS, findUnitType, type ParamDef } from '../core/unitCatalog';
import { isValidName, validateJob } from '../core/validate';
import { enumOptionLabel, stopOnLabel } from '../core/labels';
import { PreprocessStepsEditor } from './PreprocessStepsEditor';
import { SelectionPicker, type SelectionItem } from './SelectionPicker';
import { ExpressionInput, type ExpressionBlockSource } from './ExpressionInput';
import { repeatUntilBlocks } from '../core/unitTree';
import { isRoiProducerUnit } from '../core/detectionRegions';

// Settings editor generated from the unit catalog (src/core/unitCatalog.ts).
// JSON is the source of truth: this form edits the same FlowUnit object, and
// the raw-JSON mode edits it directly. Invalid values (out of range,
// non-numeric, bad unit name) are shown as errors and never passed to
// onChange; nothing is silently clamped.
export interface UnitSettingsEditorProps {
  unit: FlowUnit;
  onChange: (unit: FlowUnit) => void;
  /** Names of the other units in the same job, for duplicate-name warnings. */
  existingNames?: string[];
  /** System capture conditions; the picker sets name AND id together
   * (name-only left a stale captureUnitId behind, 2026-12-26). */
  captureConditions?: { name: string; id: string }[];
  imageBlockNames?: string[];
  roiNames?: string[];
  /** System ROI name -> shape, so shape-dependent params can hide. */
  roiShapes?: Record<string, string>;
  onPreviewPreprocess?: (unit: FlowUnit) => void;
  /** Earlier block names in the job, for AND/OR target selection. */
  blockNames?: string[];
  roiBlockNames?: string[];
  /** System master images; the picker sets name AND id together
   * (name-only left a stale masterImageId behind). */
  masters?: { name: string; id: string }[];
  /** Block JSON apply hook (App): migration + validation against
   * the real system/jobs. Returns an error message, or null when
   * committed. Without it, a local validation still runs. */
  onApplyJson?: (unit: FlowUnit) => string | null;
  /** System preprocess definition names, for preprocess blocks. */
  preprocessDefNames?: string[];
  /** Jump to the system ROI editor for this ROI name. */
  onEditRoi?: (name: string) => void;
  /** Jump to the system preprocess editor for this definition name. */
  onEditPreprocess?: (name: string) => void;
  onAddPreprocess?: () => string;
  onAddRoi?: () => string;
  /** System model names usable by this block (kind already filtered). */
  modelNames?: string[];
  onAddModel?: (kind: ModelKind) => string;
  onEditModel?: (name: string) => void;
  /** Other job names usable as call targets (job-call / repeat / switch). */
  jobNames?: string[];
  /** Preceding blocks in the job, for ExpressionInput output pickers. */
  priorBlocks?: ExpressionBlockSource[];
  /** Declared variable names (job.x / system.x), for ExpressionInput. */
  variableNames?: string[];
  /** Names that may be deleted from selection screens, per category
   * ('roi' | 'preprocess' | 'master' | 'captureCondition' | 'model').
   * Referenced definitions are absent here and show no ✕ mark. */
  deletableNames?: Partial<Record<string, Set<string>>>;
  onDeleteDefinition?: (category: string, name: string) => void;
}

function paramError(def: ParamDef, text: string): string | null {
  if (text.trim() === '') return null; // empty = unset, default applies
  const value = Number(text);
  if (!Number.isFinite(value)) return '数値を入力してください';
  if (def.type === 'integer' && !Number.isInteger(value)) return '整数を入力してください';
  if (def.min !== undefined && value < def.min) return `${def.min}以上でなければなりません`;
  if (def.max !== undefined && value > def.max) return `${def.max}以下でなければなりません`;
  return null;
}

export function UnitSettingsEditor({ unit, onChange, existingNames = [], captureConditions = [], imageBlockNames = [], roiNames = [], roiShapes = {}, onPreviewPreprocess, blockNames = [], roiBlockNames, masters = [], onApplyJson, preprocessDefNames = [], onEditRoi, onEditPreprocess, onAddPreprocess, onAddRoi, modelNames = [], onAddModel, onEditModel, jobNames = [], priorBlocks = [], variableNames = [], deletableNames = {}, onDeleteDefinition }: UnitSettingsEditorProps) {
  const [pickerKind, setPickerKind] = useState<null | 'image' | 'roi' | 'preprocessRef' | 'logic' | 'master' | 'maskInput1' | 'maskInput2' | 'captureCondition' | 'model' | 'job'>(null);
  const [enumPicker, setEnumPicker] = useState<null | { key: string; label: string; options: string[]; current: string }>(null);
  const [judgementPicker, setJudgementPicker] = useState<null | { index: number; field: 'output'; title: string; items: SelectionItem[]; current?: string }>(null);
  const def = useMemo(() => findUnitType(unit.kind, unit.inspectionType), [unit.kind, unit.inspectionType]);
  const params = unit.params ?? {};
  const knownKeys = useMemo(() => new Set((def?.params ?? []).map((d) => d.key)), [def]);
  const unknownKeys = Object.keys(params).filter((k) => !knownKeys.has(k));

  const [mode, setMode] = useState<'form' | 'json'>('form');
  const [nameDraft, setNameDraft] = useState(unit.name);
  const [numberDrafts, setNumberDrafts] = useState<Record<string, string>>({});
  const [judgementDrafts, setJudgementDrafts] = useState<Record<string, string>>({});
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  // Reset local drafts when a different unit is selected.
  useEffect(() => {
    setNameDraft(unit.name);
    setNumberDrafts({});
    setJudgementDrafts({});
    setMode('form');
    setJsonError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unit.id]);

  const setParam = (key: string, value: unknown) => {
    const next = { ...params };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onChange({ ...unit, params: next });
  };

  const nameError = !isValidName(nameDraft)
    ? '半角英数・日本語・アンダースコアのみ使えます'
    : existingNames.includes(nameDraft)
      ? '同じジョブ内に同名のユニットがあります'
      : null;

  const commitName = () => {
    if (!nameError && nameDraft !== unit.name) onChange({ ...unit, name: nameDraft });
  };

  const renderParam = (paramDef: ParamDef) => {
    // Profile direction only applies to a horizontal rect ROI. When
    // every selected ROI is known to be another shape (rotated-rect /
    // line / polyline), hide the control instead of offering a choice
    // that would be ignored; unknown or mixed selections keep it.
    if (unit.inspectionType === 'profile' && paramDef.key === 'direction') {
      const shapes = (unit.roiRefs ?? []).map((name) => roiShapes[name]).filter(Boolean);
      if (shapes.length > 0 && !shapes.includes('rect')) {
        return (
          <View key={paramDef.key} style={styles.field}>
            <Text style={styles.label}>{paramDef.label}（{paramDef.key}）</Text>
            <Text style={styles.meta}>方向選択は水平矩形のROIでのみ有効です。回転矩形は常に幅方向（angle方向）、直線・フリーラインは線に沿ってサンプリングします。</Text>
          </View>
        );
      }
    }
    const value = params[paramDef.key];
    const meta = [
      paramDef.unit ? `単位: ${paramDef.unit}` : null,
      paramDef.min !== undefined || paramDef.max !== undefined
        ? `範囲: ${paramDef.min ?? '-∞'}〜${paramDef.max ?? '∞'}`
        : null,
      paramDef.default !== undefined ? `既定値: ${String(paramDef.default)}` : null,
    ].filter(Boolean).join(' / ');
    if (paramDef.key === 'stopOn' && unit.kind === 'repeat' && !(typeof params.jobName === 'string' && params.jobName.trim())) {
      return null;
    }
    const labelOfOption = (key: string, opt: string) => key === 'stopOn' ? stopOnLabel(opt) : enumOptionLabel(opt);
    return (
      <View key={paramDef.key} style={styles.field}>
        <Text style={styles.label}>{paramDef.label}（{paramDef.key}）</Text>
        {meta ? <Text style={styles.meta}>{meta}</Text> : null}
        {paramDef.description ? <Text style={styles.meta}>{paramDef.description}</Text> : null}
        {paramDef.key === 'stateVariable' && unit.kind === 'state-machine' ? (
          <View style={{ gap: 4 }}>
            <View style={styles.row}>
              <Text style={{ flex: 1 }}>{typeof value === 'string' && value.trim() ? value : '未選択'}</Text>
              <Button
                title="状態変数を選択"
                onPress={() => setEnumPicker({ key: paramDef.key, label: paramDef.label, options: variableNames.filter((n) => n.startsWith('system.')), current: String(value ?? '') })}
              />
            </View>
            {variableNames.some((n) => n.startsWith('system.'))
              ? null
              : <Text style={styles.error}>システム変数がありません。設定タブの「システム変数」で文字列変数（例: 状態）を追加してください</Text>}
          </View>
        ) : paramDef.key === 'initialState' && unit.kind === 'state-machine' ? (
          <View style={styles.row}>
            <Text style={{ flex: 1 }}>{typeof value === 'string' && value.trim() ? value : '未選択'}</Text>
            <Button
              title="開始状態を選択"
              onPress={() => setEnumPicker({ key: paramDef.key, label: paramDef.label, options: (unit.cases ?? []).map((c) => c.label), current: String(value ?? '') })}
            />
          </View>
        ) : paramDef.key === 'jobName' && (unit.kind === 'repeat' || unit.kind === 'job-call') ? (
          <View style={styles.row}>
            <Text style={{ flex: 1 }}>
              {typeof value === 'string' && value.trim()
                ? `▶ ${value}`
                : unit.kind === 'repeat'
                  ? '未選択（本体ブロックを実行）'
                  : '未選択'}
            </Text>
            <Button title="ジョブ選択" onPress={() => setPickerKind('job')} />
            {unit.kind === 'repeat' && typeof value === 'string' && value.trim() ? (
              <Button title="解除" onPress={() => setParam('jobName', undefined)} />
            ) : null}
          </View>
        ) : paramDef.type === 'enum' ? (
          <Button
            title={`${labelOfOption(paramDef.key, String(value ?? paramDef.default ?? '未選択'))} を選択`}
            onPress={() => setEnumPicker({ key: paramDef.key, label: paramDef.label, options: paramDef.options ?? [], current: String(value ?? paramDef.default ?? '') })}
          />
        ) : paramDef.type === 'boolean' ? (
          <View style={styles.row}>
            <Text>{value === undefined ? `未設定（既定値: ${paramDef.default ? '有効' : '無効'}）` : value ? '有効' : '無効'}</Text>
            <Switch
              value={Boolean(value ?? paramDef.default ?? false)}
              onValueChange={(v) => setParam(paramDef.key, v)}
            />
          </View>
        ) : paramDef.type === 'string' && paramDef.key === 'until' ? (
          <ExpressionInput
            mode="condition"
            allowEmpty
            value={typeof value === 'string' ? value : ''}
            placeholder="例: 本体検査001.ok（空欄=上限まで）"
            blocks={repeatUntilBlocks(priorBlocks, unit)}
            variableNames={variableNames}
            onChange={(text) => setParam(paramDef.key, text)}
          />
        ) : paramDef.type === 'string' && paramDef.key === 'expression' && unit.kind === 'arithmetic' ? (
          <ExpressionInput
            mode="arithmetic"
            multiline
            value={typeof value === 'string' ? value : ''}
            placeholder={paramDef.default !== undefined ? `既定値: ${String(paramDef.default)}` : '例: job.NG数 = job.NG数 + 1'}
            blocks={priorBlocks}
            variableNames={variableNames}
            onChange={(text) => setParam(paramDef.key, text)}
          />
        ) : paramDef.type === 'string' ? (
          <TextInput
            style={[styles.input, paramDef.key === 'expression' && styles.multiline]}
            multiline={paramDef.key === 'expression'}
            value={typeof value === 'string' ? value : ''}
            placeholder={paramDef.default !== undefined ? `既定値: ${String(paramDef.default)}` : ''}
            onChangeText={(text) => setParam(paramDef.key, text)}
          />
        ) : (
          <>
            <TextInput
              style={styles.input}
              keyboardType="numeric"
              value={numberDrafts[paramDef.key] ?? (value === undefined ? '' : String(value))}
              placeholder={paramDef.default !== undefined ? `既定値: ${String(paramDef.default)}` : '未設定'}
              onChangeText={(text) => {
                setNumberDrafts((prev) => ({ ...prev, [paramDef.key]: text }));
                if (paramError(paramDef, text)) return; // show error, do not propagate, do not clamp
                setParam(paramDef.key, text.trim() === '' ? undefined : Number(text));
              }}
            />
            {numberDrafts[paramDef.key] !== undefined && paramError(paramDef, numberDrafts[paramDef.key]) ? (
              <Text style={styles.error}>{paramError(paramDef, numberDrafts[paramDef.key])}</Text>
            ) : null}
          </>
        )}
      </View>
    );
  };

  const judgement = unit.judgement ?? [];
  const setJudgement = (next: JudgementCondition[]) => onChange({ ...unit, judgement: next });

  const renderJudgementRow = (cond: JudgementCondition, index: number) => {
    const outputs = def?.outputs ?? [];
    const draftKey = (field: 'min' | 'max') => `${index}:${field}`;
    const draftValue = (field: 'min' | 'max') =>
      judgementDrafts[draftKey(field)] ?? (cond[field] === undefined ? '' : String(cond[field]));
    const rowError = (() => {
      for (const field of ['min', 'max'] as const) {
        const text = draftValue(field);
        if (text.trim() !== '' && !Number.isFinite(Number(text))) return '数値を入力してください';
      }
      const min = draftValue('min').trim() === '' ? undefined : Number(draftValue('min'));
      const max = draftValue('max').trim() === '' ? undefined : Number(draftValue('max'));
      if (min !== undefined && max !== undefined && min > max) return '下限が上限より大きくなっています';
      return null;
    })();
    const updateBound = (field: 'min' | 'max', text: string) => {
      setJudgementDrafts((prev) => ({ ...prev, [draftKey(field)]: text }));
      if (text.trim() !== '' && !Number.isFinite(Number(text))) return;
      const next = judgement.map((c, i) => {
        if (i !== index) return c;
        const updated = { ...c };
        if (text.trim() === '') delete updated[field];
        else updated[field] = Number(text);
        return updated;
      });
      const updated = next[index];
      if (updated.min !== undefined && updated.max !== undefined && updated.min > updated.max) return;
      setJudgement(next);
    };
    return (
      <View key={index} style={styles.judgementRow}>
        {outputs.length ? (
          <Button
            title={`${outputs.find((o) => o.key === cond.output.replace(/[[.].*$/, ''))?.label ?? cond.output} を選択`}
            onPress={() => setJudgementPicker({ index, field: 'output', title: '出力項目を選択', items: outputs.map((o) => ({ label: `${o.label}（${o.key}）`, value: o.key })), current: cond.output.replace(/[[.].*$/, '') })}
          />
        ) : <Text style={styles.meta}>出力項目が定義されていません: {cond.output}</Text>}
        <View style={styles.row}>
          <TextInput
            style={[styles.input, styles.boundInput]}
            keyboardType="numeric"
            placeholder="下限"
            value={draftValue('min')}
            onChangeText={(text) => updateBound('min', text)}
          />
          <Text>〜</Text>
          <TextInput
            style={[styles.input, styles.boundInput]}
            keyboardType="numeric"
            placeholder="上限"
            value={draftValue('max')}
            onChangeText={(text) => updateBound('max', text)}
          />
          <Button title="✕" onPress={() => setJudgement(judgement.filter((_, i) => i !== index))} />
        </View>
        <View style={styles.row}>
          <Text style={styles.meta}>一致条件（任意）</Text>
          <TextInput style={[styles.input, styles.boundInput]} placeholder="空なら上下限のみ" defaultValue={cond.equals === undefined ? '' : String(cond.equals)} onEndEditing={(e) => { const text = e.nativeEvent.text.trim(); setJudgement(judgement.map((c, i) => { if (i !== index) return c; const updated = { ...c }; if (text === '') delete updated.equals; else updated.equals = Number.isFinite(Number(text)) && text !== '' && !isNaN(Number(text)) && /^[0-9.\-]+$/.test(text) ? Number(text) : text; return updated; })); }} />
        </View>
        {rowError ? <Text style={styles.error}>{rowError}</Text> : null}
      </View>
    );
  };

  const applyJson = () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonDraft);
    } catch (e) {
      setJsonError(`JSONとして読めません: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setJsonError('ユニットはJSONオブジェクトでなければなりません');
      return;
    }
    const next = parsed as FlowUnit;
    if (typeof next.name !== 'string' || typeof next.kind !== 'string') {
      setJsonError('nameとkindが必要です');
      return;
    }
    const candidate = { ...next, id: unit.id };
    if (onApplyJson) {
      // App runs migration + validateJob against the real
      // system/jobs and commits only when clean.
      const error = onApplyJson(candidate);
      if (error) {
        setJsonError(error);
        return;
      }
    } else {
      const result = validateJob(
        { name: 'import', version: 1, units: [candidate], variables: [], finalJudgementExpression: 'true', imageSave: 'none' },
        {},
      );
      const relevant = [...result.errors, ...result.warnings.filter((w) => w.code === 'unknown-key')];
      if (relevant.length) {
        setJsonError(relevant.map((issue) => `${issue.path}: ${issue.message}`).join('\n'));
        return;
      }
      onChange(candidate);
    }
    setJsonError(null);
    setNameDraft(next.name);
    setNumberDrafts({});
    setJudgementDrafts({});
    setMode('form');
  };

  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Text style={styles.cardTitle}>{def ? `${def.label}` : unit.kind}</Text>
        <View style={styles.row}>
          <Pressable style={[styles.chip, mode === 'form' && styles.chipActive]} onPress={() => setMode('form')}>
            <Text>フォーム</Text>
          </Pressable>
          <Pressable
            style={[styles.chip, mode === 'json' && styles.chipActive]}
            onPress={() => {
              setJsonDraft(JSON.stringify(unit, null, 2));
              setJsonError(null);
              setMode('json');
            }}
          >
            <Text>JSON</Text>
          </Pressable>
        </View>
      </View>
      {def?.implemented === 'unimplemented' ? <Text style={styles.warning}>このブロックは未実装です。{def.note ?? ''}</Text> : null}
      {def?.implemented === 'partial' ? <Text style={styles.warning}>部分実装です。{def.note ?? ''}</Text> : null}
      {!def ? <Text style={styles.error}>未知のユニット種別です: {unit.kind}{unit.inspectionType ? ` / ${unit.inspectionType}` : ''}</Text> : null}

      {mode === 'json' ? (
        <>
          <TextInput
            style={[styles.input, styles.jsonInput]}
            multiline
            value={jsonDraft}
            onChangeText={setJsonDraft}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {jsonError ? <Text style={styles.error}>{jsonError}</Text> : null}
          <Button title="JSONを適用" onPress={applyJson} />
        </>
      ) : (
        <>
          <View style={styles.field}>
            <Text style={styles.label}>ブロック名</Text>
            <TextInput
              style={styles.input}
              value={nameDraft}
              onChangeText={setNameDraft}
              onEndEditing={commitName}
              autoCapitalize="none"
              autoCorrect={false}
            />
            {nameError ? <Text style={styles.error}>{nameError}</Text> : null}
            <Text style={styles.meta}>式はこの名前で参照します。改名の確定は入力欄を離れたときです。</Text>
          </View>

          <View style={styles.row}>
            <Text style={styles.label}>ログを保存（画像・数値）</Text>
            <Switch
              value={Boolean(unit.saveLog)}
              onValueChange={(v) => onChange({ ...unit, saveLog: v })}
            />
          </View>

          {(unit.kind === 'inspection' || unit.kind === 'preprocess' || unit.kind === 'position-correction' || unit.kind === 'mask-op' || unit.kind === 'track' || unit.kind === 'image-save') ? (
            <View style={styles.field}>
              <Text style={styles.label}>{unit.kind === 'inspection' || unit.kind === 'image-save' ? '撮像ブロック（必須）' : unit.kind === 'mask-op' ? '基準画像ブロック（システムROI使用時・任意）' : unit.kind === 'track' ? '基準画像ブロック（任意）' : '入力画像ブロック（必須）'}</Text>
              {unit.captureBlockName ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, captureBlockName: undefined })}><Text>{unit.captureBlockName} ×</Text></Pressable></View> : (unit.kind === 'mask-op' || unit.kind === 'track') ? <Text style={styles.meta}>未設定（省略可）</Text> : <Text style={styles.error}>未設定です</Text>}
              <Button title="撮像ブロックを追加" onPress={() => setPickerKind('image')} />
            </View>
          ) : null}
          {unit.kind === 'mask-op' ? (
            <>
              <View style={styles.field}>
                <Text style={styles.label}>第1入力（maskInput1：先行マスクブロック または システムROI）</Text>
                {unit.maskInput1 ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, maskInput1: undefined })}><Text>{unit.maskInput1} ×</Text></Pressable></View> : <Text style={styles.error}>未設定です</Text>}
                <Button title="第1入力を選択" onPress={() => setPickerKind('maskInput1')} />
              </View>
              {['union', 'intersection', 'difference'].includes(String(params.operation ?? 'union')) ? (
                <View style={styles.field}>
                  <Text style={styles.label}>{String(params.operation) === 'difference' ? '第2入力（maskInput2：第1入力から引くマスク）' : '第2入力（maskInput2：先行マスクブロック または システムROI）'}</Text>
                  {unit.maskInput2 ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, maskInput2: undefined })}><Text>{unit.maskInput2} ×</Text></Pressable></View> : <Text style={String(params.operation) === 'difference' ? styles.error : styles.meta}>未設定です</Text>}
                  <Button title="第2入力を選択" onPress={() => setPickerKind('maskInput2')} />
                </View>
              ) : null}
            </>
          ) : null}
          {(unit.kind === 'inspection' || unit.kind === 'preprocess' || unit.kind === 'position-correction' || unit.kind === 'track' || unit.kind === 'image-save') ? (
            <View style={styles.field}>
              <Text style={styles.label}>{unit.kind === 'inspection'
                ? 'ROI（処理範囲。必須、システムROIは複数可）'
                : unit.kind === 'preprocess'
                  ? 'ROI（ROI内だけに前処理を適用、未設定は全画面）'
                  : unit.kind === 'track'
                    ? 'ROI（追跡対象は先行ブロックの出力が必須。判定用システムROIは任意）'
                    : unit.kind === 'image-save'
                      ? 'ROI（切り抜き範囲。任意、システムROIは複数可。未設定は全画面）'
                      : 'ROI（探索範囲、未設定は全画面）'}</Text>
              {isRoiProducerUnit(unit) ? <Text style={styles.meta}>このブロックはROI（RetRoi）を出力します。使う側の後続ブロックで「ROIを選択」からこのブロックを選んでください。ここでの選択は、このブロックの処理範囲です。</Text> : null}
              <View style={{flexDirection:'row',flexWrap:'wrap',gap:6,alignItems:'center'}}>{(unit.roiRefs ?? []).map((name) => <View key={name} style={{flexDirection:'row',alignItems:'center',gap:4}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, roiRefs: (unit.roiRefs ?? []).filter((x) => x !== name) })}><Text>システムROI: {name} ×</Text></Pressable>{onEditRoi ? <Button title="ROIを編集" onPress={() => onEditRoi(name)} /> : null}</View>)}{unit.roiBlockName ? <Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, roiBlockName: undefined })}><Text>先行ブロックの出力: {unit.roiBlockName} ×</Text></Pressable> : null}</View>
              {unit.kind === 'inspection' && !(unit.roiRefs?.length) && !unit.roiBlockName ? <Text style={styles.error}>ROIが未設定です。システムROIか先行ブロックの出力を選択してください</Text> : null}
              {unit.kind === 'track' && !unit.roiBlockName ? <Text style={styles.error}>追跡対象（先行ブロックの出力）が未設定です</Text> : null}
              {unit.kind === 'track' && (String(params.crossLine ?? '') === 'roi-enter' || String(params.crossLine ?? '').startsWith('roi-line')) && !(unit.roiRefs?.length) ? <Text style={styles.error}>この判定モードにはシステムROI（roiRefs）が必要です</Text> : null}
              {unit.kind !== 'inspection' && unit.kind !== 'track' && !(unit.roiRefs?.length) && !unit.roiBlockName ? <Text style={styles.meta}>未設定です（全画面が対象）</Text> : null}
              <Button title="ROIを選択" onPress={() => setPickerKind('roi')} />
            </View>
          ) : null}
          {requiredModelKind(unit) ? (
            <View style={styles.field}>
              <Text style={styles.label}>モデル（{MODEL_KIND_LABELS[requiredModelKind(unit)!]}、選択すると参照します）</Text>
              {unit.modelName ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6,alignItems:'center'}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, modelName: undefined })}><Text>{unit.modelName} ×</Text></Pressable>{onEditModel ? <Button title="モデルを編集" onPress={() => onEditModel(unit.modelName!)} /> : null}</View> : <Text style={unit.kind === 'position-correction' ? styles.meta : styles.error}>{unit.kind === 'position-correction' ? '未選択です（マスター画像でも可）' : '未選択です。モデルタブで定義して選択してください'}</Text>}
              <Button title="モデルを選択" onPress={() => setPickerKind('model')} />
            </View>
          ) : null}
          {unit.kind === 'position-correction' ? (
            <View style={styles.field}>
              <Text style={styles.label}>マスター画像</Text>
              {unit.masterImageName ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, masterImageName: undefined, masterImageId: undefined })}><Text>{unit.masterImageName} ×</Text></Pressable></View> : <Text style={styles.meta}>未選択（マスター画像を選択）</Text>}
              <Button title="マスター画像を選択" onPress={() => setPickerKind('master')} />
            </View>
          ) : null}
          {unit.kind === 'logic' ? (
            <View style={styles.field}>
              <Text style={styles.label}>対象ブロック（必須、複数可）</Text>
              <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{(unit.targetBlockNames ?? []).map((name) => <Pressable key={name} style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, targetBlockNames: (unit.targetBlockNames ?? []).filter((x) => x !== name) })}><Text>{name} ×</Text></Pressable>)}</View>
              {!(unit.targetBlockNames?.length) ? <Text style={styles.error}>対象ブロックが未設定です</Text> : null}
              <Button title="対象ブロックを追加" onPress={() => setPickerKind('logic')} />
            </View>
          ) : null}
          {unit.kind === 'preprocess' ? (
            <View style={styles.field}>
              <Text style={styles.label}>システム前処理（選択すると参照します）</Text>
              {unit.preprocessRefName ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6,alignItems:'center'}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, preprocessRefName: undefined })}><Text>{unit.preprocessRefName} ×</Text></Pressable>{onEditPreprocess ? <Button title="前処理を編集" onPress={() => onEditPreprocess(unit.preprocessRefName!)} /> : null}</View> : <Text style={styles.meta}>未選択です。前処理タブで定義して選択してください</Text>}
              <Button title="システム前処理を選択" onPress={() => setPickerKind('preprocessRef')} />
              {onPreviewPreprocess ? <Button title="処理後画像を確認" onPress={() => onPreviewPreprocess(unit)} /> : null}
            </View>
          ) : null}
          <SelectionPicker
            visible={pickerKind !== null}
            title={pickerKind === 'job' ? '実行ジョブを選択' : pickerKind === 'model' ? 'モデルを選択' : pickerKind === 'roi' ? 'ROIを選択' : pickerKind === 'preprocessRef' ? 'システム前処理を選択' : pickerKind === 'logic' ? '対象ブロックを選択' : pickerKind === 'master' ? 'マスター画像を選択' : pickerKind === 'maskInput1' ? '第1入力（マスクブロック / ROI）を選択' : pickerKind === 'maskInput2' ? '第2入力（マスクブロック / ROI）を選択' : pickerKind === 'captureCondition' ? '撮像条件を選択' : '撮像ブロックを選択'}
            items={pickerKind === 'job' ? [
              ...(unit.kind === 'repeat' ? [{ label: '未選択（本体ブロックを実行）', value: '' }] : []),
              ...jobNames.map((name) => ({ label: name, value: name })),
            ] : pickerKind === 'model' ? modelNames.map((name) => ({ label: name, value: name, deletable: deletableNames.model?.has(name) ?? false }))
              : pickerKind === 'roi' ? [...roiNames.map((name) => ({ label: `システムROI: ${name}`, value: `sys:${name}`, deletable: deletableNames.roi?.has(name) ?? false })), ...(roiBlockNames ?? []).map((name) => ({ label: `先行ブロックの出力: ${name}`, value: `block:${name}` }))]
              : pickerKind === 'preprocessRef' ? preprocessDefNames.map((name) => ({ label: name, value: name, deletable: deletableNames.preprocess?.has(name) ?? false }))
              : pickerKind === 'master' ? masters.map((m) => ({ label: m.name, value: m.name, deletable: deletableNames.master?.has(m.name) ?? false }))
              : pickerKind === 'captureCondition' ? captureConditions.map((c) => ({ label: c.name, value: c.name, deletable: deletableNames.captureCondition?.has(c.name) ?? false }))
              : pickerKind === 'logic' ? blockNames : (pickerKind === 'maskInput1' || pickerKind === 'maskInput2') ? [...(roiBlockNames ?? []), ...roiNames] : imageBlockNames}
            selectedValue={pickerKind === 'model' ? unit.modelName : pickerKind === 'captureCondition' ? unit.captureUnitName : pickerKind === 'preprocessRef' ? unit.preprocessRefName : pickerKind === 'master' ? unit.masterImageName : pickerKind === 'maskInput1' ? unit.maskInput1 : pickerKind === 'maskInput2' ? unit.maskInput2 : pickerKind === 'image' ? unit.captureBlockName : undefined}
            onDelete={onDeleteDefinition ? (item) => {
              const category = pickerKind === 'model' ? 'model' : pickerKind === 'roi' ? 'roi' : pickerKind === 'preprocessRef' ? 'preprocess' : pickerKind === 'master' ? 'master' : pickerKind === 'captureCondition' ? 'captureCondition' : null;
              if (category) onDeleteDefinition(category, category === 'roi' && item.startsWith('sys:') ? item.slice(4) : item);
            } : undefined}
            deleteNoun={pickerKind === 'model' ? 'モデル' : pickerKind === 'roi' ? 'ROI' : pickerKind === 'preprocessRef' ? '前処理' : pickerKind === 'master' ? 'マスター画像' : '撮像条件'}
            onPick={(item) => {
              if (pickerKind === 'model') onChange({ ...unit, modelName: item });
              else if (pickerKind === 'roi') { if (item.startsWith('block:')) onChange({ ...unit, roiBlockName: item.slice(6) }); else onChange({ ...unit, roiRefs: [...new Set([...(unit.roiRefs ?? []), item.startsWith('sys:') ? item.slice(4) : item])] }); }
              else if (pickerKind === 'preprocessRef') onChange({ ...unit, preprocessRefName: item });
              else if (pickerKind === 'logic') onChange({ ...unit, targetBlockNames: [...new Set([...(unit.targetBlockNames ?? []), item])] });
              else if (pickerKind === 'master') onChange({ ...unit, masterImageName: item, masterImageId: masters.find((m) => m.name === item)?.id });
              else if (pickerKind === 'maskInput1') onChange({ ...unit, maskInput1: item });
              else if (pickerKind === 'maskInput2') onChange({ ...unit, maskInput2: item });
              else if (pickerKind === 'job') setParam('jobName', item ? item : undefined);
              else if (pickerKind === 'captureCondition') onChange({ ...unit, captureUnitName: item, captureUnitId: captureConditions.find((c) => c.name === item)?.id });
              else onChange({ ...unit, captureBlockName: item });
              setPickerKind(null);
            }}
            extraAction={
              pickerKind === 'model' && onAddModel && requiredModelKind(unit)
                ? { title: 'モデル追加', onPress: () => { const name = onAddModel(requiredModelKind(unit)!); onChange({ ...unit, modelName: name }); setPickerKind(null); } }
                : pickerKind === 'preprocessRef' && onAddPreprocess
                ? { title: '前処理追加', onPress: () => { const name = onAddPreprocess(); onChange({ ...unit, preprocessRefName: name }); setPickerKind(null); } }
                : pickerKind === 'roi' && onAddRoi
                  ? { title: 'ROI追加', onPress: () => { const name = onAddRoi(); onChange({ ...unit, roiRefs: [...new Set([...(unit.roiRefs ?? []), name])] }); setPickerKind(null); } }
                  : undefined
            }
            onCancel={() => setPickerKind(null)}
          />
          <SelectionPicker
            visible={enumPicker !== null}
            title={`${enumPicker?.label ?? ''}を選択`}
            items={(enumPicker?.options ?? []).map((o) => ({ label: enumPicker?.key === 'stopOn' ? stopOnLabel(o) : enumOptionLabel(o), value: o }))}
            selectedValue={enumPicker?.current}
            onPick={(option) => { if (enumPicker) setParam(enumPicker.key, option); setEnumPicker(null); }}
            onCancel={() => setEnumPicker(null)}
          />
          <SelectionPicker
            visible={judgementPicker !== null}
            title={judgementPicker?.title ?? ''}
            items={judgementPicker?.items ?? []}
            selectedValue={judgementPicker?.current}
            onPick={(item) => {
              if (judgementPicker) {
                const { index, field } = judgementPicker;
                setJudgement(judgement.map((c, i) => (i === index ? { ...c, [field]: item } : c)));
              }
              setJudgementPicker(null);
            }}
            onCancel={() => setJudgementPicker(null)}
          />

          {unit.kind === 'capture' ? (
            <View style={styles.field}>
              <Text style={styles.label}>撮像条件（captureUnitName）</Text>
              <TextInput
                style={styles.input}
                value={unit.captureUnitName ?? ''}
                placeholder="システム登録の撮像条件名"
                onChangeText={(text) => onChange({ ...unit, captureUnitName: text, captureUnitId: captureConditions.find((c) => c.name === text)?.id })}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <Button title="撮像条件を選択" onPress={() => setPickerKind('captureCondition')} />
            </View>
          ) : null}

          {(def?.params ?? []).map(renderParam)}
          {def && def.params.length === 0 ? <Text style={styles.meta}>このブロックにパラメータはありません。</Text> : null}

          {unknownKeys.map((key) => (
            <View key={key} style={styles.row}>
              <Text style={styles.warning}>
                {key}: {LEGACY_JUDGEMENT_PARAMS.includes(key) || key === 'jobId'
                  ? '旧形式のキーです（judgementリスト／jobNameへの移行を推奨）'
                  : '未知のキー（無視されます）'}
                {' = '}{JSON.stringify(params[key])}
              </Text>
              <Button title="✕" onPress={() => setParam(key, undefined)} />
            </View>
          ))}

          <Text style={styles.section}>判定（上下限）</Text>
          {judgement.map(renderJudgementRow)}
          <Button
            title="判定条件を追加"
            onPress={() => {
              const first = def?.outputs.find((o) => o.type === 'number' || o.type === 'integer') ?? def?.outputs[0];
              setJudgement([...judgement, { output: first?.key ?? 'count', min: 0 }]);
            }}
          />
          <View style={styles.field}>
            <Text style={styles.label}>判定式（任意）</Text>
            <ExpressionInput
              mode="unit-judgement"
              allowEmpty
              value={unit.judgementExpression ?? ''}
              placeholder="例: count >= 1 and area >= 100"
              selfBlock={unit}
              variableNames={variableNames}
              onChange={(text) => onChange({ ...unit, judgementExpression: text === '' ? undefined : text })}
            />
            <Text style={styles.meta}>出力キーをそのまま参照できます。上下限と両方ある場合は両方成立でOKです。</Text>
          </View>
          <Text style={styles.meta}>判定式以外の設定はこのフォームで完結します。JSONモードはエージェント向けの確認・一括編集用です。</Text>
        </>
      )}
    </View>
  );
}

export default UnitSettingsEditor;

const styles = StyleSheet.create({
  card: { backgroundColor: 'white', borderRadius: 12, padding: 14, gap: 10, elevation: 2 },
  cardTitle: { fontSize: 17, fontWeight: '700' },
  section: { fontSize: 16, fontWeight: '700', marginTop: 8 },
  label: { fontWeight: '600', marginTop: 4 },
  meta: { color: '#555', fontSize: 12 },
  error: { color: '#c62828', fontSize: 12 },
  warning: { color: '#e65100', fontSize: 12, flexShrink: 1 },
  field: { gap: 4 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  multiline: { minHeight: 80, textAlignVertical: 'top' },
  jsonInput: { minHeight: 260, textAlignVertical: 'top', fontSize: 12 },
  boundInput: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  chip: { backgroundColor: '#e3edf7', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, marginRight: 8 },
  chipActive: { backgroundColor: '#90caf9' },
  judgementRow: { gap: 6, borderWidth: 1, borderColor: '#e0e0e0', borderRadius: 8, padding: 8 },
});

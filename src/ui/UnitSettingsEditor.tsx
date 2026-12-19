import React, { useEffect, useMemo, useState } from 'react';
import { Button, FlatList, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import type { FlowUnit, JudgementCondition } from '../core/types';
import { LEGACY_JUDGEMENT_PARAMS, PREPROCESS_TYPES, findUnitType, type ParamDef } from '../core/unitCatalog';
import { isValidName } from '../core/validate';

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
  captureConditionNames?: string[];
  imageBlockNames?: string[];
  roiNames?: string[];
  onPreviewPreprocess?: (unit: FlowUnit) => void;
  /** Earlier block names in the job, for AND/OR target selection. */
  blockNames?: string[];
  masterNames?: string[];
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

export function UnitSettingsEditor({ unit, onChange, existingNames = [], captureConditionNames = [], imageBlockNames = [], roiNames = [], onPreviewPreprocess, blockNames = [], masterNames = [] }: UnitSettingsEditorProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [openSteps,setOpenSteps]=useState<Set<number>>(new Set());
  const [pickerKind, setPickerKind] = useState<null | 'image' | 'roi' | 'preprocess' | 'logic' | 'master' | 'roiBlock'>(null);
  const [pickerQuery, setPickerQuery] = useState('');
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
    const value = params[paramDef.key];
    const meta = [
      paramDef.unit ? `単位: ${paramDef.unit}` : null,
      paramDef.min !== undefined || paramDef.max !== undefined
        ? `範囲: ${paramDef.min ?? '-∞'}〜${paramDef.max ?? '∞'}`
        : null,
      paramDef.default !== undefined ? `既定値: ${String(paramDef.default)}` : null,
    ].filter(Boolean).join(' / ');
    return (
      <View key={paramDef.key} style={styles.field}>
        <Text style={styles.label}>{paramDef.label}（{paramDef.key}）</Text>
        {meta ? <Text style={styles.meta}>{meta}</Text> : null}
        {paramDef.description ? <Text style={styles.meta}>{paramDef.description}</Text> : null}
        {paramDef.type === 'enum' ? (
          <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
            {(paramDef.options ?? []).map((option) => (
              <Pressable
                key={option}
                style={[styles.chip, (value ?? paramDef.default) === option && styles.chipActive]}
                onPress={() => setParam(paramDef.key, option)}
              >
                <Text>{option}</Text>
              </Pressable>
            ))}
          </View>
        ) : paramDef.type === 'boolean' ? (
          <View style={styles.row}>
            <Text>{value === undefined ? `未設定（既定値: ${String(paramDef.default ?? false)}）` : String(value)}</Text>
            <Switch
              value={Boolean(value ?? paramDef.default ?? false)}
              onValueChange={(v) => setParam(paramDef.key, v)}
            />
          </View>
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
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
          {[...(unit.roiRefs ?? []), ...(unit.rois ?? []).map((r) => r.name)].map((name) => (
            <Pressable key={name} style={[styles.chip, cond.roi === name && styles.chipActive]} onPress={() => setJudgement(judgement.map((c, i) => (i === index ? { ...c, roi: name } : c)))}>
              <Text>ROI: {name}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
          {outputs.map((o) => (
            <Pressable
              key={o.key}
              style={[styles.chip, cond.output.replace(/[[.].*$/, '') === o.key && styles.chipActive]}
              onPress={() => setJudgement(judgement.map((c, i) => (i === index ? { ...c, output: o.key } : c)))}
            >
              <Text>{o.label}（{o.key}）</Text>
            </Pressable>
          ))}
          {outputs.length === 0 ? <Text style={styles.meta}>出力項目が定義されていません: {cond.output}</Text> : null}
        </View>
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
          <Button title="削除" onPress={() => setJudgement(judgement.filter((_, i) => i !== index))} />
        </View>
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
          {(['all','any','max','min','mean','count'] as const).map((agg) => (
            <Pressable key={agg} style={[styles.chip, (cond.aggregate ?? 'all') === agg && styles.chipActive]} onPress={() => setJudgement(judgement.map((c, i) => (i === index ? { ...c, aggregate: agg } : c)))}>
              <Text>{agg === 'all' ? '全要素' : agg === 'any' ? '1つでも' : agg === 'max' ? '最大' : agg === 'min' ? '最小' : agg === 'mean' ? '平均' : '個数'}</Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.row}>
          <Text style={styles.meta}>配列指定（任意）</Text>
          <TextInput style={[styles.input, styles.boundInput]} placeholder="例: [0] [*] [1:5] [:10] [5:] .width" defaultValue={cond.output.replace(/^[A-Za-z_][\w]*/, '')} onEndEditing={(e) => { const suffix = e.nativeEvent.text.trim(); const base = cond.output.replace(/[[.].*$/, ''); setJudgement(judgement.map((c, i) => (i === index ? { ...c, output: base + suffix } : c))); }} />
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
    setJsonError(null);
    setNameDraft(next.name);
    setNumberDrafts({});
    setJudgementDrafts({});
    onChange({ ...next, id: unit.id });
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

          {(unit.kind === 'inspection' || unit.kind === 'preprocess' || unit.kind === 'position-correction') ? (
            <View style={styles.field}>
              <Text style={styles.label}>{unit.kind === 'inspection' ? '撮像ブロック（必須）' : '入力画像ブロック（必須）'}</Text>
              {unit.captureBlockName ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, captureBlockName: undefined })}><Text>{unit.captureBlockName} ×</Text></Pressable></View> : <Text style={styles.error}>未設定です</Text>}
              <Button title="撮像ブロックを追加" onPress={() => setPickerKind('image')} />
            </View>
          ) : null}
          {unit.kind === 'inspection' ? (
            <View style={styles.field}>
              <Text style={styles.label}>ROI（必須、複数可）</Text>
              <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{(unit.roiRefs ?? []).map((name) => <Pressable key={name} style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, roiRefs: (unit.roiRefs ?? []).filter((x) => x !== name) })}><Text>{name} ×</Text></Pressable>)}</View>
              {unit.roiBlockName ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, roiBlockName: undefined })}><Text>ROI出力: {unit.roiBlockName} ×</Text></Pressable></View> : null}
              {!(unit.roiRefs?.length) && !(unit.rois?.length) && !unit.roiBlockName ? <Text style={styles.error}>ROIが未設定です</Text> : null}
              <Button title="ROIを追加" onPress={() => setPickerKind('roi')} />
              <Button title="ROI出力ブロックを選択" onPress={() => setPickerKind('roiBlock')} />
            </View>
          ) : null}
          {unit.kind === 'position-correction' ? (
            <View style={styles.field}>
              <Text style={styles.label}>マスター画像</Text>
              {unit.masterImageName ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}><Pressable style={[styles.chip,styles.chipActive]} onPress={() => onChange({ ...unit, masterImageName: undefined })}><Text>{unit.masterImageName} ×</Text></Pressable></View> : <Text style={styles.meta}>未選択（テンプレート画像URIで指定も可）</Text>}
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
              <Text style={styles.label}>前処理ステップ</Text>
              {(unit.preprocess ?? []).map((step, i) => {
                const def = PREPROCESS_TYPES.find((t) => t.type === step.type);
                return (
                  <View key={i} style={styles.card}>
                    <Pressable onPress={() => setOpenSteps(prev => { const n = new Set(prev); n.has(i) ? n.delete(i) : n.add(i); return n; })}><Text style={styles.label}>{openSteps.has(i) ? '▼' : '▶'} {i + 1}. {def?.label ?? step.type}</Text></Pressable>
                    {openSteps.has(i) ? <>
                    {(def?.params ?? []).map((pd) => (
                      <View key={pd.key} style={styles.field}>
                        <Text style={styles.meta}>{pd.label}（{pd.key}）</Text>
                        {pd.type === 'enum' ? (
                          <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{(pd.options ?? []).map((o) => <Pressable key={o} style={[styles.chip, String(step.params?.[pd.key] ?? pd.default) === o && styles.chipActive]} onPress={() => onChange({ ...unit, preprocess: (unit.preprocess ?? []).map((x, j) => j === i ? { ...x, params: { ...x.params, [pd.key]: o } } : x) })}><Text>{o}</Text></Pressable>)}</View>
                        ) : (
                          <TextInput style={styles.input} keyboardType="numeric" defaultValue={String(step.params?.[pd.key] ?? pd.default ?? '')} onEndEditing={(e) => { const v = Number(e.nativeEvent.text); if (Number.isFinite(v)) onChange({ ...unit, preprocess: (unit.preprocess ?? []).map((x, j) => j === i ? { ...x, params: { ...x.params, [pd.key]: v } } : x) }); }} />
                        )}
                      </View>
                    ))}
                    <Button title="このステップを削除" onPress={() => onChange({ ...unit, preprocess: (unit.preprocess ?? []).filter((_, j) => j !== i) })} />
                    </> : null}
                  </View>
                );
              })}
              <Button title="前処理ステップを追加" onPress={() => setPickerKind('preprocess')} />
              {onPreviewPreprocess ? <Button title="処理後画像を確認" onPress={() => onPreviewPreprocess(unit)} /> : null}
            </View>
          ) : null}
          <Modal visible={pickerKind !== null} animationType="slide">
            <View style={{ flex: 1, padding: 16, gap: 12 }}>
              <Text style={styles.label}>{pickerKind === 'roi' ? 'ROIを選択' : pickerKind === 'preprocess' ? '前処理を選択' : pickerKind === 'logic' ? '対象ブロックを選択' : pickerKind === 'master' ? 'マスター画像を選択' : pickerKind === 'roiBlock' ? 'ROI出力ブロックを選択' : '撮像ブロックを選択'}</Text>
              <TextInput style={styles.input} placeholder="検索" value={pickerQuery} onChangeText={setPickerQuery} autoCapitalize="none" autoCorrect={false} />
              <FlatList
                data={(pickerKind === 'roi' ? roiNames : pickerKind === 'preprocess' ? PREPROCESS_TYPES.map((t) => t.label) : pickerKind === 'logic' ? blockNames : pickerKind === 'master' ? masterNames : pickerKind === 'roiBlock' ? blockNames : imageBlockNames).filter((n) => n.includes(pickerQuery))}
                keyExtractor={(n) => n}
                renderItem={({ item }) => (
                  <Pressable style={[styles.chip, { marginBottom: 8 }]} onPress={() => {
                    if (pickerKind === 'roi') onChange({ ...unit, roiRefs: [...new Set([...(unit.roiRefs ?? []), item])] });
                    else if (pickerKind === 'preprocess') { const t = PREPROCESS_TYPES.find((x) => x.label === item); if (t) onChange({ ...unit, preprocess: [...(unit.preprocess ?? []), { id: `pre-${Date.now()}`, type: t.type, params: Object.fromEntries(t.params.filter((pd) => pd.default !== undefined).map((pd) => [pd.key, pd.default as string | number | boolean])) }] }); }
                    else if (pickerKind === 'logic') onChange({ ...unit, targetBlockNames: [...new Set([...(unit.targetBlockNames ?? []), item])] });
                    else if (pickerKind === 'master') onChange({ ...unit, masterImageName: item });
                    else if (pickerKind === 'roiBlock') onChange({ ...unit, roiBlockName: item });
                    else onChange({ ...unit, captureBlockName: item });
                    setPickerKind(null); setPickerQuery('');
                  }}><Text>{item}</Text></Pressable>
                )}
              />
              <Button title="キャンセル" onPress={() => { setPickerKind(null); setPickerQuery(''); }} />
            </View>
          </Modal>

          {unit.kind === 'capture' ? (
            <View style={styles.field}>
              <Text style={styles.label}>撮像条件（captureUnitName）</Text>
              <TextInput
                style={styles.input}
                value={unit.captureUnitName ?? ''}
                placeholder="システム登録の撮像条件名"
                onChangeText={(text) => onChange({ ...unit, captureUnitName: text })}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <Button title="撮像条件を選択" onPress={() => setPickerOpen(true)} />
              <Modal visible={pickerOpen} animationType="slide">
                <View style={{ flex: 1, padding: 16, gap: 12 }}>
                  <Text style={styles.label}>撮像条件を選択（{captureConditionNames.length}件）</Text>
                  <TextInput style={styles.input} placeholder="検索" value={pickerQuery} onChangeText={setPickerQuery} autoCapitalize="none" autoCorrect={false} />
                  <FlatList data={captureConditionNames.filter((n) => n.includes(pickerQuery))} keyExtractor={(n) => n} renderItem={({ item }) => (
                    <Pressable style={[styles.chip, unit.captureUnitName === item && styles.chipActive, { marginBottom: 8 }]} onPress={() => { onChange({ ...unit, captureUnitName: item }); setPickerOpen(false); }}>
                      <Text>{item}</Text>
                    </Pressable>
                  )} />
                  <Button title="キャンセル" onPress={() => setPickerOpen(false)} />
                </View>
              </Modal>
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
              <Button title="削除" onPress={() => setParam(key, undefined)} />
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
            <TextInput
              style={styles.input}
              value={unit.judgementExpression ?? ''}
              placeholder="例: count >= 1 and area >= 100"
              onChangeText={(text) => onChange({ ...unit, judgementExpression: text === '' ? undefined : text })}
              autoCapitalize="none"
              autoCorrect={false}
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

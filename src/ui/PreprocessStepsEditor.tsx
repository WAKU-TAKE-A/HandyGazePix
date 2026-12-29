import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppButton as Button } from './AppButton';
import type { PreprocessStep } from '../core/types';
import { PREPROCESS_TYPES } from '../core/unitCatalog';
import { enumOptionLabel } from '../core/labels';
import { SelectionPicker } from './SelectionPicker';

// Shared editor for preprocess steps: used by job preprocess blocks and by
// system-level preprocess definitions. Steps can be reordered (up/down),
// collapsed, added and removed. Settings are GUI controls only.
const RESIZE_PERCENT_PRESETS = [10, 20, 25, 50, 75] as const;

export function PreprocessStepsEditor({ steps, onChange, label = '前処理ステップ' }: {
  steps: PreprocessStep[];
  onChange: (steps: PreprocessStep[]) => void;
  label?: string;
}) {
  const [openSteps, setOpenSteps] = useState<Set<number>>(new Set());
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [enumPicker, setEnumPicker] = useState<null | { stepIndex: number; key: string; label: string; options: string[]; current: string }>(null);
  const [customPctAxes, setCustomPctAxes] = useState<Set<string>>(new Set());
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const updateParams = (i: number, patch: Record<string, string | number | boolean | undefined>) => {
    onChange(steps.map((x, j) => {
      if (j !== i) return x;
      const nextParams: Record<string, string | number | boolean> = { ...(x.params ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete nextParams[k];
        else nextParams[k] = v;
      }
      return { ...x, params: nextParams };
    }));
  };
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {steps.length ? <View style={styles.row}><Button title="全有効" onPress={() => onChange(steps.map((x) => ({ ...x, enabled: true })))} /><Button title="全無効" onPress={() => onChange(steps.map((x) => ({ ...x, enabled: false })))} /></View> : null}
      <Pressable style={styles.plus} onPress={() => setInsertAt(0)}><Text>＋ 前処理を追加</Text></Pressable>
      {steps.map((step, i) => {
        const def = PREPROCESS_TYPES.find((t) => t.type === step.type);
        const open = openSteps.has(i);
        const isResize = step.type === 'resize';
        const resizeMode = String(step.params?.mode ?? 'percent');
        return (
          <View key={step.id ?? i} style={{ gap: 6 }}>
          <View style={styles.card}>
            <View style={styles.row}>
              <Pressable style={{ flex: 1 }} onPress={() => setOpenSteps((prev) => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; })}>
                <Text style={[styles.label, step.enabled === false && { color: '#999' }]}>{open ? '▼' : '▶'} {i + 1}. {def?.label ?? step.type}{step.enabled === false ? '（無効）' : ''}</Text>
              </Pressable>
              <Button title={step.enabled === false ? '有効' : '無効'} onPress={() => onChange(steps.map((x, j) => j === i ? { ...x, enabled: x.enabled === false } : x))} />
              <Button title="↑" disabled={i === 0} onPress={() => move(i, -1)} />
              <Button title="↓" disabled={i >= steps.length - 1} onPress={() => move(i, 1)} />
            </View>
            {open ? <>
              {isResize ? (
                <View style={styles.field}>
                  <Text style={styles.meta}>指定方式</Text>
                  <View style={styles.chipRow}>
                    {(['pixel', 'percent'] as const).map((m) => (
                      <Pressable
                        key={m}
                        style={[styles.chip, resizeMode === m && styles.chipActive]}
                        onPress={() => {
                          if (m === resizeMode) return;
                          onChange(steps.map((x, j) => j === i ? { ...x, params: { mode: m } } : x));
                        }}
                      >
                        <Text>{enumOptionLabel(m)}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {resizeMode === 'pixel' ? (
                    <>
                      {([['width', '幅（px）'], ['height', '高さ（px）']] as const).map(([key, lbl]) => (
                        <View key={key} style={styles.field}>
                          <Text style={styles.meta}>{lbl}（{key}）</Text>
                          <TextInput
                            style={styles.input}
                            keyboardType="numeric"
                            placeholder="未設定（片方のみで比率維持）"
                            defaultValue={step.params?.[key] !== undefined ? String(step.params[key]) : ''}
                            onEndEditing={(e) => {
                              const raw = e.nativeEvent.text.trim();
                              if (!raw) { updateParams(i, { [key]: undefined }); return; }
                              const v = Number(raw);
                              if (Number.isFinite(v)) updateParams(i, { [key]: Math.round(v) });
                            }}
                          />
                        </View>
                      ))}
                      {step.params?.width === undefined && step.params?.height === undefined ? (
                        <Text style={styles.errorText}>幅または高さのどちらかを指定してください（未設定エラー）</Text>
                      ) : null}
                      <Text style={styles.meta}>※片方のみ設定した場合は縦横比を維持してリサイズされます</Text>
                    </>
                  ) : (
                    <>
                      {([['widthPercent', '幅（%）'], ['heightPercent', '高さ（%）']] as const).map(([key, lbl]) => {
                        const val = step.params?.[key];
                        const numVal = typeof val === 'number' ? val : undefined;
                        const isPreset = numVal !== undefined && (RESIZE_PERCENT_PRESETS as readonly number[]).includes(numVal);
                        const axisKey = `${step.id ?? i}:${key}`;
                        const showCustom = customPctAxes.has(axisKey) || (numVal !== undefined && !isPreset);
                        return (
                          <View key={key} style={styles.field}>
                            <Text style={styles.meta}>{lbl}（{key}）</Text>
                            <View style={styles.chipRow}>
                              {RESIZE_PERCENT_PRESETS.map((pct) => (
                                <Pressable
                                  key={pct}
                                  style={[styles.chip, !showCustom && numVal === pct && styles.chipActive]}
                                  onPress={() => {
                                    setCustomPctAxes((prev) => { const n = new Set(prev); n.delete(axisKey); return n; });
                                    updateParams(i, { [key]: pct });
                                  }}
                                >
                                  <Text>{pct}%</Text>
                                </Pressable>
                              ))}
                              <Pressable
                                style={[styles.chip, showCustom && styles.chipActive]}
                                onPress={() => setCustomPctAxes((prev) => { const n = new Set(prev); n.add(axisKey); return n; })}
                              >
                                <Text>自由入力</Text>
                              </Pressable>
                              <Pressable
                                style={[styles.chip, !showCustom && numVal === undefined && styles.chipActive]}
                                onPress={() => {
                                  setCustomPctAxes((prev) => { const n = new Set(prev); n.delete(axisKey); return n; });
                                  updateParams(i, { [key]: undefined });
                                }}
                              >
                                <Text>未設定</Text>
                              </Pressable>
                            </View>
                            {showCustom ? (
                              <TextInput
                                style={styles.input}
                                keyboardType="numeric"
                                placeholder="例: 33.3（1〜1000）"
                                defaultValue={numVal !== undefined ? String(numVal) : ''}
                                onEndEditing={(e) => {
                                  const raw = e.nativeEvent.text.trim();
                                  if (!raw) { updateParams(i, { [key]: undefined }); return; }
                                  const v = Number(raw);
                                  if (Number.isFinite(v)) updateParams(i, { [key]: v });
                                }}
                              />
                            ) : null}
                          </View>
                        );
                      })}
                      {step.params?.widthPercent === undefined && step.params?.heightPercent === undefined ? (
                        <Text style={styles.errorText}>幅％または高さ％のどちらかを指定してください（未設定エラー）</Text>
                      ) : null}
                      <Text style={styles.meta}>※片方のみ設定した場合は縦横同じ比率でリサイズされます</Text>
                    </>
                  )}
                </View>
              ) : (def?.params ?? []).map((pd) => (
                <View key={pd.key} style={styles.field}>
                  <Text style={styles.meta}>{pd.label}（{pd.key}）</Text>
                  {pd.type === 'enum' ? (
                    <Button title={`${enumOptionLabel(String(step.params?.[pd.key] ?? pd.default ?? '未選択'))} を選択`} onPress={() => setEnumPicker({ stepIndex: i, key: pd.key, label: pd.label, options: pd.options ?? [], current: String(step.params?.[pd.key] ?? pd.default ?? '') })} />
                  ) : (
                    <TextInput style={styles.input} keyboardType="numeric" defaultValue={String(step.params?.[pd.key] ?? pd.default ?? '')} onEndEditing={(e) => { const v = Number(e.nativeEvent.text); if (Number.isFinite(v)) onChange(steps.map((x, j) => j === i ? { ...x, params: { ...x.params, [pd.key]: v } } : x)); }} />
                  )}
                </View>
              ))}
              <Button title="このステップを削除" onPress={() => onChange(steps.filter((_, j) => j !== i))} />
            </> : null}
          </View>
          <Pressable style={styles.plus} onPress={() => setInsertAt(i + 1)}><Text>＋</Text></Pressable>
        </View>
        );
      })}
      <SelectionPicker
        visible={insertAt !== null}
        title="前処理を選択"
        items={PREPROCESS_TYPES.map((t) => t.label)}
        onPick={(label) => {
          const t = PREPROCESS_TYPES.find((x) => x.label === label);
          if (t) {
            const idx = insertAt ?? steps.length;
            const made: PreprocessStep = { id: `pre-${Date.now()}`, type: t.type, params: Object.fromEntries(t.params.filter((pd) => pd.default !== undefined).map((pd) => [pd.key, pd.default as string | number | boolean])) };
            const next = [...steps];
            next.splice(idx, 0, made);
            onChange(next);
            setOpenSteps((prev) => {
              const n = new Set<number>();
              for (const k of prev) n.add(k >= idx ? k + 1 : k);
              n.add(idx);
              return n;
            });
          }
          setInsertAt(null);
        }}
        onCancel={() => setInsertAt(null)}
      />
      <SelectionPicker
        visible={enumPicker !== null}
        title={`${enumPicker?.label ?? ''}を選択`}
        items={(enumPicker?.options ?? []).map((o) => ({ label: enumOptionLabel(o), value: o }))}
        selectedValue={enumPicker?.current}
        onPick={(option) => {
          if (enumPicker) onChange(steps.map((x, j) => j === enumPicker.stepIndex ? { ...x, params: { ...x.params, [enumPicker.key]: option } } : x));
          setEnumPicker(null);
        }}
        onCancel={() => setEnumPicker(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: 'white', borderRadius: 12, padding: 14, gap: 10, elevation: 2 },
  label: { fontWeight: '600', marginTop: 4 },
  meta: { color: '#555', fontSize: 12 },
  errorText: { color: '#c62828', fontSize: 12, fontWeight: '600' },
  field: { gap: 4 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { backgroundColor: '#e3edf7', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8 },
  chipActive: { backgroundColor: '#90caf9' },
  plus: { alignSelf: 'center', paddingVertical: 6, paddingHorizontal: 14, borderRadius: 16, backgroundColor: '#e3edf7' },
});

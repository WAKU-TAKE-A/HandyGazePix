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
export function PreprocessStepsEditor({ steps, onChange, label = '前処理ステップ' }: {
  steps: PreprocessStep[];
  onChange: (steps: PreprocessStep[]) => void;
  label?: string;
}) {
  const [openSteps, setOpenSteps] = useState<Set<number>>(new Set());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [enumPicker, setEnumPicker] = useState<null | { stepIndex: number; key: string; label: string; options: string[]; current: string }>(null);
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {steps.length ? <View style={styles.row}><Button title="全有効" onPress={() => onChange(steps.map((x) => ({ ...x, enabled: true })))} /><Button title="全無効" onPress={() => onChange(steps.map((x) => ({ ...x, enabled: false })))} /></View> : null}
      {steps.map((step, i) => {
        const def = PREPROCESS_TYPES.find((t) => t.type === step.type);
        const open = openSteps.has(i);
        return (
          <View key={step.id ?? i} style={styles.card}>
            <View style={styles.row}>
              <Pressable style={{ flex: 1 }} onPress={() => setOpenSteps((prev) => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; })}>
                <Text style={[styles.label, step.enabled === false && { color: '#999' }]}>{open ? '▼' : '▶'} {i + 1}. {def?.label ?? step.type}{step.enabled === false ? '（無効）' : ''}</Text>
              </Pressable>
              <Button title={step.enabled === false ? '有効' : '無効'} onPress={() => onChange(steps.map((x, j) => j === i ? { ...x, enabled: x.enabled === false } : x))} />
              <Button title="↑" disabled={i === 0} onPress={() => move(i, -1)} />
              <Button title="↓" disabled={i >= steps.length - 1} onPress={() => move(i, 1)} />
            </View>
            {open ? <>
              {(def?.params ?? []).map((pd) => (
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
        );
      })}
      <Button title="前処理ステップを追加" onPress={() => setPickerOpen(true)} />
      <SelectionPicker
        visible={pickerOpen}
        title="前処理を選択"
        items={PREPROCESS_TYPES.map((t) => t.label)}
        onPick={(label) => {
          const t = PREPROCESS_TYPES.find((x) => x.label === label);
          if (t) onChange([...steps, { id: `pre-${Date.now()}`, type: t.type, params: Object.fromEntries(t.params.filter((pd) => pd.default !== undefined).map((pd) => [pd.key, pd.default as string | number | boolean])) }]);
          setPickerOpen(false);
        }}
        onCancel={() => setPickerOpen(false)}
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
  field: { gap: 4 },
  input: { backgroundColor: 'white', borderWidth: 1, borderColor: '#bbb', borderRadius: 8, padding: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chip: { backgroundColor: '#e3edf7', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 8, marginRight: 8 },
  chipActive: { backgroundColor: '#90caf9' },
});
